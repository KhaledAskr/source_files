import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
// v29 — أيقونة ملف إجابة الطالب المرفوع (مقالي)
import { fileIconFor } from '../../components/EssayAnswerBox';
// v66 — علاج انهيار الشاشة «Cannot read properties of undefined (reading 'en')»:
// /api/users يرجع صفوفاً خامدة (nameAr/nameEn) بلا كائن name — كل عرض ثنائي
// اللغة في هذه الشاشة يمرّ الآن عبر مساعدين آمنين لا ينهارون بأي شكل بيانات
import { userName, biText } from '../../utils/bilingual';
// v53 — شاشة إدارة محاولات اختبار محدد (منح/حذف/إعادة فتح) — نفس شاشة المعلم
import TestResults from '../teacher/TestResults';

export default function AllResults() {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  const {
    getAllTestResults, getTest, getTestAttempts, getAttempt,
    gradeAttempt, exportTestResults, exportAllTestResults,
    getTeachers, getAllCourses,
  } = useData();

  const isOwner = user?.role?.toLowerCase() === 'owner';

  // v53 — فتح شاشة إدارة محاولات اختبار محدد داخل هذه الصفحة (الأدمن/المالك)
  const [managingTestId, setManagingTestId] = useState(null);

  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [teachers, setTeachers] = useState([]);
  const [courses, setCourses] = useState([]);
  const [filters, setFilters] = useState({ teacherId: '', courseId: '', status: '' });
  const [viewingAttempt, setViewingAttempt] = useState(null);
  const [attemptDetail, setAttemptDetail] = useState(null);
  const [gradingMode, setGradingMode] = useState(false);
  const [gradeForm, setGradeForm] = useState({ grades: {}, feedbackAr: '', feedbackEn: '' });
  const [saving, setSaving] = useState(false);
  // v67 — حالة زر تصدير جميع النتائج
  const [exportingAll, setExportingAll] = useState(false);

  const loadFilters = useCallback(async () => {
    try {
      const [tch, crs] = await Promise.all([getTeachers(), getAllCourses()]);
      setTeachers(tch);
      setCourses(crs);
    } catch (err) {
      console.error('Failed to load filters:', err);
    }
  }, [getTeachers, getAllCourses]);

  const loadResults = useCallback(async () => {
    setLoading(true);
    try {
      const params = {};
      if (filters.teacherId) params.teacherId = filters.teacherId;
      if (filters.courseId) params.courseId = filters.courseId;
      if (filters.status) params.status = filters.status;
      const data = await getAllTestResults(params);
      setAttempts(data);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [filters, getAllTestResults, show, t]);

  useEffect(() => { loadFilters(); }, [loadFilters]);
  useEffect(() => { loadResults(); }, [loadResults]);

  const openAttempt = async (attempt) => {
    try {
      const detail = await getAttempt(attempt.id);
      setViewingAttempt(attempt);
      setAttemptDetail(detail);
      setGradingMode(attempt.status === 'submitted');
      const grades = {};
      for (const ans of detail.answers) {
        if (ans.question && (ans.question.type === 'essay' || ans.question.type === 'short_answer')) {
          grades[ans.questionId] = {
            pointsAwarded: ans.pointsAwarded,
            teacherComment: ans.teacherComment || '',
          };
        }
      }
      setGradeForm({ grades, feedbackAr: detail.feedback?.ar || '', feedbackEn: detail.feedback?.en || '' });
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const closeAttempt = () => {
    setViewingAttempt(null);
    setAttemptDetail(null);
    setGradingMode(false);
  };

  const handleSaveGrade = async () => {
    setSaving(true);
    try {
      const gradesArr = Object.entries(gradeForm.grades).map(([qId, g]) => ({
        questionId: qId,
        pointsAwarded: Number(g.pointsAwarded) || 0,
        teacherComment: g.teacherComment || '',
      }));
      await gradeAttempt(viewingAttempt.test.id, viewingAttempt.id, {
        grades: gradesArr,
        feedbackAr: gradeForm.feedbackAr,
        feedbackEn: gradeForm.feedbackEn,
      });
      show(t('gradesSaved'));
      closeAttempt();
      loadResults();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExportOne = async (testId) => {
    try {
      await exportTestResults(testId, lang);
      show(t('resultsExported'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v67 — تصدير نتائج جميع الاختبارات (ملف واحد مرتب حسب الاختبار وتاريخه)
  // مع فلاتر الشاشة الحالية — فلتر مفعل = تصدير النطاق المفلتر فقط
  const handleExportAll = async () => {
    setExportingAll(true);
    try {
      await exportAllTestResults(filters);
      show(lang === 'ar' ? 'تم تنزيل ملف نتائج جميع الاختبارات' : 'All test results file downloaded');
    } catch (err) {
      show(t('error'), 'error');
    } finally {
      setExportingAll(false);
    }
  };

  const statusBadge = (status) => {
    const map = {
      in_progress: 'bg-gray-100 text-gray-700',
      submitted: 'bg-acc-50 text-acc-dark',
      graded: 'bg-em2-50 text-em2',
    };
    const label = {
      in_progress: t('attemptStatusInProgress'),
      submitted: t('attemptStatusSubmitted'),
      graded: t('attemptStatusGraded'),
    }[status] || status;
    return <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${map[status] || 'bg-gray-100'}`}>{label}</span>;
  };

  // v53 — شاشة إدارة محاولات اختبار محدد (زيادة/حذف/إعادة فتح) بدل القائمة العامة
  if (managingTestId) {
    return (
      <div className="anim-fade">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-xl font-extrabold text-dark">
            <i className="fas fa-user-gear text-pri me-2" />
            {lang === 'ar' ? 'إدارة محاولات اختبار' : 'Manage Test Attempts'}
          </h2>
          <button onClick={() => { setManagingTestId(null); loadResults(); }} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>
        <TestResults testId={managingTestId} onDone={() => { setManagingTestId(null); loadResults(); }} />
      </div>
    );
  }

  // ---------- Attempt detail / grading view ----------
  if (viewingAttempt && attemptDetail) {
    return (
      <div className="anim-fade max-w-5xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-extrabold text-dark">
            <i className="fas fa-file-pen text-pri me-2" />
            {t('gradeAttempt')} — {userName(viewingAttempt.student, lang)}
          </h2>
          <button onClick={closeAttempt} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>

        <div className="card p-5 mb-5">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-center">
            <div>
              <p className="text-xs text-muted mb-1">{t('studentName')}</p>
              <p className="text-sm font-bold text-dark">{userName(viewingAttempt.student, lang)}</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('testScore')}</p>
              <p className="text-xl font-extrabold text-pri">{viewingAttempt.score} / {viewingAttempt.maxScore}</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('testPercentage')}</p>
              {/* v66 — المحاولة الجارية قد تأتي بنسبة null */}
              <p className="text-xl font-extrabold text-acc">{(viewingAttempt.percentage ?? 0).toFixed(1)}%</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('attemptStatus')}</p>
              <div className="flex justify-center">{statusBadge(viewingAttempt.status)}</div>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('submissionDate')}</p>
              <p className="text-xs font-bold text-dark">
                {viewingAttempt.submittedAt ? new Date(viewingAttempt.submittedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US') : '—'}
              </p>
            </div>
          </div>
        </div>

        <div className="card p-5 mb-5">
          <h3 className="font-extrabold text-dark mb-4 pb-2 border-b border-surface2">
            <i className="fas fa-list-ol text-pri me-2" />{t('testQuestions')}
          </h3>
          <div className="space-y-4">
            {attemptDetail.answers.map((ans, idx) => {
              const q = ans.question;
              if (!q) return null;
              return (
                <div key={ans.id} className="border-2 border-surface2 rounded-2xl p-4 bg-surface">
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex-1">
                      <p className="font-extrabold text-dark mb-1">
                        {t('questionNumber')} {idx + 1}
                        <span className="text-xs text-muted ms-2">({q.points} {t('questionPoints')})</span>
                      </p>
                      <p className="text-dark mb-1">{biText(q.text, lang)}</p>
                    </div>
                    {ans.isCorrect === true && <span className="px-2 py-0.5 rounded-full text-xs bg-em2-50 text-em2 font-bold">{t('correctAnswerMark')}</span>}
                    {ans.isCorrect === false && <span className="px-2 py-0.5 rounded-full text-xs bg-rose2-50 text-rose2 font-bold">{t('wrongAnswerMark')}</span>}
                    {ans.isCorrect === null && <span className="px-2 py-0.5 rounded-full text-xs bg-acc-50 text-acc-dark font-bold">{t('notGradedMark')}</span>}
                  </div>
                  <div className="bg-white rounded-xl p-3 mb-2 border border-surface2">
                    <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'إجابة الطالب:' : 'Student answer:'}</p>
                    {q.type === 'single_choice' || q.type === 'true_false' ? (
                      <p className="text-dark">{ans.response !== null && q.options ? (q.options[ans.response]?.[lang] || q.options[ans.response]?.ar || '—') : '—'}</p>
                    ) : q.type === 'multiple_choice' ? (
                      <p className="text-dark">{Array.isArray(ans.response) && ans.response.length ? ans.response.map(i => q.options?.[i]?.[lang]).filter(Boolean).join(' | ') : '—'}</p>
                    ) : (
                      <p className="text-dark whitespace-pre-wrap">{ans.response || '—'}</p>
                    )}
                    {/* v29 — ملف الإجابة المرفوع (مقالي): تنزيل/عرض للمراجع قبل التصحيح */}
                    {ans.fileUrl && (
                      <a
                        href={ans.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 mt-2 rounded-xl border border-pri/30 bg-pri-50 px-3 py-1.5 text-xs font-bold text-pri hover:bg-pri hover:text-white transition-colors"
                      >
                        <i className={`fas ${fileIconFor(ans.fileName)}`} />
                        <span className="truncate max-w-[260px]">{ans.fileName || (lang === 'ar' ? 'ملف الإجابة' : 'Answer file')}</span>
                        <i className="fas fa-download" />
                      </a>
                    )}
                  </div>
                  {gradingMode && (q.type === 'essay' || q.type === 'short_answer') && (
                    <div className="bg-acc-50 rounded-xl p-3 mt-3 border border-acc-100">
                      <p className="text-xs text-acc-dark font-bold mb-2"><i className="fas fa-pen me-1" />{t('gradeAttempt')}</p>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div>
                          <label className="text-xs text-muted">{t('pointsAwarded')} (max: {q.points})</label>
                          <input type="number" min={0} max={q.points} step={0.25} className="field-input !py-2"
                            value={gradeForm.grades[q.id]?.pointsAwarded || 0}
                            onChange={e => setGradeForm(prev => ({ ...prev, grades: { ...prev.grades, [q.id]: { ...prev.grades[q.id], pointsAwarded: e.target.value } } }))}
                          />
                        </div>
                        <div className="md:col-span-2">
                          <label className="text-xs text-muted">{t('teacherComment')}</label>
                          <input className="field-input !py-2"
                            value={gradeForm.grades[q.id]?.teacherComment || ''}
                            onChange={e => setGradeForm(prev => ({ ...prev, grades: { ...prev.grades, [q.id]: { ...prev.grades[q.id], teacherComment: e.target.value } } }))}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                  {!gradingMode && ans.teacherComment && (
                    <p className="text-xs text-muted mt-2 bg-surface2 rounded p-2">
                      <i className="fas fa-comment-dots me-1" />{ans.teacherComment}
                    </p>
                  )}
                </div>
              );
            })}
            {attemptDetail.answers.length === 0 && <p className="text-muted text-center py-6">{t('noAnswersRecorded')}</p>}
          </div>
        </div>

        {gradingMode && (
          <div className="card p-5 sticky bottom-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
              <div>
                <label className="field-label">{t('feedbackAr')}</label>
                <textarea className="field-input" rows={2} value={gradeForm.feedbackAr}
                  onChange={e => setGradeForm(prev => ({ ...prev, feedbackAr: e.target.value }))} />
              </div>
              <div>
                <label className="field-label">{t('feedbackEn')}</label>
                <textarea className="field-input" rows={2} value={gradeForm.feedbackEn}
                  onChange={e => setGradeForm(prev => ({ ...prev, feedbackEn: e.target.value }))} dir="ltr" />
              </div>
            </div>
            <div className="flex justify-end gap-3">
              <button onClick={closeAttempt} className="btn btn-ghost">{t('cancel')}</button>
              <button onClick={handleSaveGrade} disabled={saving} className="btn btn-pri">
                {saving ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-save" />}
                {t('saveGrades')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------- Main view ----------
  // Group attempts by test for export
  const uniqueTests = [...new Map(attempts.map(a => [a.test.id, a.test])).values()];
  const gradedCount = attempts.filter(a => a.status === 'graded').length;
  const submittedCount = attempts.filter(a => a.status === 'submitted').length;
  const avgScore = gradedCount > 0
    ? (attempts.filter(a => a.status === 'graded').reduce((s, a) => s + (a.percentage || 0), 0) / gradedCount).toFixed(1)
    : '0.0';
  const passedCount = attempts.filter(a => a.status === 'graded' && a.passed).length;

  return (
    <div className="anim-fade">
      <h2 className="text-xl font-extrabold text-dark mb-6">
        <i className="fas fa-chart-line text-pri me-2" />
        {t('allTestResults')}
      </h2>

      {/* Summary */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
        <div className="card p-4 text-center">
          <p className="text-xs text-muted mb-1">{t('attemptsCount')}</p>
          <p className="text-2xl font-extrabold text-pri">{attempts.length}</p>
        </div>
        <div className="card p-4 text-center">
          <p className="text-xs text-muted mb-1">{t('attemptStatusGraded')}</p>
          <p className="text-2xl font-extrabold text-em2">{gradedCount}</p>
        </div>
        <div className="card p-4 text-center">
          <p className="text-xs text-muted mb-1">{t('testNeedsGrading')}</p>
          <p className="text-2xl font-extrabold text-acc-dark">{submittedCount}</p>
        </div>
        <div className="card p-4 text-center">
          <p className="text-xs text-muted mb-1">{t('testPassed')}</p>
          <p className="text-2xl font-extrabold text-em2">{passedCount}</p>
        </div>
        <div className="card p-4 text-center">
          <p className="text-xs text-muted mb-1">{t('testPercentage')}</p>
          <p className="text-2xl font-extrabold text-acc">{avgScore}%</p>
        </div>
      </div>

      {/* v67 — تصدير جميع النتائج: ملف واحد مرتب حسب الاختبار وتاريخه — مع فلاتر الشاشة */}
      {attempts.length > 0 && (
        <div className="card p-4 mb-5 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-sm font-bold text-dark">
              <i className="fas fa-file-excel me-1 text-em2" />
              {lang === 'ar' ? 'تصدير نتائج جميع الاختبارات' : 'Export all test results'}
            </p>
            <p className="text-xs text-muted mt-1">
              {lang === 'ar'
                ? 'ملف Excel واحد: ورقة ملخص لكل اختبار بتاريخه + تفاصيل المحاولات مجمّعة تحت كل اختبار مرتبة بتاريخ التسليم.'
                : 'One Excel file: a summary row per test with its date + attempts grouped under each test, ordered by submission date.'}
            </p>
          </div>
          <button onClick={handleExportAll} disabled={exportingAll} className="btn btn-pri">
            {exportingAll ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-file-download" />}
            {lang === 'ar' ? 'تصدير الكل (Excel)' : 'Export all (Excel)'}
          </button>
        </div>
      )}

      {/* Quick export by test */}
      {uniqueTests.length > 0 && (
        <div className="card p-4 mb-5">
          <p className="text-sm font-bold text-dark mb-2"><i className="fas fa-file-export me-1 text-acc" />{t('exportResults')}:</p>
          <div className="flex flex-wrap gap-2">
            {uniqueTests.map(test => (
              <span key={test.id} className="inline-flex items-center rounded-xl border border-surface2 bg-surface overflow-hidden">
                <button onClick={() => handleExportOne(test.id)} className="btn btn-ghost btn-sm !rounded-none">
                  <i className="fas fa-download" />{biText(test.title, lang)}
                </button>
                {/* v53 — فتح شاشة إدارة محاولات هذا الاختبار (للأدمن/المالك) */}
                <button
                  onClick={() => setManagingTestId(test.id)}
                  className="btn btn-ghost btn-sm !rounded-none border-s border-surface2 text-pri"
                  title={lang === 'ar' ? 'إدارة محاولات هذا الاختبار: زيادة/حذف/إعادة فتح' : 'Manage this test\u2019s attempts: grant / delete / reopen'}
                >
                  <i className="fas fa-user-gear" />{lang === 'ar' ? 'إدارة' : 'Manage'}
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="card p-4 mb-5">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="text-xs text-muted">{t('filterByTeacher')}</label>
            <select className="field-input !py-2" value={filters.teacherId}
              onChange={e => setFilters(prev => ({ ...prev, teacherId: e.target.value }))}>
              <option value="">{t('filterAll') || (lang === 'ar' ? 'الكل' : 'All')}</option>
              {/* v66 — كان هنا الانهيار: t.name غير موجودة في صفوف /api/users الخامدة */}
              {teachers.map(t => <option key={t.id} value={t.id}>{userName(t, lang)}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs text-muted">{t('filterByCourse')}</label>
            <select className="field-input !py-2" value={filters.courseId}
              onChange={e => setFilters(prev => ({ ...prev, courseId: e.target.value }))}>
              <option value="">{lang === 'ar' ? 'الكل' : 'All'}</option>
              {courses
                .filter(c => !filters.teacherId || c.teacherId === filters.teacherId)
                .map(c => <option key={c.id} value={c.id}>{biText(c.title, lang)}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs text-muted">{t('filterByStatus')}</label>
            <select className="field-input !py-2" value={filters.status}
              onChange={e => setFilters(prev => ({ ...prev, status: e.target.value }))}>
              <option value="">{lang === 'ar' ? 'الكل' : 'All'}</option>
              <option value="submitted">{t('testNeedsGrading')}</option>
              <option value="graded">{t('attemptStatusGraded')}</option>
              <option value="in_progress">{t('attemptStatusInProgress')}</option>
            </select>
          </div>
          <div className="flex items-end">
            <button onClick={() => setFilters({ teacherId: '', courseId: '', status: '' })} className="btn btn-ghost w-full">
              <i className="fas fa-times" />{lang === 'ar' ? 'مسح الفلاتر' : 'Clear filters'}
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('studentName')}</th>
                <th>{t('testTitle')}</th>
                <th>{t('course')}</th>
                {isOwner && <th>{t('teacherName') || t('filterByTeacher')}</th>}
                <th>{t('attemptStatus')}</th>
                <th>{t('testScore')}</th>
                <th>{t('testPercentage')}</th>
                <th>{t('testPassed')}</th>
                <th>{t('submissionDate')}</th>
                <th>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map(a => (
                <tr key={a.id}>
                  <td>
                    <p className="font-bold text-dark">{userName(a.student, lang)}</p>
                    <p className="text-xs text-muted">{a.student.email}</p>
                  </td>
                  <td className="text-sm">{biText(a.test?.title, lang)}</td>
                  <td className="text-sm text-muted">{biText(a.test?.courseTitle, lang)}</td>
                  {isOwner && <td className="text-sm">{userName(a.test?.teacher, lang)}</td>}
                  <td>{statusBadge(a.status)}</td>
                  <td className="font-bold">{a.score} / {a.maxScore}</td>
                  <td className="font-extrabold text-acc">{(a.percentage ?? 0).toFixed(1)}%</td>
                  <td>
                    {a.status === 'graded' ? (
                      <span className={`font-bold ${a.passed ? 'text-em2' : 'text-rose2'}`}>{a.passed ? t('testPassed') : t('testFailed')}</span>
                    ) : <span className="text-muted">—</span>}
                  </td>
                  <td className="text-xs text-muted">{a.submittedAt ? new Date(a.submittedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US') : '—'}</td>
                  <td>
                    <button onClick={() => openAttempt(a)} className="btn btn-ghost btn-sm">
                      <i className="fas fa-eye" />{t('view')}
                    </button>
                  </td>
                </tr>
              ))}
              {attempts.length === 0 && (
                <tr><td colSpan={isOwner ? 10 : 9} className="text-center text-muted py-8">{t('noTestResults')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
