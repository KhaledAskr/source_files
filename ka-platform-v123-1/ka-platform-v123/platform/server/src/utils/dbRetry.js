/**
 * v61 — إعادة المحاولة على الأعطال العابرة لقاعدة البيانات
 * ============================================================
 * على Vercel + Supabase تنفد اتصالات الـ pooler أثناء الذروة فيرمي Prisma
 * أخطاء عابرة (انقطاع اتصال / انتظار الاتصال تجاوز المهلة / الخادم يغلق
 * الاتصال). كانت هذه الأخطاء تصل المستخدم فوراً كـ 500 — فيبدو الخادم
 * «معطلاً» ثم يختفي العطل بعد لحظات (وهذا حرفياً وصف المالك: «المنصة
 * غير مستقرة… وبعد فترة يستطيعوا الدخول»).
 *
 * withDbRetry يعيد المحاولة مرة واحدة (افتراضياً) بعد مهلة قصيرة على الأنماط
 * العابرة فقط — الأخطاء المنطقية (سجل غير موجود / قيد فريدية) لا تُعاد.
 */

const TRANSIENT_PATTERNS = [
  /P1001/i, // can't reach database server
  /P1002/i, // database server timed out
  /P1017/i, // server closed the connection
  /P2024/i, // timed out fetching a connection from the pool
  /P2034/i, // transaction conflict / write conflict
  /Timed out fetching a new connection/i,
  /Connection terminated/i,
  /Connection refused/i,
  /ECONNRESET/i,
  /ECONNREFUSED/i,
  /ETIMEDOUT/i,
  /socket hang up/i,
  /too many connections/i,
];

export function isTransientDbError(err) {
  if (!err) return false;
  const text = `${err.code || ''} ${err.message || err}`;
  return TRANSIENT_PATTERNS.some((re) => re.test(text));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * نفّذ fn مع إعادة محاولة واحدة (أو أكثر) على الأخطاء العابرة فقط.
 * @param {() => Promise<any>} fn العملية
 * @param {{tries?: number, delayMs?: number}} opts
 */
export async function withDbRetry(fn, opts = {}) {
  // v63 — قاطع فوضى/اختبار: globalThis.__KILL_DB__ يُسقط كل الاستعلامات
  // المغلفة بخطأ عابر حقيقي — يُستخدم في اختبار v63 لمحاكاة عطل القاعدة
  // (stale caches / 503 / الشفاء)، وقد يفيد كتمرين طوارئ يدوي. في الإنتاج
  // لا يُضبط أبداً → صفر أثر.
  if (globalThis.__KILL_DB__) {
    throw new Error('Connection terminated unexpectedly (KILL_DB drill)');
  }
  const tries = Math.max(1, opts.tries ?? 2); // محاولة أولى + إعادة واحدة افتراضياً
  const delayMs = opts.delayMs ?? 350;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i === tries - 1 || !isTransientDbError(err)) throw err;
      console.warn(` dbRetry: transient DB error — retrying (${i + 1}/${tries - 1}):`,
        String(err?.message || err).split('\n')[0].slice(0, 140));
      await sleep(delayMs);
    }
  }
  throw lastErr;
}
