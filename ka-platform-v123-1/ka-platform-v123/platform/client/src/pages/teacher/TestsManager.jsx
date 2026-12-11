import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import TestBuilder from './TestBuilder';
import TestResults from './TestResults';
import QuizImportModal from './QuizImportModal';
// v92 — «شاشة بنك الأسئلة» الكاملة بدل النافذة: قائمة بنوك + روابط + حذف بنك/أسئلة
import CourseBankScreen from './CourseBankScreen';

export default function TestsManager() {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  // v68 — تصدير نتائج جميع الاختبارات في صفحة المدرس (نفس آلية الأدمن —
  // الخادم يقصر النطاق تلقائياً على اختبارات هذا المعلم في كل مقرراته)
  const { getAllCourses, getCourseTests, deleteTest, updateTest, exportAllTestResults } = useData();

  const [view, setView] = useState('list'); // 'list' | 'builder' | 'results'
  const [myCourses, setMyCourses] = useState([]);
  const [activeCourseId, setActiveCourseId] = useState('');
  const [tests, setTests] = useState([]);
  const [editingTestId, setEditingTestId] = useState(null);
  const [viewingTestId, setViewingTestId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [delConfirm, setDelConfirm] = useState({ open: false, id: '' });
  // v68 — مؤشر دوران زر تصدير جميع النتائج + قفل منع مزدوج
  const [exportingAll, setExportingAll] = useState(false);
  // b21 — نافذة رفع اختبار من ملف (نموذج)
  const [importOpen, setImportOpen] = useState(false);
  // v92 — شاشة بنك الأسئلة الكاملة (عرض منفصل مثل البناء والنتائج)

  const refreshCourses = useCallback(async () => {
    try {
      const all = await getAllCourses();
      // b7 — المعلم الأساسي أو مشارك في التدريس (كان يتجاهل مقررات التدريس المشترك)
      const mine = all.filter(c => c.teacherId === user.id || (c.teachers || []).some(u => u.id === user.id));
      setMyCourses(mine);
      if (mine.length && !activeCourseId) setActiveCourseId(mine[0].id);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  }, [user.id, getAllCourses, show, t, activeCourseId]);

  const refreshTests = useCallback(async () => {
    if (!activeCourseId) { setTests([]); return; }
    setLoading(true);
    try {
      const list = await getCourseTests(activeCourseId);
      setTests(list);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [activeCourseId, getCourseTests, show, t]);

  useEffect(() => { refreshCourses(); }, [refreshCourses]);
  useEffect(() => { refreshTests(); }, [refreshTests]);

  // v68 — تصدير جميع نتائج اختبارات المعلم: ملف واحد مرتب حسب الاختبار وتاريخه
  // (نفس مسار الأدمن /tests/export-all.xlsx — النطاق محكوم في الخادم: اختبارات المعلم فقط)
  const handleExportAll = async () => {
    if (exportingAll) return;
    setExportingAll(true);
    try {
      await exportAllTestResults({});
      show(lang === 'ar' ? 'تم تنزيل ملف نتائج جميع الاختبارات' : 'All test results file downloaded');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setExportingAll(false);
    }
  };

  const handleAdd = () => { setEditingTestId(null); setView('builder'); };
  const handleEdit = (id) => { setEditingTestId(id); setView('builder'); };
  const handleViewResults = (id) => { setViewingTestId(id); setView('results'); };

  const handleDelete = async () => {
    try {
      await deleteTest(delConfirm.id);
      setDelConfirm({ open: false, id: '' });
      show(t('success'));
      refreshTests();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleToggleStatus = async (test) => {
    const next = test.status === 'published' ? 'closed' : test.status === 'draft' ? 'published' : 'draft';
    try {
      await updateTest(test.id, { status: next });
      show(next === 'published' ? t('testPublished') : next === 'closed' ? t('testClosed') : t('success'));
      refreshTests();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  if (view === 'builder') {
    return <TestBuilder courseId={activeCourseId} testId={editingTestId} onDone={() => { setView('list'); refreshTests(); }} />;
  }
  if (view === 'results') {
    return <TestResults testId={viewingTestId} onDone={() => { setView('list'); refreshTests(); }} />;
  }
  // v92 — شاشة بنك الأسئلة الكاملة (قائمة بنوك + روابط + حذف بنك/أسئلة + إنشاء اختبار)
  if (view === 'bank') {
    return (
      <CourseBankScreen
        courseId={activeCourseId}
        courseTitle={myCourses.find(c => c.id === activeCourseId)?.title?.[lang] || ''}
        onBack={() => setView('list')}
        onImported={() => refreshTests()}
      />
    );
  }

  const statusBadge = (status) => {
    const map = {
      draft: 'bg-gray-100 text-gray-700',
      published: 'bg-em2-50 text-em2',
      closed: 'bg-rose2-50 text-rose2',
    };
    const label = {
      draft: t('testStatusDraft'),
      published: t('testStatusPublished'),
      closed: t('testStatusClosed'),
    }[status] || status;
    return <span className={`px-3 py-1 rounded-full text-xs font-bold ${map[status] || 'bg-gray-100'}`}>{label}</span>;
  };

  return (
    <div className="anim-fade">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
        <h2 className="text-xl font-extrabold text-dark">
          <i className="fas fa-clipboard-question text-pri me-2" />
          {t('manageTests')}
        </h2>
        <div className="flex items-center gap-3 flex-wrap">
          <select
            className="field-input !w-auto !py-2"
            value={activeCourseId}
            onChange={e => setActiveCourseId(e.target.value)}
          >
            {myCourses.length === 0 && <option value="">{t('noTests')}</option>}
            {myCourses.map(c => (
              <option key={c.id} value={c.id}>{c.title[lang]}</option>
            ))}
          </select>
          <button onClick={() => setView('bank')} className="btn btn-ghost border border-surface2" disabled={!activeCourseId} title={t('courseBankTitle')}>
            <i className="fas fa-database" />{t('courseBankBtn')}
          </button>
          <button onClick={() => setImportOpen(true)} className="btn btn-acc" disabled={!activeCourseId}>
            <i className="fas fa-file-excel" />{t('quizImportFile')}
          </button>
          <button onClick={handleAdd} className="btn btn-pri" disabled={!activeCourseId}>
            <i className="fas fa-plus" />{t('addTest')}
          </button>
        </div>
      </div>

      {/* v68 — تصدير جميع نتائج اختبارات المعلم: ملف Excel واحد بثلاث أوراق
          (ملخص لكل اختبار بتاريخه + تفاصيل مجمّعة تحت كل اختبار مرتبة بتاريخ
          التسليم + بيانات التقرير) — يشمل كل اختبارات المعلم في كل مقرراته،
          بنفس آلية شاشة الأدمن تماماً */}
      {myCourses.length > 0 && (
        <div className="card p-4 mb-5 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-sm font-bold text-dark">
              <i className="fas fa-file-excel me-1 text-em2" />
              {lang === 'ar' ? 'تصدير نتائج جميع الاختبارات' : 'Export all test results'}
            </p>
            <p className="text-xs text-muted mt-1">
              {lang === 'ar'
                ? 'ملف Excel واحد لكل اختباراتك في كل المقررات: ملخص لكل اختبار بتاريخه + نتائج كل اختبار مجمّعة تحته مرتبة بتاريخ التسليم.'
                : 'One Excel file for all your tests across courses: a summary per test with its date + attempts grouped under each test, ordered by submission date.'}
            </p>
          </div>
          <button onClick={handleExportAll} disabled={exportingAll} className="btn btn-pri">
            {exportingAll ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-file-download" />}
            {lang === 'ar' ? 'تصدير الكل (Excel)' : 'Export all (Excel)'}
          </button>
        </div>
      )}

      {myCourses.length === 0 ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-info-circle text-3xl mb-3 text-acc" />
          <p className="text-lg">{t('noCoursesYet')}</p>
        </div>
      ) : loading ? (
        <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>
      ) : tests.length === 0 ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-clipboard text-3xl mb-3" />
          <p className="text-lg">{t('noTests')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {tests.map(test => (
            <div key={test.id} className="card p-5">
              <div className="flex items-start justify-between mb-3">
                <div className="flex-1 min-w-0">
                  <h4 className="font-extrabold text-dark text-[16px] mb-1 truncate">{test.title[lang]}</h4>
                  <p className="text-muted text-sm">
                    <i className="fas fa-clock me-1 text-pri" />
                    {test.durationMin} {t('testDuration').includes('دقيقة') ? 'د' : 'min'}
                    <span className="mx-2">•</span>
                    <i className="fas fa-list-ol me-1 text-pri" />{test.questionsCount}
                    <span className="mx-2">•</span>
                    <i className="fas fa-users me-1 text-pri" />{test.attemptsCount}
                  </p>
                  {test.questionCount > 0 && test.questionCount < test.questionsCount && (
                    <p className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-vio-50 text-vio text-[11px] font-extrabold">
                      <i className="fas fa-shuffle" />
                      {lang === 'ar'
                        ? `يظهر للطالب ${test.questionCount} من ${test.questionsCount} عشوائياً`
                        : `Shows ${test.questionCount} of ${test.questionsCount} randomly`}
                    </p>
                  )}
                  {/* b24 — شارة نسبة الصعوبة */}
                  {test.difficultyPercent != null && (
                    <p className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-acc-50 text-acc-dark text-[11px] font-extrabold">
                      <i className="fas fa-gauge-high" />
                      {lang === 'ar' ? `صعوبة ${test.difficultyPercent}%` : `${test.difficultyPercent}% difficulty`}
                    </p>
                  )}
                  {/* v34 — شارة السحب التلقائي عند فتح الاختبار للطالب */}
                  {test.bankDraw && (
                    <p className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-em2-50 text-em2 text-[11px] font-extrabold"
                      title={(test.bankChapters || []).join('، ')}>
                      <i className="fas fa-bolt" />
                      {lang === 'ar'
                        ? `سحب تلقائي عند الفتح${test.bankCount > 0 ? ` (${test.bankCount} سؤالاً)` : ''}`
                        : `Auto-draw at open${test.bankCount > 0 ? ` (${test.bankCount} questions)` : ''}`}
                    </p>
                  )}
                  {/* v35 — شارة ملف النتائج على التخزين السحابي */}
                  {test.resultsUrl && (
                    <p className="mt-1 inline-flex items-center gap-1.5">
                      <a href={test.resultsUrl} target="_blank" rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-pri-50 text-pri text-[11px] font-extrabold hover:bg-pri hover:text-white transition-colors"
                        title={t('resultsCloudTitle')}>
                        <i className="fas fa-file-csv" />
                        {lang === 'ar' ? 'النتائج على التخزين السحابي' : 'Results on cloud storage'}
                      </a>
                    </p>
                  )}
                </div>
                {statusBadge(test.status)}
              </div>
              <div className="flex items-center gap-2 flex-wrap mt-4">
                <button onClick={() => handleViewResults(test.id)} className="btn btn-acc btn-sm flex-1" disabled={test.attemptsCount === 0}>
                  <i className="fas fa-chart-bar" />{t('testResults')}
                </button>
                <button onClick={() => handleEdit(test.id)} className="btn btn-pri btn-sm">
                  <i className="fas fa-pen" />
                </button>
                <button onClick={() => handleToggleStatus(test)} className="btn btn-ghost btn-sm" title={test.status === 'draft' ? t('publishTest') : test.status === 'published' ? t('closeTest') : t('publishTest')}>
                  <i className={`fas ${test.status === 'published' ? 'fa-lock' : 'fa-rocket'}`} />
                </button>
                <button onClick={() => setDelConfirm({ open: true, id: test.id })} className="btn btn-danger btn-sm">
                  <i className="fas fa-trash" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* b21 — نافذة رفع اختبار من ملف (نموذج) */}
      <QuizImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        courses={myCourses}
        fixedCourseId={activeCourseId}
        onImported={() => refreshTests()}
      />

      {/* v92 — نافذة بنك أسئلة المقرر أُستبدلت بالشاشة الكاملة أعلاه (view === 'bank') */}

      {/* Delete confirm */}
      {delConfirm.open && (
        <div className="fixed inset-0 bg-dark/50 backdrop-blur-sm z-50 flex items-center justify-center p-6" onClick={() => setDelConfirm({ open: false, id: '' })}>
          <div className="bg-white rounded-3xl p-8 max-w-md w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-rose2-50 flex items-center justify-center">
                <i className="fas fa-exclamation-triangle text-rose2 text-2xl" />
              </div>
              <p className="text-dark font-bold mb-6">{t('confirmDel')}</p>
              <div className="flex gap-3">
                <button onClick={() => setDelConfirm({ open: false, id: '' })} className="btn btn-ghost flex-1">{t('no')}</button>
                <button onClick={handleDelete} className="btn btn-danger flex-1">{t('yes')}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
