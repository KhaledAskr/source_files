import { useState, useEffect, useRef, useCallback } from 'react';
import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';

/**
 * LiveStream component — joins an Agora channel and shows remote video + chat.
 * Props:
 *   - sessionId: live session ID
 *   - isHost: true if the user is the teacher (publishes audio/video)
 *   - onClose: callback when user leaves
 */

// BUILD FIX (deploy warnings): AgoraRTC (~1.4MB) is loaded dynamically on first
// join instead of being bundled eagerly — the SDK chunk is only fetched when a
// user actually opens a live session, keeping the initial page load light.
let AgoraRTC = null;
async function loadAgoraRTC() {
  if (!AgoraRTC) {
    AgoraRTC = (await import('agora-rtc-sdk-ng')).default;
  }
  return AgoraRTC;
}
export default function LiveStream({ sessionId, isHost, onClose }) {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  const {
    getLiveToken,
    getLiveMessages,
    sendLiveMessage,
    leaveLiveSession,
    updateLiveSession,
  } = useData();

  const [tokenData, setTokenData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [remoteUsers, setRemoteUsers] = useState([]);
  const [isJoined, setIsJoined] = useState(false);
  const [isMicOn, setIsMicOn] = useState(true);
  const [isCamOn, setIsCamOn] = useState(isHost);

  const clientRef = useRef(null);
  const localTracksRef = useRef([]);
  const localPlayerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const pollIntervalRef = useRef(null);

  // ---- Join Agora channel ----
  useEffect(() => {
    let cancelled = false;

    async function join() {
      try {
        setLoading(true);
        setError('');

        // 1. Get token from backend
        const token = await getLiveToken(sessionId);
        if (cancelled) return;
        setTokenData(token);

        // 2. Load Agora SDK (lazy) then create client
        await loadAgoraRTC();
        if (cancelled) return;
        const client = AgoraRTC.createClient({ mode: 'live', codec: 'vp8' });
        clientRef.current = client;

        client.on('user-published', async (remoteUser, mediaType) => {
          try {
            await client.subscribe(remoteUser, mediaType);
            if (mediaType === 'video') {
              setRemoteUsers((prev) => [...prev.filter((u) => u.uid !== remoteUser.uid), remoteUser]);
              // Render remote video
              setTimeout(() => {
                const el = document.getElementById(`remote-video-${remoteUser.uid}`);
                if (el) {
                  remoteUser.videoTrack.play(el);
                }
              }, 100);
            }
            if (mediaType === 'audio') {
              remoteUser.audioTrack.play();
            }
          } catch (err) {
            console.error('Subscribe error:', err);
          }
        });

        client.on('user-unpublished', (remoteUser) => {
          setRemoteUsers((prev) => prev.filter((u) => u.uid !== remoteUser.uid));
        });

        // 3. Join channel
        // In live mode: host role for teachers, audience for students
        await client.setClientRole(isHost ? 'host' : 'audience');
        await client.join(token.appId, token.channel, token.token, token.uid);
        if (cancelled) return;

        // 4. If host, create local tracks (mic + camera)
        if (isHost) {
          try {
            const tracks = await AgoraRTC.createMicrophoneAndCameraTracks({
              microphoneId: undefined,
              cameraId: undefined,
            });
            if (cancelled) {
              tracks.forEach((tr) => tr.close());
              return;
            }
            localTracksRef.current = tracks;
            await client.publish(tracks);
            // Play local video
            setTimeout(() => {
              if (localPlayerRef.current) {
                tracks[1].play(localPlayerRef.current);
              }
            }, 100);
            setIsCamOn(true);
            setIsMicOn(true);
          } catch (err) {
            console.error('Failed to create local tracks:', err);
            show(t('error') + ': ' + err.message, 'error');
          }
        }

        setIsJoined(true);
        setLoading(false);
        show(t('success'), 'success');

        // 5. If host, update session status to 'live'
        if (isHost) {
          try {
            await updateLiveSession(sessionId, { status: 'live' });
          } catch (e) {
            console.error('Failed to update session status:', e);
          }
        }
      } catch (err) {
        console.error('Join error:', err);
        setError(err.message || t('error'));
        setLoading(false);
      }
    }

    join();

    // Cleanup on unmount
    return () => {
      cancelled = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, isHost]);

  // ---- Load chat messages + poll ----
  useEffect(() => {
    if (!sessionId) return;

    // Initial load
    getLiveMessages(sessionId)
      .then((msgs) => setMessages(msgs))
      .catch((err) => console.error('Load messages error:', err));

    // Poll every 3 seconds for new messages
    pollIntervalRef.current = setInterval(async () => {
      try {
        const msgs = await getLiveMessages(sessionId);
        // Only update if new messages arrived
        if (msgs.length !== messages.length) {
          setMessages(msgs);
        }
      } catch (e) {
        // Silent fail
      }
    }, 3000);

    return () => {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // ---- Cleanup function ----
  const cleanup = useCallback(async () => {
    try {
      // Stop and close local tracks
      localTracksRef.current.forEach((track) => {
        track.stop();
        track.close();
      });
      localTracksRef.current = [];

      // Leave channel
      if (clientRef.current) {
        await clientRef.current.leave();
        clientRef.current = null;
      }

      // Record leave
      if (sessionId) {
        try {
          await leaveLiveSession(sessionId);
        } catch (e) {
          // ignore
        }
      }
    } catch (err) {
      console.error('Cleanup error:', err);
    }
  }, [sessionId, leaveLiveSession]);

  // ---- Handle send message ----
  const handleSend = async (e) => {
    e.preventDefault();
    if (!newMessage.trim()) return;
    try {
      const msg = await sendLiveMessage(sessionId, newMessage.trim());
      setMessages((prev) => [...prev, msg]);
      setNewMessage('');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- Toggle mic (host only) ----
  const toggleMic = async () => {
    if (!isHost) return;
    const micTrack = localTracksRef.current[0];
    if (micTrack) {
      await micTrack.setEnabled(!isMicOn);
      setIsMicOn(!isMicOn);
    }
  };

  // ---- Toggle camera (host only) ----
  const toggleCam = async () => {
    if (!isHost) return;
    const camTrack = localTracksRef.current[1];
    if (camTrack) {
      await camTrack.setEnabled(!isCamOn);
      setIsCamOn(!isCamOn);
    }
  };

  // ---- Leave session ----
  const handleLeave = async () => {
    if (isHost) {
      // End the live session
      try {
        await updateLiveSession(sessionId, { status: 'ended' });
      } catch (e) {
        console.error('Failed to end session:', e);
      }
    }
    await cleanup();
    onClose?.();
  };

  // ---- Loading state ----
  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-pri-50 flex items-center justify-center">
            <i className="fas fa-spinner fa-spin text-pri text-2xl" />
          </div>
          <p className="text-dark font-bold text-lg">{t('liveStreamTitle')}</p>
          <p className="text-muted text-sm mt-1">Connecting to live stream...</p>
        </div>
      </div>
    );
  }

  // ---- Error state ----
  if (error) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="card-flat p-8 max-w-md w-full text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-exclamation-triangle text-rose2 text-2xl" />
          </div>
          <p className="text-dark font-bold text-lg mb-2">{t('error')}</p>
          <p className="text-muted text-sm mb-6">{error}</p>
          <button onClick={onClose} className="btn btn-pri w-full">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="anim-fade">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* ---- Video area (2/3) ---- */}
        <div className="lg:col-span-2 space-y-4">
          <div className="card-flat overflow-hidden">
            <div className="bg-dark p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="w-3 h-3 rounded-full bg-rose2 animate-pulse" />
                <span className="text-white font-bold text-sm">
                  {isJoined ? t('liveNow') : 'Connecting...'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {isHost && (
                  <>
                    <button
                      onClick={toggleMic}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${isMicOn ? 'bg-white/10 text-white hover:bg-white/20' : 'bg-rose2 text-white'}`}
                      title="Mic"
                    >
                      <i className={`fas ${isMicOn ? 'fa-microphone' : 'fa-microphone-slash'}`} />
                    </button>
                    <button
                      onClick={toggleCam}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${isCamOn ? 'bg-white/10 text-white hover:bg-white/20' : 'bg-rose2 text-white'}`}
                      title="Camera"
                    >
                      <i className={`fas ${isCamOn ? 'fa-video' : 'fa-video-slash'}`} />
                    </button>
                  </>
                )}
                <button
                  onClick={handleLeave}
                  className="px-4 h-10 rounded-xl bg-rose2 text-white font-bold text-sm hover:bg-rose2-dark transition-colors flex items-center gap-2"
                >
                  <i className="fas fa-sign-out-alt" />
                  {isHost ? t('endLive') : t('leaveSession')}
                </button>
              </div>
            </div>

            {/* Local video (host) */}
            {isHost && (
              <div className="relative aspect-video bg-black">
                <div ref={localPlayerRef} className="absolute inset-0" />
                <div className="absolute top-3 left-3 bg-black/60 text-white text-xs px-3 py-1 rounded-full">
                  <i className="fas fa-broadcast-tower me-1" />{t('teacherName')} ({t('liveNow')})
                </div>
              </div>
            )}

            {/* Remote video (student) — show host's stream */}
            {!isHost && (
              <div className="relative aspect-video bg-black">
                {remoteUsers.length > 0 ? (
                  remoteUsers.map((ru) => (
                    <div
                      key={ru.uid}
                      id={`remote-video-${ru.uid}`}
                      className="absolute inset-0"
                    />
                  ))
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="text-center text-white/60">
                      <i className="fas fa-spinner fa-spin text-3xl mb-3" />
                      <p className="text-sm">{t('liveNow')} - waiting for host...</p>
                    </div>
                  </div>
                )}
                <div className="absolute top-3 left-3 bg-rose2 text-white text-xs px-3 py-1 rounded-full font-bold flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                  {t('liveNow')}
                </div>
              </div>
            )}
          </div>

          {/* Recording notice for students */}
          {!isHost && (
            <div className="card-flat p-4 flex items-center gap-3">
              <i className="fas fa-info-circle text-pri text-xl" />
              <p className="text-sm text-dark2">{t('enrollAfterPayment')}</p>
            </div>
          )}
        </div>

        {/* ---- Chat (1/3) ---- */}
        <div className="card-flat overflow-hidden flex flex-col" style={{ height: '70vh' }}>
          <div className="p-4 border-b border-gray-100">
            <h3 className="font-extrabold text-dark flex items-center gap-2">
              <i className="fas fa-comments text-acc" />
              {t('liveChat')}
            </h3>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.length === 0 ? (
              <div className="text-center text-muted py-12">
                <i className="fas fa-comment-slash text-3xl mb-3 block opacity-40" />
                <p className="text-sm">{t('typeMessage')}</p>
              </div>
            ) : (
              messages.map((msg) => {
                const isOwn = msg.userId === user.id;
                const name = lang === 'ar' ? msg.user.nameAr : (msg.user.nameEn || msg.user.nameAr);
                return (
                  <div key={msg.id} className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
                    <div className="flex items-center gap-2 mb-1">
                      <div
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-white font-bold text-xs"
                        style={{ background: msg.user.color || '#1B39C9' }}
                      >
                        {name.charAt(0)}
                      </div>
                      <span className="text-xs font-bold text-dark">
                        {name}
                        {msg.user.role === 'TEACHER' && (
                          <span className="ms-1 text-acc">• {t('teacherName')}</span>
                        )}
                      </span>
                    </div>
                    <div
                      className={`rounded-2xl px-4 py-2 max-w-[80%] text-sm ${isOwn ? 'bg-pri text-white' : 'bg-gray-100 text-dark'}`}
                    >
                      {msg.message}
                    </div>
                    <span className="text-[10px] text-muted mt-1">
                      {new Date(msg.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>

          <form onSubmit={handleSend} className="p-3 border-t border-gray-100 flex gap-2">
            <input
              type="text"
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder={t('typeMessage')}
              className="flex-1 px-4 py-2.5 rounded-xl border-2 border-gray-200 text-sm focus:border-pri focus:outline-none"
              maxLength={500}
            />
            <button
              type="submit"
              disabled={!newMessage.trim()}
              className="px-5 py-2.5 rounded-xl bg-pri text-white font-bold text-sm hover:bg-pri-dark transition-colors disabled:opacity-50"
            >
              <i className="fas fa-paper-plane" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
