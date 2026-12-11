# v115 — معاينة حسابية للعمولة + خصم فعلي لرسوم التحويل بشاشة ضبط ومتابعة

ترقية فوق v114 تضيف ميزتين طلبتهما المالك:
1. **معاينة حسابية فورية** لتقسيم أي مبلغ (منصة/أدمن/مدرس) وفق الإعدادات العامة + القواعد التفصيلية.
2. **الخيار (ب)**: خصم رسوم التحويل فعليًا عند الصرف + **شاشة ضبط ومتابعة** (ضبط `feeBearer` + رسوم كل قناة، ومتابعة الدفعات بتفصيل الرسوم/الصافي).

---

## 1) المعاينة الحسابية (commission preview)

### الخلفي
- **نقطة جديدة**: `POST /api/finance/commission-preview` (صلاحية `manage_payments/commission_rules`).
  - Body: `{ amount: number, courseId?: string, teacherId?: string }`.
  - تستدعي **`solveCommissionForCourse` نفسها** المستخدمة عند الدفع الحقيقي → تطابق تام مع الواقع
    (أولوية القواعد مقرر←مدرس←عام + الأرضية/السقف + نصيب الأدمن = نسبة مُنشئ المدرس).
  - إن لم يُمرّر `teacherId` مع `courseId`، تُحلّ تلقائيًا من `course.teacherId` لاستنتاج نصيب الأدمن.
  - بدون `courseId` → `solveCommissionGlobal` (الإعداد العام فقط، لا نصيب أدمن).
  - الرد: `{ preview: { ownerShare, adminCommission, teacherShare, source, commissionType, commissionRate, adminName, adminSharePercent, ... } }`.

### الواجهة
- **مكوّن جديد** `FinanceCommissionPreview.jsx`: مدخلات (مبلغ + مقرر اختياري) → زر «احسب» →
  شريط تقسيم مرئي (منصة/أدمن/مدرس) + ثلاث بطاقات بالقيم + تحقّق المجموع.
- مُركَّب كأول بطاقة في تبويب «العمولة» (جرّب رقمًا فورًا قبل/بعد ضبط الإعدادات والقواعد).
- `financeApi.commissionPreview(data)`.

---

## 2) الخيار (ب): خصم رسوم التحويل الفعلي + شاشة ضبط ومتابعة

### المشكلة السابقة
`feeBearer` كان **مجرّد عنوان** بلا منطق: `buildPayoutBatch` يضع `fees: 0` دائمًا، والحقل يُصدَّر في CSV فقط.

### المخطط (هجرة آمنة — أعمدة اختيارية)
- `PayoutItem.channel String?` — قناة كل عنصر (MOBILE_WALLET/BANK_CARD/INSTANT_BANK/EGYPT_POST).
- `PayoutSettings.payoutFees String?` — JSON رسوم لكل قناة: `{"MOBILE_WALLET":{"type":"fixed|percentage|none","value":5}, ...}`.
- ملفا هجرة: `prisma/migrations/v115_payout_fees.sql` (sqlite) + `.postgres.sql`. يُفضّل `npx prisma db push`.

### الخلفي (`routes/finance.js`)
- **`computePayoutFee(channel, amount, settings)`**: تحلّ `payoutFees` وتحسب الرسوم (ثابت = القيمة؛ نسبة = amount×value/100)، تقرّب لمنزلتين، ولا تتجاوز المبلغ. بدون ضبط → 0.
- **`buildPayoutBatch`**: عند إنشاء كل `PayoutItem` يخزّن `fees = computePayoutFee(...)` فعليًا (بدل 0) + `channel`.
- **`netToTeacher(amount, fees, feeBearer)`**: `TEACHER` → amount−fees؛ `PLATFORM` → amount (المنصة تتحمّل الرسوم).
- **`serializeBatch`**: يضيف `channel` + `netToTeacher` لكل عنصر.
- **CSV export**: أعمدة جديدة `feeBearer, channel, netToTeacher`.
- **`PUT /settings`**: يقبل `payoutFees` مع تحقق (كائن {قناة:{type,value}}، type∈fixed|percentage|none، value≥0) + يتحقق `feeBearer∈PLATFORM|TEACHER`.
- `getPayoutSettings` (activation.js): القيم الافتراضية تشمل `payoutFees: '{}'`.

### المحاسبة (مهم)
- خصم المحفظة (`postPayoutDebit`) يبقى على **المبلغ الكامل `amount`** (المدرس كسبه كاملًا).
- عند `feeBearer=TEACHER`: المدرس يستلم `amount − fees` (الرسوم تُخصم من نصيبه)، والرسوم تُدفع للموفّد.
- عند `feeBearer=PLATFORM`: المدرس يستلم `amount` كاملًا، والمنصة تتحمّل `fees` كتكلفة إضافية (تظهر في المتابعة).
- الفشل → `postPayoutReversal` يُرجع المبلغ الكامل `amount` (صحيح).

### الواجهة — `FinancePayoutFees.jsx` (تبويب جديد «رسوم التحويل»)
- **ضبط**: مفتاح `feeBearer` (المنصة/المدرس) + محرّر رسوم لكل قناة (بلا/ثابت/نسبة + القيمة) → حفظ.
- **متابعة**: قائمة دفعات الصرف (الرقم/التاريخ/العناصر/الإجمالي/الرسوم/الصافي/الحالة)، انقر دفعة لتوسيع عناصرها
  (المدرس/القناة/المبلغ/الرسوم/على عاتق من/الصافي/الحالة). عناصر الدفعة تُحمّل عند التوسيع عبر `getPayout`.

---

## الملفات المعدّلة/الجديدة

| الملف | التغيير |
| --- | --- |
| `server/prisma/schema.prisma` | `PayoutItem.channel` + `PayoutSettings.payoutFees` |
| `server/prisma/migrations/v115_payout_fees.sql` (+ `.postgres.sql`) | هجرة الأعمدة |
| `server/src/routes/activation.js` | `payoutFees: '{}'` في القيم الافتراضية |
| `server/src/routes/finance.js` | `computePayoutFee`/`netToTeacher` + خصم في build + serialize + CSV + PUT تحقق + `POST /commission-preview` |
| `client/src/lib/financeApi.js` | `commissionPreview` |
| `client/src/components/FinanceCommissionPreview.jsx` | جديد — المعاينة الحسابية |
| `client/src/components/FinancePayoutFees.jsx` | جديد — ضبط ومتابعة رسوم التحويل |
| `client/src/pages/AdminDashboard.jsx` | استيراد المكوّنين + تركيب المعاينة في تبويب commission + تبويب `payout-fees` + كتلة عرضه |
| `V115_CHANGES.md` | هذا الملف |

## التحقق
- `esbuild` نجح على كل ملفات الواجهة الخمسة. `node --check` نجح على finance.js/activation.js/commission.js.
- تأكيد التركيب: المعاينة مركَّبة ✓، تبويب `payout-fees` موجود ✓، نقطة `commission-preview` موجودة ✓،
  `computePayoutFee`/`netToTeacher` معرّفتان ✓، حقلا المخطط موجودان ✓.

## خطوات التركيب
1. فكّ `ka-platform-v115.zip` → يستبدل `platform/`.
2. **هجرة**: `npx prisma db push` (أو نفّذ `v115_payout_fees.sql` يدويًا).
3. أعد توليد عميل Prisma إن لزم: `npx prisma generate`.
4. أعد إقلاع الخادم + `vite build`.

## علاقتها بـ v113/v114
- لا تلامس محفظة الأدمن (v113) ولا قواعد العمولة التفصيلية (v114). المعاينة تُظهِر أثر الإعدادين معًا.
- `feeBearer` أصبح له أثر فعلي بعد أن كان عنوانًا صرفًا.
