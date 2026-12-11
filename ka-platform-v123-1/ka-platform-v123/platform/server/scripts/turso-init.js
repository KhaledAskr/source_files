/**
 * turso-init — تهيئة قاعدة Turso (libSQL) بمخطط Prisma
 * ============================================================
 * Prisma CLI لا يتصل بـ libsql:// مباشرة (db push غير مدعوم للـ Turso)،
 * لذا نولّد SQL المخطط محلياً ثم ننفّذه عبر @libsql/client.
 * آمن للتنفيذ المتكرر: يُتجاهل خطأ "already exists" للجداول الموجودة.
 *
 * الاستخدام (من مجلد الخادم): node scripts/turso-init.js
 * المتغيرات: DATABASE_URL=libsql://xxx.turso.io (+ TURSO_AUTH_TOKEN اختياري)
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');

const url = process.env.DATABASE_URL || '';
// file: مسموح لأغراض الاختبار المحلي — ليهيّئ قاعدة محلية بنفس منطق Turso
if (!url.startsWith('libsql://') && !url.startsWith('file:')) {
  console.error('turso-init: DATABASE_URL يجب أن يبدأ بـ libsql:// (أو file: للتجربة المحلية)');
  process.exit(1);
}
const authToken =
  process.env.TURSO_AUTH_TOKEN ||
  decodeURIComponent((url.match(/[?&]authToken=([^&]+)/) || [])[1] || '');

console.log(' turso-init: generating schema SQL…');
const sql = execSync(
  'npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script',
  { cwd: serverRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
);

console.log(` turso-init: applying schema to ${url.replace(/[?&]authToken=[^&]+/, '')}…`);
const client = createClient({ url, authToken: authToken || undefined });

const statements = sql
  .split(/;\s*\n/)
  .map((s) => s.trim())
  .filter(Boolean);

let applied = 0;
let skipped = 0;
for (const stmt of statements) {
  try {
    await client.execute(stmt + ';');
    applied++;
  } catch (e) {
    const msg = String(e?.message || e);
    if (/already exists|duplicate/i.test(msg)) {
      skipped++;
      continue;
    }
    console.error('turso-init: statement failed:', msg.split('\n')[0]);
    console.error('  →', stmt.split('\n')[0] + '…');
    process.exit(1);
  }
}

const tables = await client.execute(
  "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'"
);
console.log(` turso-init: done — ${applied} statements applied, ${skipped} skipped (already exist)`);
console.log(` turso-init: tables now: ${tables.rows.map((r) => r.name).join(', ')}`);
client.close();
