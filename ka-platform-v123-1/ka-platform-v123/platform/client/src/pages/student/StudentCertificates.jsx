import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';

export default function StudentCertificates({ isGuest }) {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  const { getMyCertificates, downloadCertificate } = useData();

  const [certs, setCerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState(null);

  const load = useCallback(async () => {
    // وضع الضيف: لا نداءات محمية (كانت ترجع 401 وتعرض توستات متكررة)
    if (isGuest || !user) { setLoading(false); return; }
    setLoading(true);
    try {
      const data = await getMyCertificates();
      setCerts(data);
    } catch (err) {
      if (err?.response?.status !== 401) show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
    // show & t مستبعدتان عمداً لكسر حلقة إعادة التحميل اللانهائية
  }, [getMyCertificates, isGuest, user?.id]);

  useEffect(() => { load(); }, [load]);

  const handleDownload = async (id) => {
    setDownloadingId(id);
    try {
      await downloadCertificate(id, lang);
      show(t('success'));
    } catch (err) {
      if (err?.response?.status !== 401) show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  // ---------- Guest state: رسالة ودودة بدل صفحة فاضية + أخطاء ----------
  if (isGuest || !user) {
    return (
      <div className="anim-fade">
        <div className="card-flat text-center py-16 px-6">
          <div className="w-20 h-20 rounded-3xl bg-acc-50 flex items-center justify-center mx-auto mb-6">
            <i className="fas fa-award text-3xl text-acc" />
          </div>
          <h2 className="text-2xl font-black text-dark mb-3">
            {lang === 'ar' ? 'الشهادات تحتاج حساباً' : 'Certificates require an account'}
          </h2>
          <p className="text-muted mb-2 max-w-md mx-auto">
            {lang === 'ar'
              ? 'أنت تتصفح كضيف — أكمل اختباراتك بحساب مجاني واحصل على شهادات إتمام موثقة.'
              : 'You are browsing as a guest — complete tests with a free account and earn verified certificates.'}
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>;
  }

  return (
    <div className="anim-fade">
      <h2 className="text-xl font-extrabold text-dark mb-6">
        <i className="fas fa-award text-acc me-2" />
        {lang === 'ar' ? 'شهاداتي' : 'My Certificates'}
      </h2>

      {certs.length === 0 ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-award text-5xl mb-3 text-surface2" />
          <p className="text-lg">{lang === 'ar' ? 'لا توجد شهادات بعد' : 'No certificates yet'}</p>
          <p className="text-sm mt-2">
            {lang === 'ar'
              ? 'اجتز اختباراً مفعّل عليه إصدار الشهادات لإصدار شهادتك.'
              : 'Pass a test with certificate issuance enabled to earn your certificate.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {certs.map(c => (
            <div key={c.id} className="card p-5 relative overflow-hidden">
              {/* Decorative ribbon */}
              <div className="absolute top-0 left-0 w-2 h-full bg-gradient-to-b from-acc to-pri" />
              <div className="flex items-start gap-3 ms-3">
                <div className="w-14 h-14 rounded-2xl bg-em2-50 flex items-center justify-center flex-shrink-0">
                  <i className="fas fa-award text-em2 text-2xl" />
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="font-extrabold text-dark text-[16px] mb-1 truncate">
                    {c.test.certificateTitle[lang] || (lang === 'ar' ? 'شهادة إتمام' : 'Certificate of Completion')}
                  </h4>
                  <p className="text-muted text-sm mb-2">
                    <i className="fas fa-clipboard-question me-1 text-pri" />
                    {c.test.title[lang]}
                  </p>
                  {c.test.course && (
                    <p className="text-muted text-xs mb-2">
                      <i className="fas fa-book me-1 text-pri" />
                      {c.test.course.title[lang]}
                    </p>
                  )}
                  <div className="flex items-center gap-3 text-xs text-muted mb-3">
                    <span className="px-2 py-0.5 rounded-full bg-em2-50 text-em2 font-bold">
                      {c.percentage.toFixed(1)}%
                    </span>
                    <span>{c.score} / {c.maxScore}</span>
                    <span>•</span>
                    <span>{new Date(c.issuedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')}</span>
                  </div>
                  <p className="text-xs text-muted mb-3 font-mono">
                    {lang === 'ar' ? 'كود التحقق:' : 'Verify:'} {c.verifyCode}
                  </p>
                  <button
                    onClick={() => handleDownload(c.id)}
                    disabled={downloadingId === c.id}
                    className="btn btn-pri btn-sm w-full"
                  >
                    {downloadingId === c.id ? (
                      <><i className="fas fa-spinner fa-spin" />{lang === 'ar' ? 'جاري التحميل...' : 'Downloading...'}</>
                    ) : (
                      <><i className="fas fa-file-pdf" />{lang === 'ar' ? 'تحميل الشهادة PDF' : 'Download PDF'}</>
                    )}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
