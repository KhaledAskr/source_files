import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import Modal from './Modal';
// v120 — رسالة خطأ نصية دائماً (كان جسم منصة الاستضافة يعيد error ككائن فينهار العرض — React #31)
import { apiErrorMessage } from '../lib/api';

/**
 * v61 — لوحة «أكواد الوصول» للأدمن/المالك
 * ============================================================
 * قاعدة المالك: المقررات المجانية دخولها العام كما هو، أما المدفوعة فلا تُفتح
 * إلا بجلسة دخول (يوزر + باسورد) زائد كود فردي يولّده الأدمن لكل طالب،
 * وللكود صلاحية بعدد أيام يضبطه الأدمن (أسبوع/شهر/أكثر) ثم ينتهي.
 *
 * هذه اللوحة (v64):
 *   1) توليد بالعلامات checkbox — علّم على طالب واحد → كود فردي له،
 *      أو على مجموعة طلاب → كود لكل واحد منهم (دفعة لكل طالب كوده).
 *      المدة بالأيام مع أزرار سريعة: 7/30/90/180/365 + إدخال يدوي حتى 3650.
 *      بجانب كل طالب له كود حيّ على المقرر المختار شارة «لديه كود» تنبيهاً.
 *   2) قائمة كل الأكواد مع فلاتر الحالة والبحث، ونسخ الكود بضغطة،
 *      وإيقاف/تشغيل فوري (الإيقاف يمنع الدخول حتى لو كان الكود سارياً)،
 *      وحذف نهائي بتأكيد، ونسخ جماعي للأكواد المولدة للتو بأسماء طلابها.
 * الطالب يستبدل الكود من صفحة المقرر (AccessCodeModal) فيُفعَّل ويُسجَّل
 * في المقرر تلقائياً حتى تاريخ الانتهاء.
 */

// أزرار المدة السريعة (يوم) — الأسبوع/الشهر/الفصل/نصف عام/عام
const DAY_PRESETS = [7, 30, 90, 180, 365];

const STATUS_CHIP = {
  unused:  { chip: 'bg-surface2 text-dark2', icon: 'fa-hourglass-half' },
  active:  { chip: 'bg-em2-50 text-em2-dark', icon: 'fa-circle-check' },
  expired: { chip: 'bg-acc-50 text-acc-dark', icon: 'fa-clock' },
  revoked: { chip: 'bg-rose2-50 text-rose2-dark', icon: 'fa-ban' },
};

function fmtDate(v, lang) {
  if (!v) return '—';
  try {
    return new Date(v).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB');
  } catch { return '—'; }
}

export default function AccessCodesPanel() {
  const { lang, t } = useLang();
  const { show } = useToast();
  const {
    getStudents, getStaffCourses,
    getAccessCodes, createAccessCodes, setAccessCodeRevoked, deleteAccessCode,
  } = useData();

  // ---- بيانات القوائم ----
  const [students, setStudents] = useState([]);
  const [courses, setCourses] = useState([]);
  const [paidCourses, setPaidCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(null);

  // ---- نموذج التوليد (v64 — الطلاب بالعلامات: طالب واحد → كود له، مجموعة → لكل منهم كود) ----
  // v65 — نوعية الكود: 'course' لمقرر محدد / 'all' لجميع المقررات المدفوعة
  const [codeScope, setCodeScope] = useState('course');
  const [studentQuery, setStudentQuery] = useState('');
  const [selectedStudents, setSelectedStudents] = useState(() => new Set());
  const [courseId, setCourseId] = useState('');
  const [days, setDays] = useState(30);
  const [note, setNote] = useState('');
  const [generating, setGenerating] = useState(false);
  const [freshCodes, setFreshCodes] = useState([]);

  // ---- قائمة الأكواد ----
  const [codes, setCodes] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [codeSearch, setCodeSearch] = useState('');
  const [delConfirm, setDelConfirm] = useState(null); // { id, label }
  const [busyId, setBusyId] = useState(null);

  const loadBase = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const [st, cs] = await Promise.all([getStudents(), getStaffCourses()]);
      setStudents(Array.isArray(st) ? st : []);
      const list = Array.isArray(cs) ? cs : [];
      setCourses(list);
      // v122.2 — السعر مصدر الحقيقة: مقرر isFree=true+price>0 مدفوع ويقبل الأكواد
      setPaidCourses(list.filter((c) => Number(c.priceNumeric || 0) > 0));
    } catch (err) {
      setListError(apiErrorMessage(err, 'load failed'));
    } finally {
      setLoading(false);
    }
  }, [getStudents, getStaffCourses]);

  const loadCodes = useCallback(async () => {
    try {
      const list = await getAccessCodes();
      setCodes(Array.isArray(list) ? list : []);
      setListError(null);
    } catch (err) {
      setListError(apiErrorMessage(err, 'load failed'));
    }
  }, [getAccessCodes]);

  useEffect(() => { loadBase(); }, [loadBase]);
  useEffect(() => { loadCodes(); }, [loadCodes]);

  // قائمة الطلاب مفلترة ببحث الاسم/اسم المستخدم
  const filteredStudents = useMemo(() => {
    const q = studentQuery.trim().toLowerCase();
    if (!q) return students.slice(0, 200);
    return students.filter((s) =>
      `${s.nameAr || ''} ${s.nameEn || ''} ${s.username || ''} ${s.email || ''}`
        .toLowerCase().includes(q),
    ).slice(0, 200);
  }, [students, studentQuery]);

  const studentLabel = (s) => {
    if (!s) return '';
    const name = lang === 'ar' ? (s.nameAr || s.nameEn) : (s.nameEn || s.nameAr);
    return `${name || s.username} — ${s.username}`;
  };

  // v64 — طلاب لديهم كود حيّ على المقرر المختار (أو كود الجميع في نطاق v65) — شارة تنبيه لتجنب التوليد المكرر
  const hasCodeIds = useMemo(() => {
    const set = new Set();
    for (const c of codes) {
      if ((c.status === 'unused' || c.status === 'active') && c.student?.id) {
        if (codeScope === 'all' ? c.allCourses : c.course?.id === courseId) set.add(c.student.id);
      }
    }
    return set;
  }, [codes, courseId, codeScope]);

  const toggleStudent = (id) => {
    setSelectedStudents((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedStudents((prev) => {
      const next = new Set(prev);
      filteredStudents.forEach((s) => next.add(s.id));
      return next;
    });
  };

  const clearSelection = () => setSelectedStudents(new Set());

  const filteredCodes = useMemo(() => {
    let list = codes;
    if (statusFilter) list = list.filter((c) => c.status === statusFilter);
    const q = codeSearch.trim().toLowerCase();
    if (q) {
      list = list.filter((c) =>
        `${c.code || ''} ${c.student?.username || ''} ${c.student?.name?.ar || ''} ${c.student?.name?.en || ''} ${c.course?.title?.ar || ''} ${c.course?.title?.en || ''}`
          .toLowerCase().includes(q));
    }
    return list;
  }, [codes, statusFilter, codeSearch]);

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      show(t('accessCodeCopied'), 'success');
    } catch {
      // Fallback للمتصفحات القديمة: تحديد نصي
      show(code, 'info');
    }
  };

  const handleGenerate = async () => {
    const ids = [...selectedStudents];
    if (!ids.length) {
      show(lang === 'ar' ? 'علّم على طالب واحد على الأقل أولاً' : 'Check at least one student first', 'error');
      return;
    }
    if (codeScope === 'course' && !courseId) {
      show(lang === 'ar' ? 'اختر المقرر المدفوع أولاً' : 'Pick a paid course first', 'error');
      return;
    }
    const d = parseInt(days, 10);
    if (!Number.isFinite(d) || d < 1 || d > 3650) { show(t('durationDays'), 'error'); return; }
    setGenerating(true);
    try {
      // v64 — دفعة: كود واحد لكل طالب مختار (الخادم يتحقق من الجميع باستعلامين اثنين)
      // v65 — نوعية الكود: مقرر محدد أو جميع المقررات المدفوعة
      const payload = codeScope === 'all'
        ? { studentIds: ids, allCourses: true, durationDays: d, note: note.trim() || undefined }
        : { studentIds: ids, courseId, durationDays: d, note: note.trim() || undefined };
      const created = await createAccessCodes(payload);
      setFreshCodes(created || []);
      setNote('');
      show(t('success'), 'success');
      await loadCodes();
    } catch (err) {
      show(apiErrorMessage(err, t('error')), 'error');
    } finally {
      setGenerating(false);
    }
  };

  // v64 — نسخ كل الأكواد المولدة مع أسماء طلابها (لتوزيعها على الطلاب مباشرة)
  const copyAllFresh = async () => {
    const text = freshCodes.map((c) => {
      const nm = c.student
        ? (lang === 'ar' ? (c.student.name?.ar || c.student.username) : (c.student.name?.en || c.student.username))
        : '';
      return `${nm} — ${c.code}`;
    }).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      show(t('accessCodeCopied'), 'success');
    } catch {
      show(text, 'info');
    }
  };

  const handleToggleRevoke = async (row) => {
    setBusyId(row.id);
    try {
      const updated = await setAccessCodeRevoked(row.id, !row.revokedAt);
      setCodes((p) => p.map((c) => (c.id === row.id ? { ...c, ...updated } : c)));
      show(row.revokedAt ? t('unrevokeCode') : t('revokeCode'), 'success');
    } catch (err) {
      show(apiErrorMessage(err, t('error')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!delConfirm) return;
    setBusyId(delConfirm.id);
    try {
      await deleteAccessCode(delConfirm.id);
      setCodes((p) => p.filter((c) => c.id !== delConfirm.id));
      setDelConfirm(null);
      show(t('success'), 'success');
    } catch (err) {
      show(apiErrorMessage(err, t('error')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const statusChip = (status) => STATUS_CHIP[status] || STATUS_CHIP.unused;

  return (
    <div className="anim-fade">
      <div className="flex items-center justify-between mb-2 flex-wrap gap-3">
        <h2 className="text-xl font-extrabold text-dark">
          <i className="fas fa-key me-2 text-pri" />{t('accessCodesTab')}
        </h2>
        <button onClick={() => { loadBase(); loadCodes(); }} className="btn btn-ghost btn-sm">
          <i className="fas fa-rotate-right" />{lang === 'ar' ? 'تحديث' : 'Refresh'}
        </button>
      </div>
      <p className="text-muted text-sm mb-6">
        {lang === 'ar'
          ? 'نوعيتان للأكواد: كود لمقرر محدد، وكود لجميع المقررات المدفوعة (يفتح كل المدفوع الحالي والمستقبلي). علّم على طالب واحد ليولّد له كود فردي أو على مجموعة ليولّد لكل منهم كوده — يُفعّله الطالب مرة واحدة حتى تاريخ الانتهاء. الإيقاف يمنع الدخول فوراً، والمنح القديمة (طلاب أُضيفوا يدوياً قبل الأكواد) تبقى شغّالة حتى يُولَّد لهم كود.'
          : 'Two code types: a code for a specific course, or a code for ALL paid courses (opens every current and future paid course). Check one student for a personal code or a group for one code per student — redeemed once, valid until expiry. Revoking blocks access instantly; legacy manually-enrolled students keep access until a code is generated for them.'}
      </p>

      {listError && (
        <div className="card-flat p-4 mb-5 flex items-center justify-between gap-3 flex-wrap" style={{ border: '1px solid #F5EA0E', background: '#FCF9DE' }}>
          <p className="text-sm font-bold" style={{ color: '#6E5F04' }}>
            <i className="fas fa-triangle-exclamation me-2" />
            {lang === 'ar' ? `تعذر تحميل البيانات — السبب: ${listError}` : `Failed to load data — reason: ${listError}`}
          </p>
          <button onClick={() => { loadBase(); loadCodes(); }} className="btn btn-ghost btn-sm shrink-0">
            <i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}

      {/* ── قسم التوليد ── */}
      <div className="card-flat p-6 mb-8">
        <h3 className="font-extrabold text-dark mb-4">
          <i className="fas fa-wand-magic-sparkles me-2 text-acc" />{t('generateAccessCode')}
        </h3>
        {loading ? (
          <div className="text-center py-8"><i className="fas fa-spinner fa-spin text-pri text-2xl" /></div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* v64 — الطلاب: اختيار بالعلامات checkbox (طالب واحد → كود له، مجموعة → لكل منهم كود) */}
            <div>
              <label className="text-sm font-bold text-dark block mb-2">
                {lang === 'ar' ? 'الطلاب — علّم على كل من تريد توليد كود له' : 'Students — check each student you want a code for'}
              </label>
              <input
                type="text"
                value={studentQuery}
                onChange={(e) => setStudentQuery(e.target.value)}
                placeholder={lang === 'ar' ? 'ابحث بالاسم أو اسم المستخدم…' : 'Search by name or username…'}
                className="field-input mb-2"
              />
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  disabled={filteredStudents.length === 0}
                  className="btn btn-ghost btn-sm"
                >
                  <i className="fas fa-check-double" />{lang === 'ar' ? 'تحديد الكل' : 'Select all'}
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  disabled={selectedStudents.size === 0}
                  className="btn btn-ghost btn-sm"
                >
                  <i className="fas fa-eraser" />{lang === 'ar' ? 'مسح التحديد' : 'Clear'}
                </button>
                <span className={`text-sm font-extrabold ${selectedStudents.size > 0 ? 'text-pri' : 'text-muted'}`}>
                  {lang === 'ar' ? `مُحدد: ${selectedStudents.size}` : `Selected: ${selectedStudents.size}`}
                </span>
              </div>
              <div className="border-2 border-gray-200 rounded-2xl overflow-y-auto bg-white" style={{ maxHeight: 280 }}>
                {filteredStudents.length === 0 ? (
                  <div className="text-center py-8 text-muted text-sm">{lang === 'ar' ? 'لا يوجد طلاب مطابقون' : 'No matching students'}</div>
                ) : filteredStudents.map((s) => (
                  <label
                    key={s.id}
                    className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer border-b border-gray-100 last:border-b-0 transition-colors ${selectedStudents.has(s.id) ? 'bg-pri-50' : 'hover:bg-surface'}`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedStudents.has(s.id)}
                      onChange={() => toggleStudent(s.id)}
                      className="w-4 h-4 accent-pri shrink-0"
                    />
                    <span className="font-bold text-dark text-sm flex-1 min-w-0 truncate">{studentLabel(s)}</span>
                    {courseId || codeScope === 'all' ? hasCodeIds.has(s.id) && (
                      <span className="bg-acc-50 text-acc-dark px-2 py-0.5 rounded-full text-xs font-extrabold whitespace-nowrap">
                        {lang === 'ar' ? 'لديه كود' : 'has code'}
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            </div>
            {/* المقرر والمدة */}
            <div>
              {/* v65 — نوعية الكود: لمقرر محدد أو لجميع المقررات المدفوعة */}
              <label className="text-sm font-bold text-dark block mb-2">{lang === 'ar' ? 'نوعية الكود' : 'Code type'}</label>
              <div className="flex gap-2 mb-3 flex-wrap">
                <button
                  type="button"
                  onClick={() => setCodeScope('course')}
                  className={`px-3 py-1.5 rounded-xl text-sm font-extrabold transition-all ${codeScope === 'course' ? 'bg-pri text-white' : 'bg-surface2 text-dark2 hover:bg-pri-50'}`}
                >
                  <i className="fas fa-book me-1" />{lang === 'ar' ? 'كود لمقرر محدد' : 'Specific course'}
                </button>
                <button
                  type="button"
                  onClick={() => setCodeScope('all')}
                  className={`px-3 py-1.5 rounded-xl text-sm font-extrabold transition-all ${codeScope === 'all' ? 'bg-pri text-white' : 'bg-surface2 text-dark2 hover:bg-pri-50'}`}
                >
                  <i className="fas fa-layer-group me-1" />{lang === 'ar' ? 'كود لجميع المقررات' : 'All courses'}
                </button>
              </div>
              {codeScope === 'all' ? (
                <div className="bg-em2-50 text-em2-dark rounded-2xl px-4 py-3 text-sm font-bold mb-4">
                  {lang === 'ar'
                    ? 'سيفتح هذا الكود كل المقررات المدفوعة الحالية والمستقبلية حتى تاريخ الانتهاء — يُفعّله الطالب مرة واحدة فيُسجَّل تلقائياً في كل المدفوع المنشور.'
                    : 'This code opens every current and future paid course until expiry — the student redeems it once and is enrolled in all published paid courses.'}
                </div>
              ) : (
                <>
                  <label className="text-sm font-bold text-dark block mb-2">{t('codeCourse')}</label>
                  {paidCourses.length === 0 ? (
                    <div className="bg-acc-50 text-acc-dark rounded-2xl px-4 py-3 text-sm font-bold mb-2">
                      {lang === 'ar'
                        ? 'لا توجد مقررات مدفوعة — حدّد سعراً لمقرر من «إدارة المقررات» ليظهر هنا'
                        : 'No paid courses — set a price on a course to make it appear here'}
                    </div>
                  ) : (
                    <select
                      value={courseId}
                      onChange={(e) => setCourseId(e.target.value)}
                      className="field-input mb-4"
                    >
                      <option value="">{lang === 'ar' ? '— اختر المقرر المدفوع —' : '— pick a paid course —'}</option>
                      {paidCourses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title?.[lang] || c.title?.ar}{c.isPublished ? '' : (lang === 'ar' ? ' (مسودة)' : ' (draft)')}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              )}
              <label className="text-sm font-bold text-dark block mb-2">{t('durationDays')}</label>
              <div className="flex items-center gap-2 flex-wrap mb-2">
                {DAY_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setDays(p)}
                    className={`px-3 py-1.5 rounded-xl text-sm font-extrabold transition-all ${Number(days) === p ? 'bg-pri text-white' : 'bg-surface2 text-dark2 hover:bg-pri-50'}`}
                  >
                    {p}
                  </button>
                ))}
                <input
                  type="number"
                  min="1"
                  max="3650"
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                  className="field-input !w-28 text-center"
                />
              </div>
              <label className="text-sm font-bold text-dark block mb-2">{t('codeNote')}</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="field-input"
                maxLength={200}
                placeholder={lang === 'ar' ? 'ملاحظة اختيارية تظهر بجانب كل الأكواد…' : 'Optional note shown beside all generated codes…'}
              />
            </div>
            <div className="md:col-span-2">
              <button
                onClick={handleGenerate}
                disabled={generating || selectedStudents.size === 0}
                className="btn btn-pri"
              >
                {generating ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-key" />}
                {selectedStudents.size === 0
                  ? t('generateAccessCode')
                  : selectedStudents.size === 1
                    ? (lang === 'ar' ? 'توليد كود فردي للطالب المُحدد' : 'Generate a personal code for the selected student')
                    : (lang === 'ar' ? `توليد كود لكل طالب من الـ ${selectedStudents.size} المُحددين` : `Generate a code for each of the ${selectedStudents.size} selected students`)}
              </button>
            </div>
          </div>
        )}

        {/* الأكواد المولَّدة للتو — كل كود باسم طالبه (v64) */}
        {freshCodes.length > 0 && (
          <div className="mt-6 bg-pri-50 rounded-2xl p-5">
            <div className="flex items-center justify-between gap-3 flex-wrap mb-1">
              <h4 className="font-extrabold text-dark">
                <i className="fas fa-circle-check me-2 text-em2" />
                {lang === 'ar'
                  ? `الأكواد المولَّدة (${freshCodes.length}) — لكل طالب كوده`
                  : `Generated codes (${freshCodes.length}) — one per student`}
              </h4>
              <button onClick={copyAllFresh} className="btn btn-ghost btn-sm shrink-0">
                <i className="fas fa-copy" />{lang === 'ar' ? 'نسخ الكل بالأسماء' : 'Copy all with names'}
              </button>
            </div>
            <p className="text-muted text-xs mb-3">
              {lang === 'ar'
                ? 'الكود يُفعّل مرة واحدة عند استبداله من الطالب، وتبدأ المدة من لحظة التفعيل لا من التوليد.'
                : 'The code activates once when the student redeems it — validity starts at activation, not generation.'}
            </p>
            <div className="space-y-2">
              {freshCodes.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-3 bg-white rounded-xl px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-bold text-dark text-sm truncate">
                      {c.student
                        ? (lang === 'ar' ? (c.student.name?.ar || c.student.username) : (c.student.name?.en || c.student.username))
                        : '—'}
                    </p>
                    <code className="font-extrabold text-dark tracking-wider text-xs" dir="ltr">{c.code}</code>
                  </div>
                  <button onClick={() => copyCode(c.code)} className="btn btn-ghost btn-sm whitespace-nowrap">
                    <i className="fas fa-copy" />{t('copyCode')}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ── قائمة الأكواد ── */}
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <h3 className="font-extrabold text-dark">
          <i className="fas fa-list me-2 text-pri" />{t('accessCodesTab')}
          <span className="text-muted font-bold text-sm ms-2">({filteredCodes.length})</span>
        </h3>
        <div className="flex items-center gap-2 flex-wrap">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="field-input !w-auto">
            <option value="">{lang === 'ar' ? 'كل الحالات' : 'All statuses'}</option>
            <option value="unused">{t('statusUnused')}</option>
            <option value="active">{t('statusActive')}</option>
            <option value="expired">{t('statusExpired')}</option>
            <option value="revoked">{t('statusRevoked')}</option>
          </select>
          <input
            type="text"
            value={codeSearch}
            onChange={(e) => setCodeSearch(e.target.value)}
            placeholder={lang === 'ar' ? 'بحث بالكود/الطالب/المقرر…' : 'Search code / student / course…'}
            className="field-input !w-56"
          />
        </div>
      </div>

      <div className="card-flat overflow-hidden">
        {codes.length === 0 ? (
          <div className="text-center py-14 text-muted">
            <i className="fas fa-key text-3xl text-surface2 block mb-3" />
            {t('noAccessCodes')}
          </div>
        ) : filteredCodes.length === 0 ? (
          <div className="text-center py-14 text-muted">{t('noMatchInCourses')}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th dir="ltr">{t('accessCode')}</th>
                  <th>{t('codeStudent')}</th>
                  <th>{t('codeCourse')}</th>
                  <th>{t('codeStatus')}</th>
                  <th className="whitespace-nowrap">{lang === 'ar' ? 'التفاصيل' : 'Details'}</th>
                  <th>{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredCodes.map((c) => {
                  const st = statusChip(c.status);
                  return (
                    <tr key={c.id}>
                      <td>
                        <div className="flex items-center gap-2">
                          <code className="font-extrabold text-dark tracking-wider" dir="ltr">{c.code}</code>
                          <button onClick={() => copyCode(c.code)} className="text-muted hover:text-pri transition-colors" title={t('copyCode')}>
                            <i className="fas fa-copy" />
                          </button>
                        </div>
                        {c.note && <p className="text-muted text-xs mt-1">{c.note}</p>}
                      </td>
                      <td className="font-bold text-dark">
                        {c.student ? (lang === 'ar' ? (c.student.name?.ar || c.student.username) : (c.student.name?.en || c.student.username)) : '—'}
                        {c.student?.username && <p className="text-muted text-xs font-normal">{c.student.username}</p>}
                      </td>
                      <td className="text-dark2">
                        {c.allCourses ? (
                          <span className="bg-em2-50 text-em2-dark px-2 py-0.5 rounded-full text-xs font-extrabold whitespace-nowrap">
                            <i className="fas fa-layer-group me-1" />{lang === 'ar' ? 'جميع المقررات' : 'All courses'}
                          </span>
                        ) : (c.course ? (c.course.title?.[lang] || c.course.title?.ar) : '—')}
                      </td>
                      <td>
                        <span className={`${st.chip} px-3 py-1 rounded-full text-xs font-extrabold whitespace-nowrap`}>
                          <i className={`fas ${st.icon} me-1`} />
                          {t(`status${c.status ? c.status.charAt(0).toUpperCase() + c.status.slice(1) : 'Unused'}`) || c.status}
                        </span>
                      </td>
                      <td className="text-muted text-xs whitespace-nowrap">
                        <div>{lang === 'ar' ? 'وُلِّد' : 'Created'}: {fmtDate(c.createdAt, lang)}</div>
                        {c.activatedAt && <div>{lang === 'ar' ? 'فُعِّل' : 'Activated'}: {fmtDate(c.activatedAt, lang)}</div>}
                        {c.expiresAt && (
                          <div className={c.status === 'active' ? 'text-em2-dark font-bold' : ''}>
                            {lang === 'ar' ? 'ينتهي' : 'Expires'}: {fmtDate(c.expiresAt, lang)}
                            {c.status === 'active' && c.daysLeft !== null && ` (${c.daysLeft})`}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => handleToggleRevoke(c)}
                            disabled={busyId === c.id}
                            className={`btn btn-sm ${c.revokedAt ? 'btn-acc' : 'btn-ghost'}`}
                            title={c.revokedAt ? t('unrevokeCode') : t('revokeCode')}
                          >
                            {busyId === c.id ? <i className="fas fa-spinner fa-spin" /> : <i className={`fas ${c.revokedAt ? 'fa-play' : 'fa-ban'}`} />}
                            {c.revokedAt ? t('unrevokeCode') : t('revokeCode')}
                          </button>
                          <button
                            onClick={() => setDelConfirm({ id: c.id, label: c.code })}
                            className="btn btn-danger btn-sm"
                            title={t('delete')}
                          >
                            <i className="fas fa-trash" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* تأكيد الحذف */}
      <Modal
        isOpen={!!delConfirm}
        onClose={() => setDelConfirm(null)}
        title={t('delete')}
        size="sm"
      >
        <p className="text-dark font-bold mb-6">
          {lang === 'ar'
            ? `حذف الكود ${delConfirm?.label || ''} نهائياً؟ لا يمكن التراجع — إن كان الطالب مستخدماً له سيفقد الوصول فوراً.`
            : `Permanently delete code ${delConfirm?.label || ''}? This cannot be undone — if the student already redeemed it, access is lost immediately.`}
        </p>
        <div className="flex gap-3">
          <button onClick={handleDelete} disabled={!!busyId} className="btn btn-danger flex-1">
            {busyId ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-trash me-2" />{t('delete')}</>}
          </button>
          <button onClick={() => setDelConfirm(null)} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>
    </div>
  );
}
