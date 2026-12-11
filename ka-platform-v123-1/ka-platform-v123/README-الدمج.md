# نسخة المنصة v106 — المحرك المالي للمدرسين + تفعيل ما بعد الدفع

**حزمة كاملة جاهزة للدمج فوق ka-v461-fixed-v104، في الوضع الوسيط (تنفيذ يدوي للدفعات + بريد للتسليم)، مع نقاط تفعيل جاهزة لتفعيل Paymob Payout الحي ومزود SMS لاحقًا دون إعادة بناء.**

---

## 1. ما هذه النسخة

هذه الحزمة تُضيف إلى منصة v104:

1. **محرك العمولة التفصيلية** — قواعد لكل مقرر/مدرس فوق الإعداد العام، تُلتقط لحظة الدفع.
2. **دفتر القيود المحاسبي الإلحاقي + محافظ المدرسين** — كل دفعة ناجحة تُرحّل قيد `SALE_CREDIT` ذرّيًا، والمحفظة مشتقّة من الدفتر (مصدر الحقيقة الوحيد).
3. **دفعات التحويل المجمَّعة** — بناء → اعتماد → تنفيذ (يدوي الآن) → تسجيل نتيجة كل عنصر، مع قيد `PAYOUT_DEBIT` عند الإرسال و`PAYOUT_REVERSAL` عند الفشل.
4. **تفعيل ما بعد الدفع** — توليد كود وصول آلي مرتبط بالدفعة + تسليمه بالبريد (SMS جاهز كعبًا للتفعيل).
5. **المسار ج** — صفحة دفع عامة للضيف تنشئ حساب طالب آليًا (`mustChangePassword=true`).
6. **المجدول المالي** — مهمة تقادم يومية + بناء أسبوعي تلقائي عبر Vercel Cron بسر `CRON_SECRET`.

كل التعديلات إما ملفات جديدة أو تعديلات جراحية على ملفات قائمة — لا كسر للسلوك الحالي.

---

## 2. بنية الحزمة

```
ka-platform-v106/
├── vercel.json                              ← مُرقّع: أُضيف crons
├── apply-v106-patches.js                    ← سكربت الترقيع (مرجع تدقيق)
├── platform/
│   ├── server/
│   │   ├── prisma/
│   │   │   ├── schema.prisma                ← مُدمج كامل (✓ prisma validate)
│   │   │   └── schema.postgres.prisma       ← مُدمج كامل (✓ prisma validate)
│   │   └── src/
│   │       ├── index.js                     ← مُرقّع: تركيب /api/finance + cron
│   │       ├── middleware/auth.js           ← مُرقّع: مفاتيح الصلاحيات + teach_finance
│   │       ├── routes/
│   │       │   ├── payments.js              ← مُرقّع: onPaymentCompleted + إعادة هيكلة + guest-checkout
│   │       │   ├── activation.js            ← جديد: قيد ما بعد الدفع + توليد الكود + حساب الضيف
│   │       │   └── finance.js               ← جديد: 22 نقطة API + cronRouter
│   │       └── utils/
│   │           ├── commission.js            ← جديد: محرك القواعد
│   │           ├── ledger.js                ← جديد: محرك القيود الإلحاقي
│   │           ├── delivery.js              ← جديد: طبقة التسليم (بريد + كعب SMS)
│   │           └── paymobPayout.js          ← جديد: عميل Paymob Payout (يدوي + جاهزية sandbox/live)
│   └── client/src/
│       ├── lib/financeApi.js                ← جديد: عميل API المال
│       └── components/
│           ├── FinanceWallets.jsx           ← المالك: المحافظ + الكشف + التصحيح
│           ├── FinancePayouts.jsx           ← المالك: الدفعات (بناء/اعتماد/تنفيذ/نتيجة)
│           ├── FinanceCommissionRules.jsx   ← المالك: قواعد العمولة CRUD
│           └── FinanceTeacher.jsx           ← المدرس: محفظتي + كشفي + حساباتي
```

---

## 3. خطوات الدمج (5 خطوات)

1. **انسخ الملفات المُرقّعة فوق نسخة v104** بنفس المسارات:
   - `vercel.json`، `platform/server/src/index.js`، `platform/server/src/middleware/auth.js`، `platform/server/src/routes/payments.js`، `platform/server/prisma/schema.prisma`، `platform/server/prisma/schema.postgres.prisma`.

2. **أضِف الملفات الجديدة** بمساراتها:
   - `utils/commission.js`، `utils/ledger.js`، `utils/delivery.js`، `utils/paymobPayout.js`، `routes/activation.js`، `routes/finance.js`.
   - `client/src/lib/financeApi.js`، `client/src/components/Finance*.jsx`.

   > بديل آلي: شغّل `node apply-v106-patches.js --src <v104-root> --out <output>` لإعادة توليد الملفات المُرقّعة من الأصل (للتدقيق أو عند تعديل v104).

3. **عندّل مخطط Prisma** (نُسخ المخططان المُدمجان جاهزين):
   ```
   npx prisma generate
   npx prisma db push
   ```
   كل الإضافات جداول جديدة أو أعمدة اختيارية بقيم افتراضية — لا تتجمد `db push` على صفوف قديمة.

4. **اضبط المتغيرات البيئية الجديدة** (انظر القسم 4).

5. **ركّب شاشات الواجهة** في منطقة الإدارة (للمالك) ومنطقة المدرس:
   ```jsx
   import FinanceWallets from './components/FinanceWallets';
   import FinancePayouts from './components/FinancePayouts';
   import FinanceCommissionRules from './components/FinanceCommissionRules';
   import FinanceTeacher from './components/FinanceTeacher';
   ```
   داخل تبويبات لوحة الإدارة: `<FinanceWallets/>`، `<FinancePayouts/>`، `<FinanceCommissionRules/>`.
   وinside لوحة المدرس: `<FinanceTeacher/>` (تحت صلاحية `teach_finance`).

---

## 4. المتغيرات البيئية الجديدة

| المتغير | الواجب | الوصف |
|---|---|---|
| `CRON_SECRET` | **إلزامي للمجدول** | سر يحمي `/api/internal/cron/settlement`. على Vercel يكفي وجود ترويسة `x-vercel-cron` التلقائية، لكن هذا السر يُفضَّل للنداء اليدوي وخارج Vercel. |
| `PAYMOB_PAYOUT_MODE` | اختياري (افتراضي `manual`) | `manual` = الوضع الوسيط (المالك ينفّذ في لوحة Paymob). `sandbox`/`live` = نداء API (يتطلب `PAYMOB_PAYOUT_API_KEY`). |
| `PAYMOB_PAYOUT_API_KEY` | عند التفعيل لاحقًا | مفتاح Paymob Payout API (sandbox أو live). |
| `PAYMOB_PAYOUT_HMAC_SECRET` | عند التفعيل لاحقًا | سر توثيق ويبهوك نتائج التحويل. |
| `SMS_PROVIDER` + `SMS_API_KEY` + `SMS_SENDER` | عند تفعيل SMS لاحقًا | مزود الرسائل المصري (Unifonic/Twilio/Infobip). بدونها يبقى التسليم بالبريد فقط. |

متغيرات البريد القائمة (`SMTP_*` أو إعداد لوحة المالك `lms_smtp_json`) كافية لقناة البريد — لا جديد.

---

## 5. أنماط التشغيل + نقاط التفعيل اللاحقة

### الوضع الوسيط (يعمل فورًا بعد الدمج)
- **الدفعات**: `PAYMOB_PAYOUT_MODE=manual`. المالك يبني ويعتمد الدفعة داخل المنصة، ثم ينفّذها يدويًا في لوحة Paymob، ويسجّل نتيجة كل عنصر (ناجح/فاشل) من شاشة الدفعات. القيود تُولَّد تلقائيًا في كلا الحالين.
- **التسليم**: قناة البريد فقط عبر `nodemailer` القائم. كود الوصول يُولَّد ويُرسل بالبريد بعد كل دفعة ناجحة. حقل `deliveryChannel` يُسجَّل `EMAIL`.

### 🔓 نقطة التفعيل 1 — Paymob Payout الحي
عند توقيع اتفاقية Paymob Payout:
1. اضبط `PAYMOB_PAYOUT_MODE=live` + `PAYMOB_PAYOUT_API_KEY` + `PAYMOB_PAYOUT_HMAC_SECRET`.
2. نفّذ فرع `submitToPaymob()` في `utils/paymobPayout.js` (موضّع بالتعليق `🔓 تفعيل لاحق`) لكل عنصر وأعِد `providerRef`.
3. (اختياري) فعّل ويبهوك نتائج التحويل بمسار `/api/payments/webhook/paymob-pout` يستخدم `verifyPayoutResultHmac()` الجاهز في `paymobPayout.js` (نفس نمط `verifyPaymobHmac` القائم).
- الباقي (القيود/الحالات/المطابقة/الشاشات) يعمل دون أي تغيير.

### 🔓 نقطة التفعيل 2 — مزود SMS
1. اضبط `SMS_PROVIDER` + `SMS_API_KEY` + `SMS_SENDER`.
2. نفّذ `sendSms()` في `utils/delivery.js` (موضّع بالتعليق `🔓 تفعيل لاحق`) للبروفايدر المختار.
3. غيّر `deliveryChannel` الافتراضي إلى `BOTH` من شاشة الإعدادات.
- طبقة التسليم متعددة القنوات أصلاً؛ إضافة SMS تركيب مكوّن لا إعادة تصميم.

---

## 6. نقاط API الجديدة (22)

**المالك** (`/api/finance`، تحت `manage_payments/...`):
- `GET/PUT /settings` — إعدادات المحرك.
- `GET/POST/PATCH/DELETE /commission-rules[/:id]` — قواعد العمولة.
- `GET /wallets` ، `GET /wallets/:tid` ، `GET /wallets/:tid/statement` ، `POST /wallets/:tid/adjustment`.
- `GET /payouts` ، `GET /payouts/:id` ، `POST /payouts/build` ، `POST /payouts/:id/approve` ، `POST /payouts/:id/cancel` ، `POST /payouts/:id/execute` ، `POST /payouts/:id/items/:itemId/result` ، `GET /payouts/:id/export`.
- `PATCH /accounts/:id/verify` — توثيق حساب تحويل (`payout_details`).

**المدرس** (`/api/finance/me/...`، تحت `teach_finance/...`):
- `GET /me/wallet` ، `GET /me/statement` ، `GET/POST/PATCH/DELETE /me/accounts[/:id]`.

**المسار ج** (`/api/payments`):
- `POST /payments/guest-checkout` — صفحة دفع الضيف + إنشاء حساب آلي.

**المجدول** (`/api/internal/cron`):
- `GET /settlement` — تقادم يومي + بناء أسبوعي (محفوظ بـ `CRON_SECRET` أو ترويسة Vercel Cron).

---

## 7. المخطط والجداول السبعة

أُضيف إلى `schema.prisma` و`schema.postgres.prisma` (كلاهما اجتاز `prisma validate` 🚀):

| الجدول | الدور |
|---|---|
| `TeacherWallet` | محفظة المدرس (كاش أرصدة مشتق من الدفتر). |
| `TeacherLedgerEntry` | دفتر القيود الإلحاقي (`SALE_CREDIT`/`PAYOUT_DEBIT`/`PAYOUT_REVERSAL`/`ADJUSTMENT`). |
| `TeacherPayoutAccount` | حسابات تحويل المدرس (4 قنوات مصرية). |
| `PayoutBatch` | دفعة تحويل مجمَّعة برقم تسلسلي وحالات. |
| `PayoutItem` | عنصر دفعة (مدرس واحد بمبلغ على قناة). |
| `CommissionRule` | قاعدة عمولة لكل مقرر/مدرس. |
| `PayoutSettings` | إعدادات المحرك (singleton). |

التوسعات على الجداول القائمة (كلها اختيارية بقيم افتراضية):
- `User`: ثلاث علاقات (wallet/payoutAccounts/ledgerEntries).
- `Payment`: `teacherShare` + `ledgerPostedAt` (حارس التكرار).
- `AccessCode`: `autoGenerated` + `sourcePaymentId` + `deliveryChannel` + `deliveredAt`.

---

## 8. الصلاحيات الجديدة

في `middleware/auth.js` (شجرة v97 القائمة):
- تحت `manage_payments`: `commission_rules`، `teacher_wallets`، `payout_batches`، `payout_settings` (+ `payout_details` المعلن سابقًا يُفعَّل الآن).
- فرع مدرس جديد `teach_finance`: `wallet_view`، `payout_accounts` — مرتبط في `TEACHER_PERM_GRANT_MAP` بـ `manage_payments` (قاعدة «الممنوح ⊆ المانح» محفوظة).
- المالك يتجاوز كل الحرس ضمنيًا (`*`).

---

## 9. التحقق المنجز

- ✓ `node --check` ناجح لكل ملفات JS التسع (وحدات جديدة + ملفات مُرقّعة + سكربت الترقيع).
- ✓ `prisma validate` ناجح لكلا المخططين (التحذير الوحيد هو إعداد `driverAdapters` السابق في v104).
- ✓ `vercel.json` JSON صالح مع مفتاح `crons`.
- ✓ سكربت الترقيع يطبّق 23 استبدالًا + يُلحق الجداول السبعة في المخططين دون أخطاء مرساة.
- ✓ تعديلات الملفات المُرقّعة مؤكدة (وصلات `completePaymentAndEnroll`، استدعاءات `postPaymentLedger/dispatchAccessCodeDelivery`، مسار `guest-checkout`، مفاتيح `teach_finance`، تركيب `/api/finance` + cron).

---

## 10. ملاحظات للمطور

- **نقطة الإتمام الموحّدة**: `completePaymentAndEnroll` (payments.js:1125) أصبحت نقطة الإدخال الوحيدة — أعيد هيكلة `/success` و ويبهوك Stripe لاستدعائها، فنداء `postPaymentLedger` داخل معاملتها يغطي المسارات الأربعة ذرّيًا. حارس `ledgerPostedAt` يمنع أي قيد مكرر مهما أعاد ويبهوك Paymob الإرسال.
- **المحفظة كاش، الدفتر مصدر الحقيقة**: `computeBalances()` يُعيد حساب الأرصدة من `TeacherLedgerEntry` دائمًا؛ أعمدة المحفظة تُحدَّث في كل قيد للمتابعة السريعة، والمجدول يُطابقها يوميًا.
- **التسليم غير متسلسل**: `dispatchAccessCodeDelivery` يُطلق بعد تثبيت المعاملة (fire-and-forget) — فشل البريد/SMS لا يعطل التسجيل الفوري ولا قيد الدفتر.
- **حدود القنوات** تُحترم مسبقًا عند البناء (`splitByChannelLimit`) — دفعة تتجاوز 60,000 ج.م تُقسَّم آليًا على عناصر متتالية.
- **الأمان**: قيود الإلحاق لا تُعدَّل/تُحذف؛ `holderName` يطابق الهوية؛ `nationalId` لقناة البريد فقط؛ HMAC بـ`timingSafeEqual` (نفس نمط ويبهوك الدفع القائم).

---

*النسخة جاهزة للدمج. الوضع الوسيط يُشغَّل فورًا؛ التفعيل الحي (Paymob Payout + SMS) نقطة تبديل متغيرات بيئية دون إعادة بناء.*
