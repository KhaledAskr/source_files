# v113 — محفظة مباشرة لكل أدمن على حدة

ترقية فوق v112 تعالج ملاحظة المالك: **«محفظة خاصة لكل أدمن»**. في v112 كانت بيانات محفظة
الاستقبال (`walletPayeeNumber/Name/Provider`) مخزّنة في `PayoutSettings` (singleton) —
أي واجهة تحويل واحدة لكل المنصة. في v113 أصبحت **المحفظة وسيلة دفع لكل أدمن على حدة**
مثل Stripe/Paymob تمامًا: لكل أدمن (والمالك) صفّ `PaymentGateway` خاص بـ`name='wallet'`
يُفعّله ويضبط رقم محفظته بنفسه.

## التصميم

- **إعادة استخدام `PaymentGateway`** بدل نموذج جديد: صفّ `name='wallet'` لكل `adminId`
  (وللمالك `adminId=null`). الحقل `isEnabled` = تفعيل الأدمن لمحفظته، و`config` (JSON) يضمّ
  `{ payeeNumber, payeeName, provider }`.
- **لا تغيير في المخطط ولا هجرة**: `PaymentGateway` موجود مسبقًا، و`ensureGatewaysExist`
  يبذر صفّ `wallet` تلقائيًا لكل أدمن عند أول فتح لبطاقة البوابات أو `/public/gateways`.
  الإعداد الافتراضي `isEnabled=false` حتى يفعّله كل أدمن بنفسه.
- **الفصل بين ثلاثة محاور**:
  - لكل أدمن: تفعيل محفظته + بياناتها (في بطاقة «بوّابات الدفع الخاصة بي»).
  - للمالك (عام): سياسة «المحفظة فقط» `walletOnly` + كود الدفع (في بطاقة «إعدادات الدفع»).
  - master شامل: `walletEnabled !== false` على `PayoutSettings` (افتراضي `true`) — إن
    عيّنه المالك `false` تُحجب المحفظة عن كل الأدمن.

## التدفّق

1. الأدمن يفتح بطاقة «بوّابات الدفع الخاصة بي» → يرى صفّ «محفظة مباشرة (دفع بدون منصة)».
2. يفعّلها (`isEnabled`) ويُدخل رقم محفظته + الاسم + الموفِّد → حفظ (`PATCH /:name` بـ`config`).
3. الطالب في `/public/gateways?courseId=` يرى وسيلة «المحفظة (دفع مباشر)» ببيانات **أدمن المقرر**.
4. `POST /payments/checkout` بـ`gateway='wallet'` يقرأ الوجهة من صف الأدمن، يُنشئ دفعة معلّقة
   **بدون منصة دفع**، ويُرجع تعليمات التحويل + كود الدفع.
5. الطالب يحوّل لمحفظة الأدمن → الأدمن يضغط «تأكيد» في «دفعات محفظة معلّقة» →
   `POST /payments/:id/confirm-wallet` → `completePaymentAndEnroll` (إتمام + تفعيل آلي).

## الملفات المعدّلة

| الملف | التغيير |
| --- | --- |
| `server/src/routes/payments.js` | `DEFAULT_GATEWAYS` +wallet؛ `PATCH /:name` يقبل `wallet`؛ `/public/gateways` يقرأ المحفظة من صف الأدمن؛ `/checkout` و`/guest-checkout` يقرآن الوجهة من `gw.config` ويُتحقّقان `gw.isEnabled` |
| `client/src/components/FinanceAdmin.jsx` | بطاقة «بوّابات الدفع»: فرع `wallet` (تفعيل + رقم/اسم/موفّد) بدل مفاتيح API؛ `loadGateways`/`saveGateway` يدعمان حقول المحفظة؛ بطاقة «إعدادات الدفع»: أُزيلت حقول المحفظة الـsingleton، أُبقي `walletOnly` + كود الدفع؛ `savePaySettings` لا يُرسل حقول المحفظة |
| `V113_CHANGES.md` | هذا الملف |

> ملاحظة: حقول `walletPayeeNumber/Name/Provider` و`walletEnabled` على `PayoutSettings` (من v112)
> بقيت في المخطط توافقًا مع القواعد القائمة لكنها لم تُعد المصدر — المصدر الآن صف `PaymentGateway`
> لكل أدمن. `walletEnabled` يُستخدم كـmaster شامل (`!== false`) فقط.

## التطبيق

1. استبدل مجلد `platform/` القديم بالنسخة الكاملة v113.
2. **لا هجرة مطلوبة** — صفوف `wallet` تُبذَر تلقائيًا لكل أدمن عند أول وصول.
3. أعد إقلاع الخادم + `vite build`.

## التحقق

- `node --check` نجح على `payments.js`.
- `esbuild` نجح على `FinanceAdmin.jsx` (لا أخطاء JSX).
- لا مرجع متبقٍ لـ`settings.walletPayee*` في `payments.js` (المصدر = صف الأدمن).
- كل أدمن (والمالك) يرى ويحرّر محفظته وحدها؛ `/public/gateways` و`/checkout` يُحدّدان صف الأدمن
  عبر `adminIdForCourse` كما في Stripe/Paymob.

## العلاقة مع تقسيم الأموال وعمولة المنصة

المحفظة لكل أدمن لا تؤثر في **تقسيم الأموال**: عند تأكيد دفعة المحفظة (`confirm-wallet`) يُستدعى
`completePaymentAndEnroll` الذي يُرحّل القيود كأي وسيلة أخرى — حصة المنصة (`ownerShare`) تُخصم
لقظية الدفع، وحصة الأدمن (`adminCommission` من `User.adminSharePercent`) تُقيد في `AdminWallet`،
ونصيب المدرس (`teacherShare`) في `TeacherWallet`. التفاصيل في `V111_CHANGES.md`/`V112_CHANGES.md`
والكود (`commission.js`،`ledger.js`،`adminLedger.js`).
