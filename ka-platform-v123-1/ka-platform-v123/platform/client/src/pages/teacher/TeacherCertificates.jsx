import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';

export default function TeacherCertificates() {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { getTeacherCertificates, downloadCertificate } = useData();

  const [certs, setCerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getTeacherCertificates();
      setCerts(data);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [getTeacherCertificates, show, t]);

  useEffect(() => { load(); }, [load]);

  const handleDownload = async (id) => {
    setDownloadingId(id);
    try {
      await downloadCertificate(id, lang);
      show(t('success'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  if (loading) {
    return <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>;
  }

  return (
    <div className="anim-fade">
      <h2 className="text-xl font-extrabold text-dark mb-6">
        <i className="fas fa-award text-acc me-2" />
        {lang === 'ar' ? 'الشهادات المُصدرة' : 'Issued Certificates'}
      </h2>

      {certs.length === 0 ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-award text-5xl mb-3 text-surface2" />
          <p className="text-lg">{lang === 'ar' ? 'لا توجد شهادات مُصدرة بعد' : 'No certificates issued yet'}</p>
          <p className="text-sm mt-2">
            {lang === 'ar'
              ? 'فعّل "إصدار شهادة تلقائياً" في إعدادات الاختبار ليتم إصدار شهادات للناجحين.'
              : 'Enable "Auto-issue certificate" in test settings to issue certificates to passing students.'}
          </p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('studentName')}</th>
                  <th>{lang === 'ar' ? 'الاختبار' : 'Test'}</th>
                  <th>{lang === 'ar' ? 'الكورس' : 'Course'}</th>
                  <th>{lang === 'ar' ? 'الدرجة' : 'Score'}</th>
                  <th>{lang === 'ar' ? 'النسبة' : 'Percentage'}</th>
                  <th>{lang === 'ar' ? 'كود التحقق' : 'Verify Code'}</th>
                  <th>{lang === 'ar' ? 'تاريخ الإصدار' : 'Issued At'}</th>
                  <th>{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {certs.map(c => (
                  <tr key={c.id}>
                    <td>
                      <p className="font-bold text-dark">{c.student.name[lang]}</p>
                      <p className="text-xs text-muted">{c.student.email}</p>
                    </td>
                    <td className="text-sm">{c.test.title[lang]}</td>
                    <td className="text-sm text-muted">{c.test.course?.title[lang] || '—'}</td>
                    <td className="font-bold">{c.score} / {c.maxScore}</td>
                    <td className="font-extrabold text-em2">{c.percentage.toFixed(1)}%</td>
                    <td className="text-xs font-mono text-muted">{c.verifyCode}</td>
                    <td className="text-xs text-muted">{new Date(c.issuedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')}</td>
                    <td>
                      <button
                        onClick={() => handleDownload(c.id)}
                        disabled={downloadingId === c.id}
                        className="btn btn-acc btn-sm"
                      >
                        {downloadingId === c.id ? (
                          <><i className="fas fa-spinner fa-spin" /></>
                        ) : (
                          <><i className="fas fa-file-pdf" />PDF</>
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
                {certs.length === 0 && (
                  <tr><td colSpan={8} className="text-center text-muted py-8">{lang === 'ar' ? 'لا توجد شهادات' : 'No certificates'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
