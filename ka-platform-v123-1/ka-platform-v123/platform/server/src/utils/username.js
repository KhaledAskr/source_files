/**
 * v70 — مدقق اسم المستخدم الموحد (كان مكرراً في users.js وauth.js بقاعدة قديمة).
 *
 * مطلب المالك: «في اسم المستخدم لا يقبل النظام وجود مسافات ولا يقبل رموز وهذا عائق».
 *
 * القاعدة الجديدة (مريحة):
 *   - الطول 3..40 محرفاً بعد قص الأطراف (بلا تغيير).
 *   - المسافات الداخلية مسموحة (مثال: «أحمد محمد»).
 *   - الرموز مسموحة (مثال: sara_2024! و ali.hassan-1 و #فريق-أ).
 *   - المحظور الوحيد (لأسباب تقنية لا ترفاً):
 *       @  → محجوز لتمييز البريد عن اسم المستخدم عند الدخول واستعادة
 *            كلمة المرور (بحث OR بين email وusername — السماح به يخلق
 *            التباساً بين حسابين).
 *       < و > → لسلامة سياقات HTML (رسائل البريد المحفوظة، القوالب).
 *       محارف التحكم (\u0000-\u001f و\u007f: إدخال/سطر جديد/جدولة…)
 *         → لا معنى لها في اسم وتفسد السجلات والملفات.
 *
 * يُعيد رسالة خطأ إنشائية إن انتهكت القاعدة، أو null إن صحّ الاسم.
 */

const USERNAME_BANNED = /[\u0000-\u001f\u007f<>@]/;

export function usernameError(raw) {
  const clean = String(raw ?? '').trim();
  if (clean.length < 3 || clean.length > 40) {
    return 'Username must be 3-40 characters';
  }
  if (USERNAME_BANNED.test(clean)) {
    return 'Username may not contain @, < or > characters';
  }
  return null;
}

/** للاستخدام في مدققات الواجهة الخادمية السريعة (بدون رسالة). */
export function isUsernameValid(raw) {
  return usernameError(raw) === null;
}
