# تحديث v110 — تفعيل المقرر بكود OTP بعد الدفع (النموذج أ)

## الهدف

بعد إتمام الدفع، يُولَّد للطالب كود **OTP مكوّن من 6 خانات رقمية** ويُسلَّم إليه (بريد/SMS). **لا يُفتح المقرر إلا بإدخال هذا الكود** في صفحة «تفعيل المقرر» — أي أن الـOTP هو بوابة تفعيل الدخول.

## تدفّق النموذج (أ)

```
الطالب يدفع (كارت/محفظة/كشك) → ويبهوك Paymob/Stripe يؤكد الدفع
  → completePaymentAndEnroll:
       • يُولِّد كود OTP (6 خانات) مرتبطًا بالدفعة
       • يُؤجِّل التسجيل (لا enrollment بعد)
       • dispatchAccessCodeDelivery ← بريد (يعمل) + SMS (إن فُعّل المزوّد)
الطالب يدخل الكود في صفحة «تفعيل المقرر»
  → POST /api/payments/redeem-access-code
       • يتحقق: الكود صحيح + له هذا الطالب + غير مُلغى + الدفعة مكتملة
       • يضبط activatedAt + expiresAt = الآن + durationDays
       • يُنشِّط التسجيل (enrollment) ← المقرر مفتوح
```

## ما تم

### الخادم

**`activation.js`** — مولّد OTP مدمج:
- `genOtpCode()`: 6 خانات رقمية عبر `crypto.randomInt` (آمن تشفيريًا). الطول قابل للضبط بـ `ACCESS_CODE_OTP_LENGTH` (4..8).
- **أزال الاعتماد على `utils/access.js` المفقود** — هذا كان خللًا كامنًا يكسر تحميل `payments.js`. الآن `activation.js` مستقل.
- إعادة محاولة 5 مرات عند تصادم `unique` (موجودة).

**`payments.js`**:
- `completePaymentAndEnroll`: إن وُلِّد كود OTP (`autoAccessCodeOnPayment=true`) **يُؤجَّل التسجيل** حتى الاستبدال؛ وإلا يُسجَّل تلقائيًا (السلوك القديم).
- `POST /api/payments/redeem-access-code` — الطالب يستبدل الكود → تفعيل التسجيل. آمن مؤتمر (إعادة الاستبدال ضمن الصلاحية = نجاح).
- `POST /api/payments/resend-access-code` — إعادة إرسال الكود لمقرر دُفع ولم يصل.

**`delivery.js`** — صياغة رسالة النموذج (أ): «تم تأكيد دفعتك. فعّل دخولك باستخدام الكود التالي» + توجيه لصفحة «تفعيل المقرر».

### العميل (مرجع للدمج في v04)
- `financeApi.redeemAccessCode(code)` + `financeApi.resendAccessCode(courseId)`.
- مكوّن جديد **`ActivateCourse.jsx`**: 6 خانات إدخال (تركيز تلقائي + Backspace) + زر إعادة الإرسال + رسالة نجاح (العنوان + تاريخ الصلاحية).

## خطوات التطبيق

### خادم
```
node apply-v110-server-patch.js --server <مسار src الخادم في v04>
# أعد تشغيل الخادم — لا db push (لا تغيير في المخطط)
```

### واجهة الطالب
```
node apply-v110-client-patch.js --client <مسار src عميل v04>
npm run build
```
ثم ادمج المكوّن في صفحة تفعيل المقرر:
```jsx
import ActivateCourse from '../components/ActivateCourse';
// بعد عودة الطالب من الدفع (أو من قائمة «مقرراتي» للمقرر غير المُفعّل):
<ActivateCourse courseId={course.id} courseTitle={course.titleAr}
  onActivated={(r) => navigate(`/courses/${r.courseId}`)} />
```

## الإعدادات (موجودة، لا جديد)
- `autoAccessCodeOnPayment` (مفعّل افتراضيًا) — مفتاح النموذج (أ). عطّله ليعود السلوك القديم (تسجيل تلقائي بلا OTP).
- `accessCodeDurationDays` (365) — صلاحية الكود بالأيام من الاستبدال.
- `deliveryChannel` (EMAIL) — قناة التسليم. لتفعيل SMS: اضبط `SMS_PROVIDER` + `SMS_API_KEY` + نفّذ `sendSms()` في `utils/delivery.js`.
- `ACCESS_CODE_OTP_LENGTH` (اختياري، افتراضي 6) — طول الكود (4..8).

## التحقق المنجز
- ✓ `node --check`: payments.js + activation.js + adminFinance.js + delivery.js + financeApi.js.
- ✓ `esbuild`: ActivateCourse.jsx + PaymobCheckout.jsx + FinanceAdmin.jsx + AdminDashboard.jsx.
- ✓ `prisma validate` (لا تغيير في المخطط).
- ✓ تركيب مؤكَّد: `genOtpCode`/`crypto.randomInt`، التأجيل `if (!delivery?.codeRow)`، نقطتا `redeem-access-code`/`resend-access-code`، صياغة الرسالة، دوال financeApi.

## سلوكيات مهمة
- **المقررات المجانية** لا تمرّ بالدفع → لا OTP → تُسجّل مباشرة (كما هي).
- **التسجيلات القائمة** (طلاب دفعوا قبل v110) غير متأثرة — `completePaymentAndEnroll` مؤتمر ولا يُعيد المعالجة.
- **الكشك**: الكود يُولَّد بعد دفع الطالب فعليًا عند الكشك + وصول الويبهوك (قد يكون بعد ساعات). الطالب يُدخل الكود عند وصوله.
- **ضياع الكود**: زر «إعادة الإرسال» يعيد إرسال آخر كود معلّق للمقرر. والأدمن يستطيع تفعيل التسجيل يدويًا كحل أخير.
- **الاصطدام**: 6 خانات = مليون احتمال؛ إعادة المحاولة (5 مرات) عند تصادم `unique` تكفي لمنصة مقررات. لمنصة بحجم كبير جدًا، اضبط `ACCESS_CODE_OTP_LENGTH=8`.
- **التوافق مع access.js الإنتاجي**: إن كان لديك `utils/access.js` يصدّر `generateAccessCode` ويُستخدم في مسار إداري (مثل `accessCodes.js`)، فإن v110 لا يمسّه — `activation.js` صار مستقلًا بمولّده المدمج، والملف الإنتاجي يبقى يعمل في مساره.
