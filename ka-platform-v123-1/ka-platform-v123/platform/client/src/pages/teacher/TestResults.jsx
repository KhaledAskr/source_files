import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
// v29 — أيقونة ملف إجابة الطالب المرفوع (مقالي)
import { fileIconFor } from '../../components/EssayAnswerBox';

export default function TestResults({ testId, onDone }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const {
    getTest, getTestAttempts, getAttempt, gradeAttempt, exportTestResults,
    downloadCertificate, publishTestResults,
    // v46 — أرشفة الاختبارات على Google Drive
    getArchiveStatus, snapshotTestArchive, cleanTestArchive, restoreAttemptArchive,
    // v53 — إدارة المحاولات: منح جماعي + حذف والبدء من جديد + إعادة فتح + طلاب المقرر
    getTestAttemptGrants, grantTestAttempts, revokeTestAttemptGrant,
    deleteTestAttempts, reopenTest, getCourseStudents,
  } = useData();

  const [test, setTest] = useState(null);
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [viewingAttempt, setViewingAttempt] = useState(null); // attempt object
  const [attemptDetail, setAttemptDetail] = useState(null);
  const [gradingMode, setGradingMode] = useState(false);
  const [gradeForm, setGradeForm] = useState({ grades: {}, feedbackAr: '', feedbackEn: '' });
  const [saving, setSaving] = useState(false);
  // v35 — نشر/تحديث ملف النتائج على التخزين السحابي
  const [cloudBusy, setCloudBusy] = useState(false);
  // v46 — حالة أرشفة Google Drive + انشغال الأزرار
  const [archive, setArchive] = useState(null);
  const [archiveBusy, setArchiveBusy] = useState('');
  // v53 — إدارة المحاولات: المنح + طلاب المقرر + التحديد المتعدد + الحذف الجماعي
  const [grants, setGrants] = useState([]);
  const [students, setStudents] = useState([]);
  const [grantForm, setGrantForm] = useState({ studentIds: [], extra: 1, reason: '' });
  const [mgmtBusy, setMgmtBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [studentQuery, setStudentQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [testData, attemptsData, grantsData] = await Promise.all([
        getTest(testId),
        getTestAttempts(testId),
        // v53 — المنح الإضافية للاختبار (تفشل بهدوء لو لم تُنشأ قاعدة المنح بعد)
        getTestAttemptGrants(testId).catch(() => ({ grants: [] })),
      ]);
      setTest(testData);
      setAttempts(attemptsData);
      setGrants(grantsData.grants || []);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [testId, getTest, getTestAttempts, getTestAttemptGrants, show, t]);

  useEffect(() => { load(); }, [load]);

  // v53 — طلاب المقرر (لمنتقي المنح/الحذف الجماعي)
  useEffect(() => {
    if (!test?.courseId) return;
    let alive = true;
    getCourseStudents(test.courseId)
      .then(list => { if (alive) setStudents(Array.isArray(list) ? list : []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [test?.courseId, getCourseStudents]);

  // ========================================================================
  // v53 — إدارة المحاولات: منح جماعي (طالب أو أكثر) + حذف والبدء من جديد + إعادة فتح
  // ========================================================================
  // تجميع المحاولات والمنح لكل طالب (لشارات الجدول والمجموع)
  const attemptsByStudent = useMemo(() => {
    const m = new Map();
    for (const a of attempts) m.set(a.student.id, (m.get(a.student.id) || 0) + 1);
    return m;
  }, [attempts]);
  const grantsByStudent = useMemo(() => {
    const m = new Map();
    for (const g of grants) m.set(g.studentId, (m.get(g.studentId) || 0) + (g.extraAttempts || 0));
    return m;
  }, [grants]);
  const totalExtra = useMemo(() => grants.reduce((s, g) => s + (g.extraAttempts || 0), 0), [grants]);

  // فلترة قائمة الطلاب (بحث بالاسم/اليوزر/البريد)
  const filteredStudents = useMemo(() => {
    const q = studentQuery.trim().toLowerCase();
    if (!q) return students;
    return students.filter(s => {
      const hay = `${s.name?.ar || ''} ${s.name?.en || ''} ${s.nameAr || ''} ${s.username || ''} ${s.email || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [students, studentQuery]);

  // أدوات التحديد المتعدد
  const toggleGrantStudent = (id) => setGrantForm(prev => ({
    ...prev,
    studentIds: prev.studentIds.includes(id)
      ? prev.studentIds.filter(x => x !== id)
      : [...prev.studentIds, id],
  }));
  const selectAllFiltered = () => setGrantForm(prev => ({
    ...prev,
    studentIds: [...new Set([...prev.studentIds, ...filteredStudents.map(s => s.id)])],
  }));
  const clearGrantSelection = () => setGrantForm(prev => ({ ...prev, studentIds: [] }));

  // منح محاولات إضافية لطالب أو أكثر في طلب واحد
  const handleGrant = async () => {
    if (!grantForm.studentIds.length) {
      show(lang === 'ar' ? 'اختر طالباً أو أكثر أولاً' : 'Pick one or more students first', 'error');
      return;
    }
    setMgmtBusy(true);
    try {
      const r = await grantTestAttempts(testId, {
        studentIds: grantForm.studentIds,
        extraAttempts: Number(grantForm.extra) || 1,
        reason: grantForm.reason,
      });
      const n = r?.count || 0;
      const sel = grantForm.studentIds.length;
      show(lang === 'ar'
        ? `مُنحت ${n} ${n === 1 ? 'محاولة إضافية' : 'محاولات إضافية'} لـ ${sel} ${sel === 1 ? 'طالب' : 'طلاب'}`
        : `Granted ${n} extra attempt(s) to ${sel} student(s)`, 'success');
      setGrantForm({ studentIds: [], extra: 1, reason: '' });
      setStudentQuery('');
      setPickerOpen(false);
      await load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setMgmtBusy(false);
    }
  };

  // إلغاء منحة (يعيد السقف إلى ما قبله فوراً)
  const handleRevokeGrant = async (grantId) => {
    try {
      await revokeTestAttemptGrant(testId, grantId);
      show(lang === 'ar' ? 'أُلغيت المنحة' : 'Grant revoked', 'success');
      await load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // منحة سريعة +1 لطالب واحد من صف الجدول مباشرة (إعادة فتح زر البدء فوراً)
  const handleQuickGrant = async (studentId) => {
    try {
      await grantTestAttempts(testId, { studentIds: [studentId], extraAttempts: 1 });
      show(lang === 'ar' ? 'مُنحت المحاولة الإضافية (+1)' : 'Granted +1 extra attempt', 'success');
      await load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // حذف محاولات المحددين والبدء من جديد (ذرّية — مع تحذير الشهادات)
  const handleDeleteAttempts = async () => {
    if (!grantForm.studentIds.length) {
      show(lang === 'ar' ? 'اختر طالباً أو أكثر أولاً' : 'Pick one or more students first', 'error');
      return;
    }
    const sel = grantForm.studentIds.length;
    const names = students
      .filter(s => grantForm.studentIds.includes(s.id))
      .map(s => (s.name?.[lang] || s.name?.ar || s.nameAr || s.username || s.id).trim())
      .slice(0, 5)
      .join('، ');
    const msg = lang === 'ar'
      ? `سيتم حذف كل محاولات ${sel} ${sel === 1 ? 'طالب' : 'طلاب'} في هذا الاختبار نهائياً (درجاتهم وإجاباتهم)${test?.autoCertificate ? ' وحذف شهادات هذا الاختبار لهم إن وُجدت' : ''}، ويبدؤون من جديد فوراً.\n\nالمحددون: ${names}${sel > 5 ? ' …' : ''}\n\nهل أنت متأكد؟`
      : `This permanently deletes all attempts of ${sel} student(s) in this test (scores and answers)${test?.autoCertificate ? ' and their certificates for this test if any' : ''}, letting them start fresh immediately.\n\nSelected: ${names}${sel > 5 ? ' …' : ''}\n\nAre you sure?`;
    if (!window.confirm(msg)) return;
    setMgmtBusy(true);
    try {
      const r = await deleteTestAttempts(testId, grantForm.studentIds);
      show(lang === 'ar'
        ? `حُذفت ${r.deletedAttempts || 0} محاولة${r.deletedCertificates ? ` و${r.deletedCertificates} شهادة` : ''} — يمكن للمحددين البدء من جديد`
        : `Deleted ${r.deletedAttempts || 0} attempt(s)${r.deletedCertificates ? ` and ${r.deletedCertificates} certificate(s)` : ''} — selected students can start fresh`, 'success');
      setGrantForm({ studentIds: [], extra: 1, reason: '' });
      setStudentQuery('');
      setPickerOpen(false);
      await load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setMgmtBusy(false);
    }
  };

  // إعادة فتح الاختبار (closed ← published + إزالة موعد انتهٍ فائت)
  const handleReopen = async () => {
    setMgmtBusy(true);
    try {
      const r = await reopenTest(testId);
      show(lang === 'ar'
        ? `أُعيد فتح الاختبار${r.clearedSchedule ? ' وأُزيل موعد الانتهاء الفائت' : ''}`
        : `Test reopened${r.clearedSchedule ? ' and the expired deadline was removed' : ''}`, 'success');
      await load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setMgmtBusy(false);
    }
  };
  // ========================================================================

  // v46 — حالة أرشفة Drive (فحص خفيف مرة واحدة عند فتح الشاشة)
  useEffect(() => {
    let alive = true;
    getArchiveStatus().then(s => { if (alive) setArchive(s); }).catch(() => {});
    return () => { alive = false; };
  }, [getArchiveStatus]);

  // v35 — توليد/تحديث ملف النتائج على التخزين السحابي الآن
  const handleCloudPublish = async () => {
    setCloudBusy(true);
    try {
      const r = await publishTestResults(testId);
      show(lang === 'ar'
        ? `رُفع ملف النتائج إلى التخزين السحابي (${r.attempts} محاولة)`
        : `Results file uploaded to cloud storage (${r.attempts} attempts)`, 'success');
      await load();
    } catch (err) {
      const e = err.response?.data || {};
      show(e.ar || e.en || e.error || t('error'), 'error');
    } finally {
      setCloudBusy(false);
    }
  };

  // v46 — لقطة كل محاولات الاختبار على Google Drive + ملخصه (أسئلة + نتائج)
  const handleArchiveSnapshot = async () => {
    setArchiveBusy('snapshot');
    try {
      const r = await snapshotTestArchive(testId);
      show(lang === 'ar'
        ? `تمت أرشفة ${r.snapshotted} محاولة على Google Drive${r.failed ? ` — فشل ${r.failed}` : ''}`
        : `Archived ${r.snapshotted} attempt(s) to Google Drive${r.failed ? ` — ${r.failed} failed` : ''}`,
        r.failed ? 'error' : 'success');
      const s = await getArchiveStatus().catch(() => null);
      if (s) setArchive(s);
    } catch (err) {
      const e = err.response?.data || {};
      show(e.ar || e.en || e.error || t('error'), 'error');
    } finally {
      setArchiveBusy('');
    }
  };

  // v46 — تفريغ صفوف الإجابات من قاعدة البيانات (تبقى كلها على Drive وتُستعاد بأي لحظة)
  const handleArchiveClean = async () => {
    if (!window.confirm(lang === 'ar'
      ? 'ستُمسح صفوف الإجابات المُؤرشفة من قاعدة البيانات لتوفير المساحة — وتبقى كاملة على Google Drive وتعود بشفافية عند أي عرض، ويمكن استعادتها بزر «استعادة». متابعة؟'
      : 'Archived answer rows will be removed from the database to save space — they stay complete on Google Drive, load transparently on view, and can be restored anytime. Continue?')) return;
    setArchiveBusy('clean');
    try {
      const r = await cleanTestArchive(testId);
      show(lang === 'ar'
        ? `تم تفريغ ${r.cleaned} محاولة من القاعدة (${r.deletedAnswerRows} صف إجابة) — كلها آمنة على Drive`
        : `Cleaned ${r.cleaned} attempt(s) from the database (${r.deletedAnswerRows} answer rows) — all safe on Drive`,
        'success');
      await load();
      const s = await getArchiveStatus().catch(() => null);
      if (s) setArchive(s);
    } catch (err) {
      const e = err.response?.data || {};
      show(e.ar || e.en || e.error || t('error'), 'error');
    } finally {
      setArchiveBusy('');
    }
  };

  const openAttempt = async (attempt) => {
    try {
      const detail = await getAttempt(attempt.id);
      setViewingAttempt(attempt);
      setAttemptDetail(detail);
      setGradingMode(attempt.status === 'submitted');
      // Initialize grade form for subjective questions
      const grades = {};
      for (const ans of detail.answers) {
        // b19 — الرسم يُصحح يدوياً كالمقالي
        if (ans.question && (ans.question.type === 'essay' || ans.question.type === 'short_answer' || ans.question.type === 'drawing')) {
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
      await gradeAttempt(testId, viewingAttempt.id, {
        grades: gradesArr,
        feedbackAr: gradeForm.feedbackAr,
        feedbackEn: gradeForm.feedbackEn,
      });
      show(t('gradesSaved'));
      closeAttempt();
      load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    try {
      await exportTestResults(testId, lang);
      show(t('resultsExported'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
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

  if (loading) {
    return <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>;
  }

  // ---------- Attempt detail / grading view ----------
  if (viewingAttempt && attemptDetail) {
    return (
      <div className="anim-fade max-w-5xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-extrabold text-dark">
            <i className="fas fa-file-pen text-pri me-2" />
            {t('gradeAttempt')} — {viewingAttempt.student.name[lang]}
          </h2>
          <button onClick={closeAttempt} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>

        {/* Score summary */}
        <div className="card p-5 mb-5">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-center">
            <div>
              <p className="text-xs text-muted mb-1">{t('testScore')}</p>
              <p className="text-xl font-extrabold text-pri">{viewingAttempt.score} / {viewingAttempt.maxScore}</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('testPercentage')}</p>
              <p className="text-xl font-extrabold text-acc">{viewingAttempt.percentage.toFixed(1)}%</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('attemptStatus')}</p>
              <div className="flex justify-center">{statusBadge(viewingAttempt.status)}</div>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('submissionDate')}</p>
              <p className="text-sm font-bold text-dark">
                {viewingAttempt.submittedAt ? new Date(viewingAttempt.submittedAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US') : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('testPassed')}</p>
              <p className={`text-xl font-extrabold ${viewingAttempt.passed ? 'text-em2' : 'text-rose2'}`}>
                {viewingAttempt.status === 'graded' ? (viewingAttempt.passed ? t('testPassed') : t('testFailed')) : t('testNotGraded')}
              </p>
            </div>
          </div>
        </div>

        {/* Questions & answers */}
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
                      <p className="text-dark mb-1">{q.text[lang]}</p>
                    </div>
                    {ans.isCorrect === true && <span className="px-2 py-0.5 rounded-full text-xs bg-em2-50 text-em2 font-bold">{t('correctAnswerMark')}</span>}
                    {ans.isCorrect === false && <span className="px-2 py-0.5 rounded-full text-xs bg-rose2-50 text-rose2 font-bold">{t('wrongAnswerMark')}</span>}
                    {ans.isCorrect === null && <span className="px-2 py-0.5 rounded-full text-xs bg-acc-50 text-acc-dark font-bold">{t('notGradedMark')}</span>}
                  </div>

                  {/* Student's response */}
                  <div className="bg-white rounded-xl p-3 mb-2 border border-surface2">
                    <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'إجابة الطالب:' : 'Student answer:'}</p>
                    {q.type === 'single_choice' || q.type === 'true_false' ? (
                      <p className="text-dark">
                        {ans.response !== null && q.options ? (q.options[ans.response]?.[lang] || q.options[ans.response]?.ar || '—') : '—'}
                      </p>
                    ) : q.type === 'multiple_choice' ? (
                      <p className="text-dark">
                        {Array.isArray(ans.response) && ans.response.length
                          ? ans.response.map(idx => q.options?.[idx]?.[lang] || q.options?.[idx]?.ar).filter(Boolean).join(' | ')
                          : '—'}
                      </p>
                    ) : q.type === 'matching' ? (
                      <div className="text-dark text-sm space-y-1">
                        {(Array.isArray(ans.response) ? ans.response : []).map((ri, li) => (
                          <p key={li}>
                            <b>{li + 1}.</b> {q.options?.left?.[li]?.[lang] || q.options?.left?.[li]?.ar || '—'}
                            {' → '}
                            {ri !== null && ri !== undefined ? (q.options?.right?.[Number(ri)]?.[lang] || q.options?.right?.[Number(ri)]?.ar || '—') : '—'}
                          </p>
                        ))}
                      </div>
                    ) : q.type === 'fill_blank' ? (
                      <p className="text-dark">
                        {(Array.isArray(ans.response) ? ans.response : []).map((v, bi) => `${lang === 'ar' ? 'الفراغ' : 'Blank'} ${bi + 1}: ${v || '—'}`).join(' · ') || '—'}
                      </p>
                    ) : q.type === 'drawing' ? (
                      <div className="max-w-md">
                        <DrawingAnswerPreview imageUrl={q.imageUrl} response={ans.response} />
                      </div>
                    ) : (
                      <p className="text-dark whitespace-pre-wrap">{ans.response || '—'}</p>
                    )}
                    {/* v29 — ملف الإجابة المرفوع (مقالي): تنزيل/عرض للمعلم قبل التصحيح */}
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

                  {/* Correct answer (if showAnswers OR teacher view) */}
                  {(q.type === 'single_choice' || q.type === 'true_false') && q.options && (
                    <p className="text-xs text-em2 mb-2">
                      <i className="fas fa-check me-1" />{t('correctAnswer')}: <strong>{q.options[q.correctAnswer]?.[lang] || q.options[q.correctAnswer]?.ar}</strong>
                    </p>
                  )}
                  {q.type === 'multiple_choice' && q.options && Array.isArray(q.correctAnswer) && (
                    <p className="text-xs text-em2 mb-2">
                      <i className="fas fa-check me-1" />{t('correctAnswers')}: <strong>{q.correctAnswer.map(idx => q.options[idx]?.[lang] || q.options[idx]?.ar).join(' | ')}</strong>
                    </p>
                  )}
                  {q.type === 'short_answer' && Array.isArray(q.correctAnswer) && q.correctAnswer.length > 0 && (
                    <p className="text-xs text-em2 mb-2">
                      <i className="fas fa-check me-1" />{t('acceptableAnswers')}: <strong>{q.correctAnswer.join(' | ')}</strong>
                    </p>
                  )}
                  {/* b19 — الإجابة الصحيحة للأنواع الجديدة */}
                  {q.type === 'matching' && q.options?.left && (
                    <p className="text-xs text-em2 mb-2">
                      <i className="fas fa-check me-1" />{t('correctAnswer')}: <strong>
                        {q.options.left.map((l, i) => `${l?.[lang] || l?.ar} → ${q.options?.right?.[i]?.[lang] || q.options?.right?.[i]?.ar}`).join(' | ')}
                      </strong>
                    </p>
                  )}
                  {q.type === 'fill_blank' && Array.isArray(q.correctAnswer) && (
                    <p className="text-xs text-em2 mb-2">
                      <i className="fas fa-check me-1" />{t('acceptableAnswers')}: <strong>
                        {q.correctAnswer.map((g, i) => `${lang === 'ar' ? 'الفراغ' : 'Blank'} ${i + 1}: ${(g || []).join(' | ')}`).join(' · ')}
                      </strong>
                    </p>
                  )}

                  {/* Teacher grading for subjective questions */}
                  {gradingMode && (q.type === 'essay' || q.type === 'short_answer' || q.type === 'drawing') && (
                    <div className="bg-acc-50 rounded-xl p-3 mt-3 border border-acc-100">
                      <p className="text-xs text-acc-dark font-bold mb-2">
                        <i className="fas fa-pen me-1" />{t('gradeAttempt')}
                      </p>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div>
                          <label className="text-xs text-muted">{t('pointsAwarded')} (max: {q.points})</label>
                          <input
                            type="number"
                            min={0}
                            max={q.points}
                            step={0.25}
                            className="field-input !py-2"
                            value={gradeForm.grades[q.id]?.pointsAwarded || 0}
                            onChange={e => setGradeForm(prev => ({
                              ...prev,
                              grades: { ...prev.grades, [q.id]: { ...prev.grades[q.id], pointsAwarded: e.target.value } },
                            }))}
                          />
                        </div>
                        <div className="md:col-span-2">
                          <label className="text-xs text-muted">{t('teacherComment')}</label>
                          <input
                            className="field-input !py-2"
                            value={gradeForm.grades[q.id]?.teacherComment || ''}
                            onChange={e => setGradeForm(prev => ({
                              ...prev,
                              grades: { ...prev.grades, [q.id]: { ...prev.grades[q.id], teacherComment: e.target.value } },
                            }))}
                            placeholder={lang === 'ar' ? 'ملاحظة للطالب (اختياري)' : 'Note for student (optional)'}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Existing teacher comment (read-only) */}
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

        {/* Feedback + save (only in grading mode) */}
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

  // ---------- List view ----------
  const totalAttempts = attempts.length;
  const gradedCount = attempts.filter(a => a.status === 'graded').length;
  const submittedCount = attempts.filter(a => a.status === 'submitted').length;
  const avgScore = gradedCount > 0
    ? (attempts.filter(a => a.status === 'graded').reduce((s, a) => s + a.percentage, 0) / gradedCount).toFixed(1)
    : '0.0';

  return (
    <div className="anim-fade">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
        <h2 className="text-xl font-extrabold text-dark">
          <i className="fas fa-chart-bar text-pri me-2" />
          {t('testResults')}{test ? ` — ${test.title[lang]}` : ''}
        </h2>
        <div className="flex gap-3">
          <button onClick={handleExport} className="btn btn-acc" disabled={attempts.length === 0}>
            <i className="fas fa-file-export" />{t('exportResults')}
          </button>
          <button onClick={onDone} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>
      </div>

      {/* v53 — شريط إعادة فتح الاختبار: يظهر فقط عند الغلق أو انتهاء الموعد */}
      {(test?.status === 'closed' || (test?.endTime && new Date(test.endTime) < new Date())) && (
        <div className="card p-4 mb-6 flex items-center justify-between flex-wrap gap-3 border-rose2/40 bg-rose2-50/40">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-rose2-50 text-rose2 flex items-center justify-center shrink-0">
              <i className="fas fa-door-closed" />
            </span>
            <div className="min-w-0">
              <p className="font-extrabold text-dark text-sm">
                {test?.status === 'closed'
                  ? (lang === 'ar' ? 'هذا الاختبار مغلق حالياً — الطلاب لا يستطيعون بدء محاولات جديدة' : 'This test is currently closed — students cannot start new attempts')
                  : (lang === 'ar' ? 'انتهى موعد هذا الاختبار — الطلاب لا يستطيعون بدء محاولات جديدة' : 'This test\u2019s deadline has passed — students cannot start new attempts')}
              </p>
              <p className="text-[11px] text-muted">
                {lang === 'ar'
                  ? 'إعادة الفتح تنشر الاختبار من جديد وتزيل موعد الانتهاء الفائت (إن وُجد).'
                  : 'Reopening republishes the test and removes the expired deadline (if any).'}
              </p>
            </div>
          </div>
          <button onClick={handleReopen} disabled={mgmtBusy} className="btn btn-pri btn-sm whitespace-nowrap">
            {mgmtBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-door-open" />}
            {lang === 'ar' ? 'إعادة فتح الاختبار' : 'Reopen Test'}
          </button>
        </div>
      )}

      {/* v53 — إدارة المحاولات: منح جماعي لطالب أو أكثر + حذف والبدء من جديد */}
      <div className="card p-4 mb-6 border-acc/30">
        <div className="flex items-center gap-3 mb-3">
          <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark flex items-center justify-center shrink-0">
            <i className="fas fa-rotate-right" />
          </span>
          <div className="min-w-0">
            <p className="font-extrabold text-dark text-sm">{lang === 'ar' ? 'إدارة محاولات الطلاب' : 'Manage Student Attempts'}</p>
            <p className="text-[11px] text-muted">
              {lang === 'ar'
                ? `الحد العام لكل طالب: ${test?.attemptsLimit === 0 ? 'غير محدود' : (test?.attemptsLimit ?? 1)}${totalExtra > 0 ? ` — الممنوح إجمالاً: +${totalExtra}` : ''}`
                : `Base limit per student: ${test?.attemptsLimit === 0 ? 'unlimited' : (test?.attemptsLimit ?? 1)}${totalExtra > 0 ? ` — total granted: +${totalExtra}` : ''}`}
            </p>
          </div>
        </div>

        {/* منتقي متعدد: طالب أو أكثر + بحث + الكل + مسح */}
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.2fr)_110px_minmax(0,1fr)_auto] gap-2 mb-3">
          <div className="relative">
            <button
              type="button"
              onClick={() => setPickerOpen(o => !o)}
              className="field-input !py-2 w-full flex items-center justify-between gap-2 text-start"
            >
              <span className="truncate">
                {grantForm.studentIds.length === 0
                  ? (lang === 'ar' ? 'اختر الطلاب… (طالب أو أكثر)' : 'Choose students… (one or more)')
                  : (lang === 'ar'
                    ? `محدد: ${grantForm.studentIds.length} ${grantForm.studentIds.length === 1 ? 'طالب' : 'طلاب'}`
                    : `${grantForm.studentIds.length} student(s) selected`)}
              </span>
              <i className={`fas fa-chevron-down text-[10px] text-muted shrink-0 transition-transform ${pickerOpen ? 'rotate-180' : ''}`} />
            </button>
            {pickerOpen && (
              <div className="absolute z-30 mt-1 w-full rounded-xl border border-surface2 bg-white shadow-xl p-2 max-h-72 overflow-y-auto">
                <div className="flex items-center gap-1 mb-1 sticky top-0 bg-white pb-1">
                  <input
                    className="field-input !py-1 !text-xs flex-1 min-w-0"
                    placeholder={lang === 'ar' ? 'بحث بالاسم أو البريد…' : 'Search name or email…'}
                    value={studentQuery}
                    onChange={e => setStudentQuery(e.target.value)}
                  />
                  <button type="button" onClick={selectAllFiltered} className="btn btn-ghost btn-sm !px-2 !py-1 !text-[11px] whitespace-nowrap">
                    {lang === 'ar' ? 'الكل' : 'All'}
                  </button>
                  <button type="button" onClick={clearGrantSelection} className="btn btn-ghost btn-sm !px-2 !py-1 !text-[11px] whitespace-nowrap">
                    {lang === 'ar' ? 'مسح' : 'Clear'}
                  </button>
                </div>
                {filteredStudents.length === 0 && (
                  <p className="text-xs text-muted text-center py-3">
                    {lang === 'ar' ? 'لا نتائج مطابقة' : 'No matching students'}
                  </p>
                )}
                {filteredStudents.map(s => {
                  const checked = grantForm.studentIds.includes(s.id);
                  const sExtra = grantsByStudent.get(s.id) || 0;
                  return (
                    <label
                      key={s.id}
                      className={`flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer hover:bg-surface2 ${checked ? 'bg-pri-50' : ''}`}
                    >
                      <input type="checkbox" checked={checked} onChange={() => toggleGrantStudent(s.id)} className="w-4 h-4 shrink-0" />
                      <span className="text-xs font-bold text-dark truncate flex-1">
                        {(s.name?.[lang] || s.name?.ar || s.nameAr || s.username || s.id)}{s.email ? ` — ${s.email}` : ''}
                      </span>
                      {sExtra > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-pri-50 text-pri font-bold text-[10px] shrink-0">+{sExtra}</span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          <input
            type="number" min={1} max={50}
            className="field-input !py-2"
            value={grantForm.extra}
            onChange={e => setGrantForm(prev => ({ ...prev, extra: e.target.value }))}
            title={lang === 'ar' ? 'عدد المحاولات الإضافية لكل طالب محدد' : 'Extra attempts per selected student'}
          />
          <input
            className="field-input !py-2"
            value={grantForm.reason}
            onChange={e => setGrantForm(prev => ({ ...prev, reason: e.target.value }))}
            placeholder={lang === 'ar' ? 'السبب (اختياري — للطاقم فقط)' : 'Reason (optional — staff only)'}
          />
          <button onClick={handleGrant} disabled={mgmtBusy} className="btn btn-pri btn-sm whitespace-nowrap">
            {mgmtBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-plus" />}
            {lang === 'ar'
              ? `زيادة المحاولات${grantForm.studentIds.length > 0 ? ` (${grantForm.studentIds.length})` : ''}`
              : `Add Attempts${grantForm.studentIds.length > 0 ? ` (${grantForm.studentIds.length})` : ''}`}
          </button>
        </div>

        {/* حذف محاولات المحددين والبدء من جديد (إجراء هدام بتحذير) */}
        {grantForm.studentIds.length > 0 && (
          <div className="flex items-center justify-between flex-wrap gap-2 rounded-xl border border-rose2/30 bg-rose2-50/40 px-3 py-2 mb-3">
            <p className="text-xs text-dark font-bold">
              <i className="fas fa-triangle-exclamation text-rose2 me-1.5" />
              {lang === 'ar'
                ? `حذف كل محاولات ${grantForm.studentIds.length} ${grantForm.studentIds.length === 1 ? 'الطالب المحدد' : 'الطلاب المحددين'} نهائياً والبدء من جديد${test?.autoCertificate ? ' (يشمل شهادات هذا الاختبار لهم)' : ''}`
                : `Permanently delete all attempts of the ${grantForm.studentIds.length} selected student(s) and let them start fresh${test?.autoCertificate ? ' (includes their certificates for this test)' : ''}`}
            </p>
            <button onClick={handleDeleteAttempts} disabled={mgmtBusy} className="btn btn-danger btn-sm whitespace-nowrap">
              {mgmtBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-trash-can" />}
              {lang === 'ar' ? 'حذف المحاولات والبدء من جديد' : 'Delete Attempts & Restart'}
            </button>
          </div>
        )}

        {/* المنح القائمة — مع إلغاء أي منحة بنقرة */}
        {grants.length === 0 ? (
          <p className="text-[11px] text-muted">
            <i className="fas fa-info-circle me-1" />
            {lang === 'ar'
              ? 'لا منح بعد — اختر طالباً أو أكثر من القائمة أعلاه وامنحه محاولات إضافية فيُعاد فتح زر البدء له فوراً.'
              : 'No grants yet — pick one or more students above, grant extra attempts, and their start button re-opens instantly.'}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {grants.map(g => (
              <span key={g.id} className="inline-flex items-center gap-2 bg-pri-50 text-pri rounded-full px-3 py-1 text-xs font-bold">
                <i className="fas fa-rotate-right" />
                {g.student.name[lang]} +{g.extraAttempts}
                {g.reason && <span className="text-muted font-normal">— {g.reason}</span>}
                <span className="text-muted font-normal">{new Date(g.createdAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')}</span>
                <button
                  onClick={() => handleRevokeGrant(g.id)}
                  className="text-rose2 hover:opacity-70 font-black"
                  title={lang === 'ar' ? 'إلغاء المنحة' : 'Revoke grant'}
                >×</button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* v35 — ملف النتائج على التخزين السحابي (خارج Vercel) */}
      <div className="card p-4 mb-6 flex items-center justify-between flex-wrap gap-3 border-em2/30">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-10 h-10 rounded-xl bg-em2-50 text-em2 flex items-center justify-center shrink-0">
            <i className="fas fa-file-csv" />
          </span>
          <div className="min-w-0">
            <p className="font-extrabold text-dark text-sm">{t('resultsCloudTitle')}</p>
            <p className="text-[11px] text-muted">
              {test?.resultsUrl
                ? <>{t('resultsCloudUpdated')}: {test.resultsAt ? new Date(test.resultsAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB') : '—'}{test.resultsCount != null ? ` · ${test.resultsCount} ${lang === 'ar' ? 'محاولة' : 'attempts'}` : ''}</>
                : t('resultsCloudMissing')}
            </p>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap">
          {test?.resultsUrl && (
            <>
              <a href={test.resultsUrl} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                <i className="fas fa-external-link-alt" />{t('resultsCloudOpen')}
              </a>
              <button onClick={() => { navigator.clipboard?.writeText(test.resultsUrl); show(t('resultsCloudCopied'), 'success'); }} className="btn btn-ghost btn-sm">
                <i className="fas fa-copy" />{t('resultsCloudCopy')}
              </button>
            </>
          )}
          <button onClick={handleCloudPublish} disabled={cloudBusy} className="btn btn-pri btn-sm">
            {cloudBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-cloud-arrow-up" />}
            {test?.resultsUrl ? t('resultsCloudRefresh') : t('resultsCloudPublish')}
          </button>
        </div>
      </div>

      {/* v46 — أرشفة الاختبارات على Google Drive (خارج قاعدة البيانات) */}
      <div className="card p-4 mb-6 flex items-center justify-between flex-wrap gap-3 border-pri/30">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-10 h-10 rounded-xl bg-pri-50 text-pri flex items-center justify-center shrink-0">
            <i className="fab fa-google-drive" />
          </span>
          <div className="min-w-0">
            <p className="font-extrabold text-dark text-sm">{t('driveArchiveTitle')}</p>
            <p className="text-[11px] text-muted">
              {archive?.enabled ? (
                <>
                  {t('driveArchiveOn')}{archive ? ` · ${t('driveArchiveSnapshotted')}: ${archive.attemptsSnapshotted}/${archive.attemptsTotal} · ${t('driveArchiveCleaned')}: ${archive.answersArchived}` : ''}
                  {archive?.answerRows != null ? ` · ${t('driveArchiveAnswerRows')}: ${archive.answerRows}` : ''}
                </>
              ) : (
                t('driveArchiveOff')
              )}
            </p>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap">
          {archive?.enabled ? (
            <>
              <button onClick={handleArchiveSnapshot} disabled={archiveBusy !== ''} className="btn btn-pri btn-sm"
                title={t('driveArchiveSnapshotHint')}>
                {archiveBusy === 'snapshot' ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-cloud-arrow-up" />}
                {t('driveArchiveSnapshot')}
              </button>
              <button onClick={handleArchiveClean} disabled={archiveBusy !== ''} className="btn btn-ghost btn-sm"
                title={t('driveArchiveCleanHint')}>
                {archiveBusy === 'clean' ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-broom" />}
                {t('driveArchiveClean')}
              </button>
            </>
          ) : (
            <span className="text-[11px] text-muted max-w-72">{t('driveArchiveSetupHint')}</span>
          )}
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className="card p-5 text-center">
          <p className="text-xs text-muted mb-1">{t('attemptsCount')}</p>
          <p className="text-2xl font-extrabold text-pri">{totalAttempts}</p>
        </div>
        <div className="card p-5 text-center">
          <p className="text-xs text-muted mb-1">{t('attemptStatusGraded')}</p>
          <p className="text-2xl font-extrabold text-em2">{gradedCount}</p>
        </div>
        <div className="card p-5 text-center">
          <p className="text-xs text-muted mb-1">{t('testNeedsGrading')}</p>
          <p className="text-2xl font-extrabold text-acc-dark">{submittedCount}</p>
        </div>
        <div className="card p-5 text-center">
          <p className="text-xs text-muted mb-1">{t('testPercentage')}</p>
          <p className="text-2xl font-extrabold text-acc">{avgScore}%</p>
        </div>
      </div>

      <p className="text-xs text-muted mb-3">
        <i className="fas fa-info-circle me-1" />{t('exportHint')}
      </p>

      {/* Attempts table */}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('studentName')}</th>
                <th>{t('attemptStatus')}</th>
                <th>{t('testScore')}</th>
                <th>{t('testPercentage')}</th>
                <th>{t('testPassed')}</th>
                <th>{t('submissionDate')}</th>
                <th>{lang === 'ar' ? 'مخالفات' : 'Violations'}</th>
                <th>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map(a => {
                const violations = (a.tabSwitchCount || 0) + (a.copyBlockedCount || 0) + (a.fullscreenExitCount || 0);
                // v53 — ملخص السقف لهذا الطالب: المحاولات مقابل الحد الفعلي (الحد + المنح)
                const stUsed = attemptsByStudent.get(a.student.id) || 0;
                const stExtra = grantsByStudent.get(a.student.id) || 0;
                const stCap = (test?.attemptsLimit ?? 0) > 0 ? test.attemptsLimit + stExtra : 0;
                const stExhausted = stCap > 0 && stUsed >= stCap;
                return (
                  <tr key={a.id}>
                    <td>
                      <p className="font-bold text-dark">{a.student.name[lang]}</p>
                      <p className="text-xs text-muted">{a.student.email}</p>
                      {/* v53 — المحاولات المستخدمة مقابل السقف الفعلي + شارة المنح */}
                      <p className="text-[11px] mt-1">
                        <span className="text-muted">{lang === 'ar' ? 'المحاولات: ' : 'Attempts: '}</span>
                        <span className={`font-bold ${stExhausted ? 'text-rose2' : 'text-dark'}`}>
                          {stUsed}{stCap > 0 ? ` / ${stCap}` : ' / ∞'}
                        </span>
                        {stExtra > 0 && (
                          <span className="ms-1 px-1.5 py-0.5 rounded-full bg-pri-50 text-pri font-bold text-[10px]">+{stExtra}</span>
                        )}
                        {stExhausted && (
                          <span className="ms-1 text-rose2 font-bold text-[10px]">
                            <i className="fas fa-lock me-0.5" />{lang === 'ar' ? 'استنفد المحاولات' : 'limit reached'}
                          </span>
                        )}
                      </p>
                    </td>
                    <td>
                      {statusBadge(a.status)}
                      {a.autoSubmitted && (
                        <span className="block mt-1 text-xs text-rose2 font-bold">
                          <i className="fas fa-robot me-1" />{lang === 'ar' ? 'تسليم تلقائي' : 'Auto-submitted'}
                        </span>
                      )}
                      {/* v46 — الإجابات مفرّغة من القاعدة وتعود من Google Drive شفافاً */}
                      {a.answersArchived && (
                        <span className="block mt-1 text-xs text-pri font-bold">
                          <i className="fab fa-google-drive me-1" />{t('driveArchivedBadge')}
                        </span>
                      )}
                    </td>
                    <td className="font-bold">{a.score} / {a.maxScore}</td>
                    <td className="font-extrabold text-acc">{a.percentage.toFixed(1)}%</td>
                    <td>
                      {a.status === 'graded' ? (
                        <span className={`font-bold ${a.passed ? 'text-em2' : 'text-rose2'}`}>
                          {a.passed ? t('testPassed') : t('testFailed')}
                        </span>
                      ) : <span className="text-muted">—</span>}
                    </td>
                    <td className="text-sm text-muted">
                      {a.submittedAt ? new Date(a.submittedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US') : '—'}
                    </td>
                    <td>
                      {violations > 0 ? (
                        <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${violations >= 3 ? 'bg-rose2-50 text-rose2' : 'bg-acc-50 text-acc-dark'}`}>
                          {violations}
                          {a.tabSwitchCount > 0 && <span className="block text-[10px]">↹{a.tabSwitchCount}</span>}
                          {a.copyBlockedCount > 0 && <span className="block text-[10px]">⎘{a.copyBlockedCount}</span>}
                          {a.fullscreenExitCount > 0 && <span className="block text-[10px]">⛶{a.fullscreenExitCount}</span>}
                        </span>
                      ) : (
                        <span className="text-muted">0</span>
                      )}
                    </td>
                    <td>
                      <button onClick={() => openAttempt(a)} className="btn btn-ghost btn-sm">
                        <i className="fas fa-eye" />{t('view')}
                      </button>
                      {/* v53 — منحة سريعة +1 لهذا الطالب من صف الجدول مباشرة (فقط للاختبارات محدودة السقف) */}
                      {stCap > 0 && (
                        <button
                          onClick={() => handleQuickGrant(a.student.id)}
                          disabled={mgmtBusy}
                          className="btn btn-ghost btn-sm ms-1"
                          title={lang === 'ar' ? 'منح محاولة إضافية لهذا الطالب (+1)' : 'Grant +1 attempt to this student'}
                        >
                          <i className="fas fa-plus" />+1
                        </button>
                      )}
                      {/* v46 — استعادة صفوف الإجابات من لقطة Drive إلى القاعدة */}
                      {a.answersArchived && (
                        <button
                          onClick={async () => {
                            try {
                              const r = await restoreAttemptArchive(a.id);
                              show(lang === 'ar' ? `أُعيدت الإجابات إلى القاعدة (${r.restored} صف)` : `Answers restored to the database (${r.restored} rows)`, 'success');
                              await load();
                            } catch (err) {
                              const e = err.response?.data || {};
                              show(e.ar || e.en || e.error || t('error'), 'error');
                            }
                          }}
                          className="btn btn-ghost btn-sm ms-1"
                          title={t('driveArchiveRestoreHint')}
                        >
                          <i className="fas fa-rotate-left" />{t('driveArchiveRestore')}
                        </button>
                      )}
                      {test?.autoCertificate && a.status === 'graded' && a.passed && (
                        <button
                          onClick={async () => {
                            try {
                              // Find certificate by checking student certs endpoint... we don't have it here directly,
                              // but teacher can navigate via Certificates panel. For now, just show a hint.
                              show(lang === 'ar' ? 'الشهادات متاحة من صفحة "الشهادات"' : 'Certificates are available from the Certificates page');
                            } catch (err) { show(t('error'), 'error'); }
                          }}
                          className="btn btn-acc btn-sm ms-1"
                          title={lang === 'ar' ? 'شهادة متاحة' : 'Certificate available'}
                        >
                          <i className="fas fa-award" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {attempts.length === 0 && (
                <tr><td colSpan={8} className="text-center text-muted py-8">{t('noAttempts')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/**
 * b19 — معاينة إجابة سؤال الرسم (الطالب رسم بيانات على صورة المعلم):
 * الصورة كخلفية + خطوط SVG فوقها بإحداثيات نسبية (0-1) مطابقة لما رسمه الطالب.
 * عديمة الحالة — SVG ثابت، لا تفاعل (للمعلم في وضع العرض/التصحيح).
 */
function DrawingAnswerPreview({ imageUrl, response }) {
  let strokes = [];
  try {
    strokes = Array.isArray(response) ? response : JSON.parse(response || '[]');
  } catch { strokes = []; }
  if (!Array.isArray(strokes)) strokes = [];
  if (!strokes.length && !imageUrl) {
    return <p className="text-dark">—</p>;
  }
  return (
    <div className="relative w-full rounded-xl overflow-hidden border border-surface2 bg-white" style={{ aspectRatio: '3 / 2' }}>
      {imageUrl && (
        <img src={imageUrl} alt="" className="absolute inset-0 w-full h-full object-contain pointer-events-none" />
      )}
      <svg className="absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {strokes.map((s, i) => (
          <polyline
            key={i}
            points={(s.points || []).map(([x, y]) => `${x * 100},${y * 100}`).join(' ')}
            fill="none"
            stroke={s.color || '#dc2626'}
            strokeWidth={(s.size || 2.5) * 0.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    </div>
  );
}
