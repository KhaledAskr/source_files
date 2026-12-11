import { useState } from 'react';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
import api from '../lib/api';

export default function SetupPage({ onSetupComplete }) {
  const { t, lang, setLang } = useLang();
  // ToastContext exposes `show` (NOT showToast) — using the wrong name threw
  // a TypeError right after the owner account was created, which cancelled the
  // scheduled reload and left the Setup Wizard stuck on screen forever.
  const { show: showToast } = useToast();

  const [form, setForm] = useState({
    username: '',
    email: '',
    password: '',
    confirmPassword: '',
    nameAr: '',
    nameEn: '',
  });
  const [loading, setLoading] = useState(false);
  const [showPass, setShowPass] = useState(false);

  const upd = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();

    // Validation
    if (!form.username || !form.email || !form.password || !form.nameAr) {
      showToast(t('fillAllRequired'), 'error');
      return;
    }
    if (form.password.length < 8) {
      showToast(lang === 'ar' ? 'كلمة مرور المالك يجب ألا تقل عن 8 أحرف' : 'Owner password must be at least 8 characters', 'error');
      return;
    }
    if (form.password !== form.confirmPassword) {
      showToast(t('passwordMismatch'), 'error');
      return;
    }
    // Simple email check
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) {
      showToast(t('emailInvalid'), 'error');
      return;
    }

    setLoading(true);
    try {
      const resp = await api.post('/setup', {
        username: form.username,
        email: form.email,
        password: form.password,
        nameAr: form.nameAr,
        nameEn: form.nameEn || undefined,
      });
      const { user, accessToken } = resp.data;
      localStorage.setItem('ka_access_token', accessToken);
      showToast(t('setupSuccess'), 'success');
      // Give the AuthContext a moment, then trigger reload so it picks up the new session
      setTimeout(() => {
        onSetupComplete?.(user);
        // Hard reload to let AuthProvider re-initialize with the new token
        window.location.reload();
      }, 500);
    } catch (err) {
      const msg = err.response?.data?.error || t('error');
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-bg min-h-screen flex items-center justify-center p-4" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <div className="w-full max-w-2xl bg-white/95 backdrop-blur-sm rounded-3xl shadow-2xl overflow-hidden anim-fade">
        {/* Header */}
        <div className="bg-gradient-to-r from-pri via-vio to-pink-700 p-8 text-center text-white">
          <div className="w-20 h-20 mx-auto mb-4 rounded-3xl bg-white/15 flex items-center justify-center border border-white/30">
            <i className="fas fa-crown text-white text-4xl" />
          </div>
          <h1 className="text-3xl font-bold mb-2">{t('setupTitle')}</h1>
          <p className="text-white/85 text-sm leading-relaxed">{t('setupSub')}</p>
          <div className="mt-4 inline-flex items-center gap-2 bg-acc-light/30 border border-acc-100/40 rounded-full px-4 py-1.5 text-xs">
            <i className="fas fa-shield-halved" />
            <span>{t('setupOwnerOnly')}</span>
          </div>
        </div>

        {/* Language toggle */}
        <div className="flex justify-end p-4 border-b border-gray-100">
          <button
            onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
            className="text-xs px-3 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 transition flex items-center gap-1.5"
          >
            <i className="fas fa-globe text-gray-500" />
            {lang === 'ar' ? 'English' : 'العربية'}
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 md:p-8 space-y-5">
          {/* Warning banner */}
          <div className="bg-acc-50 border border-acc-100 rounded-xl p-4 text-sm text-acc-dark flex gap-3">
            <i className="fas fa-triangle-exclamation mt-0.5" />
            <p className="leading-relaxed">{t('setupWarning')}</p>
          </div>

          {/* Username + Email */}
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t('username')} <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={form.username}
                onChange={upd('username')}
                className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:border-pri-light focus:ring-2 focus:ring-pri-100 outline-none transition"
                placeholder="owner"
                autoComplete="username"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t('email')} <span className="text-red-500">*</span>
              </label>
              <input
                type="email"
                value={form.email}
                onChange={upd('email')}
                className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:border-pri-light focus:ring-2 focus:ring-pri-100 outline-none transition"
                placeholder="owner@academy.com"
                autoComplete="email"
                required
              />
            </div>
          </div>

          {/* Names */}
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t('nameAr')} <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={form.nameAr}
                onChange={upd('nameAr')}
                className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:border-pri-light focus:ring-2 focus:ring-pri-100 outline-none transition"
                placeholder={lang === 'ar' ? 'الاسم بالعربية' : 'Name in Arabic'}
                required
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t('nameEn')}
              </label>
              <input
                type="text"
                value={form.nameEn}
                onChange={upd('nameEn')}
                className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:border-pri-light focus:ring-2 focus:ring-pri-100 outline-none transition"
                placeholder="Owner Name (English)"
              />
            </div>
          </div>

          {/* Password */}
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t('password')} <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  type={showPass ? 'text' : 'password'}
                  value={form.password}
                  onChange={upd('password')}
                  className="w-full px-4 py-2.5 pr-10 rounded-xl border border-gray-200 focus:border-pri-light focus:ring-2 focus:ring-pri-100 outline-none transition"
                  placeholder="••••••••"
                  autoComplete="new-password"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPass(!showPass)}
                  className="absolute top-1/2 -translate-y-1/2 end-3 text-gray-400 hover:text-gray-600"
                >
                  <i className={`fas ${showPass ? 'fa-eye-slash' : 'fa-eye'}`} />
                </button>
              </div>
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t('confirmPassword')} <span className="text-red-500">*</span>
              </label>
              <input
                type={showPass ? 'text' : 'password'}
                value={form.confirmPassword}
                onChange={upd('confirmPassword')}
                className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:border-pri-light focus:ring-2 focus:ring-pri-100 outline-none transition"
                placeholder="••••••••"
                autoComplete="new-password"
                required
              />
            </div>
          </div>

          <div className="text-xs text-gray-500 bg-gray-50 rounded-lg p-3 flex gap-2">
            <i className="fas fa-circle-info mt-0.5" />
            <span>{t('setupPassHint')}</span>
          </div>

          {/* Submit */}
          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-pri via-vio to-pink-700 text-white font-bold hover:opacity-95 transition shadow-lg hover:shadow-xl disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <i className="fas fa-spinner fa-spin" />
                {t('creating')}
              </>
            ) : (
              <>
                <i className="fas fa-crown" />
                {t('setupCreateBtn')}
              </>
            )}
          </button>

          <p className="text-center text-xs text-gray-500 pt-2">
            {t('setupFooterNote')}
          </p>
        </form>
      </div>
    </div>
  );
}
