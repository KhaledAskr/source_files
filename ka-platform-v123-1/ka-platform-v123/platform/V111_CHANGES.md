# v111 — الدفع بالمحفظة فقط + كود الدفع مع التفعيل التلقائي

ترقية فوق v110 تُضيف ميزتين جديدتين على مسار الدفع:

## 1) الدفع بالمحفظة فقط + تفعيل الوسيلة بيد المالك/الأدمن

- **السياسة**: إعداد جديد `PayoutSettings.walletOnly` (افتراضي `true`) يقصر الدفع على
  **المحفظة الإلكترونية** فقط عبر Paymob، ويُخفي البطاقة/الكشك/Stripe من واجهة الطالب.
- **التحكّم**: المالك أو الأدمن (ذو صلاحية `manage_payments/payout_settings`) يفعّل/يُعطّل
  هذه السياسة من بطاقة «إعدادات الدفع العامة» في `FinanceAdmin.jsx`، أو عبر:
  ```
  PUT /api/finance/settings   { "walletOnly": true | false }
  ```
- **تفعيل وسيلة/منصة الدفع بيد المالك/الأدمن**: آليًا عبر `PaymentGateway.isEnabled`
  لكل أدمن/للمالك (مفتاح «مُفعّلة» في بطاقة بوّابات الدفع). عند `walletOnly=true` لا تُعرض
  سوى بوابة Paymob بوسيلة المحفظة.
- **الفرض الخادمي** (دفاع متعدّد الطبقات):
  - `GET /payments/public/gateways` → يُرجع `methods:{card:false, wallet:true, kiosk:false}`
    ويُخفي Stripe، + علمَي `walletOnly` و`paymentCodeEnabled`.
  - `POST /payments/checkout` → يرفض `gateway=stripe` و`method≠wallet` في وضع المحفظة فقط.
  - `initiatePaymobCheckout` → يفرض `method='wallet'`.
  - `POST /payments/guest-checkout` → يفرض محفظة Paymob ويطلب `phone` (رقم المحفظة).

## 2) كود دفع عبر المنصة + تفعيل تلقائي عند تأكيد الدفع

- **الإعداد**: `PayoutSettings.paymentCodeEnabled` (افتراضي `true`) + `paymentCodeAutoActivate`
  (افتراضي `true`)، يتحكم بهما المالك/الأدمن من نفس بطاقة الإعدادات أو عبر `PUT /api/finance/settings`.
- **التدفّق**:
  1. عند بدء `checkout` (أو `guest-checkout`) تُولّد المنصة **كود دفع** من 6 خانات
     (`AccessCode` بـ `kind='payment'`، مرتبط بـ`sourcePaymentId`) وتُسلّمه للطالب
     (بريد/SMS عبر طبقة التسليم) وتُرجعه في استجابة الدفع `paymentCode`.
  2. تُعرض للطالب شاشة «كود الدفع الخاص بك» في `PaymobCheckout.jsx` يحفظ فيها الكود،
     ثم يضغط «التالي: تأكيد الدفع بالمحفظة» للتوجّه إلى Paymob.
  3. عند وصول ويبهوك Paymob بتأكيد الدفع (`/webhook/paymob`) → `completePaymentAndEnroll`
     تُفعّل المقرر **تلقائيًا**: تُنشئ التسجيل (`Enrollment`) وتضع على كود الدفع
     `activatedAt` و`expiresAt` — **دون استبدال يدوي للكود**.
- **العلاقة مع OTP القائم (v110)**: كود الدفع (`kind='payment'`) مستقل عن كود OTP
  (`kind='access'`). إن وُجد كود دفع للدفعة لا يُولّد كود OTP إضافي. كود OTP (يدوي الاستبدال)
  يبقى يعمل عند `paymentCodeEnabled=false` و`autoAccessCodeOnPayment=true`.

## الملفات المعدّلة

| الملف | التغيير |
| --- | --- |
| `server/prisma/schema.prisma` | +`walletOnly`, `paymentCodeEnabled`, `paymentCodeAutoActivate` على `PayoutSettings`؛ +`kind` على `AccessCode` |
| `server/prisma/schema.postgres.prisma` | نفس الإضافات (نسخة PostgreSQL) |
| `server/src/routes/activation.js` | `getPayoutSettings` defaults؛ `createPaymentCode` جديدة؛ `createAutoAccessCode` يضبط `kind='access'`؛ `postPaymentLedger` يرجع `paymentCodeRow` و`paymentCodeAutoActivate` |
| `server/src/routes/payments.js` | `/public/gateways` + `/checkout` + `initiatePaymobCheckout` + `completePaymentAndEnroll` + `/guest-checkout` (wallet-only + كود الدفع + التفعيل التلقائي + دمج metadata) |
| `server/src/routes/finance.js` | إضافة الحقول الجديدة لقائمة `allowed` في `PUT /settings` |
| `client/src/components/PaymobCheckout.jsx` | افتراضي محفظة؛ شاشة «كود الدفع» قبل التوجّه للدفع |
| `client/src/components/FinanceAdmin.jsx` | بطاقة «إعدادات الدفع العامة» (مفاتيح walletOnly/paymentCodeEnabled/paymentCodeAutoActivate) |
| `server/prisma/migrations/v111_wallet_payment_code.sql` | هجرة SQLite (بديل يدوي لـ `prisma db push`) |
| `server/prisma/migrations/v111_wallet_payment_code.postgres.sql` | هجرة PostgreSQL |

## التطبيق

1. انسخ الملفات المعدّلة فوق نسخة المنصة الحالية (نمط hotfix المعتاد).
2. طبّق المخطط: `npx prisma db push` (أو نفّذ ملف الهجرة SQL اليدوي).
3. أعد بناء/إقلاع الخادم. أعد بناء العميل (vite build) إن لزم.

## التحقق

- `node --check` نجح على `activation.js` و`payments.js` و`finance.js`.
- الفرض الخادمي يمنع البطاقة/الكشك/Stripe في وضع المحفظة فقط على مستوى 4 مسارات.
- كود الدفع يُولَّد قبل الدفع ويُفعّل تلقائيًا عند الويبهوك (معاملة ذرية idempotent).
