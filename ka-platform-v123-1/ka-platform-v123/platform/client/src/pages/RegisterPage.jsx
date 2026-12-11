import { useState, useEffect } from 'react';
import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import api from '../lib/api.js';

export default function RegisterPage({ onBackToLogin }) {
  const { lang, t, toggleLang } = useLang();
  const { register } = useAuth();
  const { show } = useToast();
  const [role, setRole] = useState('student');
  const [form, setForm] = useState({
    nameAr: '', nameEn: '', username: '', email: '', phone: '', nationalId: '',
    password: '', confirmPassword: '',
    subjectAr: '', subjectEn: '', bioAr: '', bioEn: '',
    color: '#1B39C9',
  });
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const isRtl = lang === 'ar';
  // v122.5 — جلب الحقول الإجبارية من إعدادات المالك (ديناميكي)
  const [regFields, setRegFields] = useState({ phone: true, nationalId: true });
  useEffect(() => {
    api.get('/settings').then(r => setRegFields(r.data?.settings?.registrationFields || { phone: true, nationalId: true })).catch(() => {});
  }, []);

  const set = (k) => (v) => setForm((p) => ({ ...p, [k]: v }));

  const roles = [
    { id: 'student', icon: 'fa-graduation-cap', gradient: 'from-[#881337] to-[#E11D48]' },
    { id: 'teacher', icon: 'fa-chalkboard-teacher', gradient: 'from-[#6E5F04] to-[#D9C108]' },
  ];

  const validate = () => {
    if (!form.nameAr || !form.nameEn || !form.username || !form.email || !form.password) {
      return t('fillAllRequired');
    }
    // v70 — نفس قاعدة الخادم: مسافات ورموز مسموحة عدا @ و < و > ومحارف التحكم
    const u = (form.username || '').trim();
    if (u.length < 3 || u.length > 40 || /[\u0000-\u001f\u007f<>@]/.test(u)) {
      return isRtl
        ? 'اسم المستخدم: 3-40 محرفاً — مسموح بالمسافات والرموز عدا @ و < و >'
        : 'Username: 3-40 characters — spaces and symbols allowed except @, < and >';
    }
    if (form.password.length < 6) {
      return t('passwordTooShort');
    }
    if (form.password !== form.confirmPassword) {
      return t('passwordMismatch');
    }
    // Simple email validation
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) {
      return t('emailInvalid');
    }
    // Teachers must provide subject
    if (role === 'teacher' && (!form.subjectAr || !form.subjectEn)) {
      return t('fillAllRequired');
    }
    // v122.5 — الحقول الإجبارية للطلاب وفق إعدادات المالك (ديناميكي)
    if (role === 'student') {
      if (regFields.phone && !form.phone) return t('fillAllRequired');
      if (regFields.nationalId && !form.nationalId) return t('fillAllRequired');
    }
    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErr('');
    const validationError = validate();
    if (validationError) {
      setErr(validationError);
      return;
    }
    setLoading(true);
    try {
      await register({
        username: form.username,
        email: form.email,
        phone: form.phone,
        nationalId: form.nationalId,
        password: form.password,
        role: role.toUpperCase(),
        nameAr: form.nameAr,
        nameEn: form.nameEn,
        subjectAr: role === 'teacher' ? form.subjectAr : undefined,
        subjectEn: role === 'teacher' ? form.subjectEn : undefined,
        bioAr: form.bioAr || undefined,
        bioEn: form.bioEn || undefined,
        color: form.color,
      });
      show(t('registerSuccess'), 'success');
    } catch (err) {
      const msg = err.response?.data?.error || t('error');
      setErr(msg);
    } finally {
      setLoading(false);
    }
  };

  const inputClass = `w-full ${isRtl ? 'pr-14 pl-5' : 'pl-14 pr-5'} py-4 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[16px] font-medium focus:border-white/40 focus:bg-white/15 transition-all`;

  return (
    <div className="login-bg min-h-screen flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-16 left-16 w-40 h-40 rounded-full bg-white/8 anim-float1" />
      <div className="absolute bottom-16 right-16 w-56 h-56 rounded-full bg-white/5 anim-float2" />
      <div className="absolute top-1/4 right-1/4 w-24 h-24 rounded-2xl bg-white/8 rotate-12 anim-float2" style={{ animationDelay: '3s' }} />
      <div className="absolute bottom-1/4 left-1/3 w-32 h-32 rounded-full bg-white/5 anim-float1" style={{ animationDelay: '5s' }} />

      <button onClick={toggleLang} className="absolute top-6 right-6 w-14 h-14 rounded-2xl glass text-white font-black text-lg hover:bg-white/20 transition-all">{lang === 'ar' ? 'EN' : 'ع'}</button>
      <button
        onClick={() => { try { window.close(); } catch (e) {} setTimeout(() => { window.location.href = 'about:blank'; }, 200); }}
        title={lang === 'ar' ? 'خروج من المنصة' : 'Exit platform'}
        className="absolute top-6 left-6 flex items-center gap-2 h-14 px-5 rounded-2xl glass text-white font-bold text-sm hover:bg-rose2/30 transition-all"
      >
        <i className="fas fa-sign-out-alt text-lg" />
        <span className="hidden sm:inline">{lang === 'ar' ? 'خروج' : 'Exit'}</span>
      </button>

      <div className="glass rounded-[32px] p-10 w-full max-w-[560px] relative z-10 anim-fade max-h-[92vh] overflow-y-auto">
        <div className="text-center mb-8">
          <div className="w-20 h-20 mx-auto mb-4 rounded-3xl bg-white/15 flex items-center justify-center backdrop-blur-sm border border-white/20">
            <i className="fas fa-user-plus text-white text-3xl" />
          </div>
          <h1 className="text-2xl font-black text-white mb-2 leading-tight">{t('registerTitle')}</h1>
          <p className="text-white/50 text-[15px]">{t('registerSub')}</p>
        </div>

        <div className="flex gap-3 mb-6">
          {roles.map((r) => (
            <button key={r.id} type="button" onClick={() => setRole(r.id)} className={`flex-1 py-4 rounded-2xl text-sm font-bold transition-all duration-300 ${role === r.id ? `bg-gradient-to-br ${r.gradient} text-white shadow-xl shadow-black/20 scale-[1.03]` : 'bg-white/8 text-white/50 hover:bg-white/12'}`}>
              <i className={`fas ${r.icon} block text-2xl mb-2`} />{t(r.id + 'Account')}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('nameAr')} <span className="text-rose2">*</span></label>
              <div className="relative">
                <i className={`fas fa-user absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="text" value={form.nameAr} onChange={(e) => set('nameAr')(e.target.value)} className={inputClass} placeholder={t('nameAr')} />
              </div>
            </div>
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('nameEn')} <span className="text-rose2">*</span></label>
              <div className="relative">
                <i className={`fas fa-user absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="text" value={form.nameEn} onChange={(e) => set('nameEn')(e.target.value)} className={inputClass} placeholder={t('nameEn')} />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('username')} <span className="text-rose2">*</span></label>
              <div className="relative">
                <i className={`fas fa-at absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="text" value={form.username} onChange={(e) => set('username')(e.target.value)} className={inputClass} placeholder={t('username')} />
              </div>
              {/* v70 — أزِل عائق المسافات والرموز: نُعلم المسجل بالقاعدة الحقيقية */}
              <p className="text-white/40 text-[12px] mt-2 leading-relaxed">
                <i className="fas fa-circle-info me-1" />
                {isRtl
                  ? 'مسموح بالمسافات والرموز (مثال: أحمد محمد أو ali.hassan-1) — عدا @ و < و >'
                  : 'Spaces and symbols allowed (e.g. ali hassan-1) — except @, < and >'}
              </p>
            </div>
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('email')} <span className="text-rose2">*</span></label>
              <div className="relative">
                <i className={`fas fa-envelope absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="email" value={form.email} onChange={(e) => set('email')(e.target.value)} className={inputClass} placeholder={t('email')} />
              </div>
            </div>
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">
                {t('phone')} {role === 'student' && regFields.phone && <span className="text-rose2">*</span>}
              </label>
              <div className="relative">
                <i className={`fas fa-phone absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="tel" value={form.phone} onChange={(e) => set('phone')(e.target.value)} className={inputClass} placeholder={t('phone')} />
              </div>
            </div>
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">
                {t('nationalId')} {role === 'student' && regFields.nationalId && <span className="text-rose2">*</span>}
              </label>
              <div className="relative">
                <i className={`fas fa-id-card absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="text" value={form.nationalId} onChange={(e) => set('nationalId')(e.target.value)} className={inputClass} placeholder={t('nationalId')} />
              </div>
            </div>
          </div>

          {role === 'teacher' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="field-group">
                <label className="text-white/60 text-sm font-semibold mb-2 block">{t('subjectAr')} <span className="text-rose2">*</span></label>
                <div className="relative">
                  <i className={`fas fa-book absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                  <input type="text" value={form.subjectAr} onChange={(e) => set('subjectAr')(e.target.value)} className={inputClass} placeholder={t('subjectAr')} />
                </div>
              </div>
              <div className="field-group">
                <label className="text-white/60 text-sm font-semibold mb-2 block">{t('subjectEn')} <span className="text-rose2">*</span></label>
                <div className="relative">
                  <i className={`fas fa-book absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                  <input type="text" value={form.subjectEn} onChange={(e) => set('subjectEn')(e.target.value)} className={inputClass} placeholder={t('subjectEn')} />
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('password')} <span className="text-rose2">*</span></label>
              <div className="relative">
                <i className={`fas fa-lock absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="password" value={form.password} onChange={(e) => set('password')(e.target.value)} className={inputClass} placeholder={t('password')} />
              </div>
            </div>
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('confirmPassword')} <span className="text-rose2">*</span></label>
              <div className="relative">
                <i className={`fas fa-lock absolute top-1/2 -translate-y-1/2 ${isRtl ? 'right-5' : 'left-5'} text-white/25 text-lg`} />
                <input type="password" value={form.confirmPassword} onChange={(e) => set('confirmPassword')(e.target.value)} className={inputClass} placeholder={t('confirmPassword')} />
              </div>
            </div>
          </div>

          {role === 'teacher' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="field-group">
                <label className="text-white/60 text-sm font-semibold mb-2 block">{t('bioAr')}</label>
                <textarea value={form.bioAr} onChange={(e) => set('bioAr')(e.target.value)} rows={2} className={`w-full ${isRtl ? 'pr-5 pl-5' : 'pl-5 pr-5'} py-3 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[14px] font-medium focus:border-white/40 focus:bg-white/15 transition-all resize-none`} placeholder={t('bioAr')} />
              </div>
              <div className="field-group">
                <label className="text-white/60 text-sm font-semibold mb-2 block">{t('bioEn')}</label>
                <textarea value={form.bioEn} onChange={(e) => set('bioEn')(e.target.value)} rows={2} className={`w-full ${isRtl ? 'pr-5 pl-5' : 'pl-5 pr-5'} py-3 rounded-2xl bg-white/10 border-2 border-white/15 text-white placeholder-white/25 text-[14px] font-medium focus:border-white/40 focus:bg-white/15 transition-all resize-none`} placeholder={t('bioEn')} />
              </div>
            </div>
          )}

          {role === 'teacher' && (
            <div className="field-group">
              <label className="text-white/60 text-sm font-semibold mb-2 block">{t('color')}</label>
              <div className="flex gap-3 flex-wrap">
                {['#1B39C9', '#D9C108', '#E11D48', '#00A291', '#1B39C9', '#EC4899', '#00036B', '#DC2626'].map((c) => (
                  <button key={c} type="button" onClick={() => set('color')(c)} className={`w-10 h-10 rounded-2xl transition-all duration-200 ${form.color === c ? 'ring-[3px] ring-offset-2 ring-white scale-110' : ''}`} style={{ background: c }} />
                ))}
              </div>
            </div>
          )}

          {err && (
            <div className="bg-rose2/20 border border-rose2/30 rounded-2xl px-5 py-3 text-center">
              <p className="text-rose2-light text-[15px] font-bold">
                <i className="fas fa-exclamation-triangle me-2" />{err}
              </p>
            </div>
          )}

          <button type="submit" disabled={loading} className="w-full py-4 rounded-2xl bg-white text-[#00034E] font-black text-[17px] hover:bg-gray-50 transition-all hover:shadow-xl hover:shadow-black/10 hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed">
            {loading ? <i className="fas fa-spinner fa-spin" /> : t('registerBtn')}
          </button>
        </form>

        <div className="mt-6 text-center">
          <p className="text-white/50 text-sm">{t('haveAccount')} </p>
          <button onClick={onBackToLogin} className="text-white font-bold text-sm hover:text-white/80 transition-colors mt-1">
            <i className={`fas fa-arrow-${isRtl ? 'left' : 'right'} me-2`} />{t('signInHere')}
          </button>
        </div>
      </div>
    </div>
  );
}
