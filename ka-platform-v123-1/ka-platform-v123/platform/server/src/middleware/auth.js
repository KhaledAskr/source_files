import { verifyAccessToken } from '../utils/jwt.js';
import prisma from '../utils/prisma.js';
import { withDbRetry } from '../utils/dbRetry.js';
import { DEFAULT_STALE_MS } from '../utils/hotCache.js';

// ---------------------------------------------------------------------------
// v61 — كاش مستخدم لكل مثيل: attachUser كان يضرب القاعدة بـ findUnique على
// كل طلب API — آلاف الطلبات المتزامنة في ذروة التصفح كانت تستنزف اتصالات
// الـ pooler وتُظهر المنصة «معطلة». كاش قصير الأجل (45 ثانية) يقتل أغلب هذه
// القراءات: نفس المستخدم يصدر عشرات الطلبات في الدقيقة (لوحة + قوائم + صور)
// فتُخدَم من الذاكرة. التغييرات (صلاحيات/دور/اسم) تظهر خلال أقل من دقيقة —
// مقبول تماماً لأن الجلسة نفسها JWT لا يُلغى لحظياً أصلاً.
// ---------------------------------------------------------------------------
export const USER_CACHE_TTL_MS = parseInt(process.env.USER_CACHE_TTL_MS || '45000', 10);
const USER_CACHE_MAX = 800;
const userCache = new Map(); // userId → { at, user }

function cachedUser(id) {
  const e = userCache.get(id);
  if (!e) return null;
  if (Date.now() - e.at > USER_CACHE_TTL_MS) {
    // v63 — لا تُمسح عند انتهاء الـTTL: تبقى كنسخة قديمة للطوارئ
    // (قاعدة البيانات معطلة → تخديم نسخة عمرها ≤ 10 دقائق بدل 503)
    return null;
  }
  return e.user;
}

// v63 — آخر نسخة معروفة للمستخدم ضمن سقف عمري (تتجاهل الـTTL) — للطوارئ فقط
function staleUser(id) {
  const e = userCache.get(id);
  if (!e) return null;
  if (Date.now() - e.at > DEFAULT_STALE_MS) return null;
  return e.user;
}

export function invalidateUserCache(id) {
  if (id) userCache.delete(id);
  else userCache.clear();
}

/**
 * Attach req.user if a valid Bearer token is present.
 * Does NOT block the request if missing — use `requireAuth` for that.
 */
export async function attachUser(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next();

  // 1) توقيع التوكن: فشله يعني جلسة غير صالحة فعلاً → مجهول (وسيعيد
  //    requireAuth بعدها 401 فيحاول العميل التجديد — سلوك طبيعي)
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return next();
  }

  // 2) قراءة المستخدم (كاش 45 ثانية أولاً — انظر أعلاه): فشلها عطل مؤقت
  //    وليس انتهاء جلسة! ⚠ السابق: أي خطأ كان يُعامل كـ"مجهول" → 401 →
  //    التجديد يفشل → خروج دائم من أول هزة عابرة في الاتصال بالقاعدة.
  let user = cachedUser(payload.sub);
  if (!user) {
    try {
      user = await withDbRetry(() => prisma.user.findUnique({
        where: { id: payload.sub, deletedAt: null }, // v86 — جلسة حساب محذوف → مجهول → 401 فوراً
        select: {
          id: true, username: true, email: true, role: true,
          nameAr: true, nameEn: true, color: true, avatar: true,
          phone: true, nationalId: true, // v122.5 — بيانات الطالب
          subjectAr: true, subjectEn: true, bioAr: true, bioEn: true,
          joinDate: true,
          ownerId: true, createdByAdminId: true, permissions: true,
          mustChangePassword: true, defaultPasswordExpiresAt: true, // v80
          studentCode: true, // v107 — كود الطالب
          canViewFinance: true, // v121.2 — إظهار/إخفاء «مالياتي» للأدمن (يضبطه المالك)
        },
      }), { tries: 2 });
    } catch (err) {
      // v63 — الطوارئ أولاً: لو لدينا نسخة قديمة (≤ 10 دقائق) خدِمها فوراً
      // بدل 503 — انفجار طلبات المتصفح على قاعدة بطيئة لا يفرّغ الشاشات
      // ولا يُسقط الجلسات. الدلالة نفسها لماذا الكاش 45 ثانية مقبول أصلاً:
      // الجلسة JWT لا تُلغى لحظياً، والصلاحيات المتغيرة تظهر خلال دقائق.
      const stale = staleUser(payload.sub);
      if (stale) {
        console.warn(' attachUser: DB error — serving stale cached user (v63):',
          String(err?.message || err).split('\n')[0].slice(0, 120));
        // v123 — علامة «قديم»: القراءات تسمح به، لكن قرارات الصلاحية ترفضه (503)
        // حتى لا تُخدَم دور/صلاحية مُلغاة من نسخة عمرها ≤10 دقائق.
        req.user = { ...stale, permissions: parsePermissions(stale.permissions, stale.role) };
        req.userStale = true;
        return next();
      }
      // لا نسخة قديمة — 503 (لا 401): العميل لن يمسح الجلسة على 5xx وسيُعاد المحاولة
      err.statusCode = 503;
      err.publicMessage = 'Temporary database issue — please retry in a moment';
      return next(err);
    }
    if (user) {
      // نسخة محايدة تُشارَك بين الطلبات — كل طلب يبني req.user الخاصة به
      // منها حتى لا يلوّثها أي تعديل لاحق على req.user في مسار آخر
      userCache.set(payload.sub, { at: Date.now(), user });
      if (userCache.size > USER_CACHE_MAX) {
        // v63 — الإزالة من الأقدم (تجاوز الإدخالات القديمة الطارئة أولاً):
        // ابحث عن أقدم إدخال ما زال ضمن الـTTL؛ إن لم يوجد فالأقدم مطلقاً
        let victim = null;
        for (const [id, entry] of userCache) {
          if (Date.now() - entry.at <= USER_CACHE_TTL_MS) { victim = id; break; }
        }
        if (!victim) victim = userCache.keys().next().value;
        userCache.delete(victim);
      }
    }
  }

  if (user) {
    // Parse permissions JSON string → array
    req.user = {
      ...user,
      permissions: parsePermissions(user.permissions, user.role),
    };
  }
  next();
}

function parsePermissions(raw, role) {
  // OWNER has all permissions implicitly
  if (role === 'OWNER') return ALL_PERMISSIONS;
  // v93 — TEACHER: null (لم تُخصَّص صلاحياته إطلاقاً — مدرسون سابقو الإصدار)
  // = كل صلاحيات التدريس (توافق رجعي كامل)، بينما المصفوفة المخزنة هي الحكم
  // النهائي (حتى [] = بلا صلاحيات — قصد صريح من الأدمن).
  if (role === 'TEACHER') {
    if (!raw) return [...TEACHER_PERMISSIONS];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  // v95 — ADMIN: null (أدمن سابق لحقلة الصلاحيات — لم يضبطه المالك قط) =
  // كل الصلاحيات (توافق رجعي: كانت شاشاته كلها مفتوحة قبل الفرض الخادمي).
  // المصفوفة المخزنة هي الحكم النهائي — [] = سحب صريح من المالك.
  if (role === 'ADMIN') {
    if (!raw) return [...ALL_PERMISSIONS];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Canonical list of all permissions an ADMIN can be granted.
export const ALL_PERMISSIONS = [
  'manage_teachers',
  'manage_students',
  'manage_courses',
  'manage_live',
  'manage_payments',
  'view_payments',
  'manage_settings',
  'view_reports',
];

// ---------------------------------------------------------------------------
// v97 — شجرة الصلاحيات الفرعية (طلب المالك: كل صلاحية تحتها مجموعة صلاحيات
// فرعية يمكن تفعيل أو تعطيل أي منها):
//   - المفتاح الرئيسي (مثل manage_courses) يمنح المجموعة كلها — توافق رجعي
//     كامل مع الحسابات المخزّنة قبل v97 ومفاتيحها الرئيسية فقط.
//   - المفتاح الفرعي صيغته 'رئيسي/فرعي' (مثل manage_courses/tests_builder)
//     ويُقاس بنفسه أو بالمفتاح الرئيسي.
//   - حرس المفتاح الرئيسي يمر بأي فرعية مفعّلة (الشاشة تبقى قابلة للوصول
//     لأي مَن يملك مهمة منها)، وحرس المفتاح الفرعي يمنع المهمة تحديداً.
// ---------------------------------------------------------------------------
export const ADMIN_PERM_TREE = [
  { key: 'manage_teachers', subs: ['add_teachers', 'edit_teachers', 'delete_teachers', 'teacher_permissions'] },
  { key: 'manage_students', subs: ['add_students', 'import_students', 'edit_students', 'student_passwords', 'students_trash'] },
  { key: 'manage_courses', subs: ['create_courses', 'lessons_media', 'tests_builder', 'course_bank', 'enrollments'] },
  { key: 'manage_live', subs: ['create_live', 'manage_live_sessions'] },
  { key: 'manage_payments', subs: ['connect_gateways', 'payout_details', 'commission_rules', 'teacher_wallets', 'payout_batches', 'payout_settings'] },
  { key: 'view_payments', subs: ['view_payments_list', 'view_subscribers'] },
  { key: 'manage_settings', subs: ['smtp_email', 'general_settings'] },
  { key: 'view_reports', subs: ['view_test_results', 'export_grades'] },
];

export const ADMIN_SUBPERMS = ADMIN_PERM_TREE.flatMap((g) => g.subs.map((s) => `${g.key}/${s}`));

export const TEACHER_PERM_TREE = [
  { key: 'teach_courses', subs: ['create', 'edit_delete', 'lessons_media'] },
  { key: 'teach_students', subs: ['add', 'edit', 'passwords', 'import', 'trash'] },
  { key: 'teach_tests', subs: ['build', 'attempt_monitor', 'results', 'gradebook'] },
  { key: 'teach_questionbank', subs: ['banks', 'questions', 'student_access'] },
  { key: 'teach_certificates', subs: ['view'] },
  { key: 'teach_live', subs: ['create', 'manage'] },
  { key: 'teach_finance', subs: ['wallet_view', 'payout_accounts'] },
];

export const TEACHER_SUBPERMS = TEACHER_PERM_TREE.flatMap((g) => g.subs.map((s) => `${g.key}/${s}`));

// الفرعية التدريسية ← الفرعية الإدارية المقابلة لدى الأدمن («في حدود صلاحيات
// الأدمن» على مستوى الفرعيات): الأدمن يمنح المدرس فرعية فقط إن أحاط هو
// المقابل — أو يملك المفتاح الرئيسي المقابل (المجموعة كلها).
export const TEACHER_SUB_GRANT_MAP = {
  'teach_courses/create': 'manage_courses/create_courses',
  'teach_courses/edit_delete': 'manage_courses/create_courses',
  'teach_courses/lessons_media': 'manage_courses/lessons_media',
  'teach_students/add': 'manage_students/add_students',
  'teach_students/edit': 'manage_students/edit_students',
  'teach_students/passwords': 'manage_students/student_passwords',
  'teach_students/import': 'manage_students/import_students',
  'teach_students/trash': 'manage_students/students_trash',
  'teach_tests/build': 'manage_courses/tests_builder',
  'teach_tests/attempt_monitor': 'manage_courses/tests_builder',
  'teach_tests/results': 'view_reports/view_test_results',
  'teach_tests/gradebook': 'manage_courses/tests_builder',
  'teach_questionbank/banks': 'manage_courses/course_bank',
  'teach_questionbank/questions': 'manage_courses/course_bank',
  'teach_questionbank/student_access': 'manage_courses/course_bank',
  'teach_certificates/view': null, // يُقاس بالمقابل الرئيسي فقط (manage_courses)
  'teach_live/create': 'manage_live/create_live',
  'teach_live/manage': 'manage_live/manage_live_sessions',
  'teach_finance/wallet_view': 'manage_payments/teacher_wallets',     // v106
  'teach_finance/payout_accounts': 'manage_payments/payout_details',  // v106
};

/**
 * v97 — الفحص الأساسي: هل تُوفي قائمة الصلاحيات بالمفتاح؟
 *  - 'p/s' (فرعي): يمرّ بالمفتاح الفرعي نفسه أو بالمفتاح الرئيسي 'p'.
 *  - 'p' (رئيسي): يمرّ بالمفتاح الرئيسي أو بأي فرعية مفعّلة منه
 *    (من يملك مهمة واحدة من المجموعة تبقى شاشات المجموعة قابلة للوصول).
 *  - '*' يمنح كل شيء (المالك — توافق مع صيغة القائمة الكاملة).
 */
export function permListHas(list, key) {
  if (!Array.isArray(list)) return false;
  if (list.includes('*')) return true;
  if (list.includes(key)) return true;
  const slash = key.indexOf('/');
  if (slash > 0) {
    return list.includes(key.slice(0, slash)); // الرئيسي يشمل فرعياته
  }
  return list.some((p) => typeof p === 'string' && p.startsWith(`${key}/`));
}

/**
 * v97 — هل يملك المانح المجموعة الإدارية *كاملة*؟ (لحدود المنح على مستوى
 * الرئيسيات): يملك المفتاح الرئيسي نفسه، أو كل فرعيات المجموعة.
 */
function fullyHolds(list, parentKey) {
  if (!Array.isArray(list)) return false;
  if (list.includes(parentKey) || list.includes('*')) return true;
  const g = ADMIN_PERM_TREE.find((x) => x.key === parentKey);
  if (!g) return false;
  return g.subs.every((s) => list.includes(`${parentKey}/${s}`));
}

/** صلاحية المدرس صالحة؟ (رئيسية أو فرعية من شجرة المدرس) */
function validTeacherKey(p) {
  return TEACHER_PERMISSIONS.includes(p) || TEACHER_SUBPERMS.includes(p);
}

/** صلاحية الأدمن صالحة؟ (رئيسية أو فرعية من شجرة الأدمن) */
export function validAdminKey(p) {
  return ALL_PERMISSIONS.includes(p) || ADMIN_SUBPERMS.includes(p);
}

// ---------------------------------------------------------------------------
// v93 — صلاحيات المدرس (مجموعات مهام تُختار من تشكبوكس):
//   الأدمن يمنح كل مدرسٍ ما يستطيع فعله من داخل شاشة إدارة المدرسين، في حدود
//   صلاحيات الأدمن نفسه (TEACHER_PERM_GRANT_MAP أدناه). المالك يمنح الكل.
//   تخزين: نفس حقل User.permissions (JSON string) — المدرس المخصص فقط.
//   التوافق الرجعي: مدرس بلا حقل (null) = كل الصلاحيات (سلوك الإصدارات السابقة).
// ---------------------------------------------------------------------------
export const TEACHER_PERMISSIONS = [
  'teach_courses',      // المقررات والدروس والوسائط
  'teach_students',     // الطلاب (إضافة/تعديل/كلمات مرور/استيراد/سلة)
  'teach_tests',        // الاختبارات والنتائج والدرجات
  'teach_questionbank', // بنك الأسئلة وبنك المقرر
  'teach_certificates', // الشهادات
  'teach_live',         // البث المباشر
  'teach_finance',      // المحفظة وكشف الحساب وحسابات التحويل (v106)
];

// صلاحية المدرس ← صلاحية الأدمن التي تسمح بمنحها («في حدود صلاحيات الأدمن»):
// الاختبارات وبنك الأسئلة والشهادات فروع لإدارة المقررات لدى الأدمن.
export const TEACHER_PERM_GRANT_MAP = {
  teach_courses: 'manage_courses',
  teach_students: 'manage_students',
  teach_tests: 'manage_courses',
  teach_questionbank: 'manage_courses',
  teach_certificates: 'manage_courses',
  teach_live: 'manage_live',
  teach_finance: 'manage_payments', // v106 — منح المدرس رؤية محفظته يتطلب manage_payments لدى الأدمن
};

/** الصلاحيات التدريسية التي يملك المانح (OWNER/ADMIN) حق منحها فعلياً.
 * v97 — تعيد مفاتيح شجرة المدرس (رئيسية + فرعية) المسموح بمنحها:
 *  - المالك: كل الشجرة.
 *  - الأدمن: الرئيسية إن أحاط المجموعة الإدارية المقابلة كاملة (المفتاح
 *    الرئيسي أو كل فرعياته)، والفرعية إن أحاط المقابل الفرعي من
 *    TEACHER_SUB_GRANT_MAP (أو المقابل الرئيسي — المجموعة كلها). */
export function teacherPermsGrantableBy(user) {
  if (!user) return [];
  const all = [...TEACHER_PERMISSIONS, ...TEACHER_SUBPERMS];
  if (user.role === 'OWNER') return all;
  if (user.role === 'ADMIN') {
    const list = Array.isArray(user.permissions) ? user.permissions : [];
    const out = [];
    for (const g of TEACHER_PERM_TREE) {
      const adminParent = TEACHER_PERM_GRANT_MAP[g.key];
      const parentGrantable = fullyHolds(list, adminParent);
      if (parentGrantable) out.push(g.key);
      for (const s of g.subs) {
        const subKey = `${g.key}/${s}`;
        if (parentGrantable) { out.push(subKey); continue; }
        const eq = TEACHER_SUB_GRANT_MAP[subKey];
        if (eq && permListHas(list, eq)) out.push(subKey);
      }
    }
    return out;
  }
  return [];
}

/**
 * v93 — تحويل مصفوفة صلاحيات مدرس من جسم الطلب إلى JSON string للتخزين:
 * يتجاهل المفاتيح المجهولة والمكررات، ويقصّ الصلاحيات على حدود المانح —
 * الأدمن لا يستطيع منح مدرس صلاحية لا يملك مقابلتها بنفسه حتى لو حاول
 * تجاوز الواجهة بنداء مباشر للـ API (الفرض على الخادم).
 */
export function serializeTeacherPermissions(arr, granter) {
  if (!Array.isArray(arr)) return null;
  const grantable = teacherPermsGrantableBy(granter);
  const clean = [...new Set(arr.filter((p) => validTeacherKey(p) && grantable.includes(p)))];
  return JSON.stringify(clean);
}

/**
 * v95 — دمج صلاحيات المدرس عند التعديل (PATCH /users/:id):
 *   = ما اختاره المانح الآن (مقصوصاً على حدوده دائماً)
 *   + صلاحيات المدرس القائمة التي تقع خارج حدود المانح تُحفَظ كما هي.
 * السبب: أدمن لا يملك manage_live مثلاً يفتح نموذج مدرس منحه المالك صلاحية
 * teach_live ليعدّل بياناته — لو قصّ الخادم الطلب كله لانسحبت صلاحية المالك
 * صامتاً بمجرد الحفظ. القاعدة: لا سحب صامت لصلاحية لا يستطيع المانح منحها،
 * ولا إضافة لصلاحية لا يستطيع منحها. المالك حدودُه كل شيء → اختياره يُطبَّق
 * كما هو (يستطيع السحب والإضافة بلا قيد).
 * غير مصفوفة → null (يتجاهل الحقل — نفس عقد serializeTeacherPermissions).
 */
export function mergeTeacherPermissions(requestArr, existingRaw, granter) {
  if (!Array.isArray(requestArr)) return null;
  const grantable = teacherPermsGrantableBy(granter);
  let existing = [];
  if (typeof existingRaw === 'string' && existingRaw) {
    try {
      const arr = JSON.parse(existingRaw);
      if (Array.isArray(arr)) existing = arr;
    } catch { /* قيمة تالفة → تعامل معها كبلا صلاحيات مخزّنة */ }
  } else if (Array.isArray(existingRaw)) {
    existing = existingRaw;
  }
  const preserved = existing.filter((p) => validTeacherKey(p) && !grantable.includes(p));
  const chosen = requestArr.filter((p) => validTeacherKey(p) && grantable.includes(p));
  return JSON.stringify([...new Set([...preserved, ...chosen])]);
}

/**
 * v93 — حرس صلاحيات المدرس: يُستخدم على مسارات عمل التدريس بعد requireRole.
 *   OWNER/ADMIN: يمرّون دائماً (صلاحيات المدرس لا تحد من الإدارة).
 *   TEACHER: يجب أن تحوي صلاحياته واحدة على الأقل من المطلوبة.
 *   STUDENT وغيره: مرفوض.
 */
export function requireTeacherPermission(...perms) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    const { role, permissions } = req.user;
    if (role === 'OWNER' || role === 'ADMIN') return next();
    if (role !== 'TEACHER') return res.status(403).json({ error: 'Insufficient permissions' });
    const list = Array.isArray(permissions) ? permissions : [];
    // v97 — واعية للفرعيات: مفتاح رئيسي يمر بأي فرعية مفعّلة، وفرعي يمرّ
    // بنفسه أو بالمفتاح الرئيسي.
    if (perms.some((p) => permListHas(list, p))) return next();
    return res.status(403).json({ error: `Permission denied: ${perms.join(' or ')}` });
  };
}

/**
 * v95 — حرس مزدوج لمسارات الطاقم المشتركة (معلم + أدمن + مالك):
 *   OWNER  → يمر دائماً.
 *   ADMIN  → يجب أن تحوي صلاحياته واحدة من adminPerms (نص أو مصفوفة أي-من).
 *   TEACHER→ نفس عقد requireTeacherPermission: واحدة على الأقل من teacherPerms.
 *   غير ذلك → 403.
 * تُستخدم حيث تعمل الشاشة نفسها للمعلم (بصلاحية تدريسية) وللأدمن (بصلاحية
 * إدارية مقابلها — بنك الصلاحيات في الواجهة) بدل أن يمر الأدمن دائماً.
 * المعلمة الثانية اختيارية: إن حُذفت يُقاس الأدمن بالمقابل من TEACHER_PERM_GRANT_MAP.
 */
export function requireStaffPerm(teacherPerms, adminPerms) {
  const tPerms = Array.isArray(teacherPerms) ? teacherPerms : [teacherPerms];
  const aPerms = Array.isArray(adminPerms) ? adminPerms : (adminPerms ? [adminPerms] : []);
  const adminAllowed = aPerms.length ? aPerms : tPerms.map((p) => TEACHER_PERM_GRANT_MAP[p]).filter(Boolean);
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    const { role, permissions } = req.user;
    if (role === 'OWNER') return next();
    const list = Array.isArray(permissions) ? permissions : [];
    if (role === 'ADMIN') {
      // v97 — واعية للفرعيات (رئيسي بأي فرعية، وفرعي بنفسه أو برئيسه)
      if (adminAllowed.some((p) => permListHas(list, p))) return next();
      return res.status(403).json({ error: `Permission denied: ${adminAllowed.join(' or ')}` });
    }
    if (role === 'TEACHER') {
      if (tPerms.some((p) => permListHas(list, p))) return next();
      return res.status(403).json({ error: `Permission denied: ${tPerms.join(' or ')}` });
    }
    return res.status(403).json({ error: 'Insufficient permissions' });
  };
}

/**
 * Require an authenticated user. Sends 401 if missing.
 */
export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  next();
}

/**
 * Require a specific role (or one of several roles).
 * Usage: requireRole('ADMIN') or requireRole('ADMIN', 'TEACHER')
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    // v123 — لا تُتخذ قرارات الصلاحية على نسخة مستخدم قديمة (عطل قاعدة): 503 بدل ترخيص خاطئ
    if (req.userStale) return res.status(503).json({ error: 'Temporary auth issue — please retry in a moment' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

/**
 * Require the OWNER role. Use for endpoints that only the platform owner can access
 * (e.g. creating new ADMIN accounts, configuring payment gateways globally).
 */
export function requireOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (req.userStale) return res.status(503).json({ error: 'Temporary auth issue — please retry in a moment' }); // v123
  if (req.user.role !== 'OWNER') {
    return res.status(403).json({ error: 'Owner access required' });
  }
  next();
}

/**
 * Require an ADMIN or OWNER (any manager role).
 * OWNER always passes; ADMIN must have the permission.
 *
 * Usage: requirePermission('manage_teachers')
 */
export function requirePermission(perm) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    // v123 — لا تُتخذ قرارات الصلاحية على نسخة مستخدم قديمة (عطل قاعدة): 503 بدل ترخيص خاطئ
    if (req.userStale) return res.status(503).json({ error: 'Temporary auth issue — please retry in a moment' });
    if (req.user.role !== 'OWNER' && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    // OWNER passes implicitly
    if (req.user.role === 'OWNER') return next();
    // v97 — ADMIN: واعية للفرعيات (رئيسي بأي فرعية مفعّلة، فرعي بنفسه أو برئيسه)
    const list = Array.isArray(req.user.permissions) ? req.user.permissions : [];
    if (!permListHas(list, perm)) {
      return res.status(403).json({ error: `Permission denied: ${perm}` });
    }
    next();
  };
}

/**
 * Scope helper: returns a Prisma `where` clause that filters users/teachers/students
 * to only those created by the current ADMIN. OWNER sees everything (returns {}).
 *
 * Usage:
 *   const scope = adminScope(req.user);
 *   const users = await prisma.user.findMany({ where: { ...scope, role: 'TEACHER' } });
 */
export function adminScope(user) {
  if (!user) return {};
  if (user.role === 'OWNER') return {}; // Owner sees everything
  if (user.role === 'ADMIN') return { createdByAdminId: user.id };
  return {}; // Teachers/students — shouldn't typically reach admin routes
}

/**
 * Scope helper for courses: returns a where clause that filters courses to only
 * those whose teacher was created by the current ADMIN. OWNER sees all courses.
 *
 * Usage:
 *   const courseScope = courseScopeFor(req.user);
 *   const courses = await prisma.course.findMany({ where: courseScope });
 */
export function courseScopeFor(user) {
  if (!user) return {};
  if (user.role === 'OWNER') return {};
  if (user.role === 'ADMIN') {
    return { teacher: { createdByAdminId: user.id } };
  }
  return {};
}

/**
 * Returns the adminId that "owns" a given course (the admin who created the teacher).
 * Returns null if the course/teacher has no admin (e.g. teacher created by owner directly).
 *
 * Used by checkout to decide which admin's payment gateway to use.
 */
export async function adminIdForCourse(prisma, courseId) {
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { teacher: { select: { createdByAdminId: true } } },
  });
  if (!course) return null;
  return course.teacher?.createdByAdminId || null;
}

/**
 * v73 — «كل أدمن منصة مستقلة»: معرف الأدمن صاحب المنصة التي ينتمي إليها
 * المستخدم (المستأجر) — يحدد أي إعدادات/بريد يُستخدم في سياق هذا المستخدم:
 *   - STUDENT / TEACHER ← الأدمن الذي أنشأه (createdByAdminId)
 *   - ADMIN ← نفسه (منصته هي إعداداته)
 *   - OWNER ← null (المنصة الرئيسية/العامة)
 * يُستخدم في: حل SMTP عند إرسال البريد، وحل Agora لتوكن البث، وصف الإعدادات.
 */
export function tenantAdminIdForUser(user) {
  if (!user) return null;
  if (user.role === 'ADMIN') return user.id;
  if (user.role === 'TEACHER' || user.role === 'STUDENT') return user.createdByAdminId || null;
  return null; // OWNER — المنصة الرئيسية
}

/**
 * Returns the gateway `where` clause for the current user:
 *  - OWNER: sees ALL gateways (returns {} — used for global revenue views).
 *  - ADMIN: only their own gateways (adminId = me).
 *
 * For per-admin gateway CRUD, use `gatewayScopeStrict` instead which always
 * forces adminId = me (admins cannot see the owner's null-adminId gateway).
 */
export function gatewayScope(user) {
  if (!user) return {};
  if (user.role === 'OWNER') return {};
  if (user.role === 'ADMIN') return { adminId: user.id };
  return {};
}

/**
 * Strict scope for gateway CRUD: admins see ONLY their own gateways.
 * OWNER can see everyone's gateways (for global oversight) but typically
 * only edits their own (null adminId) — handled at route level.
 */
export function gatewayScopeStrict(user) {
  if (!user) return { adminId: null };
  if (user.role === 'OWNER') return {}; // owner sees all
  if (user.role === 'ADMIN') return { adminId: user.id };
  return { adminId: null };
}
