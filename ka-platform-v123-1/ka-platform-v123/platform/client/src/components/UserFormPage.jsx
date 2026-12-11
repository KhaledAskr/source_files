import { useLang } from '../contexts/LangContext';
import InputField from './InputField';
import TextAreaField from './TextAreaField';

// v98 — مجموعة ألوان الرأس (نُقلت من AdminDashboard مع الصفحة الكاملة)
export const COLORS = ['#1B39C9', '#D9C108', '#E11D48', '#00A291', '#1B39C9', '#EC4899', '#00036B', '#DC2626'];

// ---------------------------------------------------------------------------
// v98 — صفحة كاملة (تملأ الشاشة) لإضافة/تعديل بيانات الأدمن أو المدرس أو
// الطالب — طلب المالك: استبدال مربع الحوار الضيق بشاشة مثل عرض المقررات.
// المكوّن عام: يعرض بيانات الحساب + بطاقة الصلاحيات إن قُدمت permsSection
// (شجرة الأدمن من المالك / شجرة المدرس من الأدمن — تُبنى في AdminDashboard
// وتُمرَّر هنا كما هي، بلا أي تغيير في منطق التفعيل أو حدود المنح).
// ---------------------------------------------------------------------------
export default function UserFormPage({ page, onBack, onSave, form, setForm, permsSection, permsTitle }) {
  const { t } = useLang();
  const type = page?.type || '';
  if (!type) return null;
  const isAdd = type.startsWith('add');
  const isStudent = type.includes('Student');
  const isTeacher = !isStudent && !type.includes('Admin');

  return (
    <div className="anim-fade">
      {/* العودة — نفس نمط عرض المقررات (contentCourse) */}
      <button onClick={onBack} className="btn btn-pri btn-sm mb-4">
        <i className="fas fa-arrow-right" />{t('backToDashboard')}
      </button>

      <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-dark">{t(type)}</h2>
          <p className="text-muted text-sm mt-1">
            {isAdd ? t('formPageAddHint') : t('formPageEditHint')}
          </p>
        </div>
        <div className="flex gap-3">
          <button onClick={onSave} className="btn btn-pri"><i className="fas fa-save" />{t('save')}</button>
          <button onClick={onBack} className="btn btn-ghost">{t('cancel')}</button>
        </div>
      </div>

      <div className={`grid grid-cols-1 ${!isStudent ? 'xl:grid-cols-2' : ''} gap-6 items-start`}>
        {/* بيانات الحساب */}
        <div className="card-flat p-8">
          <h3 className="text-lg font-extrabold text-dark mb-6 flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-pri-50 text-pri flex items-center justify-center">
              <i className="fas fa-id-card" />
            </span>
            {t('formSectionBasic')}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
            <InputField label={t('nameAr')} value={form.nameAr} onChange={v => setForm(p => ({ ...p, nameAr: v }))} required />
            {/* nameEn إلزامية للمدرس/الطالب (كما في التحقق السابق) وليست إلزامية للأدمن */}
            <InputField label={t('nameEn')} value={form.nameEn} onChange={v => setForm(p => ({ ...p, nameEn: v }))} required={!type.includes('Admin')} />
            <InputField label={t('username')} value={form.username} onChange={v => setForm(p => ({ ...p, username: v }))} required />
            <InputField
              label={isAdd ? t('password') : t('newPassword')}
              value={form.password}
              onChange={v => setForm(p => ({ ...p, password: v }))}
              type="password"
              required={isAdd}
              placeholder={!isAdd ? t('passwordResetHint') : ''}
            />
            <InputField label={t('email')} value={form.email} onChange={v => setForm(p => ({ ...p, email: v }))} type="email" />
            {/* v122.5 — رقم الهاتف والرقم القومي للطالب/المعلم */}
            {!type.includes('Admin') && (
              <>
                <InputField label={t('phone')} value={form.phone} onChange={v => setForm(p => ({ ...p, phone: v }))} />
                <InputField label={t('nationalId')} value={form.nationalId} onChange={v => setForm(p => ({ ...p, nationalId: v }))} />
              </>
            )}
            {isTeacher && (
              <>
                <InputField label={t('subjectAr')} value={form.subjectAr} onChange={v => setForm(p => ({ ...p, subjectAr: v }))} required />
                <InputField label={t('subjectEn')} value={form.subjectEn} onChange={v => setForm(p => ({ ...p, subjectEn: v }))} required />
              </>
            )}
          </div>
          {isTeacher && (
            <>
              <TextAreaField label={t('bioAr')} value={form.bioAr} onChange={v => setForm(p => ({ ...p, bioAr: v }))} />
              <TextAreaField label={t('bioEn')} value={form.bioEn} onChange={v => setForm(p => ({ ...p, bioEn: v }))} />
            </>
          )}
          <div className="field-group">
            <label className="field-label">{t('color')}</label>
            <div className="flex gap-3 flex-wrap">
              {COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setForm(p => ({ ...p, color: c }))}
                  className={`w-11 h-11 rounded-2xl transition-all duration-200 ${
                    form.color === c ? 'ring-[3px] ring-offset-3 ring-dark scale-110 shadow-lg' : ''
                  }`}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>
        </div>

        {/* الصلاحيات — للأدمن (شجرة المالك) وللمدرس (شجرة التدريس في حدود المنح) */}
        {permsSection && (
          <div className="card-flat p-8">
            <h3 className="text-lg font-extrabold text-dark mb-6 flex items-center gap-3">
              <span className="w-10 h-10 rounded-xl bg-vio-50 text-vio flex items-center justify-center">
                <i className="fas fa-user-shield" />
              </span>
              {permsTitle}
            </h3>
            {permsSection}
          </div>
        )}
      </div>

      {/* شريط الحفظ السفلي — بنفس ترتيب الأزرار السابق (حفظ ثم إلغاء) */}
      <div className="flex gap-4 mt-8">
        <button onClick={onSave} className="btn btn-pri flex-1"><i className="fas fa-save" />{t('save')}</button>
        <button onClick={onBack} className="btn btn-ghost flex-1">{t('cancel')}</button>
      </div>
    </div>
  );
}
