import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';

/**
 * b21 — QuizImportModal
 * «نموذج الاختبار»: المعلم/الأدمن/المالك
 *   1) ينزّل قالب Excel الرسمي (نموذج الأسئلة)
 *   2) يملأ أسئلته فيه (8 أنواع مدعومة)
 *   3) يرفع الملف هنا مع إعدادات الاختبار (الزمن، النجاح، المحاولات،
 *      عدد الأسئلة العشوائية المعروضة للطالب، النشر الفوري، نسخة للبنك)
 * فيُنشأ الاختبار مباشرة ويظهر للطلاب فوراً عند اختيار النشر.
 *
 * Props:
 *   open, onClose
 *   courses        : [{ id, title }] المتاحة
 *   fixedCourseId  : قفل المقرر (عند الاستدعاء من داخل محتوى مقرر)
 *   fixedLessonId  : قفل الدرس (رفع من داخل لوحة درس)
 *   onImported     : (data) => void — { test, imported, bankSaved, published }
 */
export default function QuizImportModal({
  open, onClose, courses = [], fixedCourseId = '', fixedLessonId = '', onImported,
}) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { importQuizFromFile, downloadImportTemplate, getCourseLessons } = useData();

  const [courseId, setCourseId] = useState(fixedCourseId || '');
  const [lessons, setLessons] = useState([]);
  const [lessonId, setLessonId] = useState(fixedLessonId || '');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState(null);
  const [durationMin, setDurationMin] = useState(60);
  const [passingScore, setPassingScore] = useState(50);
  const [attemptsLimit, setAttemptsLimit] = useState(1);
  const [questionCount, setQuestionCount] = useState(0);
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleAnswers, setShuffleAnswers] = useState(false);
  // b24 — نسبة الصعوبة المستهدفة ('' = بلا توجيه)
  const [difficultyPercent, setDifficultyPercent] = useState('');
  const [status, setStatus] = useState('published');
  const [saveToBank, setSaveToBank] = useState(false);
  const [busy, setBusy] = useState(false);

  // إعادة تهيئة عند كل فتح
  useEffect(() => {
    if (open) {
      setCourseId(fixedCourseId || (courses[0]?.id ?? ''));
      setLessonId(fixedLessonId || '');
      setTitle('');
      setFile(null);
      setDurationMin(60);
      setPassingScore(50);
      setAttemptsLimit(1);
      setQuestionCount(0);
      setShuffleQuestions(true);
      setShuffleAnswers(false);
      setDifficultyPercent('');
      setStatus('published');
      setSaveToBank(false);
    }
  }, [open, fixedCourseId, fixedLessonId, courses]);

  // تحميل دروس المقرر المحدد (لربط الاختبار بدرس في مشغّل المقرر)
  const loadLessons = useCallback(async (cid) => {
    if (!cid) { setLessons([]); return; }
    try {
      const list = await getCourseLessons(cid);
      setLessons(list || []);
    } catch {
      setLessons([]);
    }
  }, [getCourseLessons]);

  useEffect(() => {
    if (open) loadLessons(courseId);
  }, [open, courseId, loadLessons]);

  const handleSubmit = async () => {
    if (!courseId) { show(t('fieldRequired'), 'error'); return; }
    if (!file) { show(t('quizImportNoFile'), 'error'); return; }
    setBusy(true);
    try {
      const data = await importQuizFromFile(courseId, file, {
        titleAr: title,
        lessonId: lessonId || '',
        durationMin,
        passingScore,
        attemptsLimit,
        questionCount,
        difficultyPercent: difficultyPercent === '' ? '' : Number(difficultyPercent),
        shuffleQuestions: shuffleQuestions ? '1' : '0',
        shuffleAnswers: shuffleAnswers ? '1' : '0',
        status,
        saveToBank: saveToBank ? '1' : '0',
      });
      const n = data?.imported ?? 0;
      const base = data?.published ? t('quizImportSuccess') : t('quizImportDraftDone');
      const bankPart = data?.bankSaved > 0
        ? (lang === 'ar' ? ` — وُفّرت ${data.bankSaved} نسخة في بنك أسئلتك` : ` — ${data.bankSaved} copies saved to your bank`)
        : '';
      show(`${base} (${n} ${lang === 'ar' ? 'سؤالاً' : 'questions'})${bankPart}`, 'success');
      onImported?.(data);
      onClose?.();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const stepCls = 'w-7 h-7 rounded-full bg-pri text-white flex items-center justify-center text-xs font-black shrink-0';

  return (
    <Modal isOpen={open} onClose={busy ? () => {} : onClose} title={t('quizImportTitle')} size="3xl">
      <div className="space-y-4">

        {/* الخطوات الثلاث */}
        <div className="bg-pri-50 rounded-2xl p-4 border border-pri/20">
          <p className="font-extrabold text-pri text-sm mb-2">
            <i className="fas fa-file-lines me-2" />{t('quizImportIntro')}
          </p>
          <div className="space-y-1.5 text-sm text-dark">
            <p className="flex items-center gap-2"><span className={stepCls}>1</span>{t('quizImportStep1')}</p>
            <p className="flex items-center gap-2"><span className={stepCls}>2</span>{t('quizImportStep2')}</p>
            <p className="flex items-center gap-2"><span className={stepCls}>3</span>{t('quizImportStep3')}</p>
          </div>
          <button onClick={downloadImportTemplate} className="btn btn-acc btn-sm w-full mt-3">
            <i className="fas fa-download" />{t('quizDownloadTemplate')}
          </button>
        </div>

        {/* المقرر والدرس */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {!fixedCourseId ? (
            <div className="field-group">
              <label className="field-label">{t('course')} *</label>
              <select className="field-input" value={courseId} onChange={e => { setCourseId(e.target.value); setLessonId(''); }}>
                <option value="">{t('quizImportChooseCourse')}</option>
                {courses.map(c => (
                  <option key={c.id} value={c.id}>{c.title?.[lang] || c.title?.ar}</option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field-group">
              <label className="field-label">{t('course')}</label>
              <div className="field-input !py-2 bg-surface2 font-bold">
                {courses.find(c => c.id === fixedCourseId)?.title?.[lang] || courses.find(c => c.id === fixedCourseId)?.title?.ar || '—'}
              </div>
            </div>
          )}
          <div className="field-group">
            <label className="field-label">{t('quizImportChooseLesson')}</label>
            <select
              className="field-input"
              value={lessonId}
              disabled={!!fixedLessonId}
              onChange={e => setLessonId(e.target.value)}
            >
              <option value="">{t('quizNoLesson')}</option>
              {lessons.map(l => (
                <option key={l.id} value={l.id}>{l.title?.[lang] || l.title?.ar}</option>
              ))}
            </select>
          </div>
        </div>

        {/* ملف الأسئلة */}
        <div className="field-group">
          <label className="field-label">{t('quizImportFileLbl')} *</label>
          <label className="flex items-center gap-3 bg-surface rounded-2xl border-2 border-dashed border-surface2 p-4 cursor-pointer hover:border-pri transition-colors">
            <div className="w-12 h-12 rounded-2xl bg-em2-50 text-em2 flex items-center justify-center text-xl shrink-0">
              <i className={`fas ${file ? 'fa-file-excel' : 'fa-cloud-arrow-up'}`} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-dark text-sm truncate">
                {file ? file.name : t('quizImportPickFile')}
              </p>
              <p className="text-xs text-muted mt-0.5">xlsx / xls / csv</p>
            </div>
            <span className="btn btn-ghost btn-sm shrink-0"><i className="fas fa-folder-open" />{t('chooseFile')}</span>
            <input type="file" accept=".xlsx,.xls,.csv" className="hidden"
              onChange={e => setFile(e.target.files?.[0] || null)} />
          </label>
        </div>

        {/* إعدادات الاختبار */}
        <div className="bg-surface rounded-2xl p-4 border border-surface2">
          <p className="font-extrabold text-dark text-sm mb-3">
            <i className="fas fa-sliders me-2 text-pri" />{t('quizSettings')}
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
            <div className="field-group md:col-span-2">
              <label className="field-label">{t('quizImportTitleField')}</label>
              <input className="field-input" value={title} onChange={e => setTitle(e.target.value)}
                placeholder={lang === 'ar' ? 'من اسم الملف إن تُرك فارغاً' : 'from filename if left empty'} />
            </div>
            <div className="field-group">
              <label className="field-label">{t('testDuration')}</label>
              <input type="number" min={1} className="field-input" value={durationMin}
                onChange={e => setDurationMin(e.target.value)} />
            </div>
            <div className="field-group">
              <label className="field-label">{t('testPassingScore')}</label>
              <input type="number" min={0} max={100} className="field-input" value={passingScore}
                onChange={e => setPassingScore(e.target.value)} />
            </div>
            <div className="field-group">
              <label className="field-label">{t('testAttemptsLimit')}</label>
              <input type="number" min={0} className="field-input" value={attemptsLimit}
                onChange={e => setAttemptsLimit(e.target.value)} />
            </div>
            <div className="field-group md:col-span-2">
              <label className="field-label text-pri">
                <i className="fas fa-shuffle me-1" />{t('quizShowCount')}
              </label>
              <input type="number" min={0} className="field-input" value={questionCount}
                onChange={e => setQuestionCount(e.target.value)} />
              <p className="text-[11px] text-muted mt-1">{t('quizShowCountHint')}</p>
            </div>
            {/* b24 — نسبة الصعوبة المستهدفة */}
            <div className="field-group md:col-span-2">
              <label className="field-label text-pri">
                <i className="fas fa-gauge-high me-1" />{t('quizDifficultyPercent')}
              </label>
              <input type="number" min={0} max={100} className="field-input" value={difficultyPercent}
                onChange={e => setDifficultyPercent(e.target.value)}
                placeholder={lang === 'ar' ? 'بدون توجيه' : 'no targeting'} />
              <p className="text-[11px] text-muted mt-1">{t('quizDifficultyHintShort')}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4 accent-pri" checked={shuffleQuestions}
                onChange={e => setShuffleQuestions(e.target.checked)} />
              <span className="text-dark font-bold">{t('quizShuffleQuestions')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4 accent-pri" checked={shuffleAnswers}
                onChange={e => setShuffleAnswers(e.target.checked)} />
              <span className="text-dark font-bold">{t('quizShuffleAnswers')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4 accent-pri" checked={saveToBank}
                onChange={e => setSaveToBank(e.target.checked)} />
              <span className="text-dark font-bold">{t('quizSaveToBank')}</span>
            </label>
          </div>
        </div>

        {/* النشر */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[
            { v: 'published', icon: 'fa-rocket', label: t('quizPublishNow'), active: 'bg-em2-50 border-em2 text-em2-dark' },
            { v: 'draft', icon: 'fa-pencil', label: t('quizSaveAsDraft'), active: 'bg-acc-50 border-acc text-acc-dark' },
          ].map(opt => (
            <button key={opt.v} type="button"
              onClick={() => setStatus(opt.v)}
              className={`flex items-center justify-center gap-2 rounded-2xl border-2 py-3 font-extrabold text-sm transition-all ${status === opt.v ? opt.active : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
              <i className={`fas ${opt.icon}`} />{opt.label}
            </button>
          ))}
        </div>

        {/* أزرار */}
        <div className="flex gap-3 pt-2">
          <button onClick={onClose} disabled={busy} className="btn btn-ghost flex-1">{t('cancel')}</button>
          <button onClick={handleSubmit} disabled={busy || !file || !courseId} className="btn btn-pri flex-1">
            {busy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-cloud-arrow-up" />}
            {t('quizImportUpload')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
