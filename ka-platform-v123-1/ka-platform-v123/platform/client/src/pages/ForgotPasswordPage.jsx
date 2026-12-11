import { useState } from 'react';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
import api from '../lib/api';

/**
 * ForgotPasswordPage — step 1 of self-service password recovery.
 * The user enters their username OR registered email; the backend emails a
 * single-use reset link (or, when no SMTP is configured locally, the UI
 * surfaces the reset link directly with a clear "local mode" notice).
 */
export default function ForgotPasswordPage({ onBackToLogin }) {
  const { lang, t, toggleLang } = useLang();
  const { show } = useToast();
  const [identifier, setIdentifier] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(null); // response data after success
  const isRtl = lang === 'ar';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!identifier.trim()) { setErr(t('fieldRequired')); return; }
    setLoading(true);
    try {
      const resp = await api.post('/auth/forgot-password', { identifier: identifier.trim() });
      const data = resp.data || {};
      setSent(data);
      // v71 — لا نجاح زائف: إن فشل النقل الفعلي (deliveryFailed) فلا توست نجاح
      if (!data.deliveryFailed) show(t('success'), 'success');
    } catch (e) {
      const apiMsg = e.response?.data?.error;
      if (apiMsg && typeof apiMsg === 'string') {
        setErr(apiMsg);
      } else {
        setErr(isRtl
          ? 'تعذّر الاتصال بخادم المنصة — تأكد من تشغيل الخادم (run.bat) ثم أعد المحاولة'
          : 'Cannot reach the platform server — make sure the backend is running (run.bat) and try again');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-bg min-h-screen flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-16 left-16 w-40 h-40 rounded-full bg-white/8 anim-float1" />
      <div className="absolute bottom-16 right-16 w-56 h-56 rounded-full bg-white/5 anim-float2" />
      <div className="absolute top-1/4 right-1/4 w-24 h-24 rounded-2xl bg-white/8 rotate-12 anim-float2" style={{ animationDelay: '3s' }} />
      <div className="absolute bottom-1/4 left-1/3 w-32 h-32 rounded-full bg-white/5 anim-float1" style={{ animationDelay: '5s' }} />

      <button onClick={toggleLang} className="absolute top-6 right-6 w-14 h-14 rounded-2xl glass text-white font-black text-lg hover:bg-white/20 transition-all">{lang === 'ar' ? 'EN' : 'ع'}</button>

      <div className="glass rounded-[32px] p-10 w-full max-w-[460px] relative z-10 anim-fade">
        <div className="text-center mb-8">
          <div className="w-24 h-24 mx-auto mb-5 rounded-3xl bg-white/15 flex items-center justify-center backdrop-blur-sm border border-white/20">
            <i className="fas fa-envelope-open-text text-white text-4xl" />
          </div>
          <h1 className="text-2xl font-black text-white mb-2 leading-tight">{t('forgotTitle')}</h1>
          <p className="text-white/50 text-[15px]">{t('forgotSub')}</p>
        </div>

        {!sent ? (
          <form onSubmit={handleSubmit}>
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('identifier')}</label>
              <div className="relative">
                <i className={`fas fa-at absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className={`w-full ${isRtl ? 'pr-14 pl-5' : 'pl-14 pr-5'} py-4 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[16px] font-medium focus:border-white/40 focus:bg-white/15 transition-all`}
                  placeholder={t('identifier')}
                  autoFocus
                />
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
              {loading ? <i className="fas fa-spinner fa-spin" /> : (<span><i className="fas fa-paper-plane me-2" />{t('sendResetLink')}</span>)}
            </button>
          </form>
        ) : (
          <div>
            <div className="bg-em2/15 border border-em2-light/30 rounded-2xl px-5 py-4 mb-5 text-center">
              <p className="text-em2-100 text-[15px] font-bold leading-relaxed">
                <i className="fas fa-circle-check me-2" />{t('resetSentGeneric')}
              </p>
            </div>

            {/* v70 — الصدق أولاً: إن لم تكن خدمة البريد مفعّلة على الخادم فلا شيء
                أُرسل فعلاً — نخبر الطالب بذلك صراحة بدل رسالة نجاح كاذبة
                (كان المالك يرى «تم الإرسال» ولا يصل أي بريد على Vercel). */}
            {sent.emailConfigured === false && (
              <div className="bg-rose2/15 border border-rose2-light/30 rounded-2xl px-5 py-4 mb-5">
                <p className="text-rose2-light text-[14px] font-bold leading-relaxed">
                  <i className="fas fa-triangle-exclamation me-2" />
                  {isRtl
                    ? 'تنبيه صادق: لم يُرسَل أي بريد — خدمة البريد الإلكتروني (SMTP) غير مُفعّلة على هذا الخادم بعد.'
                    : 'Honest notice: no email was sent — the mail service (SMTP) is not enabled on this server yet.'}
                </p>
                <p className="text-white/60 text-[13px] mt-2 leading-relaxed">
                  {isRtl
                    ? 'اطلب من إدارة المنصة تفعيل البريد من: لوحة الإدارة ← إعدادات المنصة ← «بريد المنصة (SMTP)»، أو أعد تعيين كلمة مرورك بطلب مباشر من الإدارة.'
                    : 'Ask the platform admin to enable mail from: Admin Dashboard ← Platform Settings ← "Platform Mail (SMTP)", or request a manual password reset from the admin.'}
                </p>
              </div>
            )}

            {/* v71 — صدق عند فشل النقل نفسه: البريد مُفعّل لكن الخادم رفض الإرسال
                (535 بيانات دخول مرفوضة مثلاً) — نص الراية يشرح العلاج الفعلي. */}
            {sent.deliveryFailed && (
              <div className="bg-rose2/15 border border-rose2-light/30 rounded-2xl px-5 py-4 mb-5">
                <p className="text-rose2-light text-[14px] font-bold leading-relaxed">
                  <i className="fas fa-triangle-exclamation me-2" />
                  {isRtl
                    ? 'تنبيه صادق: تعذّر إرسال البريد فعلاً — خدمة البريد مُفعّلة لكن خادم البريد رفض الإرسال.'
                    : 'Honest notice: the email could not actually be sent — mail is enabled but the mail server rejected delivery.'}
                </p>
                <p className="text-white/70 text-[12px] mt-2 leading-relaxed break-words">
                  {sent.deliveryFailed}
                </p>
                <p className="text-white/60 text-[13px] mt-2 leading-relaxed">
                  {isRtl
                    ? 'اطلب من إدارة المنصة مراجعة إعدادات «بريد المنصة (SMTP)» وإرسال رسالة اختبارية، أو أعد تعيين كلمة مرورك بطلب مباشر من الإدارة.'
                    : 'Ask the platform admin to review the "Platform Mail (SMTP)" settings and send a test message, or request a manual password reset.'}
                </p>
              </div>
            )}

            {/* Local mode (no SMTP): backend returned the reset link directly */}
            {sent.devResetLink && (
              <div className="bg-acc-light/10 border border-acc-light/30 rounded-2xl px-5 py-4 mb-5">
                <p className="text-acc-100 text-[13px] font-bold mb-3 leading-relaxed">
                  <i className="fas fa-flask me-2" />{t('devResetNote')}
                </p>
                <button
                  onClick={() => { window.location.href = sent.devResetLink; }}
                  className="w-full py-3 rounded-2xl bg-acc-light/90 text-[#00034E] font-black text-[15px] hover:bg-acc-100 transition-all"
                >
                  <i className="fas fa-key me-2" />{t('openResetLink')}
                </button>
              </div>
            )}

            {sent.mailbox && (
              <p className="text-white/40 text-[12px] text-center mb-4 leading-relaxed" style={{ direction: 'ltr' }}>
                <i className="fas fa-inbox me-1" />{sent.mailbox}
              </p>
            )}
          </div>
        )}

        <div className="mt-6 text-center">
          <button onClick={onBackToLogin} className="text-white/60 text-sm hover:text-white transition-colors">
            <i className={`fas ${isRtl ? 'fa-arrow-right' : 'fa-arrow-left'} me-2`} />{t('backToLogin')}
          </button>
        </div>
      </div>
    </div>
  );
}
