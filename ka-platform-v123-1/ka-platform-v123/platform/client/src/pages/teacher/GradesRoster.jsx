import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';
import InputField from '../../components/InputField';
// v23 — تقارير الطباعة/PDF (كشف كامل + تقرير فردي لكل طالب)
import { printGradesRoster, printStudentGradeReport, gradeLabel } from '../../utils/printReport';

/**
 * v23 — كشف درجات المقرر (شاشة المعلم — داخل مدير محتوى المقرر)
 *
 * قائمة الطلاب المنضمين للمقرر مع أعمدة أنشطة التقييم:
 *   أعمال السنة / الميد ترم / العملي / اختبارات دورية / أنشطة يضيفها المعلم.
 *   - تعديل أي خلية مباشرة ثم «حفظ التغييرات» (دفعات PUT مع تعقب الخلايا المعدلة)
 *   - إضافة/تسمية/تعديل الدرجة النهائية/حذف أي نشاط
 *   - تصدير التقرير الكامل ملف Excel (xlsx) للمعلم
 *   - طباعة/حفظ PDF: كشف شامل + تقرير رسمي لكل طالب
 */

const fmtNum = (n) => {
  if (n === null || n === undefined || n === '') return '—';
  return String(Math.round(Number(n) * 100) / 100);
};

// v57 — صيغ ملفات رفع الدرجات المقبولة
const IMPORT_ACCEPT = '.xlsx,.xls,.xlsm,.csv,.docx';

// v59 — مفتاح عمود التكليف (مطابق لمنطق الخادم — يسامح الخطأ الرسمي Assginment)
const assignmentNumberOf = (name) => {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const fixed = s.startsWith('assginment') ? `assignment${s.slice(10)}` : s;
  const m = fixed.match(/^assignment(\d+)$/);
  return m ? parseInt(m[1], 10) : null;
};

export default function GradesRoster({ course }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { user } = useAuth();
  const {
    getCourseGrades, addGradeColumn, updateGradeColumn, deleteGradeColumn,
    saveGradeEntries, exportCourseGrades, importCourseGrades,
  } = useData();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [roster, setRoster] = useState({ students: [], columns: [], entries: [] });
  // scores: خريطة "studentId|columnId" → درجة محفوظة
  const [scores, setScores] = useState({});
  // dirty: خلايا معدلة لم تُحفظ — "studentId|columnId" → قيمة نصية (كما يكتبها المعلم)
  const [dirty, setDirty] = useState({});
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  // مودال إضافة/تعديل نشاط + تأكيد الحذف
  const [colModal, setColModal] = useState({ open: false, mode: 'add', data: null });
  const [colForm, setColForm] = useState({ name: '', maxScore: '', includeInTotal: true });
  const [colBusy, setColBusy] = useState(false);
  const [delConfirm, setDelConfirm] = useState({ open: false, col: null });
  // v57 — رفع درجات من ملف (أكسل/وورد) + نتيجة الاستيراد
  const importFileRef = useRef(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  // زر الإجباري: تعقب مغادرة الصفحة بتعديلات غير محفوظة
  useEffect(() => {
    const hasDirty = Object.keys(dirty).length > 0;
    const onBeforeUnload = (e) => {
      if (hasDirty) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const teacherName = user ? (lang === 'ar' ? user.nameAr : (user.nameEn || user.nameAr)) : '';
  const courseTitle = lang === 'ar' ? course.title?.ar : (course.title?.en || course.title?.ar);

  const refresh = useCallback(async () => {
    if (!course?.id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await getCourseGrades(course.id);
      setRoster({
        students: data.students || [],
        columns: data.columns || [],
        entries: data.entries || [],
        // v56 — درجات الأعمدة التلقائية (اختبارات الدروس) بمقياس العمود
        autoScores: data.autoScores || [],
        // v59 — قيم عمود المتوسط الافتراضي «ave Assignments»
        aveScores: data.aveScores || [],
        // v39 — درجات الاختبارات التلقائية (عادية + اختبارات الدروس من محتويات المقرر)
        tests: data.tests || [],
        testScores: data.testScores || [],
      });
      const map = {};
      for (const g of data.entries || []) map[`${g.studentId}|${g.columnId}`] = g.score;
      setScores(map);
      setDirty({});
    } catch (err) {
      console.error('Grades load failed:', err);
      setLoadError(err.response?.data?.error || err.message || 'error');
    } finally {
      setLoading(false);
    }
  }, [course?.id, getCourseGrades]);

  useEffect(() => { refresh(); }, [refresh]);

  const key = (sid, cid) => `${sid}|${cid}`;

  // القيمة الحالية للخلية (المعدلة أو المحفوظة)
  const cellValue = (sid, cid) => {
    const k = key(sid, cid);
    if (k in dirty) return dirty[k];
    const v = scores[k];
    return v === null || v === undefined ? '' : String(v);
  };

  const setCell = (sid, cid, raw) => {
    const k = key(sid, cid);
    const saved = scores[k];
    const savedStr = saved === null || saved === undefined ? '' : String(saved);
    setDirty((prev) => {
      const next = { ...prev };
      if (raw === savedStr) delete next[k]; else next[k] = raw;
      return next;
    });
  };

  const dirtyCount = useMemo(() => Object.keys(dirty).length, [dirty]);

  const filteredStudents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return roster.students;
    return roster.students.filter((s) => (
      (s.nameAr || '').toLowerCase().includes(q)
      || (s.nameEn || '').toLowerCase().includes(q)
      || (s.username || '').toLowerCase().includes(q)
      || (s.email || '').toLowerCase().includes(q)
    ));
  }, [roster.students, query]);

  // v39 — خريطة أفضل محاولة لكل (طالب × اختبار) لقسم درجات الاختبارات التلقائي
  const testScoreMap = useMemo(() => {
    const m = new Map();
    for (const s of roster.testScores || []) m.set(`${s.studentId}|${s.testId}`, s);
    return m;
  }, [roster.testScores]);

  // v56 — اختبارات المقرر المستقلة فقط (غير المرتبطة بدرس):
  // اختبارات الدروس أصبح لها أعمدة تلقائية في كشف الدرجات نفسه
  const standaloneTests = useMemo(
    () => (roster.tests || []).filter((ts) => !ts.isLessonQuiz),
    [roster.tests],
  );

  // v56 — خريطة درجات الأعمدة التلقائية (اختبارات الدروس): "studentId|columnId" → {score, percentage}
  const autoScoreMap = useMemo(() => {
    const m = new Map();
    for (const a of roster.autoScores || []) m.set(`${a.studentId}|${a.columnId}`, a);
    return m;
  }, [roster.autoScores]);

  // v59 — خريطة قيم عمود المتوسط الافتراضي: studentId → score
  const aveScoreMap = useMemo(() => {
    const m = new Map();
    for (const a of roster.aveScores || []) m.set(a.studentId, a.score);
    return m;
  }, [roster.aveScores]);

  // v56 — القيمة العددية للخلية (متوسط افتراضي / تلقائية من أفضل محاولة أو يدوية) — null = فارغة
  const cellNum = (sid, c) => {
    if (c.virtualAve) {
      const v = aveScoreMap.get(sid);
      return v === null || v === undefined ? null : Number(v);
    }
    if (c.auto) {
      const a = autoScoreMap.get(`${sid}|${c.id}`);
      return a ? Number(a.score) : null;
    }
    const raw = cellValue(sid, c.id);
    return raw === '' ? null : Number(raw);
  };

  // v56 — المجموع يحترم checkbox «يُحتسب في المجموع النهائي» لكل عمود
  // v59 — يشمل عمود المتوسط الافتراضي (محتسب دائماً) وقيمه من aveScores
  const studentTotals = useMemo(() => {
    const counted = roster.columns.filter((c) => c.includeInTotal !== false);
    const maxTotal = counted.reduce((s, c) => s + Number(c.maxScore || 0), 0);
    const map = {};
    for (const st of roster.students) {
      let total = 0; let hasAny = false;
      for (const c of counted) {
        const v = cellNum(st.studentId, c);
        if (v !== null && v !== undefined && Number.isFinite(v)) { total += Number(v) || 0; hasAny = true; }
      }
      const pct = maxTotal > 0 ? Math.round((total / maxTotal) * 1000) / 10 : 0;
      map[st.studentId] = { total, hasAny, pct, maxTotal };
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roster.students, roster.columns, roster.autoScores, roster.aveScores, scores, dirty]);

  // v56 — مجموع درجات الأعمدة المحتسبة فقط (لشارة رأس الشاشة)
  const countedMaxTotal = useMemo(
    () => roster.columns
      .filter((c) => c.includeInTotal !== false)
      .reduce((s, c) => s + Number(c.maxScore || 0), 0),
    [roster.columns],
  );

  // v56 — تبديل checkbox «يُحتسب في المجموع» — تحديث متفائل ثم PATCH، مع تراجع عند الفشل
  const toggleInclude = async (col) => {
    if (col.virtualAve) return; // v59 — المتوسط الافتراضي محتسب دائماً بلا checkbox
    const next = !(col.includeInTotal !== false);
    const apply = (val) => setRoster((prev) => ({
      ...prev,
      columns: prev.columns.map((c) => (c.id === col.id ? { ...c, includeInTotal: val } : c)),
    }));
    apply(next);
    try {
      await updateGradeColumn(course.id, col.id, { includeInTotal: next });
      show(
        next
          ? (lang === 'ar' ? `«${col.name}» يُحتسب الآن في المجموع النهائي` : `"${col.name}" now counts toward the total`)
          : (lang === 'ar' ? `«${col.name}» مستثنى من المجموع النهائي` : `"${col.name}" excluded from the total`),
        'success',
      );
    } catch (err) {
      apply(!next); // تراجع
      show(err.response?.data?.error || err.message || t('error'), 'error');
    }
  };

  // ---- حفظ الخلايا المعدلة (دفعة واحدة) ----
  const handleSave = async () => {
    if (dirtyCount === 0 || saving) return;
    // تحقق محلي: أرقام ضمن الحدود (نقصّها تلقائياً لحدود العمود)
    const updates = [];
    for (const [k, raw] of Object.entries(dirty)) {
      const [sid, cid] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
      const col = roster.columns.find((c) => c.id === cid);
      if (!col) continue;
      if (raw === '') { updates.push({ studentId: sid, columnId: cid, score: null }); continue; }
      let n = Number(raw);
      if (!Number.isFinite(n)) {
        show(lang === 'ar' ? `قيمة غير رقمية في خلية «${col.name}»` : `Non-numeric value in "${col.name}"`, 'error');
        return;
      }
      n = Math.max(0, Math.min(Number(col.maxScore), n));
      updates.push({ studentId: sid, columnId: cid, score: Math.round(n * 100) / 100 });
    }
    setSaving(true);
    try {
      await saveGradeEntries(course.id, updates);
      await refresh();
      show(lang === 'ar' ? `تم حفظ ${updates.length} ${updates.length === 1 ? 'درجة' : 'درجة/خلايا'}` : `Saved ${updates.length} cell(s)`, 'success');
    } catch (err) {
      show(err.response?.data?.error || err.message || t('error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  // ---- أعمدة الأنشطة ----
  const openAddColumn = () => {
    setColForm({ name: '', maxScore: '10', includeInTotal: true });
    setColModal({ open: true, mode: 'add', data: null });
  };

  // v59 — إضافة تكليف سريع: الاسم التالي Assginment-N بعد آخر تكليف وقبل المتوسط —
  // يبدأ خارج المجموع (يدخل عبر عمود المتوسط ave Assignments لا مباشرةً)
  const [addingAssignment, setAddingAssignment] = useState(false);
  const handleAddAssignment = async () => {
    if (addingAssignment) return;
    let maxN = 0;
    for (const c of roster.columns) {
      const n = assignmentNumberOf(c.name);
      if (n) maxN = Math.max(maxN, n);
    }
    const name = `Assginment-${maxN + 1}`; // نفس إملاء كشوف النظام الرسمي
    setAddingAssignment(true);
    try {
      await addGradeColumn(course.id, name, 10, false);
      show(lang === 'ar' ? `تمت إضافة ${name} بعد آخر تكليف وقبل المتوسط` : `${name} added after the last assignment`, 'success');
      await refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setAddingAssignment(false);
    }
  };
  const openEditColumn = (col) => {
    setColForm({ name: col.name, maxScore: String(col.maxScore), includeInTotal: col.includeInTotal !== false });
    setColModal({ open: true, mode: 'edit', data: col });
  };
  const submitColumn = async () => {
    const name = colForm.name.trim();
    const maxScore = Number(colForm.maxScore);
    if (!name || !Number.isFinite(maxScore) || maxScore <= 0) return;
    setColBusy(true);
    try {
      if (colModal.mode === 'add') {
        await addGradeColumn(course.id, name, maxScore, colForm.includeInTotal);
        show(lang === 'ar' ? 'تمت إضافة النشاط' : 'Activity added', 'success');
      } else {
        await updateGradeColumn(course.id, colModal.data.id, { name, maxScore, includeInTotal: colForm.includeInTotal });
        show(lang === 'ar' ? 'تم تحديث النشاط' : 'Activity updated', 'success');
      }
      setColModal({ open: false, mode: 'add', data: null });
      await refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setColBusy(false);
    }
  };
  const confirmDeleteColumn = async () => {
    if (!delConfirm.col) return;
    setColBusy(true);
    try {
      await deleteGradeColumn(course.id, delConfirm.col.id);
      show(lang === 'ar' ? 'تم حذف النشاط مع درجاته' : 'Activity deleted with its grades', 'success');
      setDelConfirm({ open: false, col: null });
      await refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setColBusy(false);
    }
  };

  // ---- التصدير والطباعة ----
  const handleExportExcel = async () => {
    try {
      await exportCourseGrades(course.id, `كشف-درجات-${courseTitle || 'المقرر'}.xlsx`);
      show(lang === 'ar' ? 'تم تحميل ملف الإكسل' : 'Excel file downloaded', 'success');
    } catch (err) {
      show(err.message || t('error'), 'error');
    }
  };

  // ---- v57 رفع درجات من ملف (أكسل/وورد) ----
  const handleImportClick = () => {
    if (dirtyCount > 0) {
      show(
        lang === 'ar'
          ? 'احفظ التغييرات أولاً — الرفع يعيد تحميل الكشف وستفقد التعديلات غير المحفوظة.'
          : 'Save your changes first — importing reloads the roster.',
        'error',
      );
      return;
    }
    importFileRef.current?.click();
  };

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // السماح بإعادة اختيار نفس الملف لاحقاً
    if (!file || importing) return;
    const okExt = ['.xlsx', '.xls', '.xlsm', '.csv', '.docx'].some((x) => file.name.toLowerCase().endsWith(x));
    if (!okExt) {
      show(
        lang === 'ar'
          ? 'صيغة غير مدعومة — المسموح: xlsx أو xls أو csv أو docx (ملفات .doc القديمة تُحفظ بصيغة docx أولاً)'
          : 'Unsupported file — use xlsx, xls, csv or docx',
        'error',
      );
      return;
    }
    setImporting(true);
    try {
      const result = await importCourseGrades(course.id, file);
      setImportResult(result);
      await refresh();
    } catch (err) {
      show(err.response?.data?.error || err.message || t('error'), 'error');
    } finally {
      setImporting(false);
    }
  };

  const handlePrintRoster = () => {
    printGradesRoster({
      courseTitle,
      teacherName,
      // v56 — الأعمدة المستثناة تحمل علامة على المطبوع، والدرجات التلقائية مشمولة
      columns: roster.columns.map((c) => ({
        name: c.name + (c.includeInTotal === false ? (lang === 'ar' ? ' (خارج المجموع)' : ' (excluded)') : ''),
        maxScore: c.maxScore,
      })),
      students: filteredStudents.map((st) => ({
        name: lang === 'ar' ? st.nameAr : (st.nameEn || st.nameAr),
        username: st.username,
        scores: roster.columns.map((c) => cellNum(st.studentId, c)),
        total: studentTotals[st.studentId]?.total || 0,
        hasAny: studentTotals[st.studentId]?.hasAny || false,
      })),
    });
  };

  const handlePrintStudent = (st) => {
    printStudentGradeReport({
      courseTitle,
      teacherName,
      studentName: lang === 'ar' ? st.nameAr : (st.nameEn || st.nameAr),
      rows: roster.columns.map((c) => ({
        name: c.name + (c.includeInTotal === false ? (lang === 'ar' ? ' (خارج المجموع)' : ' (excluded)') : ''),
        maxScore: c.maxScore,
        score: cellNum(st.studentId, c),
      })),
    });
  };

  // ---- حالات التحميل والفراغ ----
  if (loading) {
    return (
      <div className="text-center py-16">
        <i className="fas fa-spinner fa-spin text-pri text-3xl" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="card-flat p-8 text-center">
        <i className="fas fa-triangle-exclamation text-4xl mb-3" style={{ color: '#F5EA0E' }} />
        <p className="text-muted font-bold mb-4">{lang === 'ar' ? `تعذر تحميل كشف الدرجات (${loadError})` : `Failed to load grades (${loadError})`}</p>
        <button onClick={refresh} className="btn btn-pri btn-sm"><i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}</button>
      </div>
    );
  }

  return (
    <div className="anim-fade">
      {/* رأس الشاشة */}
      <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
        <div>
          <h2 className="text-xl font-extrabold text-dark mb-1">
            <i className="fas fa-clipboard-check text-pri me-2" />
            {lang === 'ar' ? 'الطلاب والدرجات' : 'Students & Grades'}
          </h2>
          <p className="text-muted text-sm">{courseTitle}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="px-3 py-1.5 rounded-full text-xs font-extrabold" style={{ background: '#EEF0FD', color: '#1B39C9' }}>
            <i className="fas fa-users me-1" />{roster.students.length} {lang === 'ar' ? 'طالب' : 'students'}
          </span>
          <span className="px-3 py-1.5 rounded-full text-xs font-extrabold" style={{ background: '#FCF9DE', color: '#6E5F04' }}>
            <i className="fas fa-list-check me-1" />{roster.columns.filter((c) => !c.virtualAve).length} {lang === 'ar' ? 'نشاط' : 'activities'}
          </span>
          <span
            className="px-3 py-1.5 rounded-full text-xs font-extrabold"
            style={{ background: '#E6FAF6', color: '#0E8273' }}
            title={lang === 'ar' ? 'مجموع درجات الأنشطة المحدّدة بـ checkbox فقط' : 'Max of checked activities only'}
          >
            <i className="fas fa-calculator me-1" />{lang === 'ar' ? 'مجموع الكشف' : 'Total'}: {fmtNum(countedMaxTotal)}
          </span>
        </div>
      </div>

      {/* شريط الأدوات */}
      <div className="card-flat p-4 mb-5 flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[180px]">
          <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-3 text-muted text-xs pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={lang === 'ar' ? 'ابحث باسم الطالب أو البريد…' : 'Search by name or email…'}
            className="field-input w-full ps-9 text-sm"
          />
        </div>
        <button onClick={openAddColumn} className="btn btn-ghost btn-sm">
          <i className="fas fa-plus text-pri" />{lang === 'ar' ? 'إضافة نشاط' : 'Add activity'}
        </button>
        {/* v59 — إضافة تكليف في موضعه الصحيح بعد آخر تكليف وقبل المتوسط */}
        <button
          onClick={handleAddAssignment}
          className="btn btn-ghost btn-sm"
          disabled={addingAssignment}
          title={lang === 'ar' ? 'إضافة Assginment-N بعد آخر تكليف وقبل «ave Assignments» — درجته النهائية 10' : 'Add Assginment-N after the last assignment — max 10'}
        >
          {addingAssignment ? <i className="fas fa-spinner fa-spin text-pri" /> : <i className="fas fa-file-circle-plus" style={{ color: '#00A291' }} />}
          {lang === 'ar' ? 'إضافة Assignment' : 'Add assignment'}
        </button>
        {/* v57 — رفع درجات من ملف أكسل/وورد بنفس فورمات وأعمدة الكشف */}
        <button onClick={handleImportClick} className="btn btn-ghost btn-sm" disabled={importing} title={lang === 'ar' ? 'رفع درجات من ملف أكسل أو وورد — أعمدة المنصة غير الموجودة في الملف تبقى كما هي' : 'Import grades from an Excel/Word file — platform-only columns stay untouched'}>
          {importing ? <i className="fas fa-spinner fa-spin text-pri" /> : <i className="fas fa-file-import" style={{ color: '#1B39C9' }} />}
          {lang === 'ar' ? 'رفع درجات من ملف' : 'Import grades file'}
        </button>
        <input ref={importFileRef} type="file" accept={IMPORT_ACCEPT} className="hidden" onChange={handleImportFile} />
        <button onClick={handleExportExcel} className="btn btn-ghost btn-sm" disabled={roster.students.length === 0}>
          <i className="fas fa-file-excel" style={{ color: '#00A291' }} />{lang === 'ar' ? 'تحميل Excel' : 'Download Excel'}
        </button>
        <button onClick={handlePrintRoster} className="btn btn-ghost btn-sm" disabled={filteredStudents.length === 0}>
          <i className="fas fa-print" />{lang === 'ar' ? 'طباعة الكشف' : 'Print roster'}
        </button>
        <button
          onClick={handleSave}
          disabled={dirtyCount === 0 || saving}
          className="btn text-white px-5 disabled:opacity-50"
          style={{ background: '#00036B' }}
        >
          {saving ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-floppy-disk" />}
          {lang === 'ar' ? 'حفظ التغييرات' : 'Save changes'}
          {dirtyCount > 0 && (
            <span className="ms-2 px-2 py-0.5 rounded-full text-[11px] font-black" style={{ background: '#F5EA0E', color: '#00036B' }}>
              {dirtyCount}
            </span>
          )}
        </button>
      </div>

      {dirtyCount > 0 && (
        <div className="card-flat p-3 mb-4 text-xs font-bold flex items-center gap-2" style={{ background: '#FCF9DE', border: '1px solid #F5EA0E', color: '#6E5F04' }}>
          <i className="fas fa-circle-info" />
          {lang === 'ar' ? `لديك ${dirtyCount} خلية غير محفوظة — اضغط «حفظ التغييرات» لتفادي فقدانها.` : `You have ${dirtyCount} unsaved cell(s) — press "Save changes".`}
        </div>
      )}

      {/* الجدول */}
      {roster.students.length === 0 ? (
        <div className="card-flat p-12 text-center">
          <i className="fas fa-users text-5xl text-surface2 mb-4" />
          <p className="text-muted text-lg font-bold mb-2">{t('noEnrolledStudents')}</p>
          <p className="text-muted text-sm">
            {lang === 'ar'
              ? 'سجّل الطلاب في هذا المقرر من تبويب «طلابي» في لوحة المعلم (إضافة بالبريد أو اسم المستخدم)، ثم عد إلى هنا لتسجيل الدرجات.'
              : 'Enroll students from the "My Students" tab (by email or username), then come back here to record grades.'}
          </p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm" style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: 640 + roster.columns.length * 110 }}>
              <thead>
                <tr className="bg-slate-50">
                  <th className="py-3 px-3 text-center text-xs font-black text-dark border-b border-surface2" style={{ width: 44 }}>{lang === 'ar' ? 'م' : '#'}</th>
                  <th className="py-3 px-4 text-start text-xs font-black text-dark border-b border-surface2 sticky start-0 bg-slate-50 z-10" style={{ minWidth: 190 }}>
                    {lang === 'ar' ? 'اسم الطالب' : 'Student'}
                  </th>
                  {roster.columns.map((c) => (
                    <th
                      key={c.id}
                      className="py-2 px-2 text-center text-[11px] font-black text-dark border-b border-surface2"
                      style={{
                        minWidth: 118,
                        ...(c.includeInTotal === false || c.virtualAve ? { background: c.virtualAve ? '#F0FBF8' : '#FAFAF5' } : {}),
                      }}
                    >
                      {c.virtualAve ? (
                        // v59 — رأس عمود المتوسط الافتراضي: بلا أدوات ولا checkbox — محسوب دائماً
                        <>
                          <div className="flex items-center justify-center gap-1">
                            <span className="truncate max-w-[84px]" title={lang === 'ar' ? 'متوسط التكليفات — محسوب تلقائياً (كل تكليف غير محتسب مباشرةً)' : 'Assignments average — computed automatically'}>{c.name}</span>
                          </div>
                          <div className="text-[10px] text-muted font-extrabold mt-0.5">({fmtNum(c.maxScore)})</div>
                          <div className="flex items-center justify-center gap-1 mt-0.5 flex-wrap">
                            <span className="text-[8.5px] px-1.5 py-0.5 rounded-full bg-em2-50 text-em2 font-black">
                              {lang === 'ar' ? 'متوسط تلقائي' : 'auto avg'}
                            </span>
                          </div>
                        </>
                      ) : (
                        <>
                      {/* v56 — checkbox «يُحتسب في المجموع النهائي» في رأس كل عمود */}
                      <div className="flex items-center justify-center gap-1">
                        <label
                          className="cursor-pointer shrink-0"
                          title={lang === 'ar'
                            ? (c.includeInTotal === false ? 'غير محتسب في المجموع — اضغط ليُحتسب' : 'محتسب في المجموع النهائي — اضغط للاستثناء')
                            : (c.includeInTotal === false ? 'Excluded from total — click to include' : 'Counts toward total — click to exclude')}
                        >
                          <input
                            type="checkbox"
                            className="w-3.5 h-3.5 cursor-pointer align-middle"
                            style={{ accentColor: c.includeInTotal === false ? '#94A3B8' : '#0E8273' }}
                            checked={c.includeInTotal !== false}
                            onChange={() => toggleInclude(c)}
                          />
                        </label>
                        <span className="truncate max-w-[70px]" title={c.testTitle ? `${c.name} — ${lang === 'ar' ? 'اختبار درس' : 'lesson quiz'}` : c.name}>{c.name}</span>
                        <button
                          onClick={() => openEditColumn(c)}
                          className="w-5 h-5 rounded hover:bg-surface2 text-muted hover:text-pri transition-colors shrink-0"
                          title={lang === 'ar' ? 'تعديل النشاط' : 'Edit activity'}
                        >
                          <i className="fas fa-pen text-[9px]" />
                        </button>
                        {!c.auto && (
                          <button
                            onClick={() => setDelConfirm({ open: true, col: c })}
                            className="w-5 h-5 rounded hover:bg-surface2 text-muted hover:text-rose2 transition-colors shrink-0"
                            title={lang === 'ar' ? 'حذف النشاط' : 'Delete activity'}
                          >
                            <i className="fas fa-trash text-[9px]" />
                          </button>
                        )}
                      </div>
                      <div className="text-[10px] text-muted font-extrabold mt-0.5">({fmtNum(c.maxScore)})</div>
                      {(c.auto || c.includeInTotal === false) && (
                        <div className="flex items-center justify-center gap-1 mt-0.5 flex-wrap">
                          {c.auto && (
                            <span className="text-[8.5px] px-1.5 py-0.5 rounded-full bg-vio-50 text-vio font-black">
                              {lang === 'ar' ? 'تلقائي' : 'auto'}
                            </span>
                          )}
                          {c.includeInTotal === false && (
                            <span className="text-[8.5px] px-1.5 py-0.5 rounded-full bg-acc-50 font-black" style={{ color: '#A18E06' }}>
                              {lang === 'ar' ? 'خارج المجموع' : 'excluded'}
                            </span>
                          )}
                        </div>
                      )}
                        </>
                      )}
                    </th>
                  ))}
                  <th className="py-3 px-3 text-center text-xs font-black text-dark border-b border-surface2" style={{ minWidth: 76 }}>{lang === 'ar' ? 'المجموع' : 'Total'}</th>
                  <th className="py-3 px-3 text-center text-xs font-black text-dark border-b border-surface2" style={{ minWidth: 64 }}>{lang === 'ar' ? 'النسبة' : '%'}</th>
                  <th className="py-3 px-3 text-center text-xs font-black text-dark border-b border-surface2" style={{ minWidth: 72 }}>{lang === 'ar' ? 'التقدير' : 'Grade'}</th>
                  <th className="py-3 px-3 text-center text-xs font-black text-dark border-b border-surface2" style={{ width: 52 }} title={lang === 'ar' ? 'تقرير الطالب' : 'Student report'}>
                    <i className="fas fa-file-pdf" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredStudents.map((st, idx) => {
                  const tot = studentTotals[st.studentId] || { total: 0, hasAny: false, pct: 0 };
                  const name = lang === 'ar' ? st.nameAr : (st.nameEn || st.nameAr);
                  return (
                    <tr key={st.studentId} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-2 px-3 text-center text-xs font-extrabold text-muted border-b border-surface2">{idx + 1}</td>
                      <td className="py-2 px-4 border-b border-surface2 sticky start-0 bg-white z-10 min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-black shrink-0"
                            style={{ background: st.color || '#1B39C9' }}
                          >
                            {(name || '؟').charAt(0)}
                          </span>
                          <div className="min-w-0">
                            <p className="font-extrabold text-dark text-[13px] truncate max-w-[150px]" title={name}>{name}</p>
                            <p className="text-[10.5px] text-muted truncate max-w-[150px]" title={st.email}>{st.email || st.username}</p>
                          </div>
                        </div>
                      </td>
                      {roster.columns.map((c) => (
                        <td key={c.id} className="py-2 px-2 border-b border-surface2 text-center">
                          {c.virtualAve ? (
                            // v59 — خلية المتوسط الافتراضي: للقراءة فقط
                            (() => {
                              const v = aveScoreMap.get(st.studentId);
                              return v !== null && v !== undefined ? (
                                <div
                                  className="w-[84px] mx-auto px-1 py-1 rounded-lg bg-em2-50/60 border border-em2/20"
                                  title={lang === 'ar' ? 'متوسط التكليفات غير المحتسبة مباشرةً (على 10)' : 'Average of directly-uncounted assignments (out of 10)'}
                                >
                                  <span className="font-black text-[13px] text-em2-dark block leading-tight">{fmtNum(v)}</span>
                                </div>
                              ) : (
                                <div
                                  className="w-[84px] mx-auto py-1.5 text-muted text-[13px]"
                                  title={lang === 'ar' ? 'لا درجات تكليفات بعد' : 'No assignment scores yet'}
                                >
                                  —
                                </div>
                              );
                            })()
                          ) : c.auto ? (
                            // v56 — خلية تلقائية (اختبار درس): للقراءة فقط — من أفضل محاولة
                            (() => {
                              const a = autoScoreMap.get(`${st.studentId}|${c.id}`);
                              return a ? (
                                <div
                                  className="w-[84px] mx-auto px-1 py-1 rounded-lg bg-vio-50/50 border border-vio/20"
                                  title={lang === 'ar'
                                    ? `تلقائي: أفضل محاولة (${a.percentage}%) — لا يُدخل يدوياً`
                                    : `Auto: best attempt (${a.percentage}%)`}
                                >
                                  <span className="font-black text-[13px] text-vio block leading-tight">{fmtNum(a.score)}</span>
                                  <span className="text-[9.5px] text-muted font-bold block leading-tight">{a.percentage}%</span>
                                </div>
                              ) : (
                                <div
                                  className="w-[84px] mx-auto py-1.5 text-muted text-[13px]"
                                  title={lang === 'ar' ? 'تلقائي — تظهر الدرجة بعد أول تسليم للطالب' : 'Auto — appears after the first submission'}
                                >
                                  —
                                </div>
                              );
                            })()
                          ) : (
                            <input
                              type="number"
                              inputMode="decimal"
                              min={0}
                              max={Number(c.maxScore)}
                              step="0.25"
                              value={cellValue(st.studentId, c.id)}
                              onChange={(e) => setCell(st.studentId, c.id, e.target.value)}
                              onBlur={(e) => {
                                const raw = e.target.value;
                                if (raw === '') { setCell(st.studentId, c.id, ''); return; }
                                const n = Number(raw);
                                if (Number.isFinite(n)) {
                                  const clamped = Math.max(0, Math.min(Number(c.maxScore), n));
                                  setCell(st.studentId, c.id, String(Math.round(clamped * 100) / 100));
                                }
                              }}
                              placeholder="—"
                              className="w-[84px] px-2 py-1.5 rounded-lg border border-surface2 text-center text-[13px] font-extrabold text-dark focus:outline-none focus:border-pri focus:ring-2 focus:ring-pri/20 transition-all"
                            />
                          )}
                        </td>
                      ))}
                      <td className="py-2 px-3 text-center border-b border-surface2 font-black text-[13px]" style={{ color: '#00036B' }}>
                        {tot.hasAny ? fmtNum(tot.total) : <span className="text-muted">—</span>}
                      </td>
                      <td className="py-2 px-3 text-center border-b border-surface2 font-extrabold text-xs">
                        {tot.hasAny ? `${tot.pct}%` : <span className="text-muted">—</span>}
                      </td>
                      <td className="py-2 px-3 text-center border-b border-surface2">
                        {tot.hasAny ? (
                          <span
                            className="px-2 py-0.5 rounded-full text-[10.5px] font-black"
                            style={{
                              background: tot.pct >= 90 ? '#E6FAF6' : tot.pct >= 60 ? '#EEF0FD' : tot.pct >= 50 ? '#FCF9DE' : '#FFF1F2',
                              color: tot.pct >= 90 ? '#0E8273' : tot.pct >= 60 ? '#1B39C9' : tot.pct >= 50 ? '#A16207' : '#BE123C',
                            }}
                          >
                            {gradeLabel(tot.pct)}
                          </span>
                        ) : <span className="text-muted text-xs">—</span>}
                      </td>
                      <td className="py-2 px-3 text-center border-b border-surface2">
                        <button
                          onClick={() => handlePrintStudent(st)}
                          className="w-8 h-8 rounded-lg hover:bg-rose-50 text-muted hover:text-rose2 transition-colors"
                          title={lang === 'ar' ? 'تقرير الطالب (طباعة/PDF)' : 'Student report (print/PDF)'}
                        >
                          <i className="fas fa-file-pdf text-sm" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredStudents.length === 0 && (
                  <tr>
                    <td colSpan={4 + roster.columns.length} className="py-8 text-center text-muted">{t('noData')}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {roster.columns.length > 0 && (
            <div className="border-t border-surface2 bg-surface/40 px-4 py-2.5 text-[11px] text-muted font-bold flex items-start gap-2 flex-wrap">
              <i className="fas fa-lightbulb mt-0.5" style={{ color: '#D9C108' }} />
              <span>
                {lang === 'ar'
                  ? 'الدرجات الفارغة (—) لا تدخل في المجموع، وستقصّ القيم تلقائياً لحدود النشاط عند الحفظ. '
                  : 'Empty cells don\'t count toward the total; values are clamped to the activity max on save. '}
                {lang === 'ar'
                  ? 'checkbox أعلى كل عمود يحدد هل يُحتسب في المجموع النهائي أم لا — والتكليفات (Assginment-N) غير المحتسبة مباشرةً يدخل متوسطها عمود «ave Assignments» المحسوب تلقائياً، والأعمدة الموسومة «تلقائي» (تكليفات الدروس) تُنشأ تلقائياً في موضعها بعد آخر تكليف وقبل المتوسط وتُملأ من أفضل محاولة لكل طالب ولا تُكتب يدوياً.'
                  : 'The checkbox atop each column decides whether it counts toward the final total — assignments not counted directly flow into the auto-computed "ave Assignments" column; columns tagged "auto" (lesson assignments) are created automatically after the last assignment before the average and are filled from each student\'s best attempt.'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* v39 — درجات الاختبارات التلقائية — v56: اختبارات الدروس لها أعمدة في الكشف أعلاه،
          فالقسم يعرض اختبارات المقرر المستقلة فقط (غير المرتبطة بدرس) */}
      {standaloneTests.length > 0 && filteredStudents.length > 0 && (
        <div className="card-flat p-0 overflow-hidden mb-6 anim-fade">
          <div className="px-4 py-3 border-b border-surface2 bg-em2-50 flex items-center gap-2 flex-wrap">
            <i className="fas fa-clipboard-question text-em2" />
            <p className="font-extrabold text-dark text-sm">
              {lang === 'ar' ? 'درجات الاختبارات (تلقائية)' : 'Test grades (automatic)'}
            </p>
            <span className="text-[11px] text-muted font-bold">
              {lang === 'ar'
                ? 'اختبارات المقرر المستقلة (غير المرتبطة بدرس) — أفضل محاولة لكل طالب — واختبارات الدروس لها أعمدة في الكشف أعلاه'
                : 'Standalone course tests (not tied to a lesson) — best attempt per student — lesson quizzes have their own columns above'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr className="bg-white">
                  <th className="py-3 px-4 text-start text-xs font-black text-dark border-b border-surface2 sticky start-0 bg-white z-10" style={{ minWidth: 180 }}>
                    {lang === 'ar' ? 'الطالب' : 'Student'}
                  </th>
                  {standaloneTests.map((ts) => (
                    <th key={ts.id} className="py-3 px-3 text-center text-xs font-black text-dark border-b border-surface2" style={{ minWidth: 116 }}>
                      <span className="block truncate max-w-[150px] mx-auto" title={lang === 'ar' ? ts.title.ar : (ts.title.en || ts.title.ar)}>
                        {lang === 'ar' ? ts.title.ar : (ts.title.en || ts.title.ar)}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredStudents.map((st) => (
                  <tr key={st.studentId} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-2 px-4 border-b border-surface2 sticky start-0 bg-white z-10 font-extrabold text-[13px] text-dark">
                      {lang === 'ar' ? st.nameAr : (st.nameEn || st.nameAr)}
                    </td>
                    {standaloneTests.map((ts) => {
                      const s = testScoreMap.get(`${st.studentId}|${ts.id}`);
                      const pct = s ? Math.round((Number(s.percentage) || 0) * 10) / 10 : null;
                      return (
                        <td key={ts.id} className="py-2 px-3 border-b border-surface2 text-center">
                          {s && pct !== null ? (
                            <span className="font-black text-[13px]" style={{ color: pct >= 50 ? '#0E8273' : '#BE123C' }}>
                              {pct}%
                              <span className="text-[10px] text-muted font-bold block">
                                {fmtNum(s.score)} / {fmtNum(s.maxScore)}
                              </span>
                            </span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* مودال إضافة/تعديل نشاط */}
      <Modal
        isOpen={colModal.open}
        onClose={() => setColModal({ open: false, mode: 'add', data: null })}
        title={colModal.mode === 'add' ? (lang === 'ar' ? 'إضافة نشاط تقييم' : 'Add evaluation activity') : (lang === 'ar' ? 'تعديل النشاط' : 'Edit activity')}
        size="lg"
      >
        <div className="space-y-4">
          <InputField
            label={lang === 'ar' ? 'اسم النشاط (مثال: اختبار دوري 3، مشروع، مشاركة…)' : 'Activity name (e.g. Quiz 3, Project, Participation…)'}
            value={colForm.name}
            onChange={(v) => setColForm((p) => ({ ...p, name: v }))}
            required
            placeholder={lang === 'ar' ? 'اسم النشاط' : 'Activity name'}
          />
          <InputField
            label={lang === 'ar' ? 'الدرجة النهائية للنشاط' : 'Max score'}
            value={colForm.maxScore}
            onChange={(v) => setColForm((p) => ({ ...p, maxScore: v }))}
            type="number"
            required
            placeholder="10"
          />
          {/* v56 — checkbox «يُحتسب في المجموع النهائي» (بديل رأس العمود) */}
          <label
            className="flex items-center gap-2.5 rounded-xl border border-surface2 p-3 cursor-pointer select-none hover:bg-slate-50 transition-colors"
            title={lang === 'ar' ? 'عند الإلغاء يظهر النشاط في الكشف لكن لا يدخل في المجموع/النسبة/التقدير' : 'When unchecked, the activity shows in the roster but does not affect total/percentage/grade'}
          >
            <input
              type="checkbox"
              className="w-4 h-4 cursor-pointer"
              style={{ accentColor: colForm.includeInTotal ? '#0E8273' : '#94A3B8' }}
              checked={!!colForm.includeInTotal}
              onChange={(e) => setColForm((p) => ({ ...p, includeInTotal: e.target.checked }))}
            />
            <span className="text-sm font-bold text-dark">
              {lang === 'ar' ? 'يُحتسب في المجموع النهائي' : 'Counts toward the final total'}
            </span>
            <span className="text-[10.5px] text-muted font-bold">
              ({lang === 'ar' ? 'نفس checkbox رأس العمود' : 'same as the column-header checkbox'})
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button onClick={() => setColModal({ open: false, mode: 'add', data: null })} className="btn btn-ghost btn-sm">{t('cancel')}</button>
            <button
              onClick={submitColumn}
              disabled={colBusy || !colForm.name.trim() || !Number(colForm.maxScore)}
              className="btn text-white px-5 disabled:opacity-50"
              style={{ background: '#00036B' }}
            >
              {colBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-check" />}
              {t('save')}
            </button>
          </div>
        </div>
      </Modal>

      {/* تأكيد حذف النشاط */}
      <Modal
        isOpen={delConfirm.open}
        onClose={() => setDelConfirm({ open: false, col: null })}
        title={lang === 'ar' ? 'تأكيد حذف النشاط' : 'Delete activity'}
        size="sm"
      >
        <p className="text-dark font-bold text-sm leading-relaxed mb-6">
          {lang === 'ar'
            ? `سيتم حذف نشاط «${delConfirm.col?.name}» مع كل درجات الطلاب فيه. لا يمكن التراجع عن هذا الإجراء.`
            : `Activity "${delConfirm.col?.name}" and all its grades will be deleted. This cannot be undone.`}
        </p>
        <div className="flex justify-end gap-2">
          <button onClick={() => setDelConfirm({ open: false, col: null })} className="btn btn-ghost btn-sm">{t('no')}</button>
          <button onClick={confirmDeleteColumn} disabled={colBusy} className="btn bg-rose2 text-white btn-sm disabled:opacity-50">
            {colBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-trash" />}{t('yes')}
          </button>
        </div>
      </Modal>

      {/* v57 — نتيجة رفع الدرجات من الملف */}
      <Modal
        isOpen={!!importResult}
        onClose={() => setImportResult(null)}
        title={lang === 'ar' ? 'نتيجة رفع الدرجات من الملف' : 'Grades import result'}
        size="lg"
      >
        {importResult && (
          <div className="space-y-4 text-sm">
            {/* الملخص */}
            <div className="rounded-xl p-3 font-bold" style={{ background: '#E6FAF6', color: '#0E8273' }}>
              <i className="fas fa-circle-check me-2" />
              {lang === 'ar'
                ? `تمت قراءة الملف (${importResult.sourceKind === 'docx' ? 'Word' : 'Excel'})${importResult.courseNameFromFile ? ` — ${importResult.courseNameFromFile}` : ''}: ${importResult.rowsInFile} صف طالب، ${importResult.matchedStudents} طالباً مطابقاً، ${importResult.cellsWritten} خلية درجات كُتبت.`
                : `File read (${importResult.sourceKind === 'docx' ? 'Word' : 'Excel'}): ${importResult.rowsInFile} rows, ${importResult.matchedStudents} matched, ${importResult.cellsWritten} cell(s) written.`}
            </div>

            {/* الأعمدة: الجديدة والمطابقة */}
            {(importResult.columnsCreated?.length > 0 || importResult.columnsMatched?.length > 0) && (
              <div className="space-y-3">
                {importResult.columnsCreated?.length > 0 && (
                  <div>
                    <p className="font-extrabold text-dark mb-1.5">
                      <i className="fas fa-plus text-pri me-1" />
                      {lang === 'ar' ? `أنشطة جديدة أُضيفت للكشف (${importResult.columnsCreated.length}):` : `New activities added (${importResult.columnsCreated.length}):`}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {importResult.columnsCreated.map((c) => (
                        <span key={c.name} className="px-2 py-1 rounded-lg text-[11px] font-extrabold" style={{ background: '#EEF0FD', color: '#1B39C9' }}>
                          {c.name} ({fmtNum(c.maxScore)})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {importResult.columnsMatched?.length > 0 && (
                  <div>
                    <p className="font-extrabold text-dark mb-1.5">
                      <i className="fas fa-equals text-pri me-1" />
                      {lang === 'ar' ? `أنشطة طوبقت مع كشف المنصة (${importResult.columnsMatched.length}):` : `Activities matched (${importResult.columnsMatched.length}):`}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {importResult.columnsMatched.map((c) => (
                        <span
                          key={c.name}
                          className="px-2 py-1 rounded-lg text-[11px] font-extrabold"
                          style={{ background: '#F1F5F9', color: '#334155' }}
                          title={c.maxSynced
                            ? (lang === 'ar' ? `تم تحديث الدرجة النهائية من الملف إلى ${fmtNum(c.fileMax)}` : `Max score updated from the file to ${fmtNum(c.fileMax)}`)
                            : ''}
                        >
                          {c.name}{c.maxSynced ? (lang === 'ar' ? ' — حُدّثت درجتها النهائية من الملف' : ' — max updated') : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* تحذيرات */}
            {(importResult.unmatchedStudents?.length > 0 || importResult.skippedAutoColumns?.length > 0 || importResult.cellsClamped > 0 || importResult.ignoredNonNumeric > 0) && (
              <div className="space-y-2.5">
                {importResult.unmatchedStudents?.length > 0 && (
                  <div className="rounded-xl p-3" style={{ background: '#FCF9DE', border: '1px solid #F5EA0E' }}>
                    <p className="font-extrabold mb-1" style={{ color: '#6E5F04' }}>
                      <i className="fas fa-user-slash me-1" />
                      {lang === 'ar'
                        ? `${importResult.unmatchedStudents.length} طالباً في الملف لم يُطابق طالباً مسجلاً — لم تُكتب له درجات:`
                        : `${importResult.unmatchedStudents.length} student(s) in the file did not match any enrolled student:`}
                    </p>
                    <p className="text-[12px] font-bold leading-relaxed" style={{ color: '#6E5F04' }}>
                      {importResult.unmatchedStudents.map((u) => `${u.name}${u.seat ? ` (${u.seat})` : ''}${u.ambiguous ? (lang === 'ar' ? ' — أكثر من اسم مشابه' : ' — similar names') : ''}`).join('، ')}
                    </p>
                    <p className="text-[11px] font-bold mt-1.5" style={{ color: '#6E5F04' }}>
                      {lang === 'ar'
                        ? 'طابق الأسماء مع المنصة (يُكفي أن يكون الاسم في الملف جزءاً من اسم المنصة أو العكس) أو سجّل الطالب في المقرر ثم أعد الرفع.'
                        : 'Match names with the platform (partial name match is accepted) or enroll the student, then import again.'}
                    </p>
                  </div>
                )}
                {importResult.skippedAutoColumns?.length > 0 && (
                  <div className="rounded-xl p-3" style={{ background: '#F5F3FF', border: '1px solid #C4B5FD' }}>
                    <p className="font-extrabold text-[12px] leading-relaxed" style={{ color: '#5B21B6' }}>
                      <i className="fas fa-robot me-1" />
                      {lang === 'ar'
                        ? `أعمدة تلقائية (اختبارات دروس) طوبقت بالاسم ولم تُكتب من الملف — درجاتها من أفضل محاولة: ${importResult.skippedAutoColumns.join('، ')}`
                        : `Auto (lesson-quiz) columns matched by name were skipped: ${importResult.skippedAutoColumns.join(', ')}`}
                    </p>
                  </div>
                )}
                {(importResult.cellsClamped > 0 || importResult.ignoredNonNumeric > 0) && (
                  <div className="rounded-xl p-3 text-[12px] font-bold space-y-1" style={{ background: '#F1F5F9', color: '#334155' }}>
                    {importResult.cellsClamped > 0 && (
                      <p>
                        <i className="fas fa-scissors me-1" />
                        {lang === 'ar'
                          ? `${importResult.cellsClamped} خلية قُصّت لحدود النشاط (قيمة أعلى من الدرجة النهائية أو سالبة).`
                          : `${importResult.cellsClamped} cell(s) clamped to the activity max.`}
                      </p>
                    )}
                    {importResult.ignoredNonNumeric > 0 && (
                      <p>
                        <i className="fas fa-eye-slash me-1" />
                        {lang === 'ar'
                          ? `${importResult.ignoredNonNumeric} خلية غير رقمية تم تجاهلها (مثل «غائب»).`
                          : `${importResult.ignoredNonNumeric} non-numeric cell(s) ignored.`}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* طمأنة الدمج الآمن */}
            <div className="rounded-xl p-3 text-[12px] font-bold leading-relaxed" style={{ background: '#EEF0FD', color: '#1B39C9' }}>
              <i className="fas fa-shield-halved me-1" />
              {lang === 'ar'
                ? 'كل أنشطة المنصة غير الموجودة في الملف بقيت كما هي بلا أي تغيير، ودرجات الطلاب غير الموجودين في الملف لم تُمس، والخلايا الفارغة في الملف لم تمسح أي درجة محفوظة.'
                : 'Platform activities missing from the file were left untouched; students missing from the file and empty file cells changed nothing.'}
            </div>

            <div className="flex justify-end">
              <button onClick={() => setImportResult(null)} className="btn text-white px-5" style={{ background: '#00036B' }}>
                <i className="fas fa-check" />{lang === 'ar' ? 'تمام' : 'Done'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
