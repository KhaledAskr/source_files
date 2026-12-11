import agora from 'agora-access-token';
const { RtcTokenBuilder, RtcRole } = agora;

/**
 * Generate an Agora RTC token for a user joining a live session.
 * @param {string} channelName - Agora channel name (stored on LiveSession)
 * @param {number} uid - User ID (use 0 to let Agora assign one)
 * @param {string} appId - Agora App ID (from Settings)
 * @param {string} appCert - Agora App Certificate (from Settings)
 * @returns {{ token: string, expiresAt: number }}
 */
export function generateAgoraToken(channelName, uid, appId, appCert) {
  if (!appId || !appCert) {
    throw new Error('Agora App ID and App Certificate are not configured');
  }

  // PUBLISHER allows the user to publish (speak/video) — teachers and viewers both can use this
  const role = RtcRole.PUBLISHER;
  const expireInSeconds = 3600; // 1 hour
  const currentTimestamp = Math.floor(Date.now() / 1000);
  const privilegeExpireTs = currentTimestamp + expireInSeconds;

  const token = RtcTokenBuilder.buildTokenWithUid(
    appId,
    appCert,
    channelName,
    uid,
    role,
    privilegeExpireTs
  );

  return { token, expiresAt: privilegeExpireTs };
}
