# v118 — الإصلاح الكامل لثغرة دخول المقررات المدفوعة بلا دفع/كود

تصحيح جذري للثغرة التي أبلغتَ عنها مرّتين: **الطالب يدخل محتويات المقرر المدفوع دون دفع أو تأكيد دفع أو كود تفعيل**. إصلاح v117 (ربط `legacyGrant` بالتسجيل) **لم يكن كافيًا** — لأنّ الطالب **المسجَّل** (أضافه مدرّس/استيراد إداري) كان لا يزال يحصل على الوصول عبر `legacyGrant && enrollment`.

---

## لماذا لم يُصلح v117 المشكلة؟

في v117 ربطتُ `legacyGrant` بوجود تسجيل نشط. لكنّ المنطق كان:
```js
hasAccess = !!payment || !!best || (legacyGrant && enrollment)
```
أي أنّ **أي طالب مسجَّل بلا كود/دفع** كان لا يزال يحصل على `hasAccess = true`. والطالب الذي يُضاف لمقرر مدفوع (استيراد/إضافة مدرّس) **مسجَّل**، فيظلّ الوصول مفتوحًا. لذلك ظلّت المشكلة قائمة.

## الخلل الفعلي (السبب الجذري)

بوّابة الوصول للمقرر المدفوع تُحتسب في **أربعة** مواضع، وكلّها كانت تُضمّن `legacyGrant` في `hasAccess`:

| الملف | السطر | الاستدعاء | الأثر |
| --- | --- | --- | --- |
| `routes/accessCodes.js` | 218 | `GET /access-codes/status/:courseId` | **هو ما تستدعيه واجهة `CourseViewer`** (`getMyAccessStatus`) → يحدّد عرض المحتوى |
| `utils/access.js` (`paidAccessState`) | 124 | يُغذّي `lessons.js:59` (`fullAccess`) → `locked` لكل درس | يحدّد إرجاز محتوى الدرس |
| `utils/access.js` (`paidAccessStateMany`) | 214 | ملف الطالب (عرض) | اتّساق العرض |
| `routes/courses.js` | 657 | `GET /courses/:id` (`accessStatus.hasAccess`) | بطاقة الكاتالوج |

مسار الثغرة الكامل:
1. الطالب يُضاف لمقرر مدفوع (استيراد/إضافة مدرّس) → `enrollment` موجود بلا دفع/كود.
2. `CourseViewer` يستدعي `getMyAccessStatus` → `GET /access-codes/status/:courseId` → `hasAccess = ... || (legacyGrant && enrollment) = true`.
3. `CourseViewer` يعرض المحتوى (السطر 570: `accessStatus.hasAccess ? <محتوى> : <قفل>`).
4. و`lessons.js` يُعيد `fullAccess = st.hasAccess = true` فيُرجِع `content`/`videoUrl` كاملة.

## الإصلاح (v118)

**حذف `legacyGrant` من `hasAccess` في المواضع الأربعة كافة** — المقرر المدفوع يتطلّب **دفعًا مكتملًا أو كودًا سارٍيًا فقط**:

```js
// access.js — paidAccessState (السطر 124)
const hasAccess = !!payment || !!best;          // كان: || legacyGrant

// access.js — paidAccessStateMany (السطر 214)
hasAccess: hasPayment || !!best,                // كان: || legacyGrant

// accessCodes.js — /status (السطر 218)
hasAccess: state.hasPayment || !!state.activeCode || !!state.allCoursesCode,   // أُسقط (legacyGrant && enrollment)

// courses.js — /:id accessStatus (السطر 657)
hasAccess: st.hasPayment || !!st.activeCode || !!st.allCoursesCode,           // أُسقط (legacyGrant && enrSt)
```

أُبقي **حقل `legacyGrant`** في الاستجابات (للمعلوميات/التدقيق) لكنّه **لم يَعُد يفتح وصولًا**. وشارة «منحة قديمة» في شاشة الطلاب (`StudentsScreen.jsx:716` `acc.legacyGrant && acc.hasAccess`) لن تظهر الآن لأنّ `hasAccess=false` للطالب بلا دفع/كود.

## النتيجة بعد v118

| حالة الطالب في مقرر مدفوع | قبل | بعد v118 |
| --- | --- | --- |
| دفع مكتمل (`Payment.status=completed`) | وصول | وصول |
| كود مفعّل سارٍ | وصول | وصول |
| كود «لجميع المقررات» سارٍ | وصول | وصول |
| **مسجَّل بلا دفع/كود** (استيراد/إضافة مدرّس) | **وصول (الثغرة)** | **ممنوع — محتوى مقفل + تبويب كود التفعيل** |
| غير مسجَّل بلا دفع/كود | ممنوع (بعد v117) | ممنوع |

أي: المقرر المدفوع الآن يتطلّب **دفعًا مكتملًا أو كودًا مفعّلًا** لكل طالب دون استثناء — وهذا تطابق دقيق لمتطلّبك.

## الحالات غير المتأثّرة (تأكيد عدم الكسر)
- **المقرر المجاني** (`isFree`): `lessons.js:45` يفتحه مباشرة (`fullAccess=true`) — لا تأثير.
- **الطاقم** (مدرّس/إدارة): `isCourseStaff` → `fullAccess=true` — لا تأثير.
- **بوّابة التسجيل الذاتي** (`enrollments.js:120`): تستخدم `hasPayment/activeCode/allCoursesCode` لا `hasAccess` — لا تأثير.
- **الدفع عند الانضمام**: `payments.js /checkout` لا يُنشئ تسجيلًا — التسجيل فقط عند `/success`/`webhook`/`completePaymentAndEnroll` بعد تأكيد الدفع — سليم.

## ملاحظة حول الطلاب المُضافين إداريًا
بعد v118، الطالب الذي يُضاف لمقرر مدفوع (استيراد/`POST /courses/:id/students`) **يُسجَّل في الكشف** لكنّ **المحتوى يبقى مقفلًا** حتى يدفع أو يُفعِّل كودًا. إن أردت منح وصول مجاني لطالب مُضاف، الآلية الصحيحة: إصدار كود وصول له (خاص بالمقرر أو «لجميع المقررات») من شاشة الأكواد.

## الملفات المعدّلة

| الملف | التغيير |
| --- | --- |
| `server/src/utils/access.js` | حذف `legacyGrant` من `hasAccess` في `paidAccessState` و`paidAccessStateMany` (يُبقى الحقل للمعلوميات). |
| `server/src/routes/accessCodes.js` | (مُضمَّن من قاعدة v104 + إصلاح) حذف `(legacyGrant && enrollment)` من `hasAccess` في `/status/:courseId`. |
| `server/src/routes/courses.js` | (مُضمَّن من قاعدة v104 + إصلاح) حذف `(legacyGrant && enrSt)` من `hasAccess` في `GET /:id`. |
| `V118_CHANGES.md` | هذا الملف. |

> `accessCodes.js` و`courses.js` من قاعدة v104 (لم تُمَسّ في v105–v117)، أُضمِنا هنا مع الإصلاح ليُطبَّقا فوق النشر الحالي.

## التحقق
- `node --check`: ✓ `utils/access.js`، ✓ `routes/accessCodes.js`، ✓ `routes/courses.js`.
- `grep`: لا أثر لـ `legacyGrant` في أيّ حساب `hasAccess` (بقي الحقل معلوماتيًا فقط).
- المنطق: `hasAccess = payment || activeCode || allCoursesCode` في كل البوّابات الأربع.

## خطوات التركيب
1. فكّ `ka-platform-v118.zip` → استبدل:
   - `platform/server/src/utils/access.js`
   - `platform/server/src/routes/accessCodes.js`
   - `platform/server/src/routes/courses.js`
2. أعد تشغيل الخادم — بلا هجرة قاعدة بيانات.
3. اختبر: طالب بلا دفع/كود يفتح مقررًا مدفوعًا → يجب أن يرى المحتوى **مقفلًا** + تبويب «كود التفعيل»/«ادفع الآن».

## علاقتها بـ v117
v118 **يُلغي** أثر `legacyGrant` كليًا من بوّابة الوصول (v117 كان قد قيّده بالتسجيل فقط، وهذا لم يكفِ). استبدل v117 بـ v118.
