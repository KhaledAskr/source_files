import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';

/**
 * v32 — CourseBankModal: بنك أسئلة المقرر
 * «ملف بنك أسئلة واحد لكل المقرر، والبرنامج يختار الأسئلة لكل اختبار
 *  حسب الشابتر الذي يغطيه السؤال والمسجل في عمود الأكسل (category)»
 *
 * تبويب «البنك»:
 *   - رفع/تحديث ملف البنك (نفس القالب المرجعي 7 أعمدة — الشابتر في category)
 *   - وضع الاستبدال (افتراضي) أو الإضافة
 *   - ملخص الشابتير (اسم الشابتر + عدد أسئلته) + مسح البنك/شابتر
 * تبويب «إنشاء اختبار»:
 *   - اختيار الشابتير (أو كلها) + عدد الأسئلة المسحوبة + نسبة الصعوبة
 *   - إعدادات الاختبار (عنوان/زمن/نجاح/محاولات/عدد المعروض للطالب/نشر)
 *   - ينشئ الاختبار فوراً بأسئلة مسحوبة عشوائياً من البنك
 *
 * Props:
 *   open, onClose
 *   courseId    : مقرر ثابت (يُفتح من شاشة الاختبارات بمقرر محدد)
 *   courseTitle : عنوان المقرر للعرض
 *   onImported  : (data) => void — بعد إنشاء اختبار من البنك { test, imported, ... }
 */
export default function CourseBankModal({ open, onClose, courseId = '', courseTitle = '', onImported }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const {
    getCourseBank, createTestFromBank, downloadImportTemplate,
    // v35 — المصدر الخارجي + المعاينة الصفحية
    linkCourseBankSource, uploadCourseBankSource,
    refreshCourseBankSource, deleteCourseBankSource, getCourseBankQuestions,
  } = useData();

  const [tab, setTab] = useState('bank'); // 'bank' | 'create'
  const [summary, setSummary] = useState({ origin: 'none', total: 0, chapters: [], source: null });
  const [loading, setLoading] = useState(false);

  // v35 — ربط/إدارة المصدر الخارجي
  const [srcUrl, setSrcUrl] = useState('');
  const [srcBusy, setSrcBusy] = useState(false);
  const [unlinkConfirm, setUnlinkConfirm] = useState(false);

  // v35 — معاينة صفحية خفيفة للأسئلة (بدون تحميل كامل)
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPage, setPreviewPage] = useState(1);
  const [previewChapter, setPreviewChapter] = useState('');
  const [previewQ, setPreviewQ] = useState('');
  const [previewData, setPreviewData] = useState({ questions: [], filtered: 0, pageSize: 10 });
  const [previewBusy, setPreviewBusy] = useState(false);

  // رفع البنك (ملف يُخزّن على التخزين السحابي)
  const [file, setFile] = useState(null);

  // إنشاء اختبار
  const [selectedChapters, setSelectedChapters] = useState([]); // [] = كل الشابتير
  const [pickCount, setPickCount] = useState(0);
  const [title, setTitle] = useState('');
  const [durationMin, setDurationMin] = useState(60);
  const [passingScore, setPassingScore] = useState(50);
  const [attemptsLimit, setAttemptsLimit] = useState(1);
  const [questionCount, setQuestionCount] = useState(0);
  const [difficultyPercent, setDifficultyPercent] = useState('');
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleAnswers, setShuffleAnswers] = useState(false);
  const [status, setStatus] = useState('published');
  const [busy, setBusy] = useState(false);

  const refreshSummary = useCallback(async (cid) => {
    if (!cid) return;
    setLoading(true);
    try {
      const data = await getCourseBank(cid);
      setSummary({
        origin: data?.origin || 'none',
        total: data?.total || 0,
        chapters: data?.chapters || [],
        source: data?.source || null,
      });
    } catch {
      setSummary({ origin: 'none', total: 0, chapters: [], source: null });
    } finally {
      setLoading(false);
    }
  }, [getCourseBank]);

  // v35 — تحميل المعاينة الصفحية (10/صفحة) من الخادم بلا تحميل كامل
  const loadPreview = useCallback(async (cid, page, chapter, q) => {
    if (!cid) return;
    setPreviewBusy(true);
    try {
      const data = await getCourseBankQuestions(cid, { page, pageSize: 10, chapter: chapter || undefined, q: q || undefined });
      setPreviewData({ questions: data?.questions || [], filtered: data?.filtered || 0, pageSize: data?.pageSize || 10 });
    } catch {
      setPreviewData({ questions: [], filtered: 0, pageSize: 10 });
    } finally {
      setPreviewBusy(false);
    }
  }, [getCourseBankQuestions]);

  // إعادة تهيئة عند كل فتح
  useEffect(() => {
    if (open && courseId) {
      setTab('bank');
      setFile(null);
      setSrcUrl('');
      setUnlinkConfirm(false);
      setSelectedChapters([]);
      setPickCount(0);
      setTitle('');
      setDurationMin(60);
      setPassingScore(50);
      setAttemptsLimit(1);
      setQuestionCount(0);
      setDifficultyPercent('');
      setShuffleQuestions(true);
      setShuffleAnswers(false);
      setStatus('published');
      setPreviewOpen(false);
      setPreviewPage(1);
      setPreviewChapter('');
      setPreviewQ('');
      refreshSummary(courseId);
    }
  }, [open, courseId, refreshSummary]);

  const chapterCountOf = (ch) => summary.chapters.find(c => c.chapter === ch)?.count || 0;
  const poolOfSelection = selectedChapters.length
    ? selectedChapters.reduce((s, ch) => s + chapterCountOf(ch), 0)
    : summary.total;

  // v35 — ربط المصدر الخارجي (Drive/رابط مباشر)
  const handleLinkSource = async () => {
    if (!srcUrl.trim()) { show(t('bankSourceUrlRequired'), 'error'); return; }
    setSrcBusy(true);
    try {
      const data = await linkCourseBankSource(courseId, srcUrl.trim());
      show(lang === 'ar'
        ? `تم ربط ملف البنك — ${data.total} سؤالاً من الملف الخارجي (بلا تخزين في قاعدة البيانات)`
        : `Bank file linked — ${data.total} questions from the external file (no database storage)`, 'success');
      setSrcUrl('');
      await refreshSummary(courseId);
    } catch (err) {
      const e = err.response?.data || {};
      show(e.ar || e.en || e.error || t('error'), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // v35 — رفع الملف ليُخزّن على التخزين السحابي كمصدر خارجي
  const handleUploadSource = async () => {
    if (!file) { show(t('quizImportNoFile'), 'error'); return; }
    setSrcBusy(true);
    try {
      const data = await uploadCourseBankSource(courseId, file);
      show(lang === 'ar'
        ? `رُفع ملف البنك إلى التخزين السحابي — ${data.total} سؤالاً`
        : `Bank file uploaded to cloud storage — ${data.total} questions`, 'success');
      setFile(null);
      await refreshSummary(courseId);
    } catch (err) {
      const e = err.response?.data || {};
      show(e.ar || e.en || e.error || t('error'), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // v35 — إعادة جلب الملف الخارجي بعد تعديله على Drive
  const handleRefreshSource = async () => {
    setSrcBusy(true);
    try {
      const data = await refreshCourseBankSource(courseId);
      show(lang === 'ar' ? `تحديث الملف الخارجي — ${data.total} سؤالاً` : `External file refreshed — ${data.total} questions`, 'success');
      await refreshSummary(courseId);
    } catch (err) {
      const e = err.response?.data || {};
      show(e.ar || e.en || e.error || t('error'), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // v35 — فصل المصدر الخارجي
  const handleUnlinkSource = async () => {
    setSrcBusy(true);
    try {
      await deleteCourseBankSource(courseId);
      show(lang === 'ar' ? 'فُصل المصدر الخارجي' : 'External source unlinked', 'success');
      setUnlinkConfirm(false);
      await refreshSummary(courseId);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  const toggleChapter = (ch) => {
    setSelectedChapters(prev => prev.includes(ch) ? prev.filter(x => x !== ch) : [...prev, ch]);
  };

  const handleCreate = async () => {
    if (poolOfSelection === 0) { show(t('courseBankEmptySelection'), 'error'); return; }
    setBusy(true);
    try {
      const data = await createTestFromBank(courseId, {
        titleAr: title,
        chapters: selectedChapters,
        pickCount,
        durationMin,
        passingScore,
        attemptsLimit,
        questionCount,
        difficultyPercent: difficultyPercent === '' ? '' : Number(difficultyPercent),
        shuffleQuestions,
        shuffleAnswers,
        status,
      });
      const base = data?.published ? t('courseBankTestCreated') : t('courseBankTestDraft');
      show(`${base} (${data.imported} ${lang === 'ar' ? 'سؤالاً من' : 'questions from'} ${data.bankTotal})`, 'success');
      onImported?.(data);
      onClose?.();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const tabBtn = (id, icon, label) => (
    <button type="button" onClick={() => setTab(id)}
      className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold transition-colors ${tab === id ? 'bg-pri text-white' : 'bg-surface2 text-muted hover:text-dark'}`}>
      <i className={`fas ${icon}`} />{label}
    </button>
  );

  return (
    <Modal isOpen={open} onClose={busy ? () => {} : onClose} title={t('courseBankTitle')} size="3xl">
      <div className="space-y-4">

        {/* رأس: المقرر + التبويبان */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-pri-50 text-pri flex items-center justify-center shrink-0"><i className="fas fa-database" /></span>
            <div className="min-w-0">
              <p className="text-xs text-muted">{t('course')}</p>
              <p className="font-extrabold text-dark text-sm truncate">{courseTitle || '—'}</p>
            </div>
          </div>
          <div className="flex gap-2">
            {tabBtn('bank', 'fa-cloud-arrow-up', t('courseBankTabBank'))}
            {tabBtn('create', 'fa-wand-magic-sparkles', t('courseBankTabCreate'))}
          </div>
        </div>

        {tab === 'bank' && (
          <>
            {/* v35 — بطاقة المصدر الخارجي: ربط Drive / رابط مباشر / رفع سحابي */}
            <div className="bg-pri-50 rounded-2xl p-4 border border-pri/20">
              <p className="font-extrabold text-pri text-sm mb-1">
                <i className="fab fa-google-drive me-2" />{t('bankSourceTitle')}
              </p>
              <p className="text-xs text-muted mb-3">{t('bankSourceHint')}</p>

              {/* حالة المصدر المرتبط */}
              {summary.source && (
                <div className={`rounded-xl border p-3 mb-3 ${summary.source.status === 'ready' ? 'bg-white border-em2/40' : 'bg-white border-rose2/40'}`}>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${summary.source.kind === 'drive' ? 'bg-em2-50 text-em2' : 'bg-acc-50 text-acc'}`}>
                        <i className={`fab ${summary.source.kind === 'drive' ? 'fa-google-drive' : 'fa-link'} text-sm`} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-dark truncate">
                          {summary.source.fileName || t('bankSourceUntitled')}
                          {summary.source.status !== 'ready' && <span className="text-rose2"> — {t('bankSourceErrorState')}</span>}
                        </p>
                        <p className="text-[11px] text-muted">
                          {summary.source.kind === 'drive' ? t('bankSourceKindDrive') : summary.source.kind === 'file' ? t('bankSourceKindFile') : t('bankSourceKindUrl')}
                          {' · '}{t('bankSourceUpdated')}: {summary.source.updatedAt ? new Date(summary.source.updatedAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB') : '—'}
                          {summary.source.lastError && <span className="block text-rose2">{summary.source.lastError}</span>}
                        </p>
                      </div>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <button onClick={handleRefreshSource} disabled={srcBusy} className="btn btn-ghost btn-sm" title={t('bankSourceRefreshHint')}>
                        <i className={`fas fa-arrows-rotate ${srcBusy ? 'fa-spin' : ''}`} />{t('bankSourceRefresh')}
                      </button>
                      {unlinkConfirm ? (
                        <>
                          <button onClick={handleUnlinkSource} disabled={srcBusy} className="btn btn-danger btn-sm">{t('yes')}</button>
                          <button onClick={() => setUnlinkConfirm(false)} className="btn btn-ghost btn-sm">{t('no')}</button>
                        </>
                      ) : (
                        <button onClick={() => setUnlinkConfirm(true)} className="btn btn-ghost btn-sm text-rose2">
                          <i className="fas fa-link-slash" />{t('bankSourceUnlink')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ربط برابط */}
              <div className="flex gap-2 items-stretch">
                <div className="flex-1 min-w-0 relative">
                  <i className="fas fa-link absolute top-1/2 -translate-y-1/2 start-3 text-muted text-sm" />
                  <input dir="ltr" className="field-input !ps-9" placeholder={t('bankSourceUrlPlaceholder')}
                    value={srcUrl} onChange={e => setSrcUrl(e.target.value)} />
                </div>
                <button onClick={handleLinkSource} disabled={srcBusy || !srcUrl.trim()} className="btn btn-pri shrink-0">
                  {srcBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-link" />}
                  {t('bankSourceLinkBtn')}
                </button>
              </div>
              <p className="text-[11px] text-muted mt-2">
                {t('bankSourceUrlHelp')}
                <button type="button" onClick={downloadImportTemplate} className="text-pri font-bold hover:underline ms-2">
                  <i className="fas fa-download me-1" />{t('quizDownloadTemplate')}
                </button>
              </p>

              {/* أو رفع الملف (يُخزَّن سحابياً) */}
              <div className="flex items-center gap-3 mt-3 bg-white rounded-2xl border-2 border-dashed border-surface2 p-3">
                <div className="w-9 h-9 rounded-xl bg-em2-50 text-em2 flex items-center justify-center text-base shrink-0">
                  <i className={`fas ${file ? 'fa-file-excel' : 'fa-cloud-arrow-up'}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-dark text-xs truncate">{file ? file.name : t('bankSourcePickFile')}</p>
                  <p className="text-[11px] text-muted mt-0.5">xlsx / xls / csv — {t('bankSourceUploadNote')}</p>
                </div>
                <span className="btn btn-ghost btn-sm shrink-0"><i className="fas fa-folder-open" />{t('chooseFile')}</span>
                <input type="file" accept=".xlsx,.xls,.csv" className="hidden"
                  onChange={e => setFile(e.target.files?.[0] || null)} />
              </div>
              <div className="flex justify-end mt-2">
                <button onClick={handleUploadSource} disabled={srcBusy || !file} className="btn btn-pri btn-sm">
                  {srcBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-cloud-arrow-up" />}
                  {t('bankSourceUploadBtn')}
                </button>
              </div>
            </div>

            {/* الملخص (origin-aware) + المعاينة الصفحية */}
            <div className="bg-surface rounded-2xl p-4 border border-surface2">
              <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                <p className="font-extrabold text-dark text-sm">
                  <i className="fas fa-layer-group me-2 text-acc" />
                  {t('courseBankSummary')} — <span className="text-pri">{summary.total} {lang === 'ar' ? 'سؤالاً' : 'questions'}</span>
                  {summary.origin === 'external' && (
                    <span className="ms-2 inline-flex items-center gap-1 text-[10px] font-black text-em2 bg-em2-50 rounded-lg px-2 py-0.5">
                      <i className="fas fa-cloud" />{t('bankOriginExternal')}
                    </span>
                  )}
                </p>
                {summary.total > 0 && (
                  <button onClick={() => { setPreviewOpen(v => !v); if (!previewOpen) { setPreviewPage(1); loadPreview(courseId, 1, previewChapter, previewQ); } }} className="btn btn-ghost btn-sm">
                    <i className={`fas ${previewOpen ? 'fa-eye-slash' : 'fa-eye'}`}/>{t('bankPreviewBtn')}
                  </button>
                )}
              </div>
              {loading ? (
                <div className="text-center py-6"><i className="fas fa-spinner fa-spin text-pri text-xl" /></div>
              ) : summary.total === 0 ? (
                <p className="text-muted text-sm text-center py-6">{t('courseBankEmpty')}</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {summary.chapters.map(c => (
                      <span key={c.chapter || '_none'} className="inline-flex items-center gap-2 bg-white border border-surface2 rounded-xl px-3 py-1.5 text-sm">
                        <i className="fas fa-bookmark text-acc text-xs" />
                        <span className="font-bold text-dark">{c.chapter || t('courseBankNoChapter')}</span>
                        <span className="bg-pri-50 text-pri text-xs font-black rounded-lg px-2 py-0.5">{c.count}</span>
                      </span>
                    ))}
                  </div>

                  {/* v35 — المعاينة الصفحية */}
                  {previewOpen && (
                    <div className="mt-4 border-t border-surface2 pt-3">
                      <div className="flex gap-2 flex-wrap mb-3">
                        <select className="field-input !w-auto text-xs" value={previewChapter}
                          onChange={e => { setPreviewChapter(e.target.value); setPreviewPage(1); loadPreview(courseId, 1, e.target.value, previewQ); }}>
                          <option value="">{t('courseBankAllChapters')}</option>
                          {summary.chapters.map(c => (
                            <option key={c.chapter || '_none'} value={c.chapter || ''}>{c.chapter || t('courseBankNoChapter')} ({c.count})</option>
                          ))}
                        </select>
                        <input className="field-input !w-44 text-xs" placeholder={t('bankPreviewSearch')} value={previewQ}
                          onChange={e => setPreviewQ(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') { setPreviewPage(1); loadPreview(courseId, 1, previewChapter, previewQ); } }} />
                        <button onClick={() => { setPreviewPage(1); loadPreview(courseId, 1, previewChapter, previewQ); }} className="btn btn-ghost btn-sm">
                          <i className="fas fa-search" />
                        </button>
                      </div>
                      {previewBusy ? (
                        <div className="text-center py-4"><i className="fas fa-spinner fa-spin text-pri" /></div>
                      ) : previewData.questions.length === 0 ? (
                        <p className="text-muted text-xs text-center py-4">{t('bankPreviewEmpty')}</p>
                      ) : (
                        <div className="space-y-2">
                          {previewData.questions.map(q => (
                            <div key={q.id} className="flex items-start gap-2 bg-white border border-surface2 rounded-xl px-3 py-2">
                              <span className="text-[10px] font-black text-pri bg-pri-50 rounded-lg px-1.5 py-0.5 shrink-0 mt-0.5">{q.chapter || t('courseBankNoChapter')}</span>
                              <p className="text-xs text-dark flex-1 min-w-0 line-clamp-2">{q.text?.ar || q.text?.en}</p>
                              <span className="text-[10px] text-muted shrink-0">{q.type}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between mt-3">
                        <p className="text-[11px] text-muted">{t('bankPreviewCount')}: {previewData.filtered}</p>
                        <div className="flex gap-2 items-center">
                          <button onClick={() => { const p = Math.max(1, previewPage - 1); setPreviewPage(p); loadPreview(courseId, p, previewChapter, previewQ); }}
                            disabled={previewPage <= 1 || previewBusy} className="btn btn-ghost btn-sm"><i className="fas fa-chevron-right" /></button>
                          <span className="text-xs font-black text-dark">{previewPage}</span>
                          <button onClick={() => { const p = previewPage + 1; setPreviewPage(p); loadPreview(courseId, p, previewChapter, previewQ); }}
                            disabled={previewBusy || previewPage * previewData.pageSize >= previewData.filtered} className="btn btn-ghost btn-sm"><i className="fas fa-chevron-left" /></button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {tab === 'create' && (
          <>
            {/* الشابتير */}
            <div className="bg-surface rounded-2xl p-4 border border-surface2">
              <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                <p className="font-extrabold text-dark text-sm">
                  <i className="fas fa-list-check me-2 text-pri" />{t('courseBankPickChapters')}
                </p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setSelectedChapters([])}
                    className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors ${selectedChapters.length === 0 ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                    {t('courseBankAllChapters')}
                  </button>
                  {summary.chapters.length > 0 && (
                    <button type="button" onClick={() => setSelectedChapters(summary.chapters.map(c => c.chapter).filter(Boolean))}
                      className="px-3 py-1 rounded-lg text-xs font-bold border bg-white border-surface2 text-muted hover:border-pri transition-colors">
                      {t('courseBankSelectByChapter')}
                    </button>
                  )}
                </div>
              </div>
              {summary.total === 0 ? (
                <p className="text-muted text-sm text-center py-6">{t('courseBankCreateEmptyHint')}</p>
              ) : (
                <div className="flex flex-wrap gap-2 mb-3">
                  {summary.chapters.map(c => {
                    const on = selectedChapters.includes(c.chapter);
                    return (
                      <button key={c.chapter || '_none'} type="button" onClick={() => toggleChapter(c.chapter)}
                        className={`inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm border transition-colors ${on ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-dark hover:border-pri'}`}>
                        <i className={`fas ${on ? 'fa-square-check' : 'fa-square'} text-xs`} />
                        {c.chapter || t('courseBankNoChapter')}
                        <span className={`text-xs font-black rounded-lg px-2 py-0.5 ${on ? 'bg-white/20' : 'bg-pri-50 text-pri'}`}>{c.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="text-xs text-muted">
                {t('courseBankPoolSize')}: <span className="font-black text-pri">{poolOfSelection}</span>
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
                <div className="field-group !mb-0">
                  <label className="field-label text-pri"><i className="fas fa-cubes-stacked me-1" />{t('courseBankPickCount')}</label>
                  <input type="number" min={0} max={poolOfSelection} className="field-input" value={pickCount}
                    onChange={e => setPickCount(e.target.value)} />
                  <p className="text-[11px] text-muted mt-1">{t('courseBankPickCountHint')}</p>
                </div>
                <div className="field-group !mb-0">
                  <label className="field-label text-pri"><i className="fas fa-gauge-high me-1" />{t('quizDifficultyPercent')}</label>
                  <input type="number" min={0} max={100} className="field-input" value={difficultyPercent}
                    onChange={e => setDifficultyPercent(e.target.value)}
                    placeholder={lang === 'ar' ? 'بدون توجيه' : 'no targeting'} />
                  <p className="text-[11px] text-muted mt-1">{t('quizDifficultyHintShort')}</p>
                </div>
              </div>
              {/* v34 — الاختبار يُنشأ بوضع السحب التلقائي عند فتح الطالب */}
              <p className="text-[11px] mt-3 text-em2 font-bold bg-em2-50 border border-em2/40 rounded-xl px-3 py-2">
                <i className="fas fa-bolt me-1" />
                {lang === 'ar'
                  ? 'يُنشأ الاختبار بوضع «السحب التلقائي عند الفتح»: يختار البرنامج لكل طالب أسئلته من الشابتير المختارة لحظة فتحه للاختبار — سحباً جديداً لكل طالب/محاولة.'
                  : 'The test is created in "auto-draw at open" mode: the program picks each student\'s questions from the selected chapters the moment they open the test — a fresh draw per student/attempt.'}
              </p>
            </div>

            {/* إعدادات الاختبار */}
            <div className="bg-surface rounded-2xl p-4 border border-surface2">
              <p className="font-extrabold text-dark text-sm mb-3">
                <i className="fas fa-sliders me-2 text-pri" />{t('quizSettings')}
              </p>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-3">
                <div className="field-group col-span-2 md:col-span-3">
                  <label className="field-label">{t('quizImportTitleField')}</label>
                  <input className="field-input" value={title} onChange={e => setTitle(e.target.value)}
                    placeholder={lang === 'ar' ? 'مثال: اختبار الفصل الأول' : 'e.g. Chapter 1 test'} />
                </div>
                <div className="field-group">
                  <label className="field-label">{t('testDuration')}</label>
                  <input type="number" min={1} className="field-input" value={durationMin} onChange={e => setDurationMin(e.target.value)} />
                </div>
                <div className="field-group">
                  <label className="field-label">{t('testPassingScore')}</label>
                  <input type="number" min={0} max={100} className="field-input" value={passingScore} onChange={e => setPassingScore(e.target.value)} />
                </div>
                <div className="field-group">
                  <label className="field-label">{t('testAttemptsLimit')}</label>
                  <input type="number" min={0} className="field-input" value={attemptsLimit} onChange={e => setAttemptsLimit(e.target.value)} />
                </div>
                <div className="field-group md:col-span-2">
                  <label className="field-label">{t('quizShowCount')}</label>
                  <input type="number" min={0} className="field-input" value={questionCount} onChange={e => setQuestionCount(e.target.value)} />
                  <p className="text-[11px] text-muted mt-1">{t('quizShowCountHint')}</p>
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

            <button onClick={handleCreate} disabled={busy || summary.total === 0 || poolOfSelection === 0} className="btn btn-pri w-full">
              {busy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-wand-magic-sparkles" />}
              {t('courseBankCreateBtn')}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
