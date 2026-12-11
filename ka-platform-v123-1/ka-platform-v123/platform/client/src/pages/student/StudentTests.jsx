import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import TakeTest from './TakeTest';

export default function StudentTests({ isGuest }) {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  const { getStudentTests, getStudentAttempts, getAttempt } = useData();

  const [tab, setTab] = useState('available'); // 'available' | 'mine'
  const [tests, setTests] = useState([]);
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTestId, setActiveTestId] = useState(null);
  const [viewingAttempt, setViewingAttempt] = useState(null);

  const load = useCallback(async () => {
    // وضع الضيف: لا نداءات محمية إطلاقاً (كانت ترجع 401 وتعرض توستات متكررة)
    if (isGuest || !user) { setLoading(false); return; }
    setLoading(true);
    try {
      const [tData, aData] = await Promise.all([
        getStudentTests(),
        getStudentAttempts(),
      ]);
      setTests(tData);
      setAttempts(aData);
    } catch (err) {
      if (err?.response?.status !== 401) show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
    // show & t مستبعدتان عمداً لكسر حلقة إعادة التحميل اللانهائية
  }, [getStudentTests, getStudentAttempts, isGuest, user?.id]);

  useEffect(() => { load(); }, [load]);

  const openTakeTest = (testId) => { setActiveTestId(testId); };
  const closeTakeTest = () => { setActiveTestId(null); load(); };

  const openAttempt = async (attempt) => {
    try {
      const detail = await getAttempt(attempt.id);
      setViewingAttempt({ summary: attempt, detail });
    } catch (err) {
      if (err?.response?.status !== 401) show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---------- Guest state: رسالة ودودة بدل صفحة فاضية + أخطاء ----------
  if (isGuest || !user) {
    return (
      <div className="anim-fade">
        <div className="card-flat text-center py-16 px-6">
          <div className="w-20 h-20 rounded-3xl bg-acc-50 flex items-center justify-center mx-auto mb-6">
            <i className="fas fa-lock text-3xl text-acc" />
          </div>
          <h2 className="text-2xl font-black text-dark mb-3">
            {lang === 'ar' ? 'الاختبارات تحتاج حساباً' : 'Tests require an account'}
          </h2>
          <p className="text-muted mb-2 max-w-md mx-auto">
            {lang === 'ar'
              ? 'أنت تتصفح كضيف — أنشئ حساباً مجانياً أو سجل دخولك لتقديم الاختبارات ومتابعة نتائجك.'
              : 'You are browsing as a guest — create a free account or sign in to take tests and track your results.'}
          </p>
        </div>
      </div>
    );
  }

  // ---------- TakeTest view ----------
  if (activeTestId) {
    return <TakeTest testId={activeTestId} onDone={closeTakeTest} />;
  }

  // ---------- Attempt detail view ----------
  if (viewingAttempt) {
    const { summary, detail } = viewingAttempt;
    const needsGrading = summary.status === 'submitted';
    return (
      <div className="anim-fade">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-extrabold text-dark">
            <i className="fas fa-file-alt text-pri me-2" />
            {summary.test.title[lang]}
          </h2>
          <button onClick={() => setViewingAttempt(null)} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>

        {/* Score summary */}
        <div className="card p-5 mb-5">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
            <div>
              <p className="text-xs text-muted mb-1">{t('testScore')}</p>
              <p className="text-xl font-extrabold text-pri">{summary.score} / {summary.maxScore}</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('testPercentage')}</p>
              <p className="text-xl font-extrabold text-acc">{summary.percentage.toFixed(1)}%</p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('attemptStatus')}</p>
              <p className="text-sm font-bold text-dark">
                {needsGrading ? t('testNotGraded') : (summary.passed ? t('testPassed') : t('testFailed'))}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted mb-1">{t('submissionDate')}</p>
              <p className="text-sm font-bold text-dark">
                {summary.submittedAt ? new Date(summary.submittedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US') : '—'}
              </p>
            </div>
          </div>
          {summary.feedback?.ar && (
            <div className="bg-surface rounded-2xl p-4 text-start mt-4">
              <p className="text-xs text-muted mb-1"><i className="fas fa-comment-dots me-1" />{t('teacherFeedback')}</p>
              <p className="text-dark">{summary.feedback[lang] || summary.feedback.ar}</p>
            </div>
          )}
        </div>

        {/* Questions */}
        <div className="card p-5">
          <h3 className="font-extrabold text-dark mb-4 pb-2 border-b border-surface2">
            <i className="fas fa-list-ol text-pri me-2" />{t('testQuestions')}
          </h3>
          <div className="space-y-4">
            {detail.answers.map((ans, idx) => {
              const q = ans.question;
              if (!q) return null;
              return (
                <div key={ans.id} className="border-2 border-surface2 rounded-2xl p-4 bg-surface">
                  <div className="flex items-start justify-between mb-2">
                    <p className="font-extrabold text-dark">{t('questionNumber')} {idx + 1} <span className="text-xs text-muted">({q.points} {t('questionPoints')})</span></p>
                    {ans.isCorrect === true && <span className="px-2 py-0.5 rounded-full text-xs bg-em2-50 text-em2 font-bold">{t('correctAnswerMark')}</span>}
                    {ans.isCorrect === false && <span className="px-2 py-0.5 rounded-full text-xs bg-rose2-50 text-rose2 font-bold">{t('wrongAnswerMark')}</span>}
                    {ans.isCorrect === null && <span className="px-2 py-0.5 rounded-full text-xs bg-acc-50 text-acc-dark font-bold">{t('notGradedMark')}</span>}
                  </div>
                  <p className="text-dark mb-2">{q.text[lang]}</p>
                  <div className="bg-white rounded-xl p-3 border border-surface2">
                    <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'إجابتك:' : 'Your answer:'}</p>
                    {q.type === 'single_choice' || q.type === 'true_false' ? (
                      <p className="text-dark">{ans.response !== null && q.options ? (q.options[ans.response]?.[lang] || q.options[ans.response]?.ar || '—') : '—'}</p>
                    ) : q.type === 'multiple_choice' ? (
                      <p className="text-dark">{Array.isArray(ans.response) && ans.response.length ? ans.response.map(i => q.options?.[i]?.[lang]).filter(Boolean).join(' | ') : '—'}</p>
                    ) : (
                      <p className="text-dark whitespace-pre-wrap">{ans.response || '—'}</p>
                    )}
                  </div>
                  {q.correctAnswer !== null && q.correctAnswer !== undefined && (
                    <div className="mt-2 bg-em2-50 rounded-xl p-3">
                      <p className="text-xs text-em2 mb-1"><i className="fas fa-check me-1" />{t('correctAnswer')}:</p>
                      {q.type === 'single_choice' || q.type === 'true_false' ? (
                        <p className="text-dark">{q.options?.[q.correctAnswer]?.[lang] || q.options?.[q.correctAnswer]?.ar}</p>
                      ) : q.type === 'multiple_choice' ? (
                        <p className="text-dark">{Array.isArray(q.correctAnswer) ? q.correctAnswer.map(i => q.options?.[i]?.[lang]).filter(Boolean).join(' | ') : '—'}</p>
                      ) : q.type === 'short_answer' ? (
                        <p className="text-dark">{Array.isArray(q.correctAnswer) ? q.correctAnswer.join(' | ') : '—'}</p>
                      ) : null}
                    </div>
                  )}
                  {ans.teacherComment && (
                    <p className="text-xs text-muted mt-2 bg-surface2 rounded p-2">
                      <i className="fas fa-comment-dots me-1" />{ans.teacherComment}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>;
  }

  // ---------- Main view ----------
  return (
    <div className="anim-fade">
      <h2 className="text-xl font-extrabold text-dark mb-6">
        <i className="fas fa-clipboard-question text-pri me-2" />{t('tests')}
      </h2>

      {/* Tabs */}
      <div className="flex gap-2 mb-5 bg-surface rounded-2xl p-1.5 w-fit">
        <button
          onClick={() => setTab('available')}
          className={`px-5 py-2 rounded-xl font-bold text-sm transition-all ${tab === 'available' ? 'bg-white text-pri shadow' : 'text-muted'}`}
        >
          <i className="fas fa-list me-1" />{lang === 'ar' ? 'الاختبارات المتاحة' : 'Available'}
        </button>
        <button
          onClick={() => setTab('mine')}
          className={`px-5 py-2 rounded-xl font-bold text-sm transition-all ${tab === 'mine' ? 'bg-white text-pri shadow' : 'text-muted'}`}
        >
          <i className="fas fa-history me-1" />{t('myAttempts')}
        </button>
      </div>

      {tab === 'available' ? (
        tests.length === 0 ? (
          <div className="card-flat p-10 text-center text-muted">
            <i className="fas fa-clipboard text-3xl mb-3" />
            <p>{t('noTests')}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {tests.map(test => {
              // v53 — السقف الفعلي يشمل المنح الإضافية الممنوحة للطالب
              const allowed = test.attemptsLimit > 0 ? test.attemptsLimit + (test.extraAttempts || 0) : 0;
              const reachedLimit = allowed > 0 && test.attemptsCount >= allowed;
              const hasInProgress = test.attempts.some(a => a.status === 'in_progress');
              return (
                <div key={test.id} className="card p-5">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1 min-w-0">
                      <h4 className="font-extrabold text-dark text-[16px] mb-1">{test.title[lang]}</h4>
                      <p className="text-xs text-muted">
                        <i className="fas fa-book me-1 text-pri" />{test.courseTitle[lang]}
                      </p>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${(test.extraAttempts || 0) > 0 ? 'bg-pri-50 text-pri' : 'bg-em2-50 text-em2'}`}>
                      {test.attemptsCount} / {test.attemptsLimit === 0 ? '∞' : test.attemptsLimit}{(test.extraAttempts || 0) > 0 ? ` +${test.extraAttempts}` : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 text-xs text-muted mb-4">
                    <span><i className="fas fa-clock me-1" />{test.durationMin} {lang === 'ar' ? 'د' : 'min'}</span>
                    <span><i className="fas fa-percent me-1" />{test.passingScore}%</span>
                  </div>
                  <button
                    onClick={() => openTakeTest(test.id)}
                    disabled={reachedLimit && !hasInProgress}
                    className="btn btn-pri w-full"
                  >
                    {reachedLimit && !hasInProgress ? (
                      <><i className="fas fa-lock" />{t('maxAttemptsReached')}</>
                    ) : hasInProgress ? (
                      <><i className="fas fa-play" />{t('resumeAttempt')}</>
                    ) : (
                      <><i className="fas fa-rocket" />{t('takeTest')}</>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )
      ) : (
        attempts.length === 0 ? (
          <div className="card-flat p-10 text-center text-muted">
            <i className="fas fa-history text-3xl mb-3" />
            <p>{t('noAttempts')}</p>
          </div>
        ) : (
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('testTitle')}</th>
                    <th>{t('course')}</th>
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
                      <td className="font-bold text-dark">{a.test.title[lang]}</td>
                      <td className="text-sm">{a.test.courseTitle[lang]}</td>
                      <td>
                        <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${a.status === 'graded' ? 'bg-em2-50 text-em2' : a.status === 'submitted' ? 'bg-acc-50 text-acc-dark' : 'bg-gray-100 text-gray-700'}`}>
                          {a.status === 'graded' ? t('attemptStatusGraded') : a.status === 'submitted' ? t('attemptStatusSubmitted') : t('attemptStatusInProgress')}
                        </span>
                      </td>
                      <td className="font-bold">{a.score} / {a.maxScore}</td>
                      <td className="font-extrabold text-acc">{a.percentage.toFixed(1)}%</td>
                      <td>
                        {a.status === 'graded' ? (
                          <span className={`font-bold ${a.passed ? 'text-em2' : 'text-rose2'}`}>{a.passed ? t('testPassed') : t('testFailed')}</span>
                        ) : <span className="text-muted">—</span>}
                      </td>
                      <td className="text-sm text-muted">{a.submittedAt ? new Date(a.submittedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US') : '—'}</td>
                      <td>
                        <button onClick={() => openAttempt(a)} className="btn btn-ghost btn-sm" disabled={a.status === 'in_progress'}>
                          <i className="fas fa-eye" />{t('view')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}
    </div>
  );
}
