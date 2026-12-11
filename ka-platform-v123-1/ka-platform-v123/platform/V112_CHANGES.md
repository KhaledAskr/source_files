# v112 — المحفظة كوسيلة دفع مستقلة (دفع مباشر بدون منصة دفع)

ترقية فوق v111 تعالج ملاحظة المالك/الأدمن: **شاشة إعدادات الدفع لم تكن تعرض «المحفظة»
كوسيلة دفع مستقلة**، بل كانت تقدّمها فقط كـسياسة قسرية (`walletOnly`) تُخفي كل الوسائل،
وحتى تلك كانت تمرّ عبر **Paymob** (تتطلّب `walletIntegrationId`). المطلوب: وسيلة محفظة
قابلة للتفعيل/التعطيل **وحدها**، تدفع **مباشرةً بدون منصة دفع** (لا Paymob ولا Stripe).

## ما الجديد

### 1) وسيلة «المحفظة (دفع مباشر)» مستقلة في شاشة الإعدادات

- إعداد جديد `PayoutSettings.walletEnabled` (افتراضي `true`): وسيلة محفظة مستقلة كأي بوابة،
  تُفعّل/تُعطّل **وحدها** من بطاقة «إعدادات الدفع» في `FinanceAdmin.jsx`.
- بيانات محفظة الاستقبال (يعرضها الطالب كوجهة التحويل):
  - `walletPayeeNumber` — رقم المحفظة (مثل 01012345678)
  - `walletPayeeName` — الاسم المسجَّل على المحفظة
  - `walletProvider` — الموفِّد (فودافون كاش / اتصالات كاش / أورانج / WE)
- محفوظة كلها في `PayoutSettings` (singleton) ويتحكم بها المالك/الأدمن عبر:
  ```
  PUT /api/finance/settings   { "walletEnabled": true, "walletPayeeNumber": "010…", "walletPayeeName": "…", "walletProvider": "فودافون كاش" }
  ```

### 2) الدفع مباشرةً بدون منصة دفع

- عند اختيار الطالب «المحفظة (دفع مباشر)» في `PaymobCheckout.jsx`:
  - `POST /payments/checkout` بـ`gateway='wallet'` يُنشئ دفعة معلّقة (`gateway='wallet'`)
    **دون أي نداء لـPaymob أو Stripe**، ويُولّد كود الدفع (إن فُعّل)، ويُرجع تعليمات التحويل:
    `{ direct:true, paymentId, paymentCode, walletPayeeNumber, walletPayeeName, walletProvider }`.
  - تُعرض للطالب شاشة «حوّل إلى المحفظة ثم نُفعّل المقرر» فيها وجهة التحويل + كود الدفع كمرجع.
- **التأكيد اليدوي** (لا ويبهوك لهذه الوسيلة): المالك/الأدمن يؤكّد استلام التحويل عبر:
  ```
  POST /api/payments/:id/confirm-wallet   →  completePaymentAndEnroll (إتمام + تفعيل آلي للمقرر وكود الدفع)
  ```
  وقائمة الدفعات المعلّقة:
  ```
  GET /api/payments/wallet-pending   →  الأدمن يرى مقرراته، المالك يرى الكل
  ```
  تظهر القائمة وبطاقة التأكيد في `FinanceAdmin.jsx` لدى كل مالك/أدمن له صلاحية البوابات.

### 3) فصل «المحفظة المباشرة» عن «محفظة Paymob» وعن «سياسة المحفظة فقط»

- `walletOnly` أُعيد تعريفها: لم تعد تفرض **محفظة Paymob**، بل تخفي البطاقة/Paymob/Stripe
  وتُظهر **المحفظة المباشرة** وحدها (تتطلّب `walletEnabled=true`). كرّاسة الطالب تعرضها أولًا.
- محفظة Paymob (`paymob.methods.wallet` بـ`walletIntegrationId`) تبقى وسيلة بوابة مستقلة
  تظهر فقط عند `walletOnly=false` وبوابة Paymob مفعّلة — وهي تمر عبر Paymob كما هي.
- أُزيل تجاوز `initiatePaymobCheckout` الإجباري لـ`method='wallet'` عند `walletOnly`
  (لم يعد لزامًا: المحفظة المباشرة وسيلة منفصلة الآن).

## الملفات المعدّلة

| الملف | التغيير |
| --- | --- |
| `server/prisma/schema.prisma` | +`walletEnabled`, `walletPayeeNumber`, `walletPayeeName`, `walletProvider` على `PayoutSettings` (مع إعادة صياغة تعليق `walletOnly`) |
| `server/prisma/schema.postgres.prisma` | نفس الإضافات (نسخة PostgreSQL) |
| `server/src/routes/activation.js` | `getPayoutSettings` defaults تشمل `walletEnabled: true` |
| `server/src/routes/finance.js` | توسيع قائمة `allowed` في `PUT /settings` بالحقول الأربعة |
| `server/src/routes/payments.js` | `/public/gateways` (وسيلة wallet مستقلة)؛ `/checkout` (مسار مباشر `gateway='wallet'` بدون بوابة)؛ `POST /:id/confirm-wallet`؛ `GET /wallet-pending`؛ `/guest-checkout` (توجيه الضيف للمحفظة المباشرة عند `walletOnly`)؛ إزالة تجاوز `initiatePaymobCheckout` |
| `client/src/components/PaymobCheckout.jsx` | خيار «المحفظة (دفع مباشر)» مستقل + شاشة تعليمات التحويل؛ تمييزه عن محفظة Paymob |
| `client/src/components/FinanceAdmin.jsx` | بطاقة «إعدادات الدفع»: وسيلة محفظة مستقلة (toggle + بيانات المحفظة) + `walletOnly` (تعطيل إن لم تُفعّل المحفظة) + كود الدفع؛ بطاقة «دفعات محفظة معلّقة» مع زر تأكيد |
| `client/src/lib/financeApi.js` | `listWalletPending` + `confirmWalletPayment` + تحديث شرح `checkout` |
| `server/prisma/migrations/v112_wallet_direct.sql` | هجرة SQLite (بديل يدوي لـ `prisma db push`) |
| `server/prisma/migrations/v112_wallet_direct.postgres.sql` | هجرة PostgreSQL |

## التطبيق

1. استبدل مجلد `platform/` القديم بالنسخة الكاملة v112 (بنية `platform/` في جذر الأرشيف).
2. طبّق المخطط: `npx prisma db push` (أو نفّذ `server/prisma/migrations/v112_wallet_direct.sql`
   أو `.postgres.sql` بديلًا يدويًا). الأعمدة كلها اختيارية بقيم افتراضية → آمنة على قاعدة قائمة.
3. أعد إقلاع الخادم، وأعد بناء العميل (`vite build`).

## التحقق

- `node --check` نجح على `payments.js` و`finance.js` و`activation.js`.
- `esbuild` نجح في تحويل `PaymobCheckout.jsx` و`FinanceAdmin.jsx` و`financeApi.js` (لا أخطاء JSX).
- مسار المحفظة المباشرة لا يلمس Paymob/Stripe إطلاقًا (تفريع قبل البحث عن صف البوابة).
- التأكيد اليدوي يستدعي `completePaymentAndEnroll` (idempotent) فيُفعّل المقرر وكود الدفع آليًا.

## ملاحظة

بيانات محفظة الاستقبال مخزّنة في `PayoutSettings` (singleton) — أي واجهة تحويل واحدة لكل المنصة
(مناسبة لمنصات المالك الواحد). للسماح لكل أدمن بمحفظته الخاصة يمكن لاحقًا نقل الحقول إلى
`PaymentGateway` بـ`name='wallet'` لكل أدمن.
