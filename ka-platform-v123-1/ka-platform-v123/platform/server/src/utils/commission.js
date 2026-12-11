/**
 * v106 — محرك العمولة التفصيلية
 * ============================================================
 * يحسم عمولة المنصة لدفعة واقعة، بترتيب صارم:
 *   1) قاعدة خاصة بالمقرر (scope=COURSE, courseId, enabled)   ← الأولوية القصوى
 *   2) قاعدة خاصة بالمدرس (scope=TEACHER, teacherId, enabled)
 *   3) قاعدة عامة لكل المقررات (scope=ALL, v122.4)            ← تستقدم بقية المقررات بلا قاعدة خاصة
 *   4) الإعداد العام CommissionSettings (singleton)            ← السقوط الطبيعي
 * أول قاعدة مطابقة تحسم وتتوقف السلسلة — لا تضارب في التفسير.
 * v122.4: قاعدة ALL تلبي طلب المالك «قاعدة واحدة على كل المقررات بجانب قاعدة
 * لكل مقرر؛ وإن وُجدت قاعدة خاصة بمقرر فلا تطبق عليه العامة» — أي أن قاعدة
 * المقرر (أو المدرس) تسبقها دائمًا، ومدفوعات بلا مقرر تبقى على الإعداد العام.
 *
 * النتيجة دائمًا { commissionType, commissionRate, ownerShare, teacherShare, adminShare, source }:
 *   - ownerShare    = عمولة المنصة (بعد الأرضية/السقف إن كانت نسبة).
 *   - teacherShare  = صافي المدرس = amount − ownerShare (يُضاف للمحفظة كقيد SALE_CREDIT).
 *   - adminShare    = teacherShare (حفاظًا على توافق تقارير v104 التي تقرأ adminShare).
 *
 * لا يلمس المدفوعات القائمة: النسبة تُلتقط لحظة الإنشاء على Payment (snapshot)،
 * فتعديل القواعد لاحقًا لا يعيد حساب أي عملية سابقة — توافق تام مع سلوك v104.
 */
import prisma from './prisma.js';

/** الإعداد العام singleton — يُنشأ بالقيم الافتراضية إن لم يوجد (نمط v104). */
export async function getCommissionSettings() {
  let cs = await prisma.commissionSettings.findUnique({ where: { id: 'singleton' } });
  if (!cs) {
    cs = await prisma.commissionSettings.create({
      data: { id: 'singleton', type: 'percentage', value: 0, minCommission: 0, maxCommission: 0 },
    });
  }
  return cs;
}

/** تطبيق الأرضية/السقف على عمولة المنصة (فقط للنسبة المئوية) — نمط v104 نفسه. */
function applyFloorCeil(ownerShare, rule, amount) {
  let v = ownerShare;
  const minC = Number(rule?.minCommission || 0);
  const maxC = Number(rule?.maxCommission || 0);
  if (minC > 0 && v < minC) v = minC;
  if (maxC > 0 && v > maxC) v = maxC;
  if (v > amount) v = amount; // لا تتجاوز قيمة الدفعة أبدًا
  return Math.round(v * 100) / 100;
}

/** حساب عمولة المنصة من قاعدة واحدة (نسبة أو ثابت) مع الأرضية/السقف. */
function computeFromRule(amount, rule) {
  let ownerShare = 0;
  if (rule.type === 'fixed') {
    ownerShare = rule.value;
    if (ownerShare > amount) ownerShare = amount;
  } else {
    ownerShare = (amount * Number(rule.value || 0)) / 100;
    ownerShare = applyFloorCeil(ownerShare, rule, amount);
  }
  ownerShare = Math.round(ownerShare * 100) / 100;
  const teacherShare = Math.round((amount - ownerShare) * 100) / 100;
  return { ownerShare, teacherShare };
}

/**
 * الحسم الكامل لمقرر/مدرس/مبلغ.
 * @returns { commissionType, commissionRate, ownerShare, teacherShare, adminShare, source, minCommission, maxCommission }
 */
export async function solveCommissionForCourse(courseId, teacherId, amount) {
  const amt = Number(amount) || 0;

  // v108 — حلّ الأدمن صاحب المدرس ونسبته (مرة واحدة): حصته تُخصم من نصيب المدرس
  let commissionAdminId = null;
  let adminSharePercent = 0;
  if (teacherId) {
    const teacher = await prisma.user.findUnique({
      where: { id: teacherId },
      select: { createdByAdminId: true },
    }).catch(() => null);
    const aid = teacher?.createdByAdminId || null;
    if (aid) {
      const admin = await prisma.user.findUnique({
        where: { id: aid },
        select: { role: true, adminSharePercent: true },
      }).catch(() => null);
      if (admin?.role === 'ADMIN') {
        commissionAdminId = aid;
        adminSharePercent = Math.max(0, Math.min(100, Number(admin.adminSharePercent) || 0));
      }
    }
  }

  // يُغلق الحسم: ownerShare (منصة) + adminCommission (أدمن) + teacherShare (مدرس = الباقي)
  function finalize(rule, ownerShare, source) {
    const owner = Math.round(ownerShare * 100) / 100;
    let adminCommission = Math.round((amt * adminSharePercent) / 100 * 100) / 100;
    if (owner + adminCommission > amt) adminCommission = Math.round((amt - owner) * 100) / 100; // نصيب المدرس ≥ 0
    if (adminCommission < 0) adminCommission = 0;
    const teacherShare = Math.round((amt - owner - adminCommission) * 100) / 100;
    const adminShare = Math.round((amt - owner) * 100) / 100; // إجمالي الأدمن v04 — لا يُكسر تقرير الإيراد
    return {
      commissionType: rule.type, commissionRate: rule.value,
      ownerShare: owner, adminShare, adminCommission, teacherShare,
      commissionAdminId, adminSharePercent,
      source, minCommission: rule.minCommission, maxCommission: rule.maxCommission,
    };
  }

  // 1) قاعدة المقرر
  if (courseId) {
    const rule = await prisma.commissionRule.findFirst({
      where: { scope: 'COURSE', courseId, enabled: true },
      orderBy: { updatedAt: 'desc' },
    }).catch(() => null);
    if (rule) {
      const { ownerShare } = computeFromRule(amt, rule);
      return finalize(rule, ownerShare, 'course_rule');
    }
  }
  // 2) قاعدة المدرس
  if (teacherId) {
    const rule = await prisma.commissionRule.findFirst({
      where: { scope: 'TEACHER', teacherId, enabled: true },
      orderBy: { updatedAt: 'desc' },
    }).catch(() => null);
    if (rule) {
      const { ownerShare } = computeFromRule(amt, rule);
      return finalize(rule, ownerShare, 'teacher_rule');
    }
  }
  // 3) قاعدة كل المقررات (v122.4) — تنطبق على أي مقرر بلا قاعدة خاصة به
  //    (قاعدة المقرر أو المدرس تسبقها دائمًا وتبطل مفعولها لهذا المقرر)
  const allRule = await prisma.commissionRule.findFirst({
    where: { scope: 'ALL', enabled: true },
    orderBy: { updatedAt: 'desc' },
  }).catch(() => null);
  if (allRule) {
    const { ownerShare } = computeFromRule(amt, allRule);
    return finalize(allRule, ownerShare, 'all_rule');
  }
  // 4) الإعداد العام
  const cs = await getCommissionSettings();
  const { ownerShare } = computeFromRule(amt, cs);
  return finalize(cs, ownerShare, 'global');
}

/** نسخة مبسطة للعرض/الاختبار بلا سياق مقرر (الإعداد العام فقط). */
export async function solveCommissionGlobal(amount) {
  const cs = await getCommissionSettings();
  const { ownerShare } = computeFromRule(Number(amount) || 0, cs);
  const amt = Number(amount) || 0;
  const adminShare = Math.round((amt - ownerShare) * 100) / 100;
  return {
    commissionType: cs.type, commissionRate: cs.value,
    ownerShare, adminShare, adminCommission: 0, teacherShare: adminShare,
    commissionAdminId: null, adminSharePercent: 0, source: 'global',
  };
}
