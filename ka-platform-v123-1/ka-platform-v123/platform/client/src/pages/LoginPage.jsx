import { useState } from 'react';
import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';

export default function LoginPage({ onGoToRegister, onBackToLanding, onGoToForgot }) {
  const { lang, t, toggleLang } = useLang();
  const { login } = useAuth();
  const { show } = useToast();
  const [role, setRole] = useState('owner');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const isRtl = lang === 'ar';

  const roles = [
    { id: 'owner',   icon: 'fa-crown',                gradient: 'from-[#00036B] to-[#D9C108]' },
    { id: 'admin',   icon: 'fa-shield-halved',        gradient: 'from-[#00034E] to-[#1B39C9]' },
    { id: 'teacher', icon: 'fa-chalkboard-teacher',   gradient: 'from-[#6E5F04] to-[#D9C108]' },
    { id: 'student', icon: 'fa-graduation-cap',       gradient: 'from-[#881337] to-[#E11D48]' },
  ];
  // NOTE: no demo credentials are shown anywhere — accounts are created by
  // the owner (Setup Wizard) or by the owner/admin from the dashboard.

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!username || !password) { setErr(t('fieldRequired')); return; }
    setLoading(true);
    try {
      // The role field is just a UI hint — backend determines role from user record
      // v82 — قصّ الأطراف وعلامة @ البادئة قبل الإرسال: الطالب ينسخ اسمه من جدول
      // نتائج الرست الجماعي/جداول الطلاب المعروض بصيغة @username فيفشل الدخول
      // الحرفي — والخادم متسامح أيضاً (طبقتان لنفس الحماية)
      await login(username.trim().replace(/^@+/, ''), password);
      show(t('success'), 'success');
    } catch (e) {
      // Accurate error reporting: only a JSON { error } from the API means an
      // auth problem. Anything else (no response, HTML proxy 500, network
      // failure) is an infrastructure problem — never show "invalid credentials".
      // v61 — 503 أولاً: الخادم تحت الضغط (استنزاف اتصالات القاعدة في الذروة)
      // رسالة صادقة تشجع على إعادة المحاولة بدل رسالة run.bat المربكة —
      // والعطل فعلاً يزول بعد لحظات (مع إعادة المحاولة الآلية داخل الخادم)
      if (e.response?.status === 503) {
        setErr(t('serverBusy'));
        return;
      }
      // v80 — الكلمة الافتراضية المؤقتة انتهت صلاحيتها (الرست الجماعي بفترة
      // صلاحية) — الخادم يرفض الدخول بها برمز واضح فنعرض رسالة عربية صريحة
      if (e.response?.data?.code === 'DEFAULT_PASSWORD_EXPIRED') {
        setErr(isRtl
          ? 'انتهت صلاحية كلمة المرور المؤقتة — اطلب من إدارة المنصة تعيين كلمة مرور جديدة لك'
          : 'The temporary password has expired — ask the platform administrator to issue you a new one');
        return;
      }
      const apiMsg = e.response?.data?.error;
      if (apiMsg && typeof apiMsg === 'string') {
        // Map known English API errors to the active language
        const localized = /invalid credentials/i.test(apiMsg)
          ? t('invalidCred')
          : /too many auth attempts|too many requests/i.test(apiMsg)
            ? (isRtl
              ? 'محاولات كثيرة جداً — انتظر قليلاً ثم أعد المحاولة'
              : 'Too many attempts — please wait a moment and try again')
            : apiMsg;
        setErr(localized);
      } else {
        setErr(isRtl
          ? 'تعذّر الاتصال بخادم المنصة — تأكد من تشغيل الخادم (run.bat) ثم أعد المحاولة'
          : 'Cannot reach the platform server — make sure the backend is running (run.bat) and try again');
      }
    } finally {
      setLoading(false);
    }
  };

  // Exit button — tries to close the browser tab/window (works only if the
  // tab was opened by script). Falls back to redirecting to about:blank so
  // the platform UI disappears even when window.close() is blocked.
  const handleExitPlatform = () => {
    try { window.close(); } catch (e) { /* ignore */ }
    // Fallback after a short delay (gives window.close a chance)
    setTimeout(() => {
      window.location.href = 'about:blank';
    }, 200);
  };

  return (
    <div className="login-bg min-h-screen flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-16 left-16 w-40 h-40 rounded-full bg-white/8 anim-float1" />
      <div className="absolute bottom-16 right-16 w-56 h-56 rounded-full bg-white/5 anim-float2" />
      <div className="absolute top-1/4 right-1/4 w-24 h-24 rounded-2xl bg-white/8 rotate-12 anim-float2" style={{ animationDelay: '3s' }} />
      <div className="absolute bottom-1/4 left-1/3 w-32 h-32 rounded-full bg-white/5 anim-float1" style={{ animationDelay: '5s' }} />
      <button onClick={toggleLang} className="absolute top-6 right-6 w-14 h-14 rounded-2xl glass text-white font-black text-lg hover:bg-white/20 transition-all">{lang === 'ar' ? 'EN' : 'ع'}</button>
      {/* Exit platform button — top-left, mirrored for RTL */}
      <button
        onClick={handleExitPlatform}
        title={lang === 'ar' ? 'خروج من المنصة' : 'Exit platform'}
        className="absolute top-6 left-6 flex items-center gap-2 h-14 px-5 rounded-2xl glass text-white font-bold text-sm hover:bg-rose2/30 transition-all"
      >
        <i className="fas fa-sign-out-alt text-lg" />
        <span className="hidden sm:inline">{lang === 'ar' ? 'خروج' : 'Exit'}</span>
      </button>
      <div className="glass rounded-[32px] p-10 w-full max-w-[460px] relative z-10 anim-fade">
        <div className="text-center mb-10">
          <div className="w-24 h-24 mx-auto mb-5 rounded-3xl bg-white/15 flex items-center justify-center backdrop-blur-sm border border-white/20">
            <i className="fas fa-graduation-cap text-white text-4xl" />
          </div>
          <h1 className="text-3xl font-black text-white mb-2 leading-tight">{t('welcome')}</h1>
          <p className="text-white/50 text-[17px]">{t('welcomeSub')}</p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
          {roles.map(r => (
            <button key={r.id} onClick={() => setRole(r.id)} className={`flex-1 py-4 rounded-2xl text-sm font-bold transition-all duration-300 ${role === r.id ? `bg-gradient-to-br ${r.gradient} text-white shadow-xl shadow-black/20 scale-[1.03]` : 'bg-white/8 text-white/50 hover:bg-white/12'}`}>
              <i className={`fas ${r.icon} block text-2xl mb-2`} />{t(r.id)}
            </button>
          ))}
        </div>
        <form onSubmit={handleSubmit}>
          <div className="field-group">
            <label className="text-white/60 text-sm font-semibold mb-2 block">{t('username')}</label>
            <div className="relative">
              <i className={`fas fa-user absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
              <input type="text" value={username} onChange={e => setUsername(e.target.value)} className={`w-full ${isRtl ? 'pr-14 pl-5' : 'pl-14 pr-5'} py-4 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[16px] font-medium focus:border-white/40 focus:bg-white/15 transition-all`} placeholder={t('username')} />
            </div>
          </div>
          <div className="field-group">
            <label className="text-white/60 text-sm font-semibold mb-2 block">{t('password')}</label>
            <div className="relative">
              <i className={`fas fa-lock absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
              <input type="password" value={password} onChange={e => setPassword(e.target.value)} className={`w-full ${isRtl ? 'pr-14 pl-5' : 'pl-14 pr-5'} py-4 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[16px] font-medium focus:border-white/40 focus:bg-white/15 transition-all`} placeholder={t('password')} />
            </div>
            {onGoToForgot && (
              <div className={`flex mt-2 ${isRtl ? 'justify-start' : 'justify-end'}`}>
                <button type="button" onClick={onGoToForgot} className="text-white/50 text-[13px] font-semibold hover:text-white transition-colors">
                  <i className="fas fa-key me-1" />{t('forgotPass')}
                </button>
              </div>
            )}
          </div>
          {err && (
            <div className="bg-rose2/20 border border-rose2/30 rounded-2xl px-5 py-3 mb-5 text-center">
              <p className="text-rose2-light text-[15px] font-bold">
                <i className="fas fa-exclamation-triangle me-2" />{err}
              </p>
            </div>
          )}
          <button type="submit" disabled={loading} className="w-full py-4 rounded-2xl bg-white text-[#00034E] font-black text-[17px] hover:bg-gray-50 transition-all hover:shadow-xl hover:shadow-black/10 hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed">
            {loading ? <i className="fas fa-spinner fa-spin" /> : t('loginBtn')}
          </button>
        </form>
        <div className="mt-6 text-center">
          <p className="text-white/50 text-sm mt-4">{t('noAccount')}</p>
          <button onClick={onGoToRegister} className="text-white font-bold text-sm hover:text-white/80 transition-colors mt-1">
            <i className={`fas fa-user-plus me-2`} />{t('register')}
          </button>
          {onBackToLanding && (
            <button onClick={onBackToLanding} className="block mx-auto text-white/40 text-sm hover:text-white/70 transition-colors mt-4">
              <i className="fas fa-arrow-right me-1" />{isRtl ? 'العودة للرئيسية' : 'Back to Home'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
