import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';

// v120 — رسالة خطأ نصية دائماً (بلا كائنات → بلا انهيار React #31)
import { apiErrorMessage } from '../../lib/api';
// v23 — تقرير الطالب الرسمي (طباعة / حفظ PDF من نافذة الطباعة)
import { printStudentGradeReport, gradeLabel } from '../../utils/printReport';

/**
 * v23 — «نتائجي» (طالب مسجل في مشغّل المقرر)
 *
 * تعرض درجات الطالب في أنشطة التقييم لهذا المقرر (أعمال السنة، الميد ترم،
 * العملي، الاختبارات الدورية، وأنشطة أخرى أعدها المعلم) مع المجموع والنسبة
 * والتقدير، وزر تقرير رسمي للطباعة أو الحفظ PDF.
 * البيانات من GET /courses/:id/grades/me — الطالب يرى درجاته هو فقط.
 */
const fmtNum = (n) => {
  if (n === null || n === undefined || n === '') return '—';
  return String(Math.round(Number(n) * 100) / 100);
};

export default function MyGrades({ course, open, onClose }) {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  const { getMyCourseGrades } = useData();

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [data, setData] = useState({ columns: [], entries: [], course: null });

  const load = useCallback(async () => {
    if (!course?.id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await getMyCourseGrades(course.id);
      setData(resp);
    } catch (err) {
      console.error('My grades load failed:', err);
      setLoadError(apiErrorMessage(err, 'error'));
    } finally {
      setLoading(false);
    }
  }, [course?.id, getMyCourseGrades]);

  useEffect(() => { if (open) load(); }, [open, load]);

  const scoreMap = {};
  for (const g of data.entries || []) scoreMap[g.columnId] = g.score;
  // v56 — درجات الأعمدة التلقائية (اختبارات الدروس) لهذا الطالب: أفضل محاولة بمقياس العمود
  const autoMap = {};
  for (const a of data.autoScores || []) autoMap[a.columnId] = a;
  // v59 — قيمة عمود المتوسط الافتراضي «ave Assignments» لهذا الطالب
  const aveMap = {};
  for (const a of data.aveScores || []) aveMap[a.columnId] = a;
  const rows = (data.columns || []).map((c) => ({
    ...c,
    auto: !!c.auto,
    virtualAve: !!c.virtualAve,
    includeInTotal: c.includeInTotal !== false,
    score: c.virtualAve ? (aveMap[c.id]?.score ?? null)
      : c.auto ? (autoMap[c.id]?.score ?? null) : (scoreMap[c.id] ?? null),
    autoPercentage: c.auto ? (autoMap[c.id]?.percentage ?? null) : null,
  }));
  // v56 — المجموع يحترم checkbox «يُحتسب في المجموع النهائي» لكل عمود
  const counted = rows.filter((r) => r.includeInTotal);
  const maxTotal = counted.reduce((s, r) => s + Number(r.maxScore || 0), 0);
  let total = 0; let hasAny = false;
  for (const r of counted) {
    if (r.score !== null && r.score !== undefined && r.score !== '') { total += Number(r.score); hasAny = true; }
  }
  const pct = maxTotal > 0 ? Math.round((total / maxTotal) * 1000) / 10 : 0;

  // v56 — اختبارات المستقلة فقط للقسم السفلي — اختبارات الدروس لها صفوف في الجدول أعلاه
  const standaloneTests = (data.tests || []).filter((ts) => !ts.isLessonQuiz);

  const courseTitle = data.course
    ? (lang === 'ar' ? data.course.titleAr : (data.course.titleEn || data.course.titleAr))
    : (lang === 'ar' ? course?.title?.ar : (course?.title?.en || course?.title?.ar));
  const teacherName = data.course
    ? (lang === 'ar' ? data.course.teacherNameAr : (data.course.teacherNameEn || data.course.teacherNameAr))
    : '';
  const myName = user ? (lang === 'ar' ? user.nameAr : (user.nameEn || user.nameAr)) : '';

  const handlePrint = () => {
    printStudentGradeReport({
      courseTitle,
      teacherName,
      studentName: myName,
      rows: rows.map((r) => ({
        name: r.name + (!r.includeInTotal ? (lang === 'ar' ? ' (خارج المجموع)' : ' (excluded)') : ''),
        maxScore: r.maxScore,
        score: r.score,
      })),
    });
  };

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={<span><i className="fas fa-chart-bar text-pri me-2" />{lang === 'ar' ? 'نتائجي في المقرر' : 'My grades'}</span>}
      size="2xl"
    >
      {loading ? (
        <div className="text-center py-12"><i className="fas fa-spinner fa-spin text-pri text-2xl" /></div>
      ) : loadError ? (
        <div className="text-center py-10">
          <i className="fas fa-triangle-exclamation text-3xl mb-3" style={{ color: '#F5EA0E' }} />
          <p className="text-muted font-bold text-sm">{lang === 'ar' ? `تعذر تحميل النتائج (${loadError})` : `Failed to load grades (${loadError})`}</p>
        </div>
      ) : rows.length === 0 && !(data.tests || []).length ? (
        <div className="text-center py-10">
          <i className="fas fa-clipboard-list text-4xl text-surface2 mb-3" />
          <p className="text-muted text-sm font-bold">
            {lang === 'ar' ? 'لا نتائج بعد — أنشطة التقييم تظهر هنا فور تسجيلها، ودرجات اختبارات الدروس تُضاف تلقائياً بعد أول تسليم.' : 'Nothing yet — evaluation activities appear once recorded, and lesson quiz grades are added automatically after your first submission.'}
          </p>
        </div>
      ) : (
        <>
          <div className="mb-4 flex items-center gap-2 flex-wrap">
            <span className="px-3 py-1.5 rounded-full text-xs font-extrabold" style={{ background: '#EEF0FD', color: '#1B39C9' }}>
              <i className="fas fa-book me-1" />{courseTitle}
            </span>
            {teacherName && (
              <span className="px-3 py-1.5 rounded-full text-xs font-extrabold" style={{ background: '#FCF9DE', color: '#6E5F04' }}>
                <i className="fas fa-chalkboard-user me-1" />{teacherName}
              </span>
            )}
          </div>

          <div className="overflow-x-auto rounded-2xl border border-surface2">
            <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: '#00036B' }}>
                  <th className="py-2.5 px-3 text-white text-xs font-black">{lang === 'ar' ? 'م' : '#'}</th>
                  <th className="py-2.5 px-3 text-white text-xs font-black text-start">{lang === 'ar' ? 'النشاط / التقييم' : 'Activity'}</th>
                  <th className="py-2.5 px-3 text-white text-xs font-black">{lang === 'ar' ? 'الدرجة النهائية' : 'Max'}</th>
                  <th className="py-2.5 px-3 text-white text-xs font-black">{lang === 'ar' ? 'درجتي' : 'My score'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id} className={i % 2 ? 'bg-slate-50' : 'bg-white'}>
                    <td className="py-2 px-3 text-center text-xs font-extrabold text-muted">{i + 1}</td>
                    <td className="py-2 px-3 font-extrabold text-dark">
                      {r.name}
                      {/* v56 — شارات العمود التلقائي/المستثنى من المجموع */}
                      {r.virtualAve && (
                        <span
                          className="ms-2 text-[9px] px-1.5 py-0.5 rounded-full bg-em2-50 text-em2 font-black align-middle"
                          title={lang === 'ar' ? 'متوسط التكليفات — محسوب تلقائياً' : 'Assignments average — computed automatically'}
                        >
                          {lang === 'ar' ? 'متوسط تلقائي' : 'auto avg'}
                        </span>
                      )}
                      {r.auto && (
                        <span
                          className="ms-2 text-[9px] px-1.5 py-0.5 rounded-full bg-vio-50 text-vio font-black align-middle"
                          title={lang === 'ar' ? 'درجة اختبار الدرس — تُحسب تلقائياً من أفضل محاولة' : 'Lesson quiz — computed from your best attempt'}
                        >
                          {lang === 'ar' ? 'تلقائي' : 'auto'}
                        </span>
                      )}
                      {!r.includeInTotal && (
                        <span className="ms-2 text-[9px] px-1.5 py-0.5 rounded-full bg-acc-50 font-black align-middle" style={{ color: '#A18E06' }}>
                          {lang === 'ar' ? 'خارج المجموع' : 'excluded'}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-center font-extrabold text-dark">{fmtNum(r.maxScore)}</td>
                    <td className="py-2 px-3 text-center font-black" style={{ color: '#00036B' }}>
                      {r.score === null || r.score === undefined || r.score === ''
                        ? <span className="text-muted font-bold">{lang === 'ar' ? 'لم تُسجل' : '—'}</span>
                        : (
                          <span>
                            {fmtNum(r.score)}
                            {r.auto && r.autoPercentage !== null && (
                              <span className="block text-[10px] text-muted font-bold">({r.autoPercentage}%)</span>
                            )}
                          </span>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ background: '#FCF9DE' }}>
                  <td colSpan={2} className="py-2.5 px-3 font-black text-dark text-xs">{lang === 'ar' ? 'المجموع الكلي' : 'Total'}</td>
                  <td className="py-2.5 px-3 text-center font-black text-dark">{fmtNum(maxTotal)}</td>
                  <td className="py-2.5 px-3 text-center font-black" style={{ color: '#00036B' }}>{hasAny ? fmtNum(total) : '—'}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {hasAny && (
            <div className="grid grid-cols-3 gap-3 mt-4">
              <div className="rounded-2xl border border-surface2 p-3 text-center">
                <p className="text-[10.5px] font-extrabold text-muted mb-1">{lang === 'ar' ? 'النسبة المئوية' : 'Percentage'}</p>
                <p className="text-lg font-black" style={{ color: '#00036B' }}>{pct}%</p>
              </div>
              <div className="rounded-2xl border border-surface2 p-3 text-center">
                <p className="text-[10.5px] font-extrabold text-muted mb-1">{lang === 'ar' ? 'التقدير' : 'Grade'}</p>
                <p className="text-lg font-black" style={{ color: pct >= 60 ? '#0E8273' : pct >= 50 ? '#A16207' : '#BE123C' }}>
                  {gradeLabel(pct)}
                </p>
              </div>
              <div className="rounded-2xl border border-surface2 p-3 text-center">
                <p className="text-[10.5px] font-extrabold text-muted mb-1">{lang === 'ar' ? 'الحالة' : 'Status'}</p>
                <p className="text-lg font-black" style={{ color: pct >= 50 ? '#0E8273' : '#BE123C' }}>
                  {pct >= 50 ? (lang === 'ar' ? 'ناجح' : 'Pass') : (lang === 'ar' ? 'راسب' : 'Fail')}
                </p>
              </div>
            </div>
          )}

          {/* v39 — درجات الاختبارات التلقائية — v56: اختبارات الدروس لها صفوف في الجدول أعلاه */}
          {standaloneTests.length > 0 && (
            <div className="mt-4">
              <p className="font-extrabold text-dark text-sm mb-2">
                <i className="fas fa-clipboard-question me-2" style={{ color: '#00A291' }} />
                {lang === 'ar' ? 'درجات الاختبارات المستقلة (تلقائية — أفضل محاولة)' : 'Standalone test grades (automatic — best attempt)'}
              </p>
              <div className="space-y-2">
                {standaloneTests.map((ts) => {
                  const s = (data.testScores || []).find((x) => x.testId === ts.id);
                  const tpct = s ? Math.round((Number(s.percentage) || 0) * 10) / 10 : null;
                  return (
                    <div key={ts.id} className="flex items-center justify-between gap-3 rounded-2xl border border-surface2 bg-white p-3">
                      <div className="min-w-0">
                        <p className="font-extrabold text-dark text-sm truncate">
                          {lang === 'ar' ? ts.title.ar : (ts.title.en || ts.title.ar)}
                          {ts.isLessonQuiz && (
                            <span className="ms-2 text-[9px] px-1.5 py-0.5 rounded-full bg-vio-50 text-vio font-black align-middle">
                              {lang === 'ar' ? 'اختبار درس' : 'lesson quiz'}
                            </span>
                          )}
                        </p>
                        {s && (
                          <p className="text-[10.5px] text-muted font-bold mt-0.5">
                            {fmtNum(s.score)} / {fmtNum(s.maxScore)}
                            {s.submittedAt ? ` · ${new Date(s.submittedAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB')}` : ''}
                          </p>
                        )}
                      </div>
                      {tpct !== null ? (
                        <span className="px-3 py-1 rounded-full text-xs font-black shrink-0" style={{ background: tpct >= 50 ? '#E6FAF6' : '#FFF1F2', color: tpct >= 50 ? '#0E8273' : '#BE123C' }}>
                          {tpct}%
                        </span>
                      ) : (
                        <span className="text-muted font-bold text-xs shrink-0">—</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 mt-6">
            <button onClick={onClose} className="btn btn-ghost btn-sm">{t('cancel')}</button>
            <button onClick={handlePrint} className="btn text-white px-5" style={{ background: '#00036B' }}>
              <i className="fas fa-print" />{lang === 'ar' ? 'تقرير PDF / طباعة' : 'PDF / Print report'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
