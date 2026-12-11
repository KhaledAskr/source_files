# v119 — إصلاح غياب زرّ إكمال التسجيل/الدفع في شاشة المقرر المقفل

تكملةً لإصلاح v118 (إغلاق ثغرة دخول المحتوى بلا دفع/كود). بعد v118 أصبح المحتوى **مقفلًا** كما يجب، لكنّ شاشة المقرر كانت تعرض رسالة القفل **بلا زرّ لإكمال التسجيل** — فقط زرّ «تفعيل كود». هذا التحديث يضيف زرّ **«أكمل التسجيل / ادفع الآن»** في موقعَين + يربطه بمسار الدفع القائم.

---

## الخلل

في `CourseViewer.jsx`، عند `!accessStatus.hasAccess` (مقرر مدفوع مقفل):
- **البانر العلوي** (السطر 588 قديمًا): رسالة «انتهت صلاحية كود الوصول» (مضلِّلة لمن لم يسبق له كود) + زرّ **«تفعيل كود» فقط** — بلا زرّ دفع.
- **منطقة المحتوى**: عند فراغ المحتوى المقفل تظهر حالة «لا بيانات» (`noData`) بلا أيّ إجراء.
- **رسالة الشريط الجانبي** `lockedContent` («المحتوى مقفل — سجّل الدخول أو أكمل تسجيلك») **بلا زرّ**.

فالطالب يرى القفل ولا يصل إلى صفحة الدفع (`CheckoutPage`) لأنّ مسار الدفع معزول في الأب (`StudentDashboard.setCheckoutCourse`) ولا يُفتح من داخل `CourseViewer`.

## الإصلاح (v119) — في `CourseViewer.jsx`

1. **استيراد `CheckoutPage`** + حالة `checkoutOpen` + مساعد:
   ```js
   const lockedOut = isPaidForStudent && accessStatus && !accessStatus.hasAccess;
   ```
2. **البانر العلوي** عند `!hasAccess`: رسالة أوضح `paidAccessRequired` + **زرّان**:
   - **«أكمل التسجيل»** (ابتدائي) ← `setCheckoutOpen(true)`.
   - **«تفعيل كود»** (ثانوي) ← `setCodeModalOpen(true)`.
3. **بطاقة القفل في منطقة المحتوى**: عند `lockedOut` تُستبدل حالة «لا بيانات» ببطاقة قفل واضحة (أيقونة قفل + الرسالة + التلميح + الزرّان نفسهما).
4. **عرض `CheckoutPage` كـ overlay** داخل `CourseViewer`:
   ```jsx
   {checkoutOpen && (
     <CheckoutPage course={course}
       onSuccess={async () => {
         setCheckoutOpen(false);
         await refresh();                                  // إعادة جلب التسجيلات ← enrolled
         getMyAccessStatus(course.id).then(setAccessStatus); // إعادة فحص الإتاحة
       }}
       onCancel={() => setCheckoutOpen(false)} />
   )}
   ```
   عند نجاح الدفع يُعاد جلب التسجيلات وحالة الوصول **داخل عارض المقرر**، فيُفتح المحتوى فورًا بلا مغادرة (النمط نفسه المعتمد لمودال الكود في السطر 770).

## النتيجة

عند فتح طالب لمقرر مدفوع لم يدفع/يُفعّل كودًا له:
- **بانر أحمر**: «هذا المقرر مدفوع — أكمل التسجيل بالدفع أو فعّل كود وصول» + زرّ «أكمل التسجيل» + زرّ «تفعيل كود».
- **منطقة المحتوى**: بطاقة قفل واضحة بالزرّين نفسهما (بدل الفراغ المُربك).
- الضغط على «أكمل التسجيل» → صفحة الدفع (اختيار البوابة) → الدفع → العودة للمقرر مفتوحًا.

## ملاحظات
- `CheckoutPage` مكوّن صفحة كاملة (`min-h-screen`) فيُعرض overlay يغطّي الشاشة حتى يُلغى/يُنجَز.
- المسار يطابق ما كان قائمًا في `StudentDashboard` (نفس `initiateCheckout`/`CheckoutPage`) — بلا منطق دفع جديد.
- لوحة المقرر تظل تعمل للمقررات المجانية والطاقم والطلاب الذين لهم وصول (لا تأثير على `hasAccess=true`).

## الملفات المُضمَّنة في v119

### الخادم (من v118 — إغلاق ثغرة الوصول)
| الملف | التغيير |
| --- | --- |
| `server/src/utils/access.js` | حذف `legacyGrant` من `hasAccess` في `paidAccessState` و`paidAccessStateMany`. |
| `server/src/routes/accessCodes.js` | حذف `(legacyGrant && enrollment)` من `hasAccess` في `/status/:courseId` (بوّابة `CourseViewer`). |
| `server/src/routes/courses.js` | حذف `(legacyGrant && enrSt)` من `hasAccess` في `GET /:id`. |
| `server/src/utils/courseAccess.js` | تابع مساعد (بلا تغيير). |

### المتلقّي (جديد في v119)
| الملف | التغيير |
| --- | --- |
| `client/src/pages/student/CourseViewer.jsx` | استيراد `CheckoutPage` + حالة `checkoutOpen` + مساعد `lockedOut` + زرّا «أكمل التسجيل/تفعيل كود» في البانر وبطاقة القفل + overlay الدفع بإعادة الجلب عند النجاح. |
| `client/src/data/translations.js` | مفاتيح جديدة (ar+en): `paidAccessRequired`، `paidAccessRequiredHint`، `completeEnrollment`. |

> `CourseViewer.jsx` و`translations.js` من قاعدة v04 (لم تُمَسّ في v105–v118)، أُضمِنا هنا مع الإصلاح.

## التحقق
- `node --check`: ✓ `utils/access.js`، ✓ `routes/accessCodes.js`، ✓ `routes/courses.js`.
- `@babel/parser` (JSX): ✓ `CourseViewer.jsx`، ✓ `translations.js`.
- تدقيق بصري: كلّ المفاتيح الجديدة (ar+en) + استدعاءات `setCheckoutOpen`/`lockedOut`/استيراد `CheckoutPage` مؤكَّدة.

## التركيب
1. فكّ `ka-platform-v119.zip` → استبدل:
   - الخادم: `platform/server/src/utils/access.js`، `routes/accessCodes.js`، `routes/courses.js`.
   - المتلقّي: `platform/client/src/pages/student/CourseViewer.jsx`، `data/translations.js`.
2. أعد بناء المتلقّي (`npm run build` في `platform/client/`) + أعد تشغيل الخادم — بلا هجرة قاعدة.
3. اختبر: طالب بلا دفع/كود يفتح مقررًا مدفوعًا → يجب أن يرى **بانر «أكمل التسجيل» + بطاقة القفل بالزرّين**، والضغط على «أكمل التسجيل» يفتح صفحة الدفع.

## علاقتها بـ v117/v118
- v118 أغلق ثغرة الوصول (حذف `legacyGrant` من `hasAccess`).
- **v119 يكمّلها** بإضافة زرّ إكمال التسجيل الذي كان مفقودًا. استبدل v117/v118 بـ v119.
