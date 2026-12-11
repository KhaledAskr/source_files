/**
 * v106 — عميل المحرك المالي للمدرسين (Frontend API client)
 * يغلّف كل نقاط /api/finance (المالك + المدرس) فوق عميل axios القائم (src/lib/api.js).
 */
import api from './api';

const BASE = '/finance';

export const financeApi = {
  // ── المالك: الإعدادات
  getSettings: () => api.get(`${BASE}/settings`).then((r) => r.data),
  updateSettings: (data) => api.put(`${BASE}/settings`, data).then((r) => r.data),

  // ── المالك: قواعد العمولة
  listRules: () => api.get(`${BASE}/commission-rules`).then((r) => r.data),
  createRule: (data) => api.post(`${BASE}/commission-rules`, data).then((r) => r.data),
  updateRule: (id, data) => api.patch(`${BASE}/commission-rules/${id}`, data).then((r) => r.data),
  deleteRule: (id) => api.delete(`${BASE}/commission-rules/${id}`).then((r) => r.data),
  // v115 — معاينة حسابية لتقسيم مبلغ (منصة/أدمن/مدرس) وفق الإعدادات + القواعد
  commissionPreview: (data) => api.post(`${BASE}/commission-preview`, data).then((r) => r.data),

  // ── المالك: المحافظ والكشوف
  listWallets: () => api.get(`${BASE}/wallets`).then((r) => r.data),
  getWallet: (tid) => api.get(`${BASE}/wallets/${tid}`).then((r) => r.data),
  statement: (tid, page = 1, limit = 50) =>
    api.get(`${BASE}/wallets/${tid}/statement`, { params: { page, limit } }).then((r) => r.data),
  adjust: (tid, amount, reason) =>
    api.post(`${BASE}/wallets/${tid}/adjustment`, { amount, reason }).then((r) => r.data),

  // ── المالك: الدفعات
  listPayouts: (status) => api.get(`${BASE}/payouts`, { params: { status } }).then((r) => r.data),
  getPayout: (id) => api.get(`${BASE}/payouts/${id}`).then((r) => r.data),
  buildPayout: (teacherIds) => api.post(`${BASE}/payouts/build`, { teacherIds }).then((r) => r.data),
  approvePayout: (id) => api.post(`${BASE}/payouts/${id}/approve`).then((r) => r.data),
  cancelPayout: (id) => api.post(`${BASE}/payouts/${id}/cancel`).then((r) => r.data),
  executePayout: (id) => api.post(`${BASE}/payouts/${id}/execute`).then((r) => r.data),
  recordResult: (id, itemId, data) =>
    api.post(`${BASE}/payouts/${id}/items/${itemId}/result`, data).then((r) => r.data),
  exportPayoutDownload: (id) =>
    api.get(`${BASE}/payouts/${id}/export`, { responseType: 'blob' }).then((r) => r.data),

  // ── المالك: توثيق حساب تحويل
  verifyAccount: (id, isVerified) =>
    api.patch(`${BASE}/accounts/${id}/verify`, { isVerified }).then((r) => r.data),

  // ── المدرس: محفظتي
  myWallet: () => api.get(`${BASE}/me/wallet`).then((r) => r.data),
  myStatement: (page = 1, limit = 50) =>
    api.get(`${BASE}/me/statement`, { params: { page, limit } }).then((r) => r.data),
  myAccounts: () => api.get(`${BASE}/me/accounts`).then((r) => r.data),
  addAccount: (data) => api.post(`${BASE}/me/accounts`, data).then((r) => r.data),
  updateAccount: (id, data) => api.patch(`${BASE}/me/accounts/${id}`, data).then((r) => r.data),
  deleteAccount: (id) => api.delete(`${BASE}/me/accounts/${id}`).then((r) => r.data),

  // ── v108: الأدمن — نسبته ومحفظته وكشفه وطلبات صرفه
  adminMe: () => api.get(`${BASE}/admin/me`).then((r) => r.data),
  adminSetShare: (pct) => api.patch(`${BASE}/admin/me/share`, { adminSharePercent: pct }).then((r) => r.data),
  adminStatement: (page = 1, limit = 50) =>
    api.get(`${BASE}/admin/me/statement`, { params: { page, limit } }).then((r) => r.data),
  adminPayoutRequests: () => api.get(`${BASE}/admin/me/payout-requests`).then((r) => r.data),
  adminRequestPayout: (data) => api.post(`${BASE}/admin/me/payout-requests`, data).then((r) => r.data),

  // ── v108: المالك — إدارة مالية الأدمن
  listAdmins: () => api.get(`${BASE}/admins`).then((r) => r.data),
  adminStatementOf: (id, page = 1, limit = 50) =>
    api.get(`${BASE}/admins/${id}/statement`, { params: { page, limit } }).then((r) => r.data),
  listAdminPayouts: (status) => api.get(`${BASE}/admin-payouts`, { params: { status } }).then((r) => r.data),
  approveAdminPayout: (id) => api.post(`${BASE}/admin-payouts/${id}/approve`).then((r) => r.data),
  rejectAdminPayout: (id, note) => api.post(`${BASE}/admin-payouts/${id}/reject`, { note }).then((r) => r.data),
  payAdminPayout: (id) => api.post(`${BASE}/admin-payouts/${id}/pay`).then((r) => r.data),
  adminAdjustment: (id, amount, reason) =>
    api.post(`${BASE}/admins/${id}/adjustment`, { amount, reason }).then((r) => r.data),

  // ── v108.2: بوّابات الدفع (للأدمن إن سمح المالك) — مسار /api/admin/payment-gateways
  getGateways: () => api.get('/admin/payment-gateways').then((r) => r.data),
  updateGateway: (name, data) => api.patch(`/admin/payment-gateways/${name}`, data).then((r) => r.data),

  // ── v108.3: المالك — تفعيل/تعطيل صلاحية إعداد البوّابات لأدمن محدّد (لكل أدمن على حدة)
  adminSetGatewayEditing: (id, enabled) =>
    api.patch(`${BASE}/admins/${id}/gateway-editing`, { canManageGateways: enabled }).then((r) => r.data),

  // ── v121.2: المالك — إظهار/إخفاء شاشة «مالياتي» لأدمن محدّد (لكل أدمن على حدة)
  adminSetFinanceVisibility: (id, visible) =>
    api.patch(`${BASE}/admins/${id}/finance-visibility`, { canViewFinance: visible }).then((r) => r.data),

  // ── v121.2: المدرس والأدمن — إيراداتي شهرياً (آخر 12 شهراً) + تفاصيل شهر (?month=YYYY-MM)
  myRevenues: (month) =>
    api.get(`${BASE}/me/revenues`, { params: month ? { month } : {} }).then((r) => r.data),

  // ── v109/v112: دفع الطالب — محفظة مباشرة (دفع بدون منصة) أو Paymob متعدد الوسائل أو Stripe
  // قائمة الوسائل المفعّلة للمقرر (تُرجع وسيلة wallet مباشرة مستقلة + methods لبوابة Paymob)
  listCheckoutGateways: (courseId) =>
    api.get(`/payments/public/gateways${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`).then((r) => r.data),
  // v122.3 — ملخص أرقام المحفظة لكروت المقررات بصفحة التصفح (عام — يعمل للضيف أيضاً):
  // { wallets: { [courseId]: { number, provider } } } — بلا اسم صاحب المحفظة إطلاقاً.
  getWalletBrief: () => api.get('/payments/public/wallet-brief').then((r) => r.data),
  // بدء الدفع: gateway = 'wallet' (مباشر) | 'paymob' | 'stripe'؛ method = 'card'|'wallet'|'kiosk' (Paymob)؛
  // walletNumber إلزامي فقط لمحفظة Paymob. للمحفظة المباشرة يُرجع { direct:true, paymentCode, walletPayeeNumber… }
  checkout: (courseId, gateway, method, walletNumber) =>
    api.post('/payments/checkout', { courseId, gateway, method, walletNumber }).then((r) => r.data),

  // ── v112: المحفظة المباشرة — قائمة دفعات المحفظة المعلّقة + تأكيد يدوي (مالك/أدمن)
  // دفعات المحفظة المباشرة المعلّقة (الأدمن يرى مقرراته فقط، المالك يرى الكل)
  listWalletPending: () => api.get('/payments/wallet-pending').then((r) => r.data),
  // تأكيد استلام تحويل المحفظة → إتمام الدفع + تفعيل المقرر آليًا
  confirmWalletPayment: (id) => api.post(`/payments/${id}/confirm-wallet`).then((r) => r.data),

  // ── v110: تفعيل المقرر بكود OTP (النموذج أ: الدفع ← OTP ← تفعيل الدخول)
  // استبدال الكود → تفعيل التسجيل + إرجاع { ok, courseId, courseTitle, expiresAt }
  redeemAccessCode: (code) =>
    api.post('/payments/redeem-access-code', { code }).then((r) => r.data),
  // إعادة إرسال الكود لمقرر دُفع ولم يصل الكود → { ok, channel }
  resendAccessCode: (courseId) =>
    api.post('/payments/resend-access-code', { courseId }).then((r) => r.data),
};

export const CHANNELS = ['MOBILE_WALLET', 'BANK_CARD', 'INSTANT_BANK', 'EGYPT_POST'];
export const MOBILE_PROVIDERS = ['VODAFONE_CASH', 'ORANGE_CASH', 'ETISALAT_CASH', 'BANK_WALLET'];

export function fmtMoney(n) {
  const v = Number(n) || 0;
  return `${v.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;
}
