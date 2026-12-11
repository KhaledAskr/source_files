# تحديث v108 — نسبة الأدمن من المدفوعات + شاشة مالية الأدمن

**تحديث تكميلي فوق v107. لكل أدمن الآن تحكّم في نسبته الخاصة من المدفوعات (يضبطها بنفسه)، مستقلة عن نسبة المنصة التي يحددها المالك، مع شاشة في واجهة الأدمن لم تكن موجودة.**

---

## 1. الفكرة والنموذج المحاسبي

قبل v108: الدفعة تُقسَّم إلى حصة المنصة (ownerShare، يحددها المالك) + صافي المدرس (الباقي). لا حصة للأدمن.

بعد v108: الدفعة تُقسَّم **ثلاثيًا**:

```
قيمة الدفعة = ownerShare (المنصة)  +  adminCommission (الأدمن)  +  teacherShare (المدرس)
              ↑ يحددها المالك            ↑ يضبطها الأدمن بنفسه         ↑ الباقي للمدرس
```

- **نسبة المنصة** (`ownerShare`): يحددها المالك (الإعداد العام + قواعد المقرر/المدرس) — كما هي.
- **نسبة الأدمن** (`adminSharePercent`): يضبطها **كل أدمن بنفسه** من شاشته (0-100%)، مستقلة تمامًا عن نسبة المنصة.
- **حصة الأدمن** (`adminCommission` = المبلغ × نسبة الأدمن): تُخصم من الدفعة وتُضاف لمحفظة الأدمن.
- **صافي المدرس** (`teacherShare` = المبلغ − ownerShare − adminCommission): يُضاف لمحفظة المدرس.

**حارس:** لو `ownerShare + adminCommission` تجاوز المبلغ، تُقصّ حصة الأدمن حتى لا ينزل نصيب المدرس تحت الصفر.

**الأدمن المستحق** = الأدمن صاحب المدرس (`teacher.createdByAdminId`) — فالمدرس الذي أنشأه الأدمن يُولّد له حصة من مدفوعات مقرراته.

**التوافق مع v104:** الحقل القديم `adminShare` (= المبلغ − ownerShare، إجمالي الأدمن) **بقي كما هو** فلا ينكسر تقرير إيراد المالك. حصة الأدمن الحقيقية في حقل **جديد** `adminCommission`.

---

## 2. شاشة الأدمن (الجديدة — لم تكن موجودة)

تبويب **«ماليتي»** في واجهة الأدمن (`AdminDashboard`) — مرئي للأدمن فقط، يحوي:
1. **ضبط نسبتي**: حقل رقمي (0-100) + زر حفظ — يحدّث `adminSharePercent` فورًا.
2. **محفظتي**: المتاح للصرف + المعلّق (خلال نافذة الحماية) + إجمالي الدخل + إجمالي المصروف.
3. **طلب صرف**: نموذج (المبلغ + القناة + ملاحظة) + قائمة طلبات صرفي بحالتها (معلّق/معتمد/مرفوض/مدفوع).
4. **كشف حسابي**: قيود المحفظة (حصة من دفعة / تحويل صادر / إرجاع / تصحيح).

## 3. شاشة المالك (الجديدة)

تبويب **«مالية الأدمن»** في واجهة المالك — مرئي للمالك فقط، يحوي:
1. **قائمة الأدمن**: الاسم + نسبته % + محفظته (المتاح/المعلّق/الإجمالي).
2. **طلبات صرف الأدمن**: قائمة بتصفية بالحالة، مع أزرار **اعتماد / رفض / تسجيل الدفع**.
3. تسجيل الدفع يخصم من محفظة الأدمن (قيد `PAYOUT_DEBIT`) ويُغلق الطلب.

---

## 4. المخطط (كلا الملفين، اجتاز `prisma validate` 🚀)

**User** — حقل + علاقات:
```prisma
  adminSharePercent Float? @default(0)        // نسبة الأدمن (يضبطها بنفسه)
  adminWallet         AdminWallet?       @relation("AdminWallet")
  adminLedger         AdminLedgerEntry[] @relation("AdminLedger")
  adminPayoutRequests AdminPayoutRequest[] @relation("AdminPayoutRequests")
```

**Payment** — snapshot + حارس الترحيل:
```prisma
  adminCommission      Float    @default(0)   // حصة الأدمن الحقيقية (snapshot)
  adminLedgerPostedAt  DateTime?              // حارس تكرار ترحيل قيد الأدمن
```

**نماذج جديدة** (مرآة للمدرس): `AdminWallet`, `AdminLedgerEntry` (`ADMIN_SALE_CREDIT | PAYOUT_DEBIT | PAYOUT_REVERSAL | ADJUSTMENT`), `AdminPayoutRequest` (`pending | approved | rejected | paid`).

كلها اختيارية القيمة الافتراضية (null/0) — `db push` لا يتعثّر على البيانات القائمة.

---

## 5. نقاط API الجديدة (v108)

| الطريقة | المسار | الصلاحية | الدور |
|---|---|---|---|
| `GET` | `/api/finance/admin/me` | ADMIN | نسبتي + محفظتي + الإعدادات |
| `PATCH` | `/api/finance/admin/me/share` | ADMIN | أضبط نسبتي (0-100) |
| `GET` | `/api/finance/admin/me/statement` | ADMIN | كشف حسابي |
| `GET` | `/api/finance/admin/me/payout-requests` | ADMIN | طلبات صرفي |
| `POST` | `/api/finance/admin/me/payout-requests` | ADMIN | إنشاء طلب صرف |
| `GET` | `/api/finance/admins` | OWNER | قائمة الأدمن بنسبهم ومحافظهم |
| `GET` | `/api/finance/admins/:id/statement` | OWNER | كشف أدمن |
| `POST` | `/api/finance/admins/:id/adjustment` | OWNER | تصحيح يدوي لمحفظة أدمن |
| `GET` | `/api/finance/admin-payouts?status=` | OWNER | كل طلبات صرف الأدمن |
| `POST` | `/api/finance/admin-payouts/:id/approve` | OWNER | اعتماد |
| `POST` | `/api/finance/admin-payouts/:id/reject` | OWNER | رفض |
| `POST` | `/api/finance/admin-payouts/:id/pay` | OWNER | تسجيل دفع (خصم من المحفظة) |

---

## 6. خطوات الدمج (فوق v107)

### الخادم
1. انسخ ملفات v108 فوق شجرة v107 بنفس المسارات (الحزمة كاملة ومُحدَّثة):
   - `platform/server/src/utils/adminLedger.js` (جديد)
   - `platform/server/src/routes/adminFinance.js` (جديد)
   - المحدَّثة: `commission.js`, `ledger.js`, `activation.js`, `payments.js`, `finance.js`, `index.js`, المخططان.
   - بديل آلي: `node apply-v108-patches.js --root <v108-dir>`.
2. `npx prisma generate && npx prisma db push` (يضيف الأعمدة والنماذج الجديدة بأمان).
3. لا ترحيل بيانات لازمة — الأدمن القدماء نسبتهم 0% حتى يضبطوها بأنفسهم.

### الواجهة
1. انسخ من الحزمة إلى شجرة عميل v104:
   - `components/FinanceAdmin.jsx`, `components/FinanceAdmins.jsx` (جديد)
   - `lib/financeApi.js` (محدَّث)
2. وصّل التبويبَين في `AdminDashboard.jsx`:
   ```
   node apply-v108-client-patches.js --client <v04-client-src>
   ```
   يستورد المكوّنَين، يضيف تبويب «ماليتي» (أدمن) و«مالية الأدمن» (مالك)، ويضيف فرعَي العرض.
   - الحزمة تتضمن نسخة مُرقّعة من `AdminDashboard.jsx` كمرجع.

---

## 7. التحقق المنجز

- ✓ `node --check` ناجح لكل ملفات الخادم الـ13 (شاملة `adminLedger.js` و`adminFinance.js`).
- ✓ **`prisma validate` ناجح لكلا المخططين** 🚀.
- ✓ سكربت ترقيع الخادم يطبّق 22 رقعة دون أخطاء مرساة.
- ✓ `financeApi.js` ناجح بـ`node --check`.
- ✓ المكوّنات الأربعة (`FinanceAdmin`, `FinanceAdmins`, `FinanceWallets`, `AdminDashboard`) تُحلّل بـesbuild بلا أخطاء.
- ✓ رقع `AdminDashboard.jsx` مؤكدة: الواردات (سطر 23-24)، التبويبان (259/264)، فرعا العرض (2136/2140).
- ✓ سكربت وصل الواجهة يطبّق 4 رقع + ينسخ 3 ملفات.

---

## 8. ملاحظات

- **النسبة فورية التأثير**: تُلتقط لحظة إنشاء الدفعة (snapshot على `Payment.adminCommission`)، فتعديل الأدمن لنسبته لاحقًا لا يعيد حساب عمليات سابقة — توافق مع نمط v106/v107.
- **نافذة الحماية**: حصة الأدمن تُضاف معلّقة ثم تنتقل للمتاح بعد `clearanceDays` (نفس إعداد المدرس) — المهمة المجدولة اليومية تطابق محافظ الأدمن مع المدرسين.
- **الأدمن القدماء**: نسبتهم 0% حتى يضبطوها؛ محافظهم تُنشأ تلقائيًا عند أول دفعة بعد ضبط النسبة.
- **الأدمن بلا مدرسين**: لا حصة له (لا `createdByAdminId` لمدرس) — المحفظة تبقى 0.
- **طلب الصرف**: الأدمن يطلب → المالك يعتمد → المالك يسجّل الدفع (خصم من المحفظة). القناة يدوية (تحويل بنكي/محفظة/نقدي) يسجّلها المالك خارج البوابة.

---

*هذا التحديث يُبنى فوق v107 (كود الطالب) الذي يُبنى فوق v106 (المحرك المالي). v106 + v107 كاملان ومُضمَّنان في الحزمة نفسها.*
