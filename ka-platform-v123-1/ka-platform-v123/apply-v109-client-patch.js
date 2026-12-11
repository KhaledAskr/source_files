/**
 * apply-v109-client-patch.js — إصلاح v109 للواجهة (دفع Paymob متعدد الوسائل)
 * ============================================================
 * الاستخدام:
 *   node apply-v109-client-patch.js --client <v04-client-src-dir>
 *
 * ينسخ الملفات المحدَّثة:
 *   - lib/financeApi.js            : دوال listCheckoutGateways + checkout(courseId, gateway, method, walletNumber)
 *   - components/FinanceAdmin.jsx  : نموذج إعداد Paymob بحقول integration_id لكل وسيلة (بطاقة/محفظة/كشك) + iframe
 *   - pages/AdminDashboard.jsx     : نفس حقول الإعداد في شاشة المالك «ربط البوابات»
 *   - components/PaymobCheckout.jsx (جديد): مكوّن منتقي وسائل الدفع للطالب (جاهز للدمج في صفحة الدفع)
 *
 * آمن لإعادة التشغيل. لا يلمس المخطط/الخادم — لخادم v109 استبدل server/src/routes/payments.js يدويًا.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, 'platform/client/src');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const CLIENT = args.client || SRC;

function copy(rel) {
  const from = path.join(SRC, rel);
  const to = path.join(CLIENT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log(`  ✓ copied ${rel}`);
}

console.log(`\n▸ v109 client patch → ${CLIENT}\n`);
copy('lib/financeApi.js');
copy('components/FinanceAdmin.jsx');
copy('pages/AdminDashboard.jsx');
copy('components/PaymobCheckout.jsx'); // ملف جديد

console.log('\n▸ تم. للخادم: استبدل platform/server/src/routes/payments.js بنسخة v109.');
console.log('  للطالب: ادمج <PaymobCheckout courseId={c.id} coursePrice={c.price} currency={c.currency} .../> في صفحة الدفع (انظر دليل v109).\n');
