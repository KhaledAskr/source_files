# تحديث v108.3 — تفعيل بوّابات الدفع لكل أدمن على حدة (تشكبوكس)

**بدل المفتاح العام (v108.2)، يفعّل المالك بوّابات الدفع لكل أدمن على حدة عبر تشكبوكس في جدول الأدمن.**

---

## الملخص

- في شاشة **«مالية الأدمن»** (للمالك): أُزيلت بطاقة المفتاح العام، وأُضيف **عمود «بوّابات الدفع»** بجانب كل أدمن يحوي **تشكبوكس**.
- يفعّل المالك التشكبوكس لأدمن محدّد → يظهر للأدمن قسم «بوّابات الدفع الخاصة بي» في شاشة «ماليتي». يُعطّله → يرى الأدمن نسبته فقط.
- كل أدمن مستقل: يمكن السماح لبعضهم وإخفاؤها عن البعض الآخر.

## التغييرات

### المخطط (`schema.prisma` + `schema.postgres.prisma`)
- **أُزيل** `adminGatewayEditingEnabled` من `PayoutSettings` (لم يعد لازمة — كان مفتاحًا عامًا في v108.2).
- **أُضيف** إلى نموذج `User`:
  ```prisma
  // v108.3 — هل سمح المالك لهذا الأدمن بإعداد بوّابات الدفع الخاصة به (تشكبوكس لكل أدمن)
  canManageGateways Boolean @default(false)
  ```

### الخادم
- **`activation.js`** — أُزيل إنشاء `adminGatewayEditingEnabled` الافتراضي.
- **`adminFinance.js`**:
  - `GET /api/finance/admin/me` — `canManageGateways` الآن من **حقل المستخدم نفسه** (`u.canManageGateways`) لا من إعداد عام.
  - `GET /api/finance/admins` — كل صف يضم `canManageGateways`.
  - **أُزيلت** نقطتا المفتاح العام (`GET/PATCH /owner/gateway-editing`).
  - **أُضيفت** `PATCH /api/finance/admins/:id/gateway-editing` — تفعيل/تعطيل صلاحية إعداد البوّابات لأدمن محدّد (تتحقق أن المستخدم ADMIN).

### الواجهة
- **`financeApi.js`** — `adminSetGatewayEditing(id, enabled)` (لكل أدمن) بدل دوال المفتاح العام.
- **`FinanceAdmins.jsx`** — عمود «بوّابات الدفع» بتشكبوكس لكل صف؛ النقر يبدّل الحالة فورًا ويعيد تحديث الصف.
- **`FinanceAdmin.jsx`** — دون تغيير (قسم البوّابات خلف `me.canManageGateways`، والقيمة الآن من حقل المستخدم).

## خطوات التطبيق (فوق v108/v108.1/v108.2)

### خادم
1. انسخ من الحزمة فوق شجرة الخادم:
   - `platform/server/prisma/schema.prisma` ← استبدل.
   - `platform/server/prisma/schema.postgres.prisma` ← استبدل.
   - `platform/server/src/routes/activation.js` ← استبدل.
   - `platform/server/src/routes/adminFinance.js` ← استبدل.
2. **طبّق المخطط**: `npx prisma db push` (سيُضيف `canManageGateways` إلى `User` ويُزيل عمود `adminGatewayEditingEnabled` غير المستخدم من `PayoutSettings`). أو أعد التشغيل فيشغّله `bootstrap.js` تلقائيًا.

### واجهة (لمن طبّق v108/v108.1/v108.2)
```
node apply-v1083-client-patch.js --client <v04-client-src>
```
ثم `npm run build`. **آمن لإعادة التشغيل**. لا يلمس `AdminDashboard.jsx`.

## السلوك الناتج
- **المالك** → شاشة «مالية الأدمن»: جدول الأدمن بعمود «بوّابات الدفع» — تشكبوكس لكل أدمن. النقر يفعّل/يُعطّل فورًا.
- **الأدمن المفعّل له** → شاشة «ماليتي»: قسم «بوّابات الدفع الخاصة بي» (Stripe/Paymob).
- **الأدمن غير المفعّل** → شاشة «ماليتي»: نسبته + محفظته + طلب الصرف + الكشف فقط.

## التحقق المنجز
- ✓ `node --check` لـ`activation.js` و`adminFinance.js` و`financeApi.js`.
- ✓ `prisma validate` ناجح للمخططين؛ `canManageGateways` موجود في `User` (مرة في كل مخطط)، و`adminGatewayEditingEnabled` محذوف تمامًا.
- ✓ `esbuild` ناجح لـ`FinanceAdmins.jsx` و`FinanceAdmin.jsx` و`AdminDashboard.jsx`.
- ✓ لا بقايا مراجع للمفتاح العام (`ownerGetGatewayEditing`/`ownerSetGatewayEditing`/`adminGatewayEditingEnabled`/`gwEditing`/`gwSaving`/`toggleGwEditing`).
