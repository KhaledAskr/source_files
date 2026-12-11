/**
 * v61 — أكواد الوصول الفردية للمقررات المدفوعة
 * ============================================================
 * قاعدة المالك: الدخول العام للمقررات المجانية كما هو، أما المقررات المدفوعة
 * فلا تُفتح إلا بجلسة دخول (يوزر + باسورد) **زائد كود فردي يولّده الأدمن
 * لكل طالب**، وله صلاحية بعدد أيام يضبطه الأدمن (أسبوع/شهر/أكثر).
 *
 * دورة حياة الكود:
 *   unused   — وُلّد ولم يستبدله الطالب بعد
 *   active   — فُعّل (activatedAt) وexpiresAt في المستقبل
 *   expired  — انتهت صلاحيته (يُفتح مجدداً بكود جديد = تمديد)
 *   revoked  — أوقفه الأدمن يدوياً (يُلغى الوصول فوراً حتى لو كان سارياً)
 *
 * باب الدخول لمحتوى المقرر المدفوع (بعد التسجيل):
 *   دفع مكتمل (Payment completed)  ← المسار القديم يبقى شغالاً
 *   أو كود مفعّل سارٍ               ← المسار الجديد
 *   أو منحة قديمة (legacy): طالب مسجّل في المقرر وليس له أي كود على هذا
 *      المقرر إطلاقاً — الطلاب الذين أضافهم الأدمن يدوياً قبل v61 يبقون
 *      داخل المقرر كالسابق بلا انقطاع. وحالما يولّد الأدمن كوداً لهذا
 *      الطالب تختفي المنحة القديمة ولا يعود للمقرر إلا بتفعيل كوده.
 */
import crypto from 'node:crypto';

// حروف بلا لبس: بلا 0/O و1/I/L حتى لا يخطئ الطالب في الإملاء
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function segment(n = 4) {
  const bytes = crypto.randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** KA-XXXX-XXXX-XXXX — 36^12 تفرد عملي مع قيد unique احتياطاً */
export function generateAccessCode() {
  return `KA-${segment(4)}-${segment(4)}-${segment(4)}`;
}

/** تطبيع إدخال الطالب: إزالة الفراغات والشرطات + حروف كبيرة */
export function normalizeCodeInput(raw) {
  return String(raw || '').toUpperCase().replace(/[\s\-_]/g, '');
}

/** حالة الكود في لحظة معينة */
export function codeStatus(row, now = new Date()) {
  if (!row) return null;
  if (row.revokedAt) return 'revoked';
  if (!row.activatedAt) return 'unused';
  if (row.expiresAt && new Date(row.expiresAt) <= now) return 'expired';
  return 'active';
}

export function isCodeActive(row, now = new Date()) {
  return codeStatus(row, now) === 'active';
}

export function daysLeft(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt) - now;
  return Math.max(0, Math.ceil(ms / 86400000));
}

/**
 * باب الوصول للمقرر المدفوع لطالب بعينه.
 * v117 — أصبحت تفحص التسجيل النشط حصرًا لحساب «المنحة القديمة» (legacyGrant):
 *   لا تُمنح المنحة إلا لطالب مسجَّل فعلًا في المقرر بلا أي كود (استيراد إداري/منحة)،
 *   فلا يحصل غير المسجَّل على وصول بلا دفع/كود (إغلاق ثغرة الدخول الحر).
 * يعيد: { hasPayment, activeCode, allCoursesCode, viaAllCourses, hasAnyCodeRow, legacyGrant, hasAccess, expiresAt, daysLeft }
 *
 * v65 — كود «لجميع المقررات» (courseId = null):
 *   كود مفعّل سارٍ بلا مقرر محدد يفتح كل المقررات المدفوعة الحالية والمستقبلية،
 *   فيُحسب باباً للدخول بجانب كود المقرر الخاص، والأفضل انتهاءً هو المعتمد
 *   في expiresAt/daysLeft.
 *   ولقاعدة المنحة القديمة: وجود أي كود للطالب (على المقرر أو كود الجميع حتى
 *   لو غير مفعّل) يُلغي المنحة — وإلا عاد الطالب المسجَّل للوصول الدائم
 *   بعد انتهاء كود الجميع (فخ موثق في الاختبار).
 */
export async function paidAccessState(prisma, studentId, courseId) {
  if (!studentId || !courseId) {
    return { hasPayment: false, activeCode: null, allCoursesCode: null, viaAllCourses: false,
      hasAnyCodeRow: false, legacyGrant: false, hasAccess: false, expiresAt: null, daysLeft: null };
  }
  const [payment, activeRows, anyRow, enrollment] = await Promise.all([
    prisma.payment.findFirst({
      where: { userId: studentId, courseId, status: 'completed' },
      select: { id: true },
    }),
    // كل الأكواد المفعّلة غير الموقوفة: على هذا المقرر + أكواد الجميع (v65)
    // مرتبة انتهاءً تنازلياً — الأقرب انتهاءً أولاً (تمديدات متتالية)
    prisma.accessCode.findMany({
      where: {
        studentId,
        revokedAt: null,
        activatedAt: { not: null },
        OR: [{ courseId }, { courseId: null }],
      },
      orderBy: { expiresAt: 'desc' },
    }),
    // أي صف كود للطالب: على هذا المقرر أو كود الجميع بأي حالة —
    // وجوده يلغي المنحة القديمة (نفس دلالة v61 موسعة بلا فخ)
    prisma.accessCode.findFirst({
      where: { studentId, OR: [{ courseId }, { courseId: null }] },
      select: { id: true },
    }),
    // v117 — التسجيل النشط: المنحة القديمة لا تُمنح إلا لطالب مسجَّل فعلًا
    // في المقرر (استيراد إداري/منحة). بلا تسجيل = لا وصول بلا دفع/كود.
    prisma.enrollment.findFirst({
      where: { studentId, courseId, removedAt: null },
      select: { id: true },
    }),
  ]);

  const now = new Date();
  const activeCode = activeRows.find((r) => r.courseId === courseId && isCodeActive(r, now)) || null;
  const allCoursesCode = activeRows.find((r) => r.courseId === null && isCodeActive(r, now)) || null;
  const hasAnyCodeRow = !!anyRow;
  // v117 — المنحة القديمة محصورة في الطالب المسجَّل (إداريًا) بلا أي كود؛
  // غير المسجَّل بلا دفع/كود لا يحصل على وصول (إغلاق ثغرة الدخول الحر).
  const legacyGrant = !hasAnyCodeRow && !!enrollment;
  // الأفضل انتهاءً بين كود المقرر وكود الجميع
  const best = activeCode && allCoursesCode
    ? (new Date(allCoursesCode.expiresAt || 0) > new Date(activeCode.expiresAt || 0) ? allCoursesCode : activeCode)
    : (activeCode || allCoursesCode);
  // v118 — المنحة القديمة لم تَعُد تفتح وصولًا: المقرر المدفوع يتطلّب دفعًا
  // مكتملًا أو كودًا سارٍيًا فقط. (حقل legacyGrant يُبقى للمعلوميات/التدقيق.)
  const hasAccess = !!payment || !!best;

  return {
    hasPayment: !!payment,
    activeCode,
    allCoursesCode,
    viaAllCourses: !activeCode && !!allCoursesCode,
    hasAnyCodeRow,
    legacyGrant,
    hasAccess,
    expiresAt: best ? best.expiresAt : null,
    daysLeft: best ? daysLeft(best.expiresAt, now) : null,
  };
}

/**
 * v62 — حالة الوصول لعدة مقررات مدفوعة لطالب واحد دفعة واحدة.
 * نفس دلالة paidAccessState بالضبط لكن باستعلامين اثنين فقط مهما كان عدد
 * المقررات (المدفوعات + الأكواد) — لملف الطالب الذي قد يكون مسجلاً في
 * عشرات المقررات المدفوعة. المقصود بها العرض في الواجهات (ليست بوابة أمان).
 *
 * v65 — أكواد «لجميع المقررات» (courseId=null) تُجلب مرة واحدة وتُحسب
 * باباً لكل مقرر مدفوع في الخريطة، وتُلغي المنحة القديمة كأي كود.
 *
 * يعيد Map: courseId → { hasPayment, activeCode, allCoursesCode, viaAllCourses,
 *                       latestCode, hasAnyCodeRow, legacyGrant, hasAccess,
 *                       expiresAt, daysLeft, status }
 */
export async function paidAccessStateMany(prisma, studentId, courseIds) {
  const ids = (courseIds || []).filter(Boolean);
  const map = new Map();
  if (!studentId || ids.length === 0) return map;

  const [payments, codes, enrollments] = await Promise.all([
    prisma.payment.findMany({
      where: { userId: studentId, courseId: { in: ids }, status: 'completed' },
      select: { courseId: true },
    }),
    prisma.accessCode.findMany({
      where: { studentId, OR: [{ courseId: { in: ids } }, { courseId: null }] },
      orderBy: { createdAt: 'desc' },
    }),
    // v117 — التسجيلات النشطة: المنحة القديمة محصورة في المسجَّلين فعلًا
    prisma.enrollment.findMany({
      where: { studentId, courseId: { in: ids }, removedAt: null },
      select: { courseId: true },
    }),
  ]);

  const paidSet = new Set(payments.map((p) => p.courseId));
  const enrolledSet = new Set(enrollments.map((e) => e.courseId));
  const now = new Date();

  // أكواد الجميع — مرة واحدة خارج الحلقة (سارية لكل مقرر مدفوع)
  const allRows = codes.filter((c) => c.courseId === null);
  const allActive = allRows
    .filter((r) => !r.revokedAt && r.activatedAt)
    .sort((a, b) => new Date(b.expiresAt || 0) - new Date(a.expiresAt || 0))[0] || null;
  const allCoursesCode = allActive && isCodeActive(allActive, now) ? allActive : null;

  for (const courseId of ids) {
    const rows = codes.filter((c) => c.courseId === courseId);
    // أحدث كود غير موقوف ومفعّل على المقرر (تمديدات متتالية) — نفس منطق paidAccessState
    const active = rows
      .filter((r) => !r.revokedAt && r.activatedAt)
      .sort((a, b) => new Date(b.expiresAt || 0) - new Date(a.expiresAt || 0))[0] || null;
    const activeCode = active && isCodeActive(active, now) ? active : null;
    const hasAnyCodeRow = rows.length > 0 || allRows.length > 0;
    // v117 — المنحة القديمة محصورة في الطالب المسجَّل (إداريًا) بلا أي كود
    const legacyGrant = !hasAnyCodeRow && enrolledSet.has(courseId);
    const hasPayment = paidSet.has(courseId);

    // أحدث كود على الإطلاق (للعرض) — كود المقرر أولاً ثم كود الجميع
    const latestCode = rows[0] || allRows[0] || null;

    // الأفضل انتهاءً بين كود المقرر وكود الجميع (نفس منطق paidAccessState)
    const best = activeCode && allCoursesCode
      ? (new Date(allCoursesCode.expiresAt || 0) > new Date(activeCode.expiresAt || 0) ? allCoursesCode : activeCode)
      : (activeCode || allCoursesCode);

    map.set(courseId, {
      hasPayment,
      activeCode,
      allCoursesCode,
      viaAllCourses: !activeCode && !!allCoursesCode,
      latestCode,
      hasAnyCodeRow,
      legacyGrant,
      // v118 — المنحة القديمة لم تَعُد تفتح وصولًا (دفع مكتمل أو كود سارٍ فقط)
      hasAccess: hasPayment || !!best,
      expiresAt: best ? best.expiresAt : null,
      daysLeft: best ? daysLeft(best.expiresAt, now) : null,
      status: best ? 'active' : (latestCode ? codeStatus(latestCode, now) : (legacyGrant ? 'legacy' : null)),
    });
  }
  return map;
}

/** هل المقرر مدفوع فعلاً؟ (isFree=false أو سعر موجب) */
export function isPaidCourse(course) {
  if (!course) return false;
  return !course.isFree || Number(course.price) > 0;
}
