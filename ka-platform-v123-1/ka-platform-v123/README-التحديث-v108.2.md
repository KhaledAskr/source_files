# تحديث v108.2 — إعادة تصميم إعدادات الدفع للأدمن + تحكّم المالك

**إعادة تصميم العلاقة بين الأدمن وإعدادات الدفع، فوق v108/v108.1.**

---

## الملخص

- **الأدمن لا يُفعّل/يُوقف/يُهيّئ بوّابات الدفع في شاشة إعدادات الدفع** — تبويب «المدفوعات» للأدمن يعرض **سجل المدفوعات** فقط (أُعيد حجب إعدادات البوّابات عن غير المالك).
- **إعداد النسبة من الدخل يبقى دائمًا في شاشة «ماليتي»**.
- **إعدادات بوّابات الدفع (Stripe/Paymob) انتقلت إلى شاشة «ماليتي»** كقسم «بوّابات الدفع الخاصة بي»، يظهر **فقط إن سمح المالك**.
- **المالك يتحكّم**: مفتاح «السماح للأدمن بإعداد بوّابات الدفع» في شاشة «مالية الأدمن». عند التعطيل (الافتراضي) يرى الأدمن نسبته فقط؛ عند التفعيل يظهر له قسم البوّابات.

هذا يحقّق كلا التوجيهين: الأدمن افتراضيًا يضبط نسبته فقط (دمج الإعدادات في «ماليتي»)، مع إمكانية منح المالك له صلاحية إعداد بوّابته.

---

## التغييرات

### الخادم
1. **المخطط** (`schema.prisma` + `schema.postgres.prisma`): حقل جديد في `PayoutSettings`:
   ```prisma
   adminGatewayEditingEnabled Boolean @default(false)
   ```
   (افتراضيًا معطّل — المالك يفعّله.)
2. **`activation.js`** — `getPayoutSettings` يُنشئ السجل بـ`adminGatewayEditingEnabled: false`.
3. **`adminFinance.js`**:
   - `GET /api/finance/admin/me` يُرجع الآن `canManageGateways` (من `adminGatewayEditingEnabled`).
   - `GET /api/finance/owner/gateway-editing` — حالة المفتاح (للمالك).
   - `PATCH /api/finance/owner/gateway-editing` — تفعيل/تعطيل السماح للأدمن بإعداد بوّابته.

### الواجهة
4. **`financeApi.js`** — دوال جديدة: `getGateways`، `updateGateway(name,data)`، `ownerGetGatewayEditing`، `ownerSetGatewayEditing(enabled)`.
5. **`FinanceAdmin.jsx`** — قسم «بوّابات الدفع الخاصة بي» (Stripe/Paymob: تفعيل/تجربة/مفاتيح/Webhook/معرّفات Paymob) يظهر خلف `me.canManageGateways`.
6. **`FinanceAdmins.jsx`** — بطاقة مفتاح المالك «السماح للأدمن بإعداد بوّابات الدفع» (تفعيل/تعطيل).
7. **`AdminDashboard.jsx`** — أُعيد حجب إعدادات البوّابات بـ`{isOwner && (` (الأدمن لا يراها في تبويب المدفوعات).

---

## خطوات التطبيق (فوق v108/v108.1)

### خادم
1. انسخ من الحزمة فوق شجرة الخادم:
   - `platform/server/prisma/schema.prisma` ← استبدل (أضيف الحقل).
   - `platform/server/prisma/schema.postgres.prisma` ← استبدل (أضيف الحقل).
   - `platform/server/src/routes/activation.js` ← استبدل.
   - `platform/server/src/routes/adminFinance.js` ← استبدل.
2. **طبّق المخطط**: `npx prisma db push` (أو أعد التشغيل فيشغّله `bootstrap.js` تلقائيًا). لا ملفات ترحيل — v04 يعتمد `db push`.
3. (إن لم تكن طبّقت v108.1) انسخ أيضًا `platform/server/src/utils/prisma.js` (singleton عالمي) من حزمة v108.1.

### واجهة (لمن طبّق v108/v108.1)
```
node apply-v1082-client-patch.js --client <v04-client-src>
```
ينسخ `FinanceAdmin.jsx` + `FinanceAdmins.jsx` + `financeApi.js`، ويُعيد حجب بوابة المدفوعات في `AdminDashboard.jsx` (إن كانت أُظهرت في v108.1). **آمن لإعادة التشغيل**. ثم `npm run build`.

> لمن يطبّق v108 لأول مرة: `apply-v108-client-patches.js` محدَّث ويترك بوابة المدفوعات للمالك فقط.

---

## السلوك الناتج
- **المالك** → شاشة «مالية الأدمن»: بطاقة «السماح للأدمن بإعداد بوّابات الدفع» — زرّ يفعّل/يُعطّل.
- **الأدمن افتراضيًا (المفتاح معطّل)** → شاشة «ماليتي»: النسبة + المحفظة + طلب الصرف + الكشف **فقط** (لا بوّابات). وتبويب «المدفوعات» يعرض سجل المدفوعات.
- **الأدمن بعد تفعيل المالك للمفتاح** → شاشة «ماليتي»: يظهر قسم «بوّابات الدفع الخاصة بي» يُهيّئ فيه بوّابتيه (Stripe/Paymob) ويحفظهما.

## التحقق المنجز
- ✓ `node --check` لكل ملفات الخادم والسكربتات و`financeApi.js`.
- ✓ `prisma validate` ناجح للمخططين (sqlite + postgres).
- ✓ `esbuild` ناجح لـ`FinanceAdmin.jsx` و`FinanceAdmins.jsx` و`AdminDashboard.jsx`.
- ✓ `apply-v108-client-patches.js` على نسخة v04 طازجة: 4 رقع نظيفة، بوابة المدفوعات تبقى للمالك فقط.
- ✓ `apply-v1082-client-patch.js` آمن لإعادة التشغيل (يتخطّى الرقعة المطبّقة).
- ✓ الحقل `adminGatewayEditingEnabled` موجود في المخططين و`activation.js` و`adminFinance.js`.
