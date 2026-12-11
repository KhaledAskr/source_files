import { useState } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import Modal from './Modal';
// v120 — رسالة خطأ نصية دائماً: جسم منصة الاستضافة (Vercel 502/504) قد يعيد
// «error» ككائن {code,message} فكان يُعرض كطفل React فينهار التطبيق كله
// (Minified React error #31 — لقطة المالك من شاشة استكمال الدفع).
import { apiErrorMessage } from '../lib/api';

/**
 * v61 — AccessCodeModal: نافذة تفعيل كود الوصول الفردي للمقررات المدفوعة
 * ============================================================
 * يفتحها الطالب من صفحة الشراء (بديل الدفع الإلكتروني) أو من شريط انتهاء
 * الصلاحية داخل مشغّل المقرر (تمديد). يستبدل الكود الفردي الذي ولّده
 * الأدمن له — فيُفعَّل الكود ويُسجَّل في المقرر تلقائياً حتى تاريخ الانتهاء.
 *
 * الخادم يعيد رمز خطأ واضحاً (code) فنعرض رسالة عربية دقيقة لكل حالة:
 *   CODE_NOT_FOUND / CODE_OTHER_STUDENT / CODE_REVOKED /
 *   CODE_ALREADY_USED / COURSE_FREE
 */
export default function AccessCodeModal({ course, onSuccess, onCancel }) {
  const { lang, t } = useLang();
  const { redeemAccessCode } = useData();
  const { show } = useToast();
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  const localizeError = (e) => {
    const c = e?.response?.data?.code;
    if (c === 'CODE_NOT_FOUND') return t('accessCodeInvalid');
    if (c === 'CODE_OTHER_STUDENT') return t('accessCodeOtherStudent');
    if (c === 'CODE_REVOKED') return t('accessCodeRevoked');
    if (c === 'CODE_ALREADY_USED') return t('accessCodeUsed');
    if (c === 'COURSE_FREE') return t('accessCodeFreeCourse');
    if (e?.response?.status === 503) return t('serverBusy');
    // v120 — نص دائماً (كان يعيد كائن الخطأ كما هو فينهار العرض)
    return apiErrorMessage(e, t('error'));
  };

  const handleActivate = async (e) => {
    e.preventDefault();
    setErr('');
    if (!code.trim()) { setErr(t('accessCodeInvalid')); return; }
    setLoading(true);
    try {
      const result = await redeemAccessCode(code.trim(), course?.id);
      const until = result?.expiresAt
        ? new Date(result.expiresAt).toLocaleDateString('ar-EG')
        : '';
      // v65 — كود «لجميع المقررات» رسالته تُبيّن النطاق
      show(
        result?.allCourses
          ? (lang === 'ar'
              ? `فُعّل الكود لجميع المقررات المدفوعة حتى ${until}`
              : `Code activated for ALL paid courses until ${until}`)
          : `${t('accessCodeActivated')} ${until}`,
        'success',
      );
      onSuccess?.(result);
    } catch (e2) {
      setErr(localizeError(e2));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal isOpen onClose={onCancel || (() => {})} title={t('accessCodeTitle')} size="lg">
      <form onSubmit={handleActivate}>
        <div className="mb-5">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-pri to-acc text-white flex items-center justify-center text-2xl mb-4">
            <i className="fas fa-key" />
          </div>
          {course && (
            <p className="text-dark font-bold mb-1">{course.title?.[localStorage.getItem('ka_lang') === 'en' ? 'en' : 'ar'] || course.titleAr || ''}</p>
          )}
          <p className="text-muted text-sm">{t('accessCodeHint')}</p>
        </div>
        <label className="text-sm font-bold text-dark block mb-2">{t('accessCode')}</label>
        <input
          type="text"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          dir="ltr"
          autoFocus
          className="w-full py-4 px-5 rounded-2xl bg-surface border-2 border-gray-200 text-dark text-lg font-bold tracking-wider focus:border-pri focus:bg-white transition-all text-center"
          placeholder={t('accessCodePlaceholder')}
        />
        {err && (
          <div className="mt-4 bg-rose2-50 border border-rose2/20 rounded-2xl px-5 py-3">
            <p className="text-rose2-dark text-sm font-bold text-center">
              <i className="fas fa-exclamation-triangle me-2" />{err}
            </p>
          </div>
        )}
        <div className="flex gap-3 mt-6">
          <button
            type="submit"
            disabled={loading}
            className="btn btn-pri flex-1"
          >
            {loading ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-unlock-keyhole me-2" />{t('activateCode')}</>}
          </button>
          <button type="button" onClick={onCancel} className="btn btn-ghost flex-1">
            {t('cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
