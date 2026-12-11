import { useCallback, useEffect, useState } from 'react';
import Modal from './Modal';
import api, { apiErrorMessage, safeText } from '../lib/api'; // v88 — رسائل نصية آمنة (علاج انهيار React #31)
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
import { useData } from '../contexts/DataContext';

/**
 * v86 — نافذة سلة المحذوفات (نقطتا 2+3 من طلب المالك):
 *   - كل حساب محذوف يظهر هنا مع تاريخ حذفه وعدد أيامه المتبقية (30 يوماً)
 *     وعدّادات بياناته (مقررات/محاولات/درجات) وحالة لقطة Google Drive.
 *   - استعادة فردي أو مجموعة أو الكل — يعيد الحساب بكل بياناته فوراً
 *     (تسجيلات + تقدم + محاولات + درجات).
 *   - تنقية نهائية (حذف دائم) فردي أو مجموعة — لقطة Drive تُرفع قبل الحذف
 *     إن لم توجد، وملفها يُنزَّل بزر «اللقطة» قبل أو بعد التنقية.
 *   - المحذوفون المنتهون (>30 يوماً) يُنقَّون تلقائياً عند فتح السلة.
 *   - حذف المدرس النهائي غير متاح عمداً (يسقط مقرراته كاسكيدياً) — يُستعاد
 *     أو يبقى في السلة.
 */
export default function TrashModal({ isOpen, onClose, onChanged }) {
  const { lang } = useLang();
  const { show } = useToast();
  const { getTrash, restoreFromTrash, purgeTrash } = useData();
  const ar = lang === 'ar';

  const [rows, setRows] = useState([]);
  const [retention, setRetention] = useState(30);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(null); // null | { ids, count, all }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getTrash();
      setRows(data.trash || []);
      setRetention(data.retentionDays || 30);
      setSel(new Set());
    } catch (err) {
      // v88 — الرسالة نص دائماً (جسم منصة الاستضافة قد يحمل error ككائن {code,message})
      show(apiErrorMessage(err, ar ? 'تعذر تحميل السلة' : 'Failed to load trash'), 'error');
    } finally {
      setLoading(false);
    }
  }, [getTrash, show, ar]);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  const toggle = (id) => setSel((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const allSelected = rows.length > 0 && sel.size === rows.length;

  const daysLeft = (purgeAt) => {
    if (!purgeAt) return null;
    const ms = new Date(purgeAt).getTime() - Date.now();
    return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
  };
  const fmtDate = (d) => {
    try { return new Date(d).toLocaleString(ar ? 'ar-EG' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }); }
    catch { return String(d || ''); }
  };

  const doRestore = async ({ ids, all }) => {
    setBusy(true);
    try {
      const data = await restoreFromTrash(ids ? { ids } : { all: true });
      show(ar ? `تم استعادة ${data.restored} حساباً بكل بياناته` : `Restored ${data.restored} accounts`, 'success');
      if (data.skipped?.length) {
        show(ar ? `تُجاوَز ${data.skipped.length} — تعارض اسم مستخدم/بريد` : `${data.skipped.length} skipped — username/email conflict`, 'warn');
      }
      onChanged?.();
      await load();
    } catch (err) {
      show(apiErrorMessage(err, ar ? 'تعذرت الاستعادة' : 'Restore failed'), 'error'); // v88 — نص آمن
    } finally { setBusy(false); }
  };

  const doPurge = async ({ ids, all }) => {
    setBusy(true);
    try {
      const data = await purgeTrash(ids ? { ids } : { all: true });
      show(ar ? `حذف نهائي لـ ${data.purged} حساباً (لقطات Drive محفوظة)` : `Permanently purged ${data.purged} (Drive snapshots kept)`, 'success');
      setConfirmPurge(null);
      onChanged?.();
      await load();
    } catch (err) {
      show(apiErrorMessage(err, ar ? 'تعذرت التنقية' : 'Purge failed'), 'error'); // v88 — نص آمن
    } finally { setBusy(false); }
  };

  const downloadSnapshot = async (row) => {
    // v86 — التنزيل بـ axios مصادق (Bearer) بدل رابط مجرد لا يحمل التوكن
    try {
      const resp = await api.get(`/users/trash/${row.id}/snapshot`, { responseType: 'blob' });
      const blob = new Blob([resp.data], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `trash-snapshot-${row.username}-${row.id}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err) {
      show(apiErrorMessage(err, ar ? 'تعذر تنزيل اللقطة' : 'Snapshot download failed'), 'error'); // v88 — نص آمن
    }
  };

  const roleLabel = (role) => role === 'TEACHER' ? (ar ? 'مدرس' : 'Teacher')
    : role === 'ADMIN' ? (ar ? 'أدمن' : 'Admin')
    : role === 'OWNER' ? (ar ? 'مالك' : 'Owner') : (ar ? 'طالب' : 'Student');

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="5xl"
      title={<><i className="fas fa-trash-can text-rose2 me-2" />{ar ? `سلة المحذوفات (${rows.length})` : `Trash (${rows.length})`}</>}>
      {/* شرح */}
      <div className="bg-surface2/60 rounded-2xl p-4 text-sm text-muted leading-relaxed mb-4">
        <p>
          <i className="fas fa-circle-info text-pri me-2" />
          {ar
            ? `المحذوف هنا اختفى من كل الشاشات ولكنه حي في القاعدة بكل بياناته (تسجيلات + تقدم + محاولات + درجات) لمدة ${retention} يوماً — بعدها يُحذف نهائياً تلقائياً مع رفع لقطة كاملة على Google Drive قبل الحذف. زر «اللقطة» ينزّل ملف النسخة الخارجية في أي وقت.`
            : `Trashed accounts are hidden from every screen but fully alive in the database (enrollments + progress + attempts + grades) for ${retention} days — then auto-purged, after uploading a full snapshot to Google Drive. "Snapshot" downloads the external copy anytime.`}
        </p>
      </div>

      {/* شريط الإجراءات */}
      <div className="flex items-center gap-2 flex-wrap mb-4">
        <button onClick={() => doRestore({ ids: rows.length === sel.size ? null : [...sel], all: allSelected })}
          disabled={busy || (sel.size === 0 && !allSelected)} className="btn btn-pri btn-sm">
          <i className="fas fa-rotate-left" />{ar ? (allSelected ? 'استعادة الكل' : `استعادة المحددين (${sel.size})`) : (allSelected ? 'Restore all' : `Restore selected (${sel.size})`)}
        </button>
        <button onClick={() => setConfirmPurge({ ids: allSelected ? null : [...sel], count: allSelected ? rows.length : sel.size })}
          disabled={busy || sel.size === 0} className="btn btn-danger btn-sm">
          <i className="fas fa-fire" />{ar ? `تنقية نهائية (${sel.size})` : `Purge selected (${sel.size})`}
        </button>
        <label className="btn btn-ghost btn-sm cursor-pointer select-none">
          <input type="checkbox" checked={allSelected} onChange={() => setSel(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} className="me-2" />
          {ar ? 'تحديد الكل' : 'Select all'}
        </label>
        {busy && <span className="text-sm text-muted"><i className="fas fa-spinner fa-spin me-2" />{ar ? 'جارٍ التنفيذ…' : 'Working…'}</span>}
        <span className="ms-auto text-xs text-muted"><i className="fas fa-database me-1" />{ar ? 'التنقية النهائية للطلاب فقط' : 'Purge applies to students only'}</span>
      </div>

      {/* الجدول */}
      {loading ? (
        <p className="text-center text-muted py-10"><i className="fas fa-spinner fa-spin me-2" />{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : rows.length === 0 ? (
        <div className="text-center py-12">
          <i className="fas fa-inbox text-4xl text-muted/40 mb-3" />
          <p className="text-muted">{ar ? 'السلة فارغة — لا حسابات محذوفة' : 'Trash is empty'}</p>
        </div>
      ) : (
        <div className="border border-surface2 rounded-2xl overflow-hidden">
          <div className="max-h-[42vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface2/70 sticky top-0">
                <tr className="text-dark">
                  <th className="p-2 w-8"></th>
                  <th className="p-2 text-start">{ar ? 'الحساب' : 'Account'}</th>
                  <th className="p-2 text-start">{ar ? 'الدور' : 'Role'}</th>
                  <th className="p-2 text-start">{ar ? 'حُذف في' : 'Deleted at'}</th>
                  <th className="p-2 text-start">{ar ? 'المتبقي' : 'Remaining'}</th>
                  <th className="p-2 text-start">{ar ? 'البيانات' : 'Data'}</th>
                  <th className="p-2 text-start">{ar ? 'الإجراءات' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const left = daysLeft(r.purgeAt);
                  return (
                    <tr key={r.id} className="border-t border-surface2">
                      <td className="p-2"><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
                      <td className="p-2">
                        <div className="flex items-center gap-2">
                          <span className="w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-extrabold" style={{ background: r.color || '#0891B2' }}>
                            {safeText((r.name?.ar || '?'), '?').slice(0, 1)}
                          </span>
                          <div>
                            <p className="font-extrabold text-dark leading-tight">{safeText(r.name?.ar, '—')}</p>
                            <p className="text-xs text-muted font-mono" dir="ltr">@{safeText(r.username, '')}</p>
                          </div>
                        </div>
                      </td>
                      <td className="p-2"><span className="px-2 py-0.5 rounded-lg bg-surface2 text-muted text-xs font-extrabold">{roleLabel(r.role)}</span></td>
                      <td className="p-2 text-muted text-xs">{safeText(fmtDate(r.deletedAt), '')}</td>
                      <td className="p-2">
                        {left === null ? '—' : (
                          <span className={`px-2 py-0.5 rounded-lg text-xs font-extrabold ${left <= 3 ? 'bg-rose2-50 text-rose2' : left <= 10 ? 'bg-amber-50 text-amber-700' : 'bg-em2-50 text-em2-dark'}`}>
                            {ar ? `${safeText(left, '0')} يوم` : `${safeText(left, '0')}d`}
                          </span>
                        )}
                      </td>
                      <td className="p-2 text-xs text-muted">
                        <i className="fas fa-book me-1 text-pri" />{r.counts?.courses ?? 0}
                        <i className="fas fa-clipboard-question mx-2 text-pri" />{r.counts?.attempts ?? 0}
                        <i className="fas fa-star mx-2 text-pri" />{r.counts?.grades ?? 0}
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-1">
                          <button onClick={() => doRestore({ ids: [r.id] })} disabled={busy}
                            className="btn btn-ghost btn-sm px-2 py-1 text-xs" title={ar ? 'استعادة بكل البيانات' : 'Restore with all data'}>
                            <i className="fas fa-rotate-left text-pri" />{ar ? 'استعادة' : 'Restore'}
                          </button>
                          {r.snapshotReady ? (
                            <button onClick={() => downloadSnapshot(r)} className="btn btn-ghost btn-sm px-2 py-1 text-xs" title={ar ? 'تنزيل لقطة Google Drive' : 'Download Drive snapshot'}>
                              <i className="fas fa-cloud-arrow-down" />{ar ? 'اللقطة' : 'Snapshot'}
                            </button>
                          ) : (
                            <span className="text-xs text-muted" title={ar ? 'تُرفع اللقطة قبل التنقية النهائية' : 'Snapshot is uploaded right before purge'}>
                              <i className="fas fa-cloud" />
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
                ? `سيُحذف ${confirmPurge.count} حساباً نهائياً من القاعدة مع كل تسجيلاته وتقدمه ومحاولاته ودرجاته. قبل الحذف تُرفع لقطة JSON كاملة على Google Drive (إن لم توجد) وتبقى هناك نسخة خارجية قابلة للتنزيل. هل أنت متأكد؟`
                : `${confirmPurge.count} account(s) will be permanently deleted with all enrollments, progress, attempts and grades. A full JSON snapshot is uploaded to Google Drive first (if missing) and stays as an external copy. Are you sure?`}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button onClick={() => setConfirmPurge(null)} disabled={busy} className="btn btn-ghost btn-sm">{ar ? 'إلغاء' : 'Cancel'}</button>
              <button onClick={() => doPurge({ ids: confirmPurge.ids, all: false })} disabled={busy} className="btn btn-danger btn-sm">
                {busy ? <i className="fas fa-spinner fa-spin me-1" /> : <i className="fas fa-fire me-1" />}{ar ? 'نعم — حذف نهائي' : 'Yes — purge'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
