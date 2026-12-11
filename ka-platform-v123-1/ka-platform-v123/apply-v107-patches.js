/**
 * apply-v107-patches.js — تحديث v107 فوق v106 (كود الطالب + إشعار الدفع به)
 * ============================================================
 * الاستخدام:
 *   node apply-v107-patches.js --root <v107-dir>
 * يرقّع في موضعه:
 *   - auth.js:        إسناد الكود عند /register + إضافته لاختيارات attachUser وrefresh
 *   - users.js:       الإسناد في 3 مسارات إنشاء + نقطة backfill + نقطة me/code
 *   - activation.js:  إسناد الكود للضيف + إدراجه في حمولة التسليم
 *   - delivery.js:    إدراج كود الطالب في بريد ورسالة إشعار الدفع
 *   - schema*.prisma: عمود studentCode @unique على User
 * الملف الجديد utils/studentCode.js يُنسخ يدويًا (موجود في الحزمة).
 */
import fs from 'node:fs';
import path from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const ROOT = args.root || './ka-platform-v107';
const SRC = 'platform/server/src';

function read(p) { return fs.readFileSync(p, 'utf8'); }
function write(p, c) { fs.writeFileSync(p, c); }
function patch(file, find, replace, { all = false, expect = 1 } = {}) {
  const content = read(file);
  const count = all ? content.split(find).length - 1 : (content.includes(find) ? 1 : 0);
  if (count < expect) {
    throw new Error(`PATCH FAILED: anchor not found in ${file} (found ${count}, expected ${expect}).\n  Anchor: ${JSON.stringify(find.slice(0, 90))}...`);
  }
  write(file, all ? content.split(find).join(replace) : content.replace(find, replace));
  console.log(`  ✓ ${path.basename(file)} (${all ? count : 1}×)`);
}

console.log(`\n▸ Applying v107 patches to ${ROOT}\n`);

// ── routes/auth.js (التسجيل/الدخول/me) ──
const RT_AUTH = path.join(ROOT, SRC, 'routes/auth.js');
patch(RT_AUTH, `import { config } from '../config.js';`,
  `import { config } from '../config.js';\nimport { assignStudentCode } from '../utils/studentCode.js'; // v107 — كود الطالب الفريد`);

patch(RT_AUTH,
  `        color: color || '#0891B2',
      },
    });

    const accessToken = signAccessToken(user);`,
  `        color: color || '#0891B2',
      },
    });
    // v107 — كود الطالب الفريد عند التسجيل الذاتي
    if (normalizedRole === 'STUDENT') {
      user.studentCode = await assignStudentCode(user.id);
    }

    const accessToken = signAccessToken(user);`);

// refresh select (routes/auth.js) — إضافة studentCode
patch(RT_AUTH,
  `defaultPasswordExpiresAt: true }, // v80`,
  `defaultPasswordExpiresAt: true, studentCode: true }, // v80`);

// ── middleware/auth.js (attachUser select) — إضافة studentCode ──
const MW_AUTH = path.join(ROOT, SRC, 'middleware/auth.js');
patch(MW_AUTH,
  `          mustChangePassword: true, defaultPasswordExpiresAt: true, // v80
        },`,
  `          mustChangePassword: true, defaultPasswordExpiresAt: true, // v80
          studentCode: true, // v107 — كود الطالب
        },`);

// ── users.js ──
const USERS = path.join(ROOT, SRC, 'routes/users.js');
patch(USERS, `import { sanitizeUser } from '../utils/formatters.js';`,
  `import { sanitizeUser } from '../utils/formatters.js';\nimport { assignStudentCode, backfillStudentCodes } from '../utils/studentCode.js'; // v107 — كود الطالب`);

// إنشاء يدوي (POST /)
patch(USERS,
  `    const user = await prisma.user.create({ data });
    return res.status(201).json({ user: withPermissions(user) });`,
  `    const user = await prisma.user.create({ data });
    // v107 — كود الطالب الفريد للطالب المُنشأ يدويًا
    if (user.role === 'STUDENT') user.studentCode = await assignStudentCode(user.id);
    return res.status(201).json({ user: withPermissions(user) });`);

// استيراد (مسار attempt90)
patch(USERS,
  `            });
            if (attempt90 > 0) {
              notes89.push(\`اسم المستخدم وُلِّد بلاحقة رقمية (\${unameTry90}) — تعارض فريدية لحظي\`);`,
  `            });
            if (account && account.role === 'STUDENT') account.studentCode = await assignStudentCode(account.id);
            if (attempt90 > 0) {
              notes89.push(\`اسم المستخدم وُلِّد بلاحقة رقمية (\${unameTry90}) — تعارض فريدية لحظي\`);`);

// استيراد (المسار العادي)
patch(USERS,
  `      const user = await prisma.user.create({ data });
      invalidateUserCache(user.id);`,
  `      const user = await prisma.user.create({ data });
      // v107 — كود الطالب الفريد عند الاستيراد
      if (user.role === 'STUDENT') user.studentCode = await assignStudentCode(user.id);
      invalidateUserCache(user.id);`);

// نقطة backfill + me/code (قبل export default router)
patch(USERS, `export default router;`,
  `// v107 — كود الطالب: عرض كودي
router.get('/me/student-code', requireAuth, async (req, res) => {
  try {
    const u = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { studentCode: true, role: true },
    });
    res.json({ studentCode: u?.studentCode || null, role: u?.role });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// v107 — كود الطالب: تعبئة الطلاب القدماء بلا كود (لمرة واحدة بعد الترقية)
router.post('/students/backfill-codes', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const result = await backfillStudentCodes();
    res.json(result);
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

export default router;`);

// ── activation.js ──
const ACT = path.join(ROOT, SRC, 'routes/activation.js');
patch(ACT, `import { deliverAccessCode } from '../utils/delivery.js';`,
  `import { deliverAccessCode } from '../utils/delivery.js';\nimport { assignStudentCode } from '../utils/studentCode.js'; // v107 — كود الطالب للضيف`);

patch(ACT,
  `  const user = await tx.user.create({
    data: {
      username,
      email,
      passwordHash,
      role: 'STUDENT',
      nameAr: name || email,
      nameEn: name || null,
      mustChangePassword: true,
      defaultPasswordExpiresAt: new Date(Date.now() + 7 * 86400000),
    },
  });
  return { user, tempPassword, reused: false };`,
  `  const user = await tx.user.create({
    data: {
      username,
      email,
      passwordHash,
      role: 'STUDENT',
      nameAr: name || email,
      nameEn: name || null,
      mustChangePassword: true,
      defaultPasswordExpiresAt: new Date(Date.now() + 7 * 86400000),
    },
  });
  // v107 — كود الطالب الفريد للضيف المُنشأ آليًا
  user.studentCode = await assignStudentCode(user.id, tx);
  return { user, tempPassword, reused: false };`);

patch(ACT,
  `    select: { id: true, email: true, nameAr: true, nameEn: true },`,
  `    select: { id: true, email: true, nameAr: true, nameEn: true, studentCode: true },`);

// ── delivery.js ──
const DEL = path.join(ROOT, SRC, 'utils/delivery.js');
patch(DEL,
  `  const payload = {
    code: codeRow.code,
    course: { title: course?.titleAr || course?.titleEn || course?.title },
    studentName: student?.nameAr || student?.nameEn,
    durationDays: codeRow.durationDays,
  };`,
  `  const payload = {
    code: codeRow.code,
    course: { title: course?.titleAr || course?.titleEn || course?.title },
    studentName: student?.nameAr || student?.nameEn,
    studentCode: student?.studentCode,
    durationDays: codeRow.durationDays,
  };`);

patch(DEL,
  `async function sendEmail(transport, from, to, payload) {
  const { code, course, studentName, durationDays } = payload;`,
  `async function sendEmail(transport, from, to, payload) {
  const { code, course, studentName, studentCode, durationDays } = payload;`);

patch(DEL,
  "      <p>مرحباً ${studentName || ''}،</p>\n      <p>تم تأكيد دفعتك بنجاح. استخدم الكود التالي لتفعيل وصولك:</p>",
  "      <p>مرحباً ${studentName || ''}،</p>\n      ${studentCode ? `<p style=\"margin-top:8px\">كودك الطالبي (معرّفك الدائم بالمنصة): <b style=\"font-size:22px;letter-spacing:2px;color:#0F2027\">${studentCode}</b></p>` : ''}\n      <p>تم تأكيد دفعتك بنجاح وتفعيل اشتراكك تلقائيًا. استخدم كود التفعيل التالي لفتح المقرر:</p>");

patch(DEL,
  "      const msg = `كود تفعيل ${payload.course.title}: ${codeRow.code} (صلاحية ${codeRow.durationDays} يوم)`;",
  "      const msg = `${student?.studentCode ? `كودك الطالبي ${student.studentCode} — ` : ''}كود تفعيل ${payload.course.title}: ${codeRow.code} (صلاحية ${codeRow.durationDays} يوم)`;");

// ── schemas ──
for (const name of ['schema.prisma', 'schema.postgres.prisma']) {
  const SC = path.join(ROOT, 'platform/server/prisma', name);
  patch(SC,
    `  role         Role     @default(STUDENT)`,
    `  role         Role     @default(STUDENT)
  // v107 — كود الطالب الفريد (YY+MM+تسلسل) يُولّد تلقائيًا عند التسجيل
  studentCode  String?  @unique`);
}

console.log('\n▸ v107 patches applied.\n  New file utils/studentCode.js is included in the package.\n  Next: npx prisma generate && npx prisma db push, then call POST /api/users/students/backfill-codes once.\n');
