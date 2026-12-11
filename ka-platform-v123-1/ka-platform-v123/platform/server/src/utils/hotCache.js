// ---------------------------------------------------------------------------
// hotCache.js — v45: ذاكرة ساخنة قصيرة الأجل (لكل مثيل/عملية) لانهيار تكرار
// القراءات الساخنة أثناء ازدحام التصفح (هدف: آلاف الطلاب يفتحون الكاتالوج
// في نفس الدقائق). الهدف ليس الحدث اللحظي الدقيق بل امتصاص العاصفة:
//   - كل مثيل serverless يحمل نسخته الخاصة — كافٍ لأن المثيل الواحد يخدم
//     عدة مئات من الطلبات المتزامنة، فتتحول آلاف الاستعلامات إلى استعلام
//     واحد لكل TTL.
//   - TTL قصير افتراضياً — والطاقم لا يدخل الكاش أصلاً (طازج دائماً).
//   - بلا أي إدخال خارق للحجم: لو تضخم المفتاح يُمسح الدلو كله (قوائم
//     الفلاتر محدودة عملياً: level × teacherId × search).
//
// v63 — درس حادثة «Temporary database issue» (تشخيص حي موثق):
//   استعلامات القاعدة صارت تستغرق 0.5-1.7 ثانية — انفجار متصفح واحد
//   (24 طلباً متوازياً) أغرق حوض 5 اتصالات فأعطى 500 جماعي. العلاج هنا:
//   1) getOrLoad بطيران واحد (single-flight): انتهاء الـTTL لا يعيد كل
//      المتسائلين إطلاق الاستعلام — واحد فقط يطير والبقية تنتظر نفس
//      الوعد، وإذا نجح يحصل الجميع على النتيجة.
//   2) خدمة القديم عند العطل: ضمن نافذة STALE (10 دقائق) القيمة المنتهية
//      تُخدَم فوراً مع تحديث خلفي — الزائر لا ينتظر ولا يرى خطأ أصلاً،
//      وعند فشل التحديث تظل الصفحة تعمل بالقديم بدل 500/503.
//   3) TTL الكاتالوج الافتراضي 15 → 60 ثانية: بيانات الكاتالوج عامة
//      (مقررات منشورة) وتحمّل دقيقة تقادم بلا أي أثر عملي.
// ---------------------------------------------------------------------------

const buckets = new Map();

export function hotCache(name, ttlMs) {
  let bucket = buckets.get(name);
  if (!bucket) {
    bucket = { map: new Map(), ttl: ttlMs, inflight: new Map() };
    buckets.set(name, bucket);
  }
  return {
    get(key) {
      const e = bucket.map.get(key);
      if (!e) return null;
      if (Date.now() - e.at > bucket.ttl) {
        bucket.map.delete(key);
        return null;
      }
      return e.value;
    },
    set(key, value) {
      // سقف حجم صلب — الكاتالوج لا يحتاج أكثر من ذلك عملياً بأي عدد فلاتر
      if (bucket.map.size >= 100) bucket.map.clear();
      bucket.map.set(key, { at: Date.now(), value });
    },
    // v63 — آخر قيمة معروفة ضمن سقف عمري (تتجاهل الـTTL): تُستخدم فقط
    // عند فشل القاعدة لتخديم القديم بدل الخطأ
    getStale(key, maxAgeMs = DEFAULT_STALE_MS) {
      const e = bucket.map.get(key);
      if (!e) return null;
      if (Date.now() - e.at > maxAgeMs) return null;
      return e.value;
    },
    clear() { bucket.map.clear(); },
    get size() { return bucket.map.size; },
    // v63 — جلب مع طيران واحد + قديم-أثناء-التحديث:
    //   fresh  = داخل TTL → القيمة فوراً
    //   stale  = داخل نافذة STALE → القديم فوراً + تحديث خلفي بالطيران
    //   loaded = لا قيمة → استعلام واحد مشترك لكل المتسائلين
    // يعيد { value, state } — يرمي فقط في حالة loaded الفاشلة.
    async getOrLoad(key, loader, opts = {}) {
      const ttl = opts.ttlMs ?? bucket.ttl;
      const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
      const e = bucket.map.get(key);
      const age = e ? Date.now() - e.at : Infinity;

      if (e && age <= ttl) return { value: e.value, state: 'fresh' };

      if (e && age <= staleMs) {
        // تحديث خلفي واحد — المتسائلون الآخرون لا يلمسون القاعدة
        if (!bucket.inflight.has(key)) {
          const p = (async () => {
            try {
              const v = await loader();
              bucket.map.set(key, { at: Date.now(), value: v });
            } finally {
              bucket.inflight.delete(key);
            }
          })();
          bucket.inflight.set(key, p);
        }
        return { value: e.value, state: 'stale' };
      }

      // لا قيمة صالحة — طيران واحد للاستعلام نفسه
      let p = bucket.inflight.get(key);
      if (!p) {
        p = (async () => {
          try {
            const v = await loader();
            if (bucket.map.size >= 100) bucket.map.clear();
            bucket.map.set(key, { at: Date.now(), value: v });
            return v;
          } finally {
            bucket.inflight.delete(key);
          }
        })();
        bucket.inflight.set(key, p);
      }
      const value = await p;
      return { value, state: 'loaded' };
    },
  };
}

/** نافذة خدمة القديم عند العطل — 10 دقائق (0 يعطلها) */
export const DEFAULT_STALE_MS = parseInt(process.env.HOT_CACHE_STALE_MS || '600000', 10);

/** TTL كاتالوج المقررات — v63: 60 ثانية افتراضياً (0 يعطل الكاش كلياً) */
export const CATALOG_TTL_MS = parseInt(process.env.CATALOG_CACHE_TTL_MS || '60000', 10);

export const catalogCache = hotCache('catalog', CATALOG_TTL_MS);
