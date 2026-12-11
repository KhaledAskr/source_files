import { useState } from 'react';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
import api from '../lib/api';

/**
 * ResetPasswordPage — step 2 of self-service password recovery.
 * Opened from the emailed link:  /?view=reset&token=<token>
 * The token is single-use and expires (60 min by default).
 */
export default function ResetPasswordPage({ onBackToLogin }) {
  const { lang, t, toggleLang } = useLang();
  const { show } = useToast();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const isRtl = lang === 'ar';

  // Token comes from the URL the user clicked in the email.
  // Read ONCE on mount: cleanUrl() erases ?token= from the address bar after
  // a successful reset, and any later re-render (e.g. toast state change)
  // must not re-read the now-empty URL and flip to the "invalid link" view.
  const [token] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('token') || '';
    } catch {
      return '';
    }
  });

  const cleanUrl = () => {
    try { window.history.replaceState({}, '', window.location.pathname); } catch { /* ignore */ }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!password || !confirm) { setErr(t('fieldRequired')); return; }
    if (password.length < 6) { setErr(t('passwordTooShort')); return; }
    if (password !== confirm) { setErr(t('passwordMismatch')); return; }
    setLoading(true);
    try {
      await api.post('/auth/reset-password', { token, newPassword: password });
      setDone(true);
      cleanUrl();
      show(t('success'), 'success');
    } catch (e) {
      const apiMsg = e.response?.data?.error;
      if (apiMsg && typeof apiMsg === 'string') {
        // Localize the two known backend errors
        if (/invalid or expired/i.test(apiMsg)) setErr(t('resetInvalid'));
        else if (/at least 6/i.test(apiMsg)) setErr(t('passwordTooShort'));
        else setErr(apiMsg);
      } else {
        setErr(isRtl
          ? 'تعذّر الاتصال بخادم المنصة — تأكد من تشغيل الخادم (run.bat) ثم أعد المحاولة'
          : 'Cannot reach the platform server — make sure the backend is running (run.bat) and try again');
      }
    } finally {
      setLoading(false);
    }
  };

  // ---- No token in URL: invalid link ----
  if (!token) {
    return (
      <div className="login-bg min-h-screen flex items-center justify-center p-6">
        <button onClick={toggleLang} className="absolute top-6 right-6 w-14 h-14 rounded-2xl glass text-white font-black text-lg hover:bg-white/20 transition-all">{lang === 'ar' ? 'EN' : 'ع'}</button>
        <div className="glass rounded-[32px] p-10 w-full max-w-[460px] relative z-10 anim-fade text-center">
          <div className="w-24 h-24 mx-auto mb-5 rounded-3xl bg-rose2/20 flex items-center justify-center border border-rose2/30">
            <i className="fas fa-link-slash text-rose2-light text-4xl" />
          </div>
          <h1 className="text-2xl font-black text-white mb-3">{t('resetInvalidTitle')}</h1>
          <p className="text-white/50 text-[15px] mb-8 leading-relaxed">{t('resetInvalid')}</p>
          <button onClick={onBackToLogin} className="w-full py-4 rounded-2xl bg-white text-[#00034E] font-black text-[16px] hover:bg-gray-50 transition-all">
            <i className={`fas ${isRtl ? 'fa-arrow-right' : 'fa-arrow-left'} me-2`} />{t('backToLogin')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="login-bg min-h-screen flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-16 left-16 w-40 h-40 rounded-full bg-white/8 anim-float1" />
      <div className="absolute bottom-16 right-16 w-56 h-56 rounded-full bg-white/5 anim-float2" />
      <div className="absolute top-1/4 right-1/4 w-24 h-24 rounded-2xl bg-white/8 rotate-12 anim-float2" style={{ animationDelay: '3s' }} />

      <button onClick={toggleLang} className="absolute top-6 right-6 w-14 h-14 rounded-2xl glass text-white font-black text-lg hover:bg-white/20 transition-all">{lang === 'ar' ? 'EN' : 'ع'}</button>

      <div className="glass rounded-[32px] p-10 w-full max-w-[460px] relative z-10 anim-fade">
        {!done ? (
          <>
            <div className="text-center mb-8">
              <div className="w-24 h-24 mx-auto mb-5 rounded-3xl bg-white/15 flex items-center justify-center backdrop-blur-sm border border-white/20">
                <i className="fas fa-key text-white text-4xl" />
              </div>
              <h1 className="text-2xl font-black text-white mb-2 leading-tight">{t('resetTitle')}</h1>
              <p className="text-white/50 text-[15px]">{t('resetSub')}</p>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="field-group">
                <label className="text-white/60 text-sm font-semibold mb-2 block">{t('newPassword')}</label>
                <div className="relative">
                  <i className={`fas fa-lock absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={`w-full ${isRtl ? 'pr-14 pl-5' : 'pl-14 pr-5'} py-4 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[16px] font-medium focus:border-white/40 focus:bg-white/15 transition-all`} placeholder={t('newPassword')} autoFocus />
                </div>
              </div>
              <div className="field-group">
                <label className="text-white/60 text-sm font-semibold mb-2 block">{t('confirmNewPass')}</label>
                <div className="relative">
                  <i className={`fas fa-lock absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                  <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={`w-full ${isRtl ? 'pr-14 pl-5' : 'pl-14 pr-5'} py-4 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[16px] font-medium focus:border-white/40 focus:bg-white/15 transition-all`} placeholder={t('confirmNewPass')} />
                </div>
              </div>

              {err && (
                <div className="bg-rose2/20 border border-rose2/30 rounded-2xl px-5 py-3 mb-5 text-center">
                  <p className="text-rose2-light text-[15px] font-bold">
                    <i className="fas fa-exclamation-triangle me-2" />{err}
                  </p>
                </div>
              )}

              <button type="submit" disabled={loading} className="w-full py-4 rounded-2xl bg-white text-[#00034E] font-black text-[17px] hover:bg-gray-50 transition-all hover:shadow-xl hover:shadow-black/10 hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed">
                {loading ? <i className="fas fa-spinner fa-spin" /> : t('resetBtn')}
              </button>
            </form>
          </>
        ) : (
          <div className="text-center">
            <div className="w-24 h-24 mx-auto mb-5 rounded-3xl bg-em2/20 flex items-center justify-center border border-em2-light/30">
              <i className="fas fa-circle-check text-em2-light text-4xl" />
            </div>
            <h1 className="text-2xl font-black text-white mb-3">{t('resetSuccessTitle')}</h1>
            <p className="text-white/50 text-[15px] mb-8 leading-relaxed">{t('resetSuccessSub')}</p>
            <button onClick={onBackToLogin} className="w-full py-4 rounded-2xl bg-white text-[#00034E] font-black text-[16px] hover:bg-gray-50 transition-all hover:shadow-xl hover:shadow-black/10 hover:-translate-y-0.5">
              <i className="fas fa-right-to-bracket me-2" />{t('goLogin')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
