/**
 * v107 — كود الطالب الفريد (يُولّد تلقائيًا عند التسجيل)
 * ============================================================
 * التنسيق: رقمين للسنة + رقمين للشهر + تسلسل الطالب بين المسجلين (4 أرقام).
 *   مثال: أول طالب يسجل في ديسمبر 2026 → 26120001  (8 أرقام ≥ 6 ✓)
 *
 * التسلسل = ترتيب الطالب بين كل المسجلين (count(role=STUDENT) + 1)،
 * ومع التعارض الفريد (تسجيل متزامن) يُعيد المحاولة بالتسلسل التالي —
 * فالمجموع دائمًا فريد، والفجوات المسموحة لا تكسر الترتيب.
 *
 * نقاط الإسناد (تُستدعى بعد إنشاء حساب STUDENT في كل مسار):
 *   - auth.js  /register            (التسجيل الذاتي)
 *   - users.js POST /                (إضافة يدوية)
 *   - users.js الاستيراد (مساران)    (الاستيراد الجماعي)
 *   - activation.js provisionGuestStudent  (المسار ج — الضيف)
 *
 * التعبئة: backfillStudentCodes() تُسند أكوادًا للطلاب القدماء بلا كود (لمرة واحدة).
 */
import prisma from './prisma.js';

/** تنسيق الكود: YY + MM + تسلسل بـ 4 أرقام (≥ 6 أرقام). */
export function formatStudentCode(seq) {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const seqStr = String(seq).padStart(4, '0');
  return `${yy}${mm}${seqStr}`;
}

/**
 * إسناد كود فريد لطالب بعد إنشائه.
 * Idempotent: إن كان له كود سابق يُعاد دون لمسه.
 * @param {string} userId
 * @param {object} tx  عميل Prisma أو عميل معاملة (اختياري)
 * @returns {Promise<string>} الكود المُسند
 */
export async function assignStudentCode(userId, tx = prisma) {
  const cur = await tx.user.findUnique({ where: { id: userId }, select: { studentCode: true } });
  if (cur?.studentCode) return cur.studentCode;

  for (let attempt = 0; attempt < 12; attempt++) {
    const base = await tx.user.count({ where: { role: 'STUDENT' } });
    const code = formatStudentCode(base + 1 + attempt);
    try {
      await tx.user.update({ where: { id: userId }, data: { studentCode: code } });
      return code;
    } catch (e) {
      // تعارض فريد (تسجيل متزامن لنفس التسلسل) → التسلسل التالي
      if (e?.code === 'P2002') continue;
      throw e;
    }
  }
  throw new Error('Failed to assign a unique student code after 12 attempts');
}

/** تعبئة الطلاب القدماء بلا كود — ترحيل لمرة واحدة بعد الترقية إلى v107. */
export async function backfillStudentCodes() {
  const orphans = await prisma.user.findMany({
    where: { role: 'STUDENT', studentCode: null },
    select: { id: true },
  });
  let assigned = 0;
  const failed = [];
  for (const u of orphans) {
    try {
      await assignStudentCode(u.id);
      assigned += 1;
    } catch (e) {
      failed.push({ id: u.id, error: String(e?.message || e).slice(0, 120) });
    }
  }
  return { total: orphans.length, assigned, failed };
}
