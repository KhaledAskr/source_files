import { useCallback, useEffect, useMemo, useState } from 'react';
import api, { apiErrorMessage, safeText } from '../lib/api'; // v88 — رسائل نصية آمنة
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
import { useData } from '../contexts/DataContext';

/**
 * v99 — شاشة «الأرشيف» في لوحة المالك (طلب المالك):
 * «في شاشة المالك لا يظهر المدرسين والمفروض يظهر المدرسين ويكون هناك
 * ارشيف للمدرسين والطلبة والأدمن والمقررات يتم تخزينهم جميعاً علي الدرايف
 * ويمكن استرجاع أي منها مخصص عن طريق تشكبوكس».
 *
 * أربع فئات في مكان واحد: المدرسون + الطلبة + الأدمن + المقررات —
 *   - كل صف: تشكبوكس للاختيار + تاريخ النقل إلى الأرشيف + الأيام المتبقية
 *     (30 يوماً) + عدّادات بياناته + حالة لقطة Google Drive (تنزيل/انتظار).
 *   - «استعادة المحددين» يعيد كل ما اختارته تشكبوكساته بكامل بياناته فوراً.
 *   - التنقية النهائية: للطلبة والمقررات (حذف صلب بعد لقطة Drive) —
 *     المدرس/الأدمن يظلان قابلين للاستعادة أو يبقيان (استعادة أو بقاء،
 *     عمداً: حذف مدرس نهائياً يسقط مقرراته كاسكيداً من المخطط).
 *   - رفع اللقطات الناقصة على Drive يجري تلقائياً عند فتح الشاشة (دفعات
 *     صغيرة) — «تخزينهم جميعاً على الدرايف» بلا تدخل يدوي.
 * المدرسون/الطلبة/الأدمن من GET /users/trash (نفس نقطة سلة v86 — تعرض
 * كل الأدوار للمالك) والمقررات من GET /courses/trash (v99).
 */
export default function ArchiveScreen({ onChanged }) {
  const { lang } = useLang();
  const { show } = useToast();
  const { getTrash, restoreFromTrash, purgeTrash, getCourseTrash, restoreCourseTrash, purgeCourseTrash } = useData();
  const ar = lang === 'ar';

  const [userRows, setUserRows] = useState([]);
  const [courseRows, setCourseRows] = useState([]);
  const [retention, setRetention] = useState(30);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState(new Set()); // مفاتيح موحدة: u:<id> | c:<id>
  const [kindFilter, setKindFilter] = useState('all'); // all | TEACHER | STUDENT | ADMIN | COURSE
  const [busy, setBusy] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(null); // null | { users:[ids], courses:[ids], count }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [userData, courseData] = await Promise.allSettled([getTrash(), getCourseTrash()]);
      if (userData.status === 'fulfilled') {
        setUserRows((userData.value?.trash || []).map((r) => ({ ...r, kind: 'user' })));
        setRetention(userData.value?.retentionDays || 30);
      } else {
        setUserRows([]);
      }
      setCourseRows(courseData.status === 'fulfilled'
        ? (courseData.value?.trash || []).map((r) => ({ ...r, kind: 'course' }))
        : []);
      if (userData.status === 'rejected') {
        show(apiErrorMessage(userData.reason, ar ? 'تعذر تحميل أرشيف الحسابات' : 'Failed to load accounts archive'), 'error');
      }
      if (courseData.status === 'rejected') {
        show(apiErrorMessage(courseData.reason, ar ? 'تعذر تحميل أرشيف المقررات' : 'Failed to load courses archive'), 'error');
      }
      setSel(new Set());
    } finally {
      setLoading(false);
    }
  }, [getTrash, getCourseTrash, show, ar]);

  useEffect(() => { load(); }, [load]);

  // الصفوف الموحدة بعد الفلتر — المستخدم يحمل role والمقرر kind=course
  const rows = useMemo(() => {
    const all = [...userRows, ...courseRows];
    if (kindFilter === 'all') return all;
    if (kindFilter === 'COURSE') return all.filter((r) => r.kind === 'course');
    return all.filter((r) => r.kind === 'user' && r.role === kindFilter);
  }, [userRows, courseRows, kindFilter]);

  const counts = useMemo(() => ({
    TEACHER: userRows.filter((r) => r.role === 'TEACHER').length,
    STUDENT: userRows.filter((r) => r.role === 'STUDENT').length,
    ADMIN: userRows.filter((r) => r.role === 'ADMIN').length,
    COURSE: courseRows.length,
    all: userRows.length + courseRows.length,
  }), [userRows, courseRows]);

  const toggle = (key) => setSel((p) => {
    const n = new Set(p);
    if (n.has(key)) n.delete(key); else n.add(key);
    return n;
  });
  const allSelected = rows.length > 0 && rows.every((r) => sel.has(r.kind === 'course' ? `c:${r.id}` : `u:${r.id}`));

  const splitSel = (s) => {
    const u = [];
    const c = [];
    for (const k of s) {
      if (k.startsWith('c:')) c.push(k.slice(2));
      else if (k.startsWith('u:')) u.push(k.slice(2));
    }
    return { u, c };
  };

  const daysLeft = (purgeAt) => {
    if (!purgeAt) return null;
    const ms = new Date(purgeAt).getTime() - Date.now();
    return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
  };
  const fmtDate = (d) => {
    try { return new Date(d).toLocaleString(ar ? 'ar-EG' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }); }
    catch { return String(d || ''); }
  };

  const roleLabel = (role) => role === 'TEACHER' ? (ar ? 'مدرس' : 'Teacher')
    : role === 'ADMIN' ? (ar ? 'أدمن' : 'Admin')
    : role === 'OWNER' ? (ar ? 'مالك' : 'Owner') : (ar ? 'طالب' : 'Student');

  const doRestore = async ({ ids: selIds = null, courses: courseIds = null } = {}) => {
    // بدون معاملات: استعادة المحددين بالتشكبوكس — ومع معاملات: صف واحد
    let u = [];
    let c = [];
    if (selIds === null && courseIds === null) {
      ({ u, c } = splitSel(sel));
    } else {
      u = selIds || [];
      c = courseIds || [];
    }
    if (!u.length && !c.length) return;
    setBusy(true);
    try {
      const [ru, rc] = await Promise.allSettled([
        u.length ? restoreFromTrash({ ids: u }) : Promise.resolve(null),
        c.length ? restoreCourseTrash({ ids: c }) : Promise.resolve(null),
      ]);
      let total = 0;
      let skipped = 0;
      if (ru.status === 'fulfilled' && ru.value) { total += ru.value.restored || 0; skipped += ru.value.skipped?.length || 0; }
      if (rc.status === 'fulfilled' && rc.value) { total += rc.value.restored || 0; skipped += rc.value.skipped?.length || 0; }
      show(ar ? `تم استعادة ${total} عنصراً بالتشكبوكس بكامل بياناته` : `Restored ${total} item(s) with all data`, 'success');
      if (skipped) show(ar ? `تُجاوَز ${skipped} — تعارض اسم مستخدم/بريد` : `${skipped} skipped — username/email conflict`, 'warn');
      onChanged?.();
      await load();
    } catch (err) {
      show(apiErrorMessage(err, ar ? 'تعذرت الاستعادة' : 'Restore failed'), 'error');
    } finally { setBusy(false); }
  };

  const askPurge = () => {
    const { u, c } = splitSel(sel);
    if (!u.length && !c.length) return;
    const users = userRows.filter((r) => u.includes(r.id) && r.role === 'STUDENT').map((r) => r.id);
    const skippedRoles = u.length - users.length;
    setConfirmPurge({ users, courses: c, count: users.length + c.length, skippedRoles });
  };

  const doPurge = async ({ users, courses }) => {
    setBusy(true);
    try {
      const [pu, pc] = await Promise.allSettled([
        users.length ? purgeTrash({ ids: users }) : Promise.resolve(null),
        courses.length ? purgeCourseTrash({ ids: courses }) : Promise.resolve(null),
      ]);
      let total = 0;
      if (pu.status === 'fulfilled' && pu.value) total += pu.value.purged || 0;
      if (pc.status === 'fulfilled' && pc.value) total += pc.value.purged || 0;
      show(ar ? `حذف نهائي لـ ${total} عنصراً (لقطات Drive محفوظة)` : `Permanently purged ${total} (Drive snapshots kept)`, 'success');
      setConfirmPurge(null);
      onChanged?.();
      await load();
    } catch (err) {
      show(apiErrorMessage(err, ar ? 'تعذرت التنقية' : 'Purge failed'), 'error');
    } finally { setBusy(false); }
  };

  const downloadSnapshot = async (row) => {
    // التنزيل بـ axios مصادق (Bearer) — نفس أسلوب سلة v86
    try {
      const path = row.kind === 'course' ? `/courses/trash/${row.id}/snapshot` : `/users/trash/${row.id}/snapshot`;
      const resp = await api.get(path, { responseType: 'blob' });
      const blob = new Blob([resp.data], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const label = row.kind === 'course' ? safeText(row.title?.ar || row.id, row.id) : safeText(row.username || row.id, row.id);
      a.download = `archive-snapshot-${row.kind === 'course' ? 'course' : 'user'}-${label}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err) {
      show(apiErrorMessage(err, ar ? 'تعذر تنزيل اللقطة' : 'Snapshot download failed'), 'error'); // v88 — نص آمن
    }
  };

  const kindChips = [
    { key: 'all', label: ar ? 'الكل' : 'All', count: counts.all, icon: 'fa-layer-group' },
    { key: 'TEACHER', label: ar ? 'المدرسون' : 'Teachers', count: counts.TEACHER, icon: 'fa-chalkboard-teacher' },
    { key: 'STUDENT', label: ar ? 'الطلبة' : 'Students', count: counts.STUDENT, icon: 'fa-graduation-cap' },
    { key: 'ADMIN', label: ar ? 'الأدمن' : 'Admins', count: counts.ADMIN, icon: 'fa-user-shield' },
    { key: 'COURSE', label: ar ? 'المقررات' : 'Courses', count: counts.COURSE, icon: 'fa-book-open' },
  ];

  return (
    <div className="anim-fade">
      {/* شرح */}
      <div className="bg-surface2/60 rounded-2xl p-4 text-sm text-muted leading-relaxed mb-4">
        <p>
          <i className="fas fa-circle-info text-pri me-2" />
          {ar
            ? `أرشيف المدرسين والطلبة والأدمن والمقررات — كل ما حُذف يظهر هنا ${retention} يوماً بكامل بياناته، ويُخزَّن على Google Drive (زر اللقطة ينزّل النسخة الخارجية في أي وقت، واللقطات الناقصة تُرفع تلقائياً عند فتح الشاشة). حدِّد بالتشكبوكس ما تشاء واستعده بكامل بياناته — والتنقية النهائية للطلبة والمقررات فقط بعد لقطة Drive.`
            : `Archive of teachers, students, admins and courses — everything deleted shows here for ${retention} days with full data and is stored on Google Drive ("Snapshot" downloads the external copy anytime; missing snapshots upload automatically when this screen opens). Check any items and restore them with all their data — permanent purge applies to students and courses only, after a Drive snapshot.`}
        </p>
      </div>

      {/* فلاتر الفئات */}
      <div className="flex items-center gap-2 flex-wrap mb-4">
        {kindChips.map((ch) => (
          <button
            key={ch.key}
            onClick={() => setKindFilter(ch.key)}
            className={`btn btn-sm ${kindFilter === ch.key ? 'btn-pri' : 'btn-ghost'}`}
          >
            <i className={`fas ${ch.icon}`} />
            {ch.label}
            <span className="px-2 py-0.5 rounded-lg bg-surface2 text-xs font-extrabold">{ch.count}</span>
          </button>
        ))}
      </div>

      {/* شريط الإجراءات */}
      <div className="flex items-center gap-2 flex-wrap mb-4">
        <button onClick={doRestore} disabled={busy || sel.size === 0} className="btn btn-pri btn-sm">
          <i className="fas fa-rotate-left" />{ar ? `استعادة المحددين (${sel.size})` : `Restore selected (${sel.size})`}
        </button>
        <button onClick={askPurge} disabled={busy || sel.size === 0} className="btn btn-danger btn-sm">
          <i className="fas fa-fire" />{ar ? `تنقية نهائية (${sel.size})` : `Purge selected (${sel.size})`}
        </button>
        <label className="btn btn-ghost btn-sm cursor-pointer select-none">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => setSel(allSelected ? new Set() : new Set(rows.map((r) => r.kind === 'course' ? `c:${r.id}` : `u:${r.id}`)))}
            className="me-2"
          />
          {ar ? 'تحديد الكل' : 'Select all'}
        </label>
        {busy && <span className="text-sm text-muted"><i className="fas fa-spinner fa-spin me-2" />{ar ? 'جارٍ التنفيذ…' : 'Working…'}</span>}
        <span className="ms-auto text-xs text-muted"><i className="fas fa-database me-1" />{ar ? 'التنقية النهائية للطلبة والمقررات فقط' : 'Purge applies to students and courses only'}</span>
      </div>

      {/* الجدول */}
      {loading ? (
        <p className="text-center text-muted py-10"><i className="fas fa-spinner fa-spin me-2" />{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : rows.length === 0 ? (
        <div className="text-center py-12">
          <i className="fas fa-inbox text-4xl text-muted/40 mb-3" />
          <p className="text-muted">{ar ? 'الأرشيف فارغ — لا عناصر محذوفة في هذه الفئة' : 'Archive is empty for this category'}</p>
        </div>
      ) : (
        <div className="border border-surface2 rounded-2xl overflow-hidden">
          <div className="max-h-[56vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface2/70 sticky top-0">
                <tr className="text-dark">
                  <th className="p-2 w-8"></th>
                  <th className="p-2 text-start">{ar ? 'العنصر' : 'Item'}</th>
                  <th className="p-2 text-start">{ar ? 'النوع' : 'Type'}</th>
                  <th className="p-2 text-start">{ar ? 'حُذف في' : 'Deleted at'}</th>
                  <th className="p-2 text-start">{ar ? 'المتبقي' : 'Remaining'}</th>
                  <th className="p-2 text-start">{ar ? 'البيانات' : 'Data'}</th>
                  <th className="p-2 text-start">{ar ? 'الإجراءات' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const left = daysLeft(r.purgeAt);
                  const key = r.kind === 'course' ? `c:${r.id}` : `u:${r.id}`;
                  const isCourse = r.kind === 'course';
                  const name = isCourse ? (r.title?.ar || '—') : (r.name?.ar || '—');
                  const sub = isCourse ? (r.teacherName?.ar ? `${ar ? 'المعلم' : 'Teacher'}: ${r.teacherName.ar}` : '') : `@${safeText(r.username, '')}`;
                  const color = isCourse ? (r.teacherColor || '#1B39C9') : (r.color || '#0891B2');
                  const purgable = isCourse || r.role === 'STUDENT';
                  return (
                    <tr key={key} className="border-t border-surface2">
                      <td className="p-2"><input type="checkbox" checked={sel.has(key)} onChange={() => toggle(key)} /></td>
                      <td className="p-2">
                        <div className="flex items-center gap-2">
                          <span className="w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-extrabold" style={{ background: color }}>
                            {safeText(name, '?').slice(0, 1)}
                          </span>
                          <div>
                            <p className="font-extrabold text-dark leading-tight">{safeText(name, '—')}</p>
                            <p className="text-xs text-muted font-mono" dir="ltr">{sub}</p>
                          </div>
                        </div>
                      </td>
                      <td className="p-2"><span className="px-2 py-0.5 rounded-lg bg-surface2 text-muted text-xs font-extrabold">{isCourse ? (ar ? 'مقرر' : 'Course') : roleLabel(r.role)}</span></td>
                      <td className="p-2 text-muted text-xs">{safeText(fmtDate(r.deletedAt), '')}</td>
                      <td className="p-2">
                        {left === null ? '—' : (
                          <span className={`px-2 py-0.5 rounded-lg text-xs font-extrabold ${left <= 3 ? 'bg-rose2-50 text-rose2' : left <= 10 ? 'bg-amber-50 text-amber-700' : 'bg-em2-50 text-em2-dark'}`}>
                            {ar ? `${safeText(left, '0')} يوم` : `${safeText(left, '0')}d`}
                          </span>
                        )}
                      </td>
                      <td className="p-2 text-xs text-muted whitespace-nowrap">
                        {isCourse ? (
                          <>
                            <i className="fas fa-book me-1 text-pri" />{r.counts?.lessons ?? 0}
                            <i className="fas fa-clipboard-question mx-2 text-pri" />{r.counts?.tests ?? 0}
                            <i className="fas fa-user-graduate mx-2 text-pri" />{r.counts?.enrollments ?? 0}
                          </>
                        ) : (
                          <>
                            <i className="fas fa-book me-1 text-pri" />{r.counts?.courses ?? 0}
                            <i className="fas fa-clipboard-question mx-2 text-pri" />{r.counts?.attempts ?? 0}
                            <i className="fas fa-star mx-2 text-pri" />{r.counts?.grades ?? 0}
                          </>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => doRestore(r.kind === 'course' ? { ids: [], courses: [r.id] } : { ids: [r.id], courses: [] })}
                            disabled={busy}
                            className="btn btn-ghost btn-sm px-2 py-1 text-xs"
                            title={ar ? 'استعادة بكل البيانات' : 'Restore with all data'}
                          >
                            <i className="fas fa-rotate-left text-pri" />{ar ? 'استعادة' : 'Restore'}
                          </button>
                          {r.snapshotReady ? (
                            <button onClick={() => downloadSnapshot(r)} className="btn btn-ghost btn-sm px-2 py-1 text-xs" title={ar ? 'تنزيل لقطة Google Drive' : 'Download Drive snapshot'}>
                              <i className="fas fa-cloud-arrow-down" />{ar ? 'اللقطة' : 'Snapshot'}
                            </button>
                          ) : (
                            <span className="text-xs text-muted" title={ar ? 'تُرفع اللقطة تلقائياً عند فتح الأرشيف وقبل التنقية النهائية' : 'Snapshot uploads automatically when the archive opens and before purge'}>
                              <i className="fas fa-cloud" />
                            </span>
                          )}
                          {!purgable && (
                            <span className="text-[10px] text-muted" title={ar ? 'المدرس/الأدمن يُستعاد أو يبقى — التنقية النهائية غير متاحة عمداً (حذف المدرس النهائي يسقط مقرراته كاسكيداً)' : 'Teachers/admins are restored or kept — permanent purge is intentionally unavailable'}>
                              <i className="fas fa-lock" />
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* تأكيد التنقية النهائية */}
      {confirmPurge && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-dark/60 backdrop-blur-sm" onClick={() => !busy && setConfirmPurge(null)} />
          <div className="relative bg-white rounded-3xl shadow-2xl w-full max-w-lg p-7 anim-fade">
            <h4 className="text-xl font-extrabold text-rose2 mb-3">
              <i className="fas fa-triangle-exclamation me-2" />{ar ? 'حذف نهائي لا رجعة فيه' : 'Permanent, irreversible deletion'}
            </h4>
            <p className="text-sm text-muted leading-relaxed mb-4">
              {ar
                ? `سيُحذف نهائياً ${confirmPurge.count} عنصراً (${confirmPurge.users.length ? `${confirmPurge.users.length} طالب` : ''}${confirmPurge.users.length && confirmPurge.courses.length ? ' + ' : ''}${confirmPurge.courses.length ? `${confirmPurge.courses.length} مقرر بكامل دروسه ومواده واختباراته وتسجيلاته` : ''}) من القاعدة مع كل ما يتصل به. قبل الحذف تُرفع لقطة JSON كاملة على Google Drive (إن لم توجد) وتبقى هناك نسخة خارجية قابلة للتنزيل. هل أنت متأكد؟`
                : `${confirmPurge.count} item(s) will be permanently deleted with everything attached. A full JSON snapshot is uploaded to Google Drive first (if missing) and stays as an external copy. Are you sure?`}
            </p>
            {confirmPurge.skippedRoles > 0 && (
              <p className="text-xs text-amber-700 bg-amber-50 rounded-xl p-3 mb-4">
                <i className="fas fa-lock me-1" />
                {ar
                  ? `${confirmPurge.skippedRoles} من المحددين (مدرس/أدمن) لن يُنقَّى — التنقية للطلبة والمقررات فقط، والمدرس يظل في الأرشيف قابل للاستعادة.`
                  : `${confirmPurge.skippedRoles} selected teacher/admin item(s) will not be purged — purge applies to students and courses only.`}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button onClick={() => setConfirmPurge(null)} disabled={busy} className="btn btn-ghost btn-sm">{ar ? 'إلغاء' : 'Cancel'}</button>
              <button onClick={() => doPurge({ users: confirmPurge.users, courses: confirmPurge.courses })} disabled={busy} className="btn btn-danger btn-sm">
                {busy ? <i className="fas fa-spinner fa-spin me-1" /> : <i className="fas fa-fire me-1" />}{ar ? 'نعم — حذف نهائي' : 'Yes — purge'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
