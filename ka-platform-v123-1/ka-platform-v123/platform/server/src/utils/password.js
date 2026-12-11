import bcrypt from 'bcryptjs';
import { promisify } from 'node:util';

const SALT_ROUNDS = 10;

// 🔧 SECURITY/HARDENING FIX: كانت النسخ السابقة تستخدم hashSync/compareSync
// ما يجمّد حلقة الأحداث (Event Loop) عشرات المللي ثانية لكل عملية دخول —
// وبأحمال متزامنة يتضاعف زمن الاستجابة ويجعل /api/auth هدفًا سهلًا للإغراق.
// الآن الدوال الأساسية غير متزامنة (Promise) عبر bcryptjs غير المتزامن.
const hashAsync = promisify(bcrypt.hash);
const compareAsync = promisify(bcrypt.compare);

/** توليد هاش كلمة مرور (غير متزامن) */
export function hashPassword(plain) {
  return hashAsync(String(plain), SALT_ROUNDS);
}

/** التحقق من كلمة مرور مقابل هاش (غير متزامن) */
export function verifyPassword(plain, hash) {
  return compareAsync(String(plain), String(hash));
}

// ---------------------------------------------------------------------------
// v82 — تسامح الكتابة الواقعي بعد الرست الجماعي
// ---------------------------------------------------------------------------
// بلاغ المالك: «بعد عمل رست جماعي وتعيين كلمة مرور جماعية فعند الدخول يعطي
// البيانات غير صحيحة». الرست نفسه سليم (هاش bcrypt واحد ومسار الدخول يقارن
// بنفس الخوارزمية) — الفرق يحدث في الكتابة نفسها بين من عيّن الكلمة ومن يدخل
// بها: أرقام هندية ٠١٢٣ من لوحة عربية مقابل لاتينية 0123، مسافة عابرة في
// الطرفين (نسخ/لصق من واتساب أو أكسل)، أو كلمة كُتبت في نافذة الرست بمسافة
// طرفية دون قصّ. سلسلة المرشحين تحل هذا دون إضعاف الحساسية لحالة الأحرف.
// ---------------------------------------------------------------------------

/** تحويل الأرقام الهندية (٠-٩ U+0660..) والفارسية/الأردية (۰-۹ U+06F0..) إلى لاتينية 0-9 */
function normalizeDigits(s) {
  return String(s).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => {
    const code = d.codePointAt(0);
    return String(code - (code >= 0x06F0 ? 0x06F0 : 0x0660));
  });
}

/**
 * v82 — الشكل المعياري لكلمة مرور جديدة عند التخزين:
 * قصّ الأطراف + توحيد الأرقام الهندية/الفارسية إلى لاتينية.
 * تُستخدم في كل مسارات التعيين (إنشاء حساب، رست فردي، رست جماعي،
 * تغيير من صاحب الحساب، استعادة برابط البريد) — فما يُخزَّن نظيف.
 */
export function normalizeSetPassword(plain) {
  return normalizeDigits(String(plain ?? '').trim());
}

/**
 * v82 — مرشحو المطابقة لكلمة مُدخلة عند الدخول/التحقق:
 * الحرفية أولاً (السلوك القديم كاملًا)، ثم الأرقام المطبَّعة، ثم قصّ
 * الأطراف، ثم الاثنان معاً — بدون تكرار وبترتيب ثابت.
 * مطابقة حالة الأحرف تبقى حساسة كما هي (كلمة المرور ليست اسم مستخدم).
 */
export function passwordVerifyCandidates(plain) {
  const raw = String(plain ?? '');
  const list = [raw, normalizeDigits(raw), raw.trim(), normalizeDigits(raw.trim())];
  return [...new Set(list)];
}

/**
 * v82 — تحقق متسامح: يقارن المرشحين بالترتيب وينجح بأول تطابق.
 * يُستخدم في /auth/login وPATCH /auth/password — أما جسر المالك الموحد
 * فيبقى مطابقة حرفية صارمة كما هو.
 */
export async function verifyPasswordTolerant(plain, hash) {
  for (const cand of passwordVerifyCandidates(plain)) {
    try {
      if (await compareAsync(cand, String(hash))) return true;
    } catch { /* هاش تالف — حاول المرشح التالي */ }
  }
  return false;
}
