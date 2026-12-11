import { useState } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';
import InputField from '../../components/InputField';
import TextAreaField from '../../components/TextAreaField';
// v30 — فئة الرابط من شكله (يوتيوب/درايف/…) + التضمين المتوقع
import { linkCategoryOf, embedOf } from '../../utils/embed';

/**
 * v30 — نافذة إضافة مادة رابطية خارجية:
 * المعلم يلصق رابط المحتوى (Google Drive / YouTube / أي استضافة مجانية)
 * بلا رفع أي ملف إلى الخادم — الرابط نفسه هو مكان التخزين، والطلاب
 * يفتحون/يعاينون المحتوى من مصدره مباشرة داخل مشغّل المقرر.
 */
export default function LinkMaterialModal({ open, onClose, course, lessons = [], fixedLessonId = null, onSaved }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { addLinkMaterial } = useData();

  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ url: '', titleAr: '', titleEn: '', descAr: '', descEn: '', lessonIds: fixedLessonId ? [fixedLessonId] : [] });

  const set = (k, v) => setForm(p => ({ ...p, [k]: v }));

  const toggleLesson = (id) => {
    setForm(p => ({
      ...p,
      lessonIds: p.lessonIds.includes(id) ? p.lessonIds.filter(x => x !== id) : [...p.lessonIds, id],
    }));
  };

  const reset = () => setForm({ url: '', titleAr: '', titleEn: '', descAr: '', descEn: '', lessonIds: fixedLessonId ? [fixedLessonId] : [] });

  const urlOk = /^https?:\/\/\S+$/i.test(form.url.trim());
  const preview = urlOk ? embedOf(form.url.trim()) : null;

  const handleSave = async () => {
    if (!urlOk) { show(t('fieldRequired'), 'error'); return; }
    if (form.lessonIds.length === 0) { show(t('linkNeedsLesson'), 'error'); return; }
    setSaving(true);
    try {
      const mat = await addLinkMaterial(course.id, {
        url: form.url.trim(),
        titleAr: form.titleAr.trim(),
        titleEn: form.titleEn.trim(),
        descAr: form.descAr.trim(),
        descEn: form.descEn.trim(),
        lessonIds: form.lessonIds,
      });
      show(t('linkMaterialSaved'), 'success');
      reset();
      onClose();
      onSaved?.(mat);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={() => { if (!saving) { reset(); onClose(); } }}
      title={t('addLinkMaterial')}
    >
      <div className="space-y-4">
        <InputField
          label={t('linkMaterialUrl')}
          value={form.url}
          onChange={v => set('url', v)}
          placeholder="https://drive.google.com/... أو https://youtube.com/..."
          required
        />
        <p className="text-xs text-muted -mt-2 flex items-start gap-2">
          <i className="fas fa-circle-info text-pri mt-0.5" />
          <span>{t('linkMaterialHint')}</span>
        </p>

        {/* معاينة فورية لنوع الرابط المُلصق */}
        {urlOk && preview && (
          <div className="rounded-xl border border-surface2 bg-surface/60 p-3 flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg bg-pri-50 text-pri flex items-center justify-center shrink-0">
              <i className={`fas ${preview.kind === 'youtube' || preview.kind === 'drive' || preview.kind === 'video' ? 'fa-play' : 'fa-up-right-from-square'}`} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold text-dark truncate">{t('linkPreviewOk')}</p>
              <p className="text-xs text-muted truncate">
                {preview.kind === 'youtube' ? t('linkKindYoutube')
                  : preview.kind === 'drive' ? t('linkKindDrive')
                  : preview.kind === 'video' ? t('linkKindVideo')
                  : t('linkKindLink')}
              </p>
            </div>
          </div>
        )}
        {form.url.trim() !== '' && !urlOk && (
          <p className="text-xs text-rose2 flex items-center gap-2 -mt-1">
            <i className="fas fa-triangle-exclamation" />{t('linkMaterialInvalid')}
          </p>
        )}

        <div className="grid grid-cols-2 gap-4">
          <InputField label={t('titleAr')} value={form.titleAr} onChange={v => set('titleAr', v)} placeholder={lang === 'ar' ? 'اختياري' : ''} />
          <InputField label={t('titleEn')} value={form.titleEn} onChange={v => set('titleEn', v)} placeholder="Optional" />
        </div>
        <TextAreaField label={t('descAr')} value={form.descAr} onChange={v => set('descAr', v)} />
        <TextAreaField label={t('descEn')} value={form.descEn} onChange={v => set('descEn', v)} />

        {/* الدروس التي تغطيها المادة — إلزامي كأي مادة مرفوعة */}
        <div className="field-group">
          <label className="field-label">
            {t('linkCoversLessons')} <span className="text-rose2">*</span>
          </label>
          {lessons.length === 0 ? (
            <p className="text-xs text-muted">{t('noLessons')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {lessons.map(l => {
                const on = form.lessonIds.includes(l.id);
                return (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => toggleLesson(l.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${on ? 'bg-pri text-white border-pri' : 'bg-white text-dark border-surface2 hover:border-pri'}`}
                  >
                    <i className={`fas ${on ? 'fa-check' : 'fa-plus'} me-1`} />
                    {l.title?.ar || l.title?.en || l.titleAr}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex gap-3 pt-2">
          <button onClick={() => { reset(); onClose(); }} disabled={saving} className="btn btn-ghost flex-1">{t('cancel')}</button>
          <button onClick={handleSave} disabled={saving || !urlOk || form.lessonIds.length === 0} className="btn btn-pri flex-1 disabled:opacity-60">
            {saving ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-link" />{t('save')}</>}
          </button>
        </div>
      </div>
    </Modal>
  );
}
