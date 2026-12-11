# تحديث v109 — دفع Paymob متعدد الوسائل (بطاقة / محفظة / كشك)

## حقيقة مهمة عن Paymob

تحقّقت من وثائق Paymob الرسمية: **`payment_key` مرتبط بـ `integration_id` واحد لكل وسيلة** — لا توجد صفحة Paymob واحدة تعرض كل الوسائل تلقائيًا. كل وسيلة (بطاقة، محفظة، كشك) لها `integration_id` مستقل ونقطة معالجة مختلفة. لذا التطبيق الصحيح هو **منتقي وسائل** على صفحة الدفع، يولّد مفتاح دفع خاصًا بكل وسيلة ويوجّهها لنقطة Paymob الصحيحة.

## ما تمّ

الطالب الآن يدفع عبر **بطاقة بنكية** أو **محفظة إلكترونية** (فودافون كاش/اتصالات/أورانج/WE) أو **كشك** (أمان/مصاري) — حسب ما يُعدّه الأدمن من `integration_id` لكل وسيلة.

### الخادم (`payments.js`)
- `POST /api/payments/checkout` يقبل الآن `method` (`card`|`wallet`|`kiosk`) + `walletNumber` (للمحفظة).
- `initiatePaymobCheckout` مُعاد كتابتها:
  - **مشترك**: مصادقة → إنشاء أمر → توليد مفتاح دفع بـ `integration_id` الخاص بالوسيلة المختارة.
  - **بطاقة** → iframe URL (كما في v104) → توجيه الطالب لصفحة Paymob.
  - **محفظة** → `POST /acceptance/payments` بمصدر `{ subtype:'WALLET', identifier: رقم_المحفظة }` → `redirect_url` لتأكيد المحفظة.
  - **كشك** → `POST /acceptance/payments` بمصدر `{ subtype:'KIOSK' }` → `bill_reference` يُعرض للطالب.
- `GET /api/payments/public/gateways?courseId=` يُرجع الآن `methods: {card, wallet, kiosk}` لبوابة Paymob (أعلام الوسائل المُعدّة، بلا أسرار).
- **الويبهوك والتحقّق دون تغيير** — HMAC-SHA512 يعمل لكل الوسائل؛ التحقّق يستعلم `/acceptance/transactions` بالأمر (مشترك).
- **توافق مع الإصدار القديم**: إن وُجد `config.integrationId` القديم يُعامَل كأنه `cardIntegrationId`.

### إعداد البوابة (الأدمن)
- نموذج Paymob (في `AdminDashboard.jsx` شاشة المالك + `FinanceAdmin.jsx` شاشة الأدمن) أصبح يحوي 4 حقول:
  - **Card Integration ID** + **Iframe ID** (للبطاقة).
  - **Wallet Integration ID** (للمحفظة).
  - **Kiosk Integration ID** (للكشك).
- تُخزَّن في `config` JSON: `{ cardIntegrationId, walletIntegrationId, kioskIntegrationId, iframeId, ... }`.

### عميل الطالب (مرجع جاهز للدمج في v04)
- `financeApi.listCheckoutGateways(courseId)` و `financeApi.checkout(courseId, gateway, method, walletNumber)`.
- مكوّن جديد **`PaymobCheckout.jsx`**: منتقي وسائل + إدخال رقم المحفظة + عرض مرجع الكشك. جاهز للإسقاط في صفحة الدفع.

## خطوات التطبيق

### خادم
استبدل `platform/server/src/routes/payments.js` بنسخة v109. (لا تغيير في المخطط — `db push` غير مطلوب.)

### واجهة الأدمن/المالك (فوق v108.x)
```
node apply-v109-client-patch.js --client <مسار عميل v04>
npm run build
```
ينسخ: `lib/financeApi.js` + `components/FinanceAdmin.jsx` + `pages/AdminDashboard.jsx` + `components/PaymobCheckout.jsx` (جديد).

### عميل الطالب (دمج مكوّن الدفع)
في صفحة دفع المقرر لديك (حيث كان زر «ادفع» يوجّه لـ checkoutUrl مباشرة)، استبدل التدفّق بمكوّن المنتقي:
```jsx
import PaymobCheckout from '../components/PaymobCheckout';
// ...
<PaymobCheckout courseId={course.id} coursePrice={course.price} currency={course.currency}
  onSuccess={() => navigate('/my-courses')} onClose={() => setShowPay(false)} />
```
سلوك المكوّن:
- يعرض الوسائل المُعدّة فقط (يجلبها من `/payments/public/gateways?courseId=`).
- بطاقة/محفظة → يوجّه الطالب لصفحة Paymob (iframe للبطاقة، تأكيد المحفظة للمحفظة).
- كشك → يعرض مرجع الدفع للطالب (يدفع به نقدًا عند أقرب كشك).
- بعد الدفع، يفعّل الويبهوك الاشتراك تلقائيًا (كما في v104).

## إعداد الأدمن للحصول على integration IDs
من لوحة Paymob: **Developers → Payment Integrations** — ستجد معرّفًا لكل وسيلة:
- Card integration ID (للبطاقة) + iframe ID من لوحة Paymob.
- Wallet integration ID (للمحافظ).
- Kiosk integration ID (لكشك أمان/مصاري).
أدخلها في حقول بوابة Paymob بالمنصة.

## التحقق المنجز
- ✓ `node --check` لـ`payments.js` و`financeApi.js`.
- ✓ `esbuild` ناجح لـ`FinanceAdmin.jsx` و`FinanceAdmins.jsx` و`PaymobCheckout.jsx` و`AdminDashboard.jsx`.
- ✓ `prisma validate` للمخططين (لم يتغير المخطط).
- ✓ لا بقايا المرجع القديم `integrationId` في النماذج (فقط fallback متعمّد للتوافق: `cardIntegrationId || integrationId`).

## ملاحظة عن «حساب بنكي»
Paymob في مصر يدعم أيضًا **Online Banking / مدى** كوسيلة بـ `integration_id` مستقل. البنية الحالية قابلة للتوسعة: أضف `bankingIntegrationId` وفرع `method:'banking'` بنمط redirect مشابه للبطاقة. لم أُضمّنه افتراضيًا لأن مسار Online Banking يختلف بين حسابات Paymob — أخبرني إن أردت تفعيله.
