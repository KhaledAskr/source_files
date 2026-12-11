import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';

/**
 * v122 — شاشة المالك «جسر الرسائل» (SMS Bridge)
 * ============================================================
 * مركز التحكم بأتمتة المحفظة (الدرجة 2.5):
 *   1. بطاقة حالة الجهاز: متصل/غير متصل (نبضة < 6 ساعات) + البطارية + آخر ظهور
 *   2. اقتران جهاز جديد: رمز 6 أرقام (15 دقيقة، استخدام واحد) + نص QR
 *   3. السجل الخام الكامل: كل رسالة وصلت بنصها (بحث + فلترة) — الدليل لا يُحذف
 *   4. طابور الإيداعات غير المطابقة + ربط يدوي بطلب معلق بضغطة
 *   5. اللصق اليدوي الدائم: بلا تطبيق — نفس خط التحليل والمطابقة والتفعيل
 *   6. معايرة الأنماط: لصق رسالة → اختبار → تعديل regexp → حفظ (يسري فورًا)
 *
 * للمالك حصراً (الحرس الخادمي OWNER على كل مسارات /api/sms-bridge الإدارية).
 */
const STATUS_BADGE = {
  activated: { label: 'مفعّل تلقائياً', cls: 'bg-em2-50 text-em2-dark border-em2/20' },
  parsed: { label: 'مفهومة', cls: 'bg-acc-50 text-acc-dark border-acc/20' },
  unmatched: { label: 'غير مطابقة', cls: 'bg-amber-50 text-amber-800 border-amber-300' },
  unparsed: { label: 'غير مفهومة', cls: 'bg-rose2-50 text-rose2-dark border-rose2/20' },
  ignored: { label: 'متجاهلة (مرسل مفلتر)', cls: 'bg-surface text-muted border-surface2' },
};

const WALLETS = [
  { key: 'vodafone', label: 'فودافون كاش' },
  { key: 'etisalat', label: 'اتصالات كاش' },
  { key: 'orange', label: 'أورنج كاش' },
  { key: 'we', label: 'WE Pay' },
  { key: 'instapay', label: 'InstaPay' },
  { key: 'generic', label: 'نمط عام' },
];

export default function SmsBridgeScreen() {
  const { t } = useLang();
  const { show } = useToast();
  const {
    getSmsDevices, pairSmsDevice, revokeSmsDevice,
    getSmsMessages, getUnmatchedSms, getWalletPendingPayments, linkSmsToPayment,
    pasteSmsManual, getSmsParsers, saveSmsParsers, testSmsParser,
  } = useData();

  const [loading, setLoading] = useState(true);
  const [devices, setDevices] = useState([]);
  const [offlineAfterHours, setOfflineAfterHours] = useState(6);
  const [sub, setSub] = useState('status'); // status | log | unmatched | manual | calibrate
  const [pairing, setPairing] = useState(null); // { code, qrText, expiresAt, label }
  const [pairLabel, setPairLabel] = useState('');

  // السجل الخام
  const [log, setLog] = useState({ messages: [], total: 0 });
  const [logStatus, setLogStatus] = useState('all');
  const [logQuery, setLogQuery] = useState('');

  // الطابور غير المطابق + الطلبات المعلقة
  const [unmatched, setUnmatched] = useState([]);
  const [pendingPayments, setPendingPayments] = useState([]);
  const [linking, setLinking] = useState(null); // { messageId, paymentId }

  // اللصق اليدوي
  const [manualSender, setManualSender] = useState('VodafoneCash');
  const [manualBody, setManualBody] = useState('');
  const [manualResult, setManualResult] = useState(null);
  const [manualBusy, setManualBusy] = useState(false);

  // المعايرة
  const [calWallet, setCalWallet] = useState('vodafone');
  const [patterns, setPatterns] = useState(null); // { effective, defaults, custom, senderFilter }
  const [calEdit, setCalEdit] = useState({}); // قيم الخانات الجاري تحريرها
  const [calTestBody, setCalTestBody] = useState('');
  const [calTestSender, setCalTestSender] = useState('VodafoneCash');
  const [calResult, setCalResult] = useState(null);
  const [calBusy, setCalBusy] = useState(false);

  const fmtDate = (d) => (d ? new Date(d).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'medium' }) : '—');
  const fmtMoney = (n) => (n != null ? `${Number(n).toLocaleString('ar-EG')} ج.م` : '—');

  /* ---------------- تحميل الحالة ---------------- */

  const loadDevices = useCallback(async () => {
    try {
      const d = await getSmsDevices();
      setDevices(d.devices || []);
      setOfflineAfterHours(d.offlineAfterHours || 6);
    } catch { /* توست من المعترض العام */ }
  }, [getSmsDevices]);

  const loadLog = useCallback(async () => {
    try {
      const r = await getSmsMessages({ status: logStatus === 'all' ? null : logStatus, q: logQuery || null, limit: 60 });
      setLog(r);
    } catch { /* تجاهل */ }
  }, [getSmsMessages, logStatus, logQuery]);

  const loadUnmatched = useCallback(async () => {
    try {
      const [u, p] = await Promise.all([getUnmatchedSms(), getWalletPendingPayments()]);
      setUnmatched(u || []);
      setPendingPayments(p || []);
    } catch { /* تجاهل */ }
  }, [getUnmatchedSms, getWalletPendingPayments]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await Promise.all([loadDevices(), loadLog(), loadUnmatched()]);
      setLoading(false);
    })();
    // نبضة الجهاز قد تتغير — تحديث خفيف كل دقيقة أثناء وجود المالك بالشاشة
    const iv = setInterval(loadDevices, 60_000);
    return () => clearInterval(iv);
  }, [loadDevices, loadLog, loadUnmatched]);

  /* ---------------- الاقتران ---------------- */

  const startPairing = async () => {
    try {
      const r = await pairSmsDevice(pairLabel || 'جهاز المالك');
      setPairing(r);
      setPairLabel('');
    } catch (e) {
      show(e?.response?.data?.error || t('error'), 'error');
    }
  };

  const doRevoke = async (id) => {
    if (!window.confirm('إبطال هذا الجهاز؟ سيُقطع توكنه فوراً ولن يستطيع إرسال أي رسالة.')) return;
    try {
      await revokeSmsDevice(id);
      show('أُبطل الجهاز', 'success');
      loadDevices();
    } catch (e) {
      show(e?.response?.data?.error || t('error'), 'error');
    }
  };

  /* ---------------- الربط اليدوي ---------------- */

  const doLink = async () => {
    if (!linking?.messageId || !linking?.paymentId) return;
    try {
      const r = await linkSmsToPayment(linking.messageId, linking.paymentId);
      show(r?.matched ? 'تم الربط والتفعيل ✓' : 'تعذّر الربط', r?.matched ? 'success' : 'error');
      setLinking(null);
      loadUnmatched();
      loadLog();
    } catch (e) {
      show(e?.response?.data?.error || 'تعذّر الربط', 'error');
    }
  };

  /* ---------------- اللصق اليدوي ---------------- */

  const doManualPaste = async () => {
    if (!manualBody.trim()) { show('الصق نص الرسالة أولاً', 'error'); return; }
    setManualBusy(true);
    setManualResult(null);
    try {
      const r = await pasteSmsManual(manualSender, manualBody);
      setManualResult(r);
      show(r?.matched ? 'تمت المطابقة والتفعيل تلقائياً ✓' : (r?.parsed?.ok ? 'فُهمت الرسالة لكن بلا طلب مطابق — في الطابور' : 'لم تُفهم الرسالة — راجع أداة المعايرة'), r?.matched ? 'success' : 'info');
      loadLog();
      loadUnmatched();
    } catch (e) {
      show(e?.response?.data?.error || t('error'), 'error');
    } finally {
      setManualBusy(false);
    }
  };

  /* ---------------- المعايرة ---------------- */

  useEffect(() => {
    if (sub !== 'calibrate' || patterns) return;
    getSmsParsers().then(setPatterns).catch(() => show('تعذّر تحميل الأنماط', 'error'));
  }, [sub, patterns, getSmsParsers, show]);

  const currentPattern = patterns?.effective?.[calWallet] || {};
  const editVal = (field) => (calEdit[`${calWallet}.${field}`] != null ? calEdit[`${calWallet}.${field}`] : (currentPattern[field] || ''));

  const setEditVal = (field, v) => setCalEdit((p) => ({ ...p, [`${calWallet}.${field}`]: v }));

  const doTestPattern = async () => {
    if (!calTestBody.trim()) { show('الصق رسالة تجربة أولاً', 'error'); return; }
    setCalBusy(true);
    setCalResult(null);
    try {
      const r = await testSmsParser({
        key: calWallet,
        accept: editVal('accept'), reject: editVal('reject'),
        amount: editVal('amount'), ref: editVal('ref'), sender: editVal('sender'),
        testSender: calTestSender, body: calTestBody,
      });
      setCalResult(r);
    } catch (e) {
      show(e?.response?.data?.error || 'خطأ في النمط — راجع الصياغة', 'error');
    } finally {
      setCalBusy(false);
    }
  };

  const doSavePatterns = async () => {
    setCalBusy(true);
    try {
      // نبني JSON كامل: القيم الحالية الفعالة + تعديلات هذه المحفظة
      const next = { ...(patterns?.custom || {}) };
      const eff = patterns?.effective?.[calWallet] || {};
      next[calWallet] = {
        ...(next[calWallet] || {}),
        label: eff.label,
        accept: editVal('accept'), reject: editVal('reject'),
        amount: editVal('amount'), ref: editVal('ref'), sender: editVal('sender'),
      };
      await saveSmsParsers({ smsParsers: next });
      const fresh = await getSmsParsers();
      setPatterns(fresh);
      setCalEdit({});
      show('حُفظ النمط — يسري على الرسائل القادمة فوراً', 'success');
    } catch (e) {
      show(e?.response?.data?.error || 'تعذّر الحفظ', 'error');
    } finally {
      setCalBusy(false);
    }
  };

  /* ---------------- العرض ---------------- */

  if (loading) {
    return (
      <div className="p-10 text-center text-muted">
        <i className="fas fa-spinner fa-spin text-3xl mb-3 block" />
        {t('loading') || 'جارٍ التحميل...'}
      </div>
    );
  }

  const anyDeviceOffline = devices.length > 0 && devices.every((d) => !d.online);

  return (
    <div className="anim-fade">
      {/* لافتة انقطاع النبضة — أخطر شيء في الأتمتة فشل صامت لا يُلاحظ */}
      {anyDeviceOffline && (
        <div className="mb-5 rounded-2xl border border-rose2/30 bg-rose2-50 px-5 py-3 flex items-center gap-3">
          <i className="fas fa-triangle-exclamation text-rose2 text-xl" />
          <p className="text-rose2-dark font-bold text-sm">
            جسر SMS غير متصل — لم تصل نبضة حياة منذ أكثر من {offlineAfterHours} ساعة. راجع هاتف الجسر (الشبكة؟ البطارية؟ قتله أندرويد؟).
          </p>
        </div>
      )}

      <div className="flex items-center justify-between flex-wrap gap-3 mb-5">
        <h2 className="text-2xl font-black text-dark">
          <i className="fas fa-mobile-screen me-2 text-pri" />جسر الرسائل — أتمتة المحفظة
        </h2>
        <div className="flex gap-2 flex-wrap text-sm">
          {[
            ['status', 'fa-mobile-screen', 'الأجهزة'],
            ['log', 'fa-inbox', 'سجل الرسائل'],
            ['unmatched', 'fa-triangle-exclamation', `غير مطابق (${unmatched.length})`],
            ['manual', 'fa-paste', 'لصق يدوي'],
            ['calibrate', 'fa-sliders', 'معايرة الأنماط'],
          ].map(([id, icon, label]) => (
            <button
              key={id}
              onClick={() => setSub(id)}
              className={`btn btn-sm ${sub === id ? 'btn-pri' : 'btn-ghost border border-surface2'}`}
            >
              <i className={`fas ${icon}`} />{label}
            </button>
          ))}
        </div>
      </div>

      {/* ============ الأجهزة ============ */}
      {sub === 'status' && (
        <div className="space-y-4">
          {devices.length === 0 ? (
            <div className="card-flat p-10 text-center">
              <i className="fas fa-mobile-screen text-4xl text-surface2 mb-3 block" />
              <p className="text-dark font-bold mb-1">لا جهاز مقترن بعد</p>
              <p className="text-muted text-sm mb-5">اقرنوا هاتف أندرويد يستقبل رسائل المحافظ — أو استخدموا «اللصق اليدوي» بلا جهاز.</p>
            </div>
          ) : devices.map((d) => (
            <div key={d.id} className="card-flat p-5">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-4">
                  <span className={`w-3 h-3 rounded-full ${d.online ? 'bg-em2' : 'bg-rose2'}`} />
                  <div>
                    <p className="font-extrabold text-dark">
                      {d.label}
                      {d.revokedAt && <span className="text-rose2 text-xs ms-2">(مُبطل)</span>}
                    </p>
                    <p className="text-xs text-muted mt-0.5">
                      {d.online ? 'متصل ✓' : `غير متصل — آخر نبضة: ${fmtDate(d.lastSeenAt)}`}
                      {d.batteryPct != null && ` • بطارية ${d.batteryPct}%`}
                      {d.appVersion && ` • إصدار ${d.appVersion}`}
                    </p>
                  </div>
                </div>
                {!d.revokedAt && (
                  <button onClick={() => doRevoke(d.id)} className="btn btn-ghost btn-sm border border-rose2/30 text-rose2-dark">
                    <i className="fas fa-ban" />إبطال
                  </button>
                )}
              </div>
            </div>
          ))}

          {/* اقتران جهاز جديد */}
          <div className="card-flat p-5">
            <p className="font-extrabold text-dark mb-2"><i className="fas fa-qrcode me-2 text-pri" />اقتران جهاز جديد</p>
            {pairing ? (
              <div className="bg-acc-50 rounded-2xl p-5 text-center">
                <p className="text-sm text-acc-dark mb-2">أدخلوا هذا الرمز في تطبيق «جسر المدفوعات» على الهاتف (صالح 15 دقيقة — استخدام واحد):</p>
                <p className="font-black text-3xl tracking-[0.4em] text-dark my-3" dir="ltr">{pairing.code}</p>
                <p className="text-xs text-muted break-all" dir="ltr">{pairing.qrText}</p>
                <button onClick={() => setPairing(null)} className="btn btn-ghost btn-sm mt-3">إخفاء</button>
              </div>
            ) : (
              <div className="flex gap-2 flex-wrap">
                <input
                  value={pairLabel}
                  onChange={(e) => setPairLabel(e.target.value)}
                  placeholder="اسم الجهاز (مثل: هاتف المكتب)"
                  className="input flex-1 min-w-[200px]"
                />
                <button onClick={startPairing} className="btn btn-pri"><i className="fas fa-plus" />توليد رمز اقتران</button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============ سجل الرسائل الخام ============ */}
      {sub === 'log' && (
        <div className="card-flat p-5">
          <div className="flex gap-2 flex-wrap mb-4">
            <input
              value={logQuery}
              onChange={(e) => setLogQuery(e.target.value)}
              placeholder="بحث في نص الرسائل..."
              className="input flex-1 min-w-[200px]"
              onKeyDown={(e) => e.key === 'Enter' && loadLog()}
            />
            <select value={logStatus} onChange={(e) => setLogStatus(e.target.value)} className="input w-auto">
              <option value="all">كل الحالات</option>
              <option value="activated">مفعّلة</option>
              <option value="unmatched">غير مطابقة</option>
              <option value="unparsed">غير مفهومة</option>
              <option value="ignored">متجاهلة</option>
            </select>
            <button onClick={loadLog} className="btn btn-ghost border border-surface2"><i className="fas fa-rotate" /></button>
          </div>
          <p className="text-xs text-muted mb-3">{log.total} رسالة (آخر 60)</p>
          <div className="space-y-2">
            {log.messages.length === 0 && <p className="text-muted text-center py-8">لا رسائل — بعد أول إيداع ستظهر هنا بنصها الخام.</p>}
            {log.messages.map((m) => {
              const badge = STATUS_BADGE[m.status] || { label: m.status, cls: 'bg-surface text-muted border-surface2' };
              return (
                <div key={m.id} className="rounded-xl border border-surface2 p-3">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-dark" dir="ltr">{m.sender}</span>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full border ${badge.cls}`}>{badge.label}</span>
                      {m.walletLabel && <span className="text-[11px] text-muted">{m.walletLabel}</span>}
                      {m.amount != null && <span className="text-[11px] font-bold text-pri">{fmtMoney(m.amount)}</span>}
                      {m.ref && <span className="text-[11px] text-muted" dir="ltr">REF {m.ref}</span>}
                      {m.matchVia && <span className="text-[11px] text-em2-dark">عبر {m.matchVia}</span>}
                    </div>
                    <span className="text-[11px] text-muted">{fmtDate(m.receivedAt)}</span>
                  </div>
                  <p className="text-xs text-dark/80 whitespace-pre-wrap leading-relaxed" dir="auto">{m.body}</p>
                  {m.payment && (
                    <p className="text-[11px] text-em2-dark mt-1">
                      <i className="fas fa-link me-1" />دفعة: {m.payment.user?.nameAr || m.payment.user?.username} — {m.payment.course?.titleAr || m.payment.course?.titleEn}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ============ الطابور غير المطابق ============ */}
      {sub === 'unmatched' && (
        <div className="space-y-4">
          <div className="card-flat p-5">
            <p className="font-extrabold text-dark mb-3"><i className="fas fa-triangle-exclamation me-2 text-amber-500" />إيداعات وصلت بلا طلب مطابق ({unmatched.length})</p>
            <div className="space-y-2">
              {unmatched.length === 0 && <p className="text-muted text-sm py-4 text-center">الطابور نظيف — كل إيداع مفهوم طُبّق.</p>}
              {unmatched.map((m) => (
                <div key={m.id} className="rounded-xl border border-amber-300/50 bg-amber-50/40 p-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-dark">
                        {m.walletLabel || m.sender} — {fmtMoney(m.amount)}
                        {m.senderNumber && <span className="text-xs text-muted ms-2" dir="ltr">من {m.senderNumber}</span>}
                        {m.ref && <span className="text-xs text-muted ms-2" dir="ltr">REF {m.ref}</span>}
                      </p>
                      <p className="text-[11px] text-muted mt-0.5">
                        {fmtDate(m.receivedAt)} • السبب: {m.unmatchedReason === 'amount_mismatch' ? 'كود صحيح بمبلغ مختلف' : 'لا طلب معلق مطابق'}
                      </p>
                    </div>
                    <button onClick={() => setLinking({ messageId: m.id, paymentId: '' })} className="btn btn-pri btn-sm shrink-0">
                      <i className="fas fa-link" />ربط بطلب
                    </button>
                  </div>
                  <p className="text-[11px] text-dark/70 whitespace-pre-wrap mt-2" dir="auto">{m.body}</p>
                </div>
              ))}
            </div>
          </div>

          {/* الطلبات المعلقة (مرجع الربط) */}
          <div className="card-flat p-5">
            <p className="font-extrabold text-dark mb-3"><i className="fas fa-hourglass-half me-2 text-pri" />طلبات المحفظة المعلقة ({pendingPayments.length})</p>
            <div className="overflow-x-auto">
              <table className="table-modern w-full text-sm">
                <thead>
                  <tr className="text-xs text-muted">
                    <th className="text-start p-2">الطالب</th>
                    <th className="text-start p-2">المقرر</th>
                    <th className="text-start p-2">المبلغ</th>
                    <th className="text-start p-2">كود الدفع</th>
                    <th className="text-start p-2">منذ</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingPayments.map((p) => (
                    <tr key={p.id} className="border-t border-surface2">
                      <td className="p-2">{p.user?.nameAr || p.user?.username}</td>
                      <td className="p-2">{p.course?.titleAr || p.course?.titleEn}</td>
                      <td className="p-2 font-bold">{fmtMoney(p.amount)}</td>
                      <td className="p-2 font-mono" dir="ltr">{p.paymentCode || '—'}</td>
                      <td className="p-2 text-xs text-muted">{fmtDate(p.createdAt)}</td>
                    </tr>
                  ))}
                  {pendingPayments.length === 0 && (
                    <tr><td colSpan={5} className="p-4 text-center text-muted">لا طلبات معلقة.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* نافذة الربط */}
          {linking && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setLinking(null)}>
              <div className="bg-white rounded-2xl p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
                <p className="font-extrabold text-dark mb-3">ربط الإيداع بطلب معلق</p>
                <select
                  value={linking.paymentId}
                  onChange={(e) => setLinking((l) => ({ ...l, paymentId: e.target.value }))}
                  className="input w-full mb-4"
                >
                  <option value="">— اختاروا الطلب —</option>
                  {pendingPayments.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.user?.nameAr || p.user?.username} — {fmtMoney(p.amount)} — {p.course?.titleAr || p.course?.titleEn}
                      {p.paymentCode ? ` (كود ${p.paymentCode})` : ''}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <button onClick={doLink} disabled={!linking.paymentId} className="btn btn-pri flex-1">ربط وتفعيل</button>
                  <button onClick={() => setLinking(null)} className="btn btn-ghost flex-1">{t('cancel')}</button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ اللصق اليدوي ============ */}
      {sub === 'manual' && (
        <div className="card-flat p-6 max-w-2xl">
          <p className="font-extrabold text-dark mb-1"><i className="fas fa-paste me-2 text-pri" />لصق رسالة محفظة يدوياً</p>
          <p className="text-sm text-muted mb-4">البديل الدائم الذي لا يختفي: الصقوا نص رسالة الإيداع كما وصلت — نفس خط التحليل والمطابقة والتفعيل التلقائي.</p>
          <div className="space-y-3">
            <div>
              <label className="text-xs font-bold text-muted mb-1 block">المرسل</label>
              <input value={manualSender} onChange={(e) => setManualSender(e.target.value)} className="input" dir="ltr" />
            </div>
            <div>
              <label className="text-xs font-bold text-muted mb-1 block">نص الرسالة</label>
              <textarea
                value={manualBody}
                onChange={(e) => setManualBody(e.target.value)}
                rows={5}
                className="input"
                dir="auto"
                placeholder="مثال: You have received 500.00 EGP from 01012345678. Ref: 8AB12CD3 ..."
              />
            </div>
            <button onClick={doManualPaste} disabled={manualBusy} className="btn btn-pri w-full">
              {manualBusy ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-wand-magic-sparkles" />حلّل وطابِق وفعّل</>}
            </button>
            {manualResult && (
              <div className={`rounded-2xl border p-4 text-sm ${manualResult.matched ? 'border-em2/30 bg-em2-50 text-em2-dark' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
                {manualResult.matched ? (
                  <p className="font-bold"><i className="fas fa-circle-check me-2" />تم العثور على الطلب وتفعيله فوراً ✓</p>
                ) : manualResult.parsed?.ok ? (
                  <p className="font-bold"><i className="fas fa-hourglass-half me-2" />فُهمت ({fmtMoney(manualResult.parsed.amount)} — REF {manualResult.parsed.ref}) لكن لا طلب معلق مطابق — في طابور المراجعة.</p>
                ) : (
                  <p className="font-bold"><i className="fas fa-circle-question me-2" />لم تُفهم الرسالة (السبب: {manualResult.parsed?.reason || 'غير معروف'}) — جربوا أداة المعايرة.</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============ معايرة الأنماط ============ */}
      {sub === 'calibrate' && (
        <div className="space-y-4">
          <div className="card-flat p-6">
            <p className="font-extrabold text-dark mb-1"><i className="fas fa-sliders me-2 text-pri" />معايرة أنماط الرسائل</p>
            <p className="text-sm text-muted mb-4">
              «التطبيق غبي والخادم ذكي»: عدّلوا الأنماط هنا فتسري على كل رسالة قادمة فوراً — بلا تحديث التطبيق.
              الصيغ أدناه <span dir="ltr" className="font-mono">regexp</span> — الخادم يتحقق من صلاحيتها قبل الحفظ.
            </p>
            <div className="flex gap-2 flex-wrap mb-4">
              {WALLETS.map((w) => (
                <button
                  key={w.key}
                  onClick={() => { setCalWallet(w.key); setCalResult(null); }}
                  className={`btn btn-sm ${calWallet === w.key ? 'btn-pri' : 'btn-ghost border border-surface2'}`}
                >
                  {w.label}{patterns?.custom?.[w.key] && <span className="ms-1 text-[10px]">•مُعدَّل</span>}
                </button>
              ))}
            </div>

            {!patterns ? (
              <p className="text-muted text-center py-6"><i className="fas fa-spinner fa-spin me-2" />جارٍ تحميل الأنماط...</p>
            ) : (
              <div className="grid md:grid-cols-1 gap-3">
                {[
                  ['accept', 'قبول الإيداع (يجب أن يطابق رسائل الاستلام فقط)'],
                  ['reject', 'استبعاد (إرسال/سحب/فشل — يُخزَّن بلا تفعيل)'],
                  ['amount', 'استخراج المبلغ'],
                  ['ref', 'استخراج رقم العملية'],
                  ['sender', 'استخراج رقم المُرسل'],
                ].map(([field, hint]) => (
                  <div key={field}>
                    <label className="text-xs font-bold text-muted mb-1 block" dir="ltr">{field} — <span dir="rtl">{hint}</span></label>
                    <input
                      value={editVal(field)}
                      onChange={(e) => setEditVal(field, e.target.value)}
                      className="input font-mono text-xs" dir="ltr"
                    />
                  </div>
                ))}

                <div className="mt-2 p-4 rounded-2xl bg-surface border border-surface2">
                  <p className="text-xs font-bold text-muted mb-2">اختبار على رسالة حقيقية (بلا حفظ):</p>
                  <div className="flex gap-2 mb-2 flex-wrap">
                    <input value={calTestSender} onChange={(e) => setCalTestSender(e.target.value)} className="input w-40 font-mono text-xs" dir="ltr" placeholder="المرسل" />
                    <input value={calTestBody} onChange={(e) => setCalTestBody(e.target.value)} className="input flex-1 text-xs" dir="auto" placeholder="الصق نص رسالة إيداع حقيقية وصلتكم..." />
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    <button onClick={doTestPattern} disabled={calBusy} className="btn btn-pri btn-sm">
                      {calBusy ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-flask" />اختبار</>}
                    </button>
                    <button onClick={doSavePatterns} disabled={calBusy} className="btn btn-sm text-white" style={{ background: '#00036B' }}>
                      <i className="fas fa-floppy-disk" />حفظ النمط ليسري فوراً
                    </button>
                    <button
                      onClick={() => setCalEdit((p) => {
                        const n = { ...p };
                        Object.keys(n).filter((k) => k.startsWith(`${calWallet}.`)).forEach((k) => delete n[k]);
                        return n;
                      })}
                      className="btn btn-ghost btn-sm border border-surface2"
                    >
                      <i className="fas fa-rotate-left" />استرجاع الفعّال
                    </button>
                  </div>
                  {calResult && (
                    <div className={`mt-3 rounded-xl border p-3 text-xs ${calResult.ok ? 'border-em2/30 bg-em2-50 text-em2-dark' : 'border-rose2/20 bg-rose2-50 text-rose2-dark'}`}>
                      {calResult.ok ? (
                        <p className="font-bold" dir="rtl">
                          <i className="fas fa-circle-check me-1" />فهمها ✓ — محفظة: {calResult.wallet} • مبلغ: {fmtMoney(calResult.amount)} • REF: <span dir="ltr">{calResult.ref}</span> • مرسل: <span dir="ltr">{calResult.senderNumber || '—'}</span>
                        </p>
                      ) : (
                        <p className="font-bold" dir="rtl"><i className="fas fa-circle-xmark me-1" />لم يفهمها (السبب: {calResult.reason}) — عدّلوا النمط وأعادوا الاختبار.</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
