# v117 — إصلاح ثغرة أمنية: دخول المقررات المدفوعة بلا دفع/كود تفعيل

تصحيح ثغرة حرجة: كان بإمكان أي طالب (حتى **غير المسجَّل**) فتح مقرر مدفوع ورؤية محتواه كاملًا **دون دفع ولا كود تفعيل**. السبب في أداة باب الوصول `utils/access.js`.

---

## الخلل (السبب الجذري)

في `paidAccessState` / `paidAccessStateMany` كانت «المنحة القديمة» تُحسب هكذا:

```js
const legacyGrant = !hasAnyCodeRow;        // أي طالب بلا صف كود إطلاقًا
const hasAccess = !!payment || !!best || legacyGrant;
```

`legacyGrant` كانت **`true` لأي طالب ليس لديه صف كود** — بغضّ النظر عن الدفع أو التسجيل. والوصف الأصلي لها («إدارة يدوية سابقة لـ v61» أي طلاب قُدِّموا يدويًا قبل نظام الأكواد) كان نيةً صحيحة، لكن التطبيق `!hasAnyCodeRow` كان **أوسع من اللازم**: أي طالب جديد بلا كود = وصول دائم.

بما أنّ `paidAccessState` **لا تفحص التسجيل** أصلًا (كانت تفوّضه للمتصل)، فإنّ واجهة الطالب `CourseViewer` التي تبني الإتاحة على `accessStatus.hasAccess` كانت ترى `hasAccess=true` لأي طالب بلا كود/دفع، فتعرض المحتوى كاملًا — حتى لطالب **لم يُسجَّل** أصلاً في المقرر.

### مسار الثغرة
1. الطالب يفتح صفحة مقرر مدفوع (أو ينقر «انضمام»).
2. `POST /enrollments` يرفض التسجيل الذاتي للمقرر المدفوع بلا دفع/كود (402) — **لكن** الواجهة تبني الإتاحة على `paidAccessState.hasAccess` لا على التسجيل.
3. `paidAccessState` تُعيد `hasAccess=true` (عبر `legacyGrant`) لأنّ الطالب بلا كود.
4. `CourseViewer` يعرض المحتوى كاملًا → **دخول حر للمقرر المدفوع**.

## الإصلاح (`server/src/utils/access.js`)

حصر المنحة القديمة في الطالب **المسجَّل فعلًا** في المقرر (استيراد إداري/منحة)، فلا يحصل غير المسجَّل على أي وصول بلا دفع/كود:

```js
// paidAccessState — أُضيف استعلام التسجيل النشط إلى Promise.all
const [payment, activeRows, anyRow, enrollment] = await Promise.all([
  …,
  prisma.enrollment.findFirst({ where: { studentId, courseId, removedAt: null }, select: { id: true } }),
]);
const legacyGrant = !hasAnyCodeRow && !!enrollment;   // ← مسجَّل فقط

// paidAccessStateMany — أُضيف استعلام التسجيلات النشطة + enrolledSet
const [payments, codes, enrollments] = await Promise.all([ …, prisma.enrollment.findMany({ where: { studentId, courseId: { in: ids }, removedAt: null }, select: { courseId: true } }) ]);
const enrolledSet = new Set(enrollments.map((e) => e.courseId));
…
const legacyGrant = !hasAnyCodeRow && enrolledSet.has(courseId);
```

كذلك أُضيف حارس `if (!studentId || !courseId) return { … hasAccess:false }` في `paidAccessState` (يطابق `paidAccessStateMany`) لمنع سلوك غير معرّف للطالب المجهول.

## النتيجة بعد الإصلاح

| الحالة | قبل v117 | بعد v117 |
| --- | --- | --- |
| طالب مسجَّل إداريًا بلا كود/دفع | وصول (legacyGrant) | **وصول** (legacyGrant — محفوظ) |
| طالب غير مسجَّل، بلا دفع/كود | **وصول** (ثغرة) | **ممنوع** — يُعرض القفل/تبويب كود التفعيل |
| طالب دفع (Payment مكتمل) | وصول | وصول |
| طالب بكود مفعّل ساري | وصول | وصول |

إذن: المقرر المدفوع الآن يتطلّب **دفعًا مكتملًا أو كودًا مفعّلًا** لكل طالب **عدا من سُجِّل إداريًا** (استيراد/منحة صريحة) — وهذا يتطابق مع متطلّبك: «التفعيل بعد تأكيد الدفع أو بكود».

## تأثير المستدعين (تم التحقق — لا كسر)

- `routes/lessons.js` (بوّابة محتوى الدروس): `fullAccess = st.hasAccess` للمسجَّل المدفوع → يبقى سليمًا؛ غير المسجَّل الآن `hasAccess=false`.
- `routes/courses.js` (تفاصيل المقرر، السطران 608/648): تستخدم `paidAccessState` → غير المسجَّل الآن مقفل.
- `routes/enrollments.js` (التسجيل الذاتي): تستخدم `hasPayment/activeCode/allCoursesCode` **لا** `hasAccess` → لا تتأثر.
- `routes/accessCodes.js` (استبدال الكود): يعتمد على `activeCode` لا `legacyGrant` → لا يتأثر.
- `routes/users.js` (ملف الطالب): `paidAccessStateMany` للعرض → متّسقة مع المنطق الجديد.

## الملفات المعدّلة

| الملف | التغيير |
| --- | --- |
| `server/src/utils/access.js` | (جديد من قاعدة v104 + إصلاح) `legacyGrant` مشروط بالتسجيل النشط + حارس `studentId/courseId` في `paidAccessState`، ومثلُه في `paidAccessStateMany`. |
| `server/src/utils/courseAccess.js` | (مُضمَّن من قاعدة v104 — معتمد بواسطة users.js؛ دون تعديل) |
| `V117_CHANGES.md` | هذا الملف |

> ملاحظة: الحزمة v111 وما قبلها كانت تُسلَّم كرُقع (الملفات المُعدَّلة فقط) فوق قاعدة v104 الكاملة. و`access.js`/`courseAccess.js` لم يكونا مُضمَّنين سابقًا لأنهما من القاعدة. في v117 أُضمِنا مع إصلاح `access.js` ليُطبَّق فوق النشر الحالي.

## التحقق
- `node --check utils/access.js` ✓ + بقية المسارات ✓.
- `paidAccessState`: حارس `!studentId` ✓، `legacyGrant = !hasAnyCodeRow && !!enrollment` ✓.
- `paidAccessStateMany`: `enrolledSet` ✓، `legacyGrant = !hasAnyCodeRow && enrolledSet.has(courseId)` ✓.

## خطوات التركيب
1. فكّ `ka-platform-v117.zip` → استبدل `platform/server/src/utils/access.js` (و`courseAccess.js` إن لزم).
2. لا هجرة قاعدة بيانات.
3. أعد تشغيل الخادم.

## علاقتها بـ v116/v115
- مستقلة عن إصلاح واجهة المحفظة (v116) وعن معاينة الحساب/رسوم التحويل (v115). تصحّح بوّابة الأمان الأساسية للوصول للمقررات المدفوعة.
