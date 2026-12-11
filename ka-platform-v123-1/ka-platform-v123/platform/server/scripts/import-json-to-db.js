/**
 * import-json-to-db — استيراد نسخة الترحيل (migration-data.json)
 * إلى قاعدة البيانات الهدف (Neon Postgres أو Turso أو SQLite).
 *
 * الاستخدام (من مجلد platform/server):
 *   1) اضبط DATABASE_URL على رابط القاعدة الجديدة
 *   2) نفّذ npx prisma db push (أو node scripts/turso-init.js لـ Turso)
 *      لإنشاء الجداول أولاً  — أو دع entrypoint يفعلها عند الإقلاع
 *   3) node scripts/import-json-to-db.js
 *
 * آمن للتكرار: الصفوف الموجودة (بنفس المفتاح) تُتجاهل (ON CONFLICT DO NOTHING).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma from '../src/utils/prisma.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, 'migration-data.json');

/** أعمدة Boolean في المخطط — SQLite يخزنها 0/1 وPostgres يريد true/false */
const BOOLEAN_COLUMNS = new Set([
  'isFree', 'isPublished', 'completed', 'forceFullscreen', 'blockCopyPaste',
  'detectTabSwitch', 'autoCertificate', 'showAnswers', 'isEnabled', 'isSandbox',
]);

/** أعمدة DateTime — تُحوَّل لأزمنة ISO لو جاءت كأرقام (ms) */
const DATETIME_HINT = /(At|Date)$/;

function quoteId(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

async function insertRows(table, rows) {
  let inserted = 0;
  for (const row of rows) {
    const cols = Object.keys(row);
    const values = cols.map((c) => {
      let v = row[c];
      if (BOOLEAN_COLUMNS.has(c)) {
        v = v === 1 || v === '1' || v === true;
      } else if (typeof v === 'number' && DATETIME_HINT.test(c)) {
        v = new Date(v).toISOString();
      }
      return v;
    });
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
    const conflict = cols.includes('id')
      ? ` ON CONFLICT (${quoteId('id')}) DO NOTHING`
      : '';
    const sql = `INSERT INTO ${quoteId(table)} (${cols.map(quoteId).join(', ')}) VALUES (${placeholders})${conflict}`;
    const res = await prisma.$executeRawUnsafe(sql, ...values);
    inserted += res;
  }
  return inserted;
}

async function main() {
  if (!fs.existsSync(DATA_FILE)) {
    console.error('✗ لم أجد migration-data.json — شغّل سكربت التصدير أولاً');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  console.log(`الاستيراد إلى: ${(process.env.DATABASE_URL || '').replace(/:[^:@/]+@/, ':***@') || '(افتراضي)'}`);

  for (const [table, rows] of Object.entries(data)) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    try {
      const n = await insertRows(table, rows);
      console.log(`  ${table}: ${n}/${rows.length} صف أُدرج`);
    } catch (e) {
      console.error(`  ✗ ${table}: ${String(e?.message || e).split('\n')[0]}`);
      process.exitCode = 1;
    }
  }
  console.log(process.exitCode ? '⚠ اكتمل مع أخطاء — راجع أعلاه' : '✓ اكتمل الاستيراد بنجاح');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
