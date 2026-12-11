import { useState } from 'react';
import api from '../lib/api';

/**
 * b12 — بطاقة «التسليم محجوب»: تُعرض داخل مودال المعاينة عندما يعيد
 * الخادم { mode:'blocked' } من /file-url بدل iframe أبيض أو صفحة 401.
 *
 * الجذر: Cloudinary تمنع تسليم PDF/ZIP على الحسابات الجديدة غير الموثقة
 * (Untrusted File Access) — التوقيع لا يتجاوزها. البطاقة تشرح السبب
 * وخطوات رفع القيد من لوحة Cloudinary + زر فحص مباشر لحالة الحساب
 * (GET /api/uploads/delivery-check — للطاقم فقط).
 */
export default function CloudBlockedCard({ meta, lang, t, showCheckButton = false }) {
  const [checkState, setCheckState] = useState(null); // null|'checking'|'restricted'|'ok'|'fail'
  const [checkInfo, setCheckInfo] = useState(null);

  const restricted = meta?.reason === 'restricted-media';
  const message = lang === 'ar'
    ? (meta?.message || t('cloudDeliveryGeneric'))
    : (meta?.messageEn || meta?.message || t('cloudDeliveryGeneric'));

  const runCheck = async () => {
    try {
      setCheckState('checking');
      setCheckInfo(null);
      const r = await api.get('/uploads/delivery-check');
      const d = r.data || {};
      if (!d.configured) { setCheckInfo({ notConfigured: true }); setCheckState('notconfigured'); return; }
      setCheckInfo(d);
      setCheckState(d.restricted ? 'restricted' : 'ok');
    } catch {
      setCheckState('fail');
    }
  };

  return (
    <div className="rounded-2xl border p-5" style={{ borderColor: '#FECDD3', background: '#FFF1F2' }}>
      <div className="flex items-start gap-3">
        <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ background: '#FFE4E6', color: '#E11D48' }}>
          <i className="fas fa-file-circle-exclamation text-xl" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-bold text-dark text-sm">
            {restricted ? t('cloudRestrictedTitle') : t('cloudDeliveryGeneric')}
          </p>
          {restricted && (
            <p className="text-xs text-dark/80 mt-2 leading-relaxed">{t('cloudRestrictedBody')}</p>
          )}
          <p className="text-xs text-dark/80 mt-2 leading-relaxed">{message}</p>
          {restricted && (
            <div className="mt-3 rounded-xl bg-white border p-3" style={{ borderColor: '#FECDD3' }}>
              <p className="text-xs text-dark/90 leading-relaxed">
                <i className="fas fa-wrench me-1" style={{ color: '#E11D48' }} />
                {t('cloudRestrictedFix')}
              </p>
            </div>
          )}
          {showCheckButton && restricted && (
            <div className="mt-3">
              <button onClick={runCheck} disabled={checkState === 'checking'} className="btn btn-sm" style={{ background: '#E11D48', color: '#fff' }}>
                <i className="fas fa-stethoscope me-1" />
                {checkState === 'checking' ? t('cloudDeliveryChecking') : t('cloudDeliveryCheck')}
              </button>
              {checkState === 'restricted' && (
                <p className="text-xs font-bold mt-2" style={{ color: '#E11D48' }}>
                  <i className="fas fa-lock me-1" />{t('cloudDeliveryRestricted')}
                  {checkInfo?.xCldError ? ` (${checkInfo.xCldError})` : ''}
                </p>
              )}
              {checkState === 'ok' && (
                <p className="text-xs font-bold mt-2 text-em2">
                  <i className="fas fa-circle-check me-1" />{t('cloudDeliveryOk')}
                </p>
              )}
              {checkState === 'fail' && (
                <p className="text-xs mt-2 text-muted">{t('cloudDeliveryCheckFail')}</p>
              )}
              {checkState === 'notconfigured' && (
                <p className="text-xs mt-2 text-muted">{t('cloudDeliveryNotConfigured')}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
