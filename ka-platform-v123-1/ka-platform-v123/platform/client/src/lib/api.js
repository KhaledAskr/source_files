import axios from 'axios';

const API_URL = import.meta.env?.VITE_API_URL || '/api';

const api = axios.create({
  baseURL: API_URL,
  withCredentials: true, // send refresh cookie
  headers: { 'Content-Type': 'application/json' },
});

// ---- Request interceptor: attach access token ----
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('ka_access_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ---------------------------------------------------------------------------
// v63 — إعادة محاولة تلقائية على الشبكة/الخادم المزدحم (طلبات GET فقط)
// ---------------------------------------------------------------------------
// تشخيص حي: قاعدة بطيئة (0.5-1.7 ثانية/استعلام) تجعل انفجار تحميل الصفحة
// يعطي 500/503 متفرقة — والمستخدم يرى شاشات فارغة برسالة إنجليزية خام.
// العلاج من جهتنا: أي GET فاشل بـ 502/503/504 أو انقطاع شبكة يُعاد تلقائياً
// حتى مرتين (800ms ثم 1600ms) قبل أن يصل الخطأ للشاشة — أغلب الهزات تختفي
// بلا أن يلاحظ أحد. POST/PUT/PATCH/DELETE لا تُعاد أبداً (خطر ازدواج الكتابة:
// تسجيل/شراء/منح درجة مرتين).
//
// عند استنفاد المحاولات يُطلق حدث ka:dbbusy فيُظهر اللافتة العربية الودودة
// (App.jsx) بدل الرسالة الإنجليزية الخام، وعند أول نجاح بعدها يُطلق
// ka:dbok فتختفي اللافتة.
// ---------------------------------------------------------------------------
const RETRYABLE_STATUS = new Set([502, 503, 504]);
const RETRY_DELAYS = [800, 1600];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function isRetryableError(error) {
  if (!error) return false;
  if (!error.response) return true; // network error / timeout — بلا رد
  return RETRYABLE_STATUS.has(error.response.status);
}

let busyNotified = false;
export function notifyDbBusy() {
  if (!busyNotified) {
    busyNotified = true;
    window.dispatchEvent(new CustomEvent('ka:dbbusy'));
  }
}
export function notifyDbOk() {
  // v63 — أي نجاح يطفئ لافتة الانشغال (فقط إن كانت مفتوحة)
  if (busyNotified) {
    busyNotified = false;
    window.dispatchEvent(new CustomEvent('ka:dbok'));
  }
}

// ---------------------------------------------------------------------------
// v88 — رسالة خطأ آمنة للعرض (نص دائماً) — علاج بلاغ المالك «Minified React
// error #31: object with keys {code, message}»
// ---------------------------------------------------------------------------
// التشخيص الحي (مُثبت بالتجربة): عمليات الاستيراد/التنقية/الاستعادة قد تتجاوز
// مهلة serverless على Vercel (maxDuration) فيقطع المنصة الطلب ويعيد 504 بجسم
// من تنسيقها الخاص حيث «error» كائن {code, message} وليس نصاً — ومسارات الواجهة
// كانت تمرر err.response.data.error كما هو إلى التوست فيُعرض الكائن كطفل React
// فينهار التطبيق كله إلى شاشة الخطأ. هذا المستخرج يضمن نصاً مقروءاً دائماً لأي
// شكل استجابة: {error:'نص'} أو {error:{code,message}} أو {code,message} أو
// نص/HTML خام أو Blob أو انقطاع شبكة — مع رسالة عربية واضحة لمهلة المنصة.
// ---------------------------------------------------------------------------
const VERCEL_TIMEOUT_HINT = 'الخادم استغرق وقتاً أطول من المسموح وأُنجز جزء من العملية — أعد المحاولة، ولو تكررت قسّم العمل (ملف أصغر أو دفعة أقل)';

export function apiErrorMessage(err, fallback = 'Unexpected error') {
  const d = err?.response?.data;
  // جسم نصي خام (HTML صفحة منصة أو نص) — قصّه للعرض
  if (typeof d === 'string') {
    const s = d.trim();
    if (s.startsWith('{') || s.startsWith('[')) {
      try { return apiErrorMessage({ response: { data: JSON.parse(s) } }, fallback); } catch { /* ليس JSON */ }
    }
    if (s) return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || fallback;
    return fallback;
  }
  // Blob (طلب بـ responseType: blob) — لا قراءة متزامنة، استخدم الرسالة الاحتياطية
  if (typeof Blob !== 'undefined' && d instanceof Blob) return fallback;
  if (d && typeof d === 'object') {
    const errField = d.error;
    if (typeof errField === 'string' && errField) return errField;
    if (errField && typeof errField === 'object') {
      const code = typeof errField.code === 'string' ? errField.code : '';
      const msg = typeof errField.message === 'string' ? errField.message : '';
      if (/TIMEOUT|INVOCATION/i.test(code)) return VERCEL_TIMEOUT_HINT;
      return msg || code || fallback;
    }
    if (typeof d.message === 'string' && d.message) {
      if (/TIMEOUT|INVOCATION/i.test(String(d.code || ''))) return VERCEL_TIMEOUT_HINT;
      return d.message;
    }
    if (typeof d.code === 'string' && d.code) {
      if (/TIMEOUT|INVOCATION/i.test(d.code)) return VERCEL_TIMEOUT_HINT;
      return d.code;
    }
  }
  // انقطاع شبكة/مهلة axios — رسالة الواجهة الودّية بدل النص الإنجليزي الخام
  if (err && !err.response && typeof err.message === 'string' && err.message) {
    return fallback;
  }
  return typeof err?.message === 'string' && err.message ? String(err.message).slice(0, 160) : fallback;
}

/** v88 — تحويل أي قيمة إلى نص آمن للعرض في الخلايا/الرسائل (بلا أطفال كائنات) */
export function safeText(v, fallback = '') {
  if (v === null || v === undefined || v === false) return fallback;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try { return JSON.stringify(v).slice(0, 200); } catch { return fallback; }
}


// ---- Response interceptor: auto-refresh on 401 ----
// Skip auto-refresh for auth endpoints themselves to avoid infinite loops
const AUTH_ENDPOINTS = ['/auth/refresh', '/auth/login', '/auth/logout'];

let isRefreshing = false;
let pendingQueue = [];

api.interceptors.response.use(
  (resp) => {
    notifyDbOk(); // v63 — نجاح أي طلب يطفئ لافتة الانشغال (مُدار بـ busyNotified)
    return resp;
  },
  async (error) => {
    const original = error.config;
    const url = (original?.url || '').replace(API_URL, '');
    const isAuthEndpoint = AUTH_ENDPOINTS.some((ep) => url.includes(ep));

    // v63 — إعادة محاولة GET على الأعطال العابرة قبل أي معالجة أخرى
    const method = (original?.method || '').toLowerCase();
    if (
      original &&
      method === 'get' &&
      !original._dbRetryCount &&
      !isAuthEndpoint &&
      isRetryableError(error)
    ) {
      original._dbRetryCount = 1;
      await sleep(RETRY_DELAYS[0]);
      try {
        return await api(original);
      } catch (e2) {
        error = e2;
        if (isRetryableError(e2)) {
          original._dbRetryCount = 2;
          await sleep(RETRY_DELAYS[1]);
          try {
            return await api(original);
          } catch (e3) {
            error = e3;
          }
        }
      }
      // استُنفدت المحاولات — لافتة عربية ودودة بدل الخام
      if (isRetryableError(error)) notifyDbBusy();
    }

    // Only auto-refresh for 401 on NON-auth endpoints, and only once per request
    if (
      error.response?.status === 401 &&
      !original?._retry &&
      !isAuthEndpoint
    ) {
      original._retry = true;

      // If no token at all, don't bother trying to refresh — just fail
      if (!localStorage.getItem('ka_access_token')) {
        return Promise.reject(error);
      }

      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          pendingQueue.push({ resolve, reject, original });
        });
      }

      isRefreshing = true;
      try {
        const refreshResp = await axios.post(
          `${API_URL}/auth/refresh`,
          {},
          { withCredentials: true }
        );
        const newToken = refreshResp.data.accessToken;
        localStorage.setItem('ka_access_token', newToken);

        pendingQueue.forEach(({ resolve, original }) => {
          original.headers.Authorization = `Bearer ${newToken}`;
          resolve(api(original));
        });
        pendingQueue = [];

        original.headers.Authorization = `Bearer ${newToken}`;
        return api(original);
      } catch (refreshErr) {
        // v4.6.1 — اميّز بين الرفض القاطع والعطل العابر:
        //  - 400/401/403 من مسار التجديد = كوكي غير صالح فعلاً → امسح الجلسة
        //  - انقطاع شبكة / 5xx = عطل مؤقت (قاعدة بيانات/بداية باردة) →
        //    احتفظ بالتوكن والكوكي وامسح لا شيء — الخروج هنا كان يحوّل
        //    أي هزة عابرة إلى تسجيل خروج دائم يضطر المالك لإعادة الدخول
        const st = refreshErr?.response?.status;
        const definite = st === 400 || st === 401 || st === 403;
        if (definite) {
          localStorage.removeItem('ka_access_token');
          pendingQueue = [];
          window.dispatchEvent(new CustomEvent('auth:expired'));
        }
        return Promise.reject(refreshErr);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

// ---------------------------------------------------------------------------
// v74 — حفظ اللحظة الأخيرة (beacon keepalive) لمرونة الانقطاع
// ---------------------------------------------------------------------------
// عند إخفاء الصفحة/الخروج منها أثناء اختبار يُطلق المتصفح طلباً قصير العمر —
// fetch مع keepalive:true ينجو من ذلك (وعلى خلاف sendBeacon يحمل ترويسة
// Authorization). فحتى لو أُغلقت الصفحة بقطع النت أو إغلاق التبويب يصل آخر
// تثبيت إجابات للخادم وتُستأنف المحاولة من حيث انتهى الطالب بوقته العادل.
// بلا رمز وصول (جلسة خالصة) تُتخطى بصمت — فلا معنى لطلب سيسقط 401.
export function beaconSaveProgress(testId, responses) {
  try {
    const token = localStorage.getItem('ka_access_token');
    if (!token || !testId) return;
    const url = `${API_URL}/tests/${testId}/save`;
    // keepalive يقيد الحجم (~64KB) — سقف احترازي: إجابات الاختبار نصوص موجزة فلا يقترب منها الحد عادة
    const body = JSON.stringify({ responses: responses || {} });
    if (body.length > 48000) return;
    fetch(url, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
    }).catch(() => { /* اللحظة الأخيرة: صمت مقصود — اللاحق يعيد المحاولة */ });
  } catch { /* لا شيء يُرمى عند التفكيك */ }
}

export default api;
