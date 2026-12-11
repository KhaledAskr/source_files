import { PrismaClient } from '@prisma/client';

/**
 * Prisma client factory — يدعم ثلاث خلايا قواعد بيانات عبر DATABASE_URL:
 *
 *   1) SQLite محلياً:         file:./dev.db
 *      → PrismaClient العادي.
 *
 *   2) Neon (Postgres مجاني): postgresql://…?sslmode=require
 *      → يتطلب توليد العميل من schema.postgres.prisma (يفعله entrypoint.sh
 *        على Render تلقائياً عبر `prisma generate --schema …`).
 *
 *   3) Turso (libSQL مجاني):  libsql://xxx.turso.io (+ TURSO_AUTH_TOKEN
 *      أو ?authToken= داخل الرابط)
 *      → يتطلب driver adapter من @prisma/adapter-libsql (previewFeatures
 *        = ["driverAdapters"] مفعّلة في المخططين).
 */
const DATABASE_URL = process.env.DATABASE_URL || '';

// ---------------------------------------------------------------------------
// v45 — حارس اتصالات قاعدة البيانات (فقط لروابط Postgres):
// كل مثيل serverless يحمل حوض اتصالات خاصاً به، وبلا سقف يفتح Prisma اتصالات
// بلا ضابط عند الذروة فيُستنفد pooler قاعدة البيانات — وهذا بالضبط ما حدث
// في الحادثة الموثقة (+950 طلباً استنزفت اتصالات Supabase → 500 جماعي).
//
// v61 — الافتراضي انخفض من 10 إلى 5 اتصالات/مثيل.
//
// v108.1 — خُفّض الافتراضي إلى 3 اتصالات/مثيل: على Supabase session mode
// (pool_size=15) كان 5 اتصالات لكل مثيل × عدة مثيلات/إعادة تحميل يُغرق التجمّع
// («EMAXCONNSESSION max clients reached»). 3 لكل مثيل كافية لدالة قصيرة العمر
// مع كاش المستخدم والكاتالوج، والقيم المكتوبة يدوياً داخل DATABASE_URL تظل متفوقة.
// ---------------------------------------------------------------------------
export const DB_CONN_LIMIT = process.env.DB_CONNECTION_LIMIT || '3';
export const DB_POOL_TIMEOUT = process.env.DB_POOL_TIMEOUT || '20';

export function withConnectionGuard(url) {
  const u = String(url || '');
  if (!/^postgres(ql)?:\/\//i.test(u)) return u; // sqlite/libsql لا تتأثر
  const add = [];
  if (!/[?&]connection_limit=/.test(u)) add.push(`connection_limit=${DB_CONN_LIMIT}`);
  if (!/[?&]pool_timeout=/.test(u)) add.push(`pool_timeout=${DB_POOL_TIMEOUT}`);
  if (add.length) {
    console.log(` DB connection guard (v108.1): ${add.join('&')} — serverless-safe pooling`);
    // تحذير تشخيصي: على Vercel يجب استخدام رابط Transaction Pooler
    // (منفذ 6543 + pgbouncer=true) وإلا تُفتح اتصالات مباشرة على 5432
    // تُغرق سقف الاتصالات. لا نغيّر الرابط تلقائياً — التوجيه فقط.
    if (process.env.VERCEL === '1' && !/[?&]pgbouncer=true/i.test(u)) {
      console.warn(' ⚠ DATABASE_URL لا يستخدم pgBouncer — على Vercel استخدم رابط Supabase Transaction Pooler (منفذ 6543 + pgbouncer=true) لتفادي استنزاف الاتصالات');
    }
  }
  const next = u + (u.includes('?') ? '&' : '?') + add.join('&');
  return next;
}

const LOG_LEVELS = process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'];

async function createClientInstance() {
  if (DATABASE_URL.startsWith('libsql://')) {
    let createClient;
    let PrismaLibSQL;
    try {
      ({ createClient } = await import('@libsql/client'));
      ({ PrismaLibSQL } = await import('@prisma/adapter-libsql'));
    } catch (e) {
      throw new Error(
        'DATABASE_URL=libsql:// يتطلب حزم Turso — شغّل: npm install @prisma/adapter-libsql @libsql/client' +
          ` (التفاصيل: ${e?.message || e})`
      );
    }
    const authToken =
      process.env.TURSO_AUTH_TOKEN ||
      decodeURIComponent((DATABASE_URL.match(/[?&]authToken=([^&]+)/) || [])[1] || '');
    const libsql = createClient({ url: DATABASE_URL, authToken: authToken || undefined });
    console.log(' Turso (libSQL) database adapter enabled');
    return new PrismaClient({ adapter: new PrismaLibSQL(libsql), log: LOG_LEVELS });
  }

  // SQLite (file:) أو PostgreSQL — العميل المولَّد يطابق المخطط المستخدم
  // v45 — نمرر الرابط عبر الحارس (لا يغيّر شيئاً لـ sqlite، ويضيف السقف لـ postgres)
  return new PrismaClient({
    datasources: { db: { url: withConnectionGuard(DATABASE_URL) } },
    log: LOG_LEVELS,
  });
}

// ---------------------------------------------------------------------------
// v108.1 — Singleton عالمي (global cache):
// نُخزّن وعد الإنشاء (لا العميل) في globalThis، فكل عمليات الاستيراد/إعادة
// التحميل (hot-reload في التطوير، أو المثيلات الدافئة في serverless) تُعيد
// استخدام العميل نفسه → حوض اتصالات واحد فقط بدلاً من تضاعف الأحواض الذي
// كان يُستنزف تجمّع Supabase (EMAXCONNSESSION). تخزين الوعد يمنع سباق إنشاء
// عميلين عند استدعاءات متزامنة أثناء التحميل البارد.
// ---------------------------------------------------------------------------
const g = globalThis;
if (!g.__prismaClientPromise) {
  g.__prismaClientPromise = createClientInstance();
  if (process.env.NODE_ENV !== 'production') {
    g.__prismaClientPromise
      .then((client) => { g.__prismaClient = client; })
      .catch(() => {});
  }
}
const prisma = await g.__prismaClientPromise;

export default prisma;
