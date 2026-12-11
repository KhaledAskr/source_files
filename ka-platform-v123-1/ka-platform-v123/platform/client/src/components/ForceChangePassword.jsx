import { useState } from 'react';
import api from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';

/**
 * v80 — بوابة تغيير كلمة المرور الإجبارية
 * ============================================================
 * طلب المالك: «تعيين لهم كلمة سر افتراضية لها فترة صلاحية وعند دخول
 * الطالب بها يطلب منه إجبارياً تغيير الباسوورد».
 *
 * تظهر هذه البوابة فوق المنصة كاملة عندما تكون كلمة مرور المستخدم
 * «افتراضية مؤقتة» (رست جماعي بفترة صلاحية — mustChangePassword=true):
 * لا لوحة ولا مقررات ولا شيء قبل تغيير الكلمة بنجاح — وهي غير قابلة
 * للإغلاق أو التجاوز، والتوكن الحالي يعمل فقط لتغيير الكلمة ثم يُمسح
 * العلمان معاً من الخادم (PATCH /auth/password).
 *
 * حقل «كلمة المرور الحالية» يُملأ تلقائياً بالكلمة الافتراضية التي دخل
 * بها الطالب للتو (من AuthContext.pendingPassword) ويبقى قابلاً للتعديل
 * — وعند استعادة جلسة قديمة (تحديث الصفحة) يتركه فارغاً ليكتبها بنفسه.
 */
export default function ForceChangePassword() {
  const { user, updateUser, logout, pendingPassword, clearPendingPassword } = useAuth();
  const { lang } = useLang();
  const { show } = useToast();
  const ar = lang === 'ar';

  const [current, setCurrent] = useState(pendingPassword || '');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const expiryLabel = (() => {
    try {
      if (!user?.defaultPasswordExpiresAt) return null;
      return new Date(user.defaultPasswordExpiresAt).toLocaleString(ar ? 'ar-EG' : 'en-US');
    } catch {
      return null;
    }
  })();

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!current || !next || !confirm) {
      setErr(ar ? 'أكمل جميع الحقول المطلوبة' : 'Fill all required fields');
      return;
    }
    if (next.length < 6) {
      setErr(ar ? 'كلمة المرور الجديدة يجب أن تكون 6 محارف على الأقل' : 'New password must be at least 6 characters');
      return;
    }
    if (next !== confirm) {
      setErr(ar ? 'كلمتا المرور الجديدتان غير متطابقتين' : 'New passwords do not match');
      return;
    }
    if (next === current) {
      setErr(ar ? 'الكلمة الجديدة يجب أن تختلف عن الكلمة الافتراضية' : 'The new password must differ from the default one');
      return;
    }
    setBusy(true);
    try {
      // v82 — قصّ أطراف القيمتين المرسلتين: من دخل بمسافة طرفية (ناجح عبر تسامح
      // الخادم) لا يعلق البوابة — والخادم يتحقق بسلسلة مرشحين متسامحة ويخزن المعيارية
      await api.patch('/auth/password', { currentPassword: current.trim(), newPassword: next.trim() });
      // مسح أعلام الكلمة الافتراضية محلياً — الخادم مسحها فعلياً في نفس النداء
      updateUser({ mustChangePassword: false, defaultPasswordExpiresAt: null });
      clearPendingPassword();
      show(ar ? 'تم تغيير كلمة المرور بنجاح — أهلاً بك' : 'Password changed successfully — welcome', 'success');
    } catch (ex) {
      const m = ex?.response?.data?.error;
      setErr(ar ? (m || 'تعذر تغيير كلمة المرور — أعد المحاولة') : (m || 'Password change failed — try again'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-bg min-h-screen flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-16 left-16 w-40 h-40 rounded-full bg-white/8 anim-float1" />
      <div className="absolute bottom-16 right-16 w-56 h-56 rounded-full bg-white/5 anim-float2" />
      <div className="glass rounded-[32px] p-10 w-full max-w-[500px] relative z-10 anim-fade">
        <div className="text-center mb-7">
          <div className="w-20 h-20 mx-auto mb-4 rounded-3xl bg-white/15 flex items-center justify-center backdrop-blur-sm border border-white/20">
            <i className="fas fa-user-lock text-white text-3xl" />
          </div>
          <h1 className="text-2xl font-black text-white mb-2 leading-tight">
            {ar ? 'تغيير كلمة المرور إجباري' : 'Password change required'}
          </h1>
          <p className="text-white/60 text-sm leading-relaxed">
            {ar
              ? 'حسابك يعمل الآن بكلمة مرور افتراضية مؤقتة (من ملف الاستيراد أو الرست المرسل من إدارة المنصة) — يجب أن تُغيّرها بكلمة خاصة بك قبل المتابعة'
              : 'Your account is using a temporary default password (from the import file or an admin-issued reset) — set your own password before continuing'}
          </p>
        </div>

        {expiryLabel && (
          <div className="bg-white/8 border border-white/15 rounded-2xl p-3 mb-5 text-center">
            <p className="text-white/70 text-xs font-bold">
              <i className="fas fa-hourglass-half me-1.5" />
              {ar ? `تنتهي صلاحية الكلمة الافتراضية: ${expiryLabel} — بعدها يُمنع الدخول بها` : `Default password expires: ${expiryLabel} — sign-in with it is blocked after that`}
            </p>
          </div>
        )}

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="text-white/70 text-xs font-bold mb-1.5 block">
              {ar ? 'كلمة المرور الافتراضية الحالية' : 'Current default password'}
            </label>
            <input
              type="text"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              className="w-full px-4 py-3.5 rounded-2xl bg-white/8 border border-white/20 text-white placeholder-white/30 font-mono focus:outline-none focus:border-white/50"
              dir="ltr"
              placeholder="••••••"
              autoComplete="off"
            />
          </div>
          <div>
            <label className="text-white/70 text-xs font-bold mb-1.5 block">
              {ar ? 'كلمة المرور الجديدة (خاصة بك)' : 'New password (your own)'}
            </label>
            <input
              type="password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              className="w-full px-4 py-3.5 rounded-2xl bg-white/8 border border-white/20 text-white placeholder-white/30 focus:outline-none focus:border-white/50"
              dir="ltr"
              placeholder="••••••"
              autoComplete="new-password"
            />
          </div>
          <div>
            <label className="text-white/70 text-xs font-bold mb-1.5 block">
              {ar ? 'تأكيد كلمة المرور الجديدة' : 'Confirm new password'}
            </label>
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="w-full px-4 py-3.5 rounded-2xl bg-white/8 border border-white/20 text-white placeholder-white/30 focus:outline-none focus:border-white/50"
              dir="ltr"
              placeholder="••••••"
              autoComplete="new-password"
            />
          </div>

          {err && (
            <p className="bg-rose2/20 border border-rose2/40 text-white text-xs font-bold rounded-2xl p-3 leading-relaxed">
              <i className="fas fa-circle-exclamation me-1.5" />{err}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3.5 rounded-2xl bg-white text-dark font-black text-sm hover:bg-white/90 transition-all disabled:opacity-50"
          >
            {busy
              ? (ar ? 'جارٍ الحفظ…' : 'Saving…')
              : (ar ? 'حفظ كلمة المرور والمتابعة' : 'Save password and continue')}
          </button>
        </form>

        <button
          onClick={logout}
          className="w-full mt-4 py-2.5 rounded-2xl text-white/50 text-xs font-bold hover:text-white/80 transition-colors"
        >
          <i className="fas fa-right-from-bracket me-1.5" />
          {ar ? 'تسجيل الخروج' : 'Sign out'}
        </button>
      </div>
    </div>
  );
}
