# إصلاح v108.1 — استنزاف اتصالات قاعدة البيانات + شاشة المدفوعات الفارغة للأدمن

**إصلاح عاجل فوق v108. يعالج خطأ `EMAXCONNSESSION max clients reached` عند فتح شاشة «ماليتي»، ويُظهر إعدادات البوّابات للأدمن (كانت فارغة).**

---

## المشكلتان

### 1) خطأ استنزاف تجمّع الاتصالات عند فتح «ماليتي»
```
Invalid `prisma.adminPayoutRequest.findMany()` invocation:
Error in connector: ... FATAL: (EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15
```
**السبب (ثلاثي):**
- **عميل Prisma ليس singleton عالميًا**: `prisma.js` كان يُنشئ عميلًا جديدًا (وحوض اتصالات جديد) عند كل تحميل/إعادة استيراد، فيتضاعف الحوض حتى يُغرق تجمّع Supabase (15).
- **شاشة «ماليتي» كانت تطلق 3 طلبات HTTP متوازية** (`Promise.all`) ≈ 7 عمليات DB متزامنة — تكسر ظهر التجمّع.
- **`connection_limit` عالٍ نسبيًا** (5 لكل مثيل × عدة مثيلات = استنزاف الـ15).

### 2) شاشة إعدادات المدفوعات فارغة للأدمن
كتلة إعدادات البوّابات في `AdminDashboard.jsx` كانت محجوبة بـ`{isOwner && (`، رغم أن **الخادم يدعم بوّابات الأدمن بالكامل** (`GET/PATCH /api/admin/payment-gateways` بـ`requireRole('OWNER','ADMIN')`، و`POST /stripe/connect-link` للأدمن فقط). تناقض v04 — الأدمن كان يرى تبويبًا فارغًا.

---

## الإصلاحات

### خادم
1. **`utils/prisma.js`** (بديل كامل):
   - **Singleton عالمي**: يُخزّن وعد إنشاء العميل في `globalThis.__prismaClientPromise`، فكل عمليات الاستيراد/إعادة التحميل/المثيلات الدافئة تُعيد استخدام العميل نفسه → **حوض اتصالات واحد** بدل التضاعف. تخزين الوعد (لا العميل) يمنع سباق إنشاء عميلين عند التحميل البارد.
   - **`connection_limit` خُفّض من 5 إلى 3** افتراضيًا (آمن لـSupabase session mode pool_size=15). يبقى قابلًا للتجاوز بـ`DB_CONNECTION_LIMIT`.
   - حارس `withConnectionGuard` وبروتوكول libSQL/Turso كما هما.

2. **`routes/adminFinance.js`** — `GET /api/finance/admin/me` **مُدمج**: يعيد المحفظة + آخر 20 قيدًا + طلبات الصرف + الإعدادات في **استدعاء HTTP واحد**، باستعلامات **متتابعة** (لا `Promise.all`) → اتصال واحد في كل لحظة.

### واجهة
3. **`components/FinanceAdmin.jsx`** — `load()` أصبح **استدعاءً واحدًا** (`financeApi.adminMe()`) بدل 3 متوازية.
4. **`AdminDashboard.jsx`** — رُفعت بوابة `isOwner &&` عن إعدادات البوّابات → الأدمن يرى بوّابتيه (Stripe/Paymob) ويهيّئهما.

---

## خطوات التطبيق (فوق v108 المُطبّق)

### خادم
1. انسخ الملفين من الحزمة فوق شجرة الخادم:
   - `platform/server/src/utils/prisma.js` ← **استبدل** القائم (singleton + connection_limit=3).
   - `platform/server/src/routes/adminFinance.js` ← **استبدل** القائم (نقطة /admin/me المدمجة).
2. أعد تشغيل الخادم. (لا ترحيل مخطط لازم — v108.1 لا يغيّر المخطط.)

### واجهة (لمن طبّق v108 بالفعل)
```
node apply-v1081-client-patch.js --client <v04-client-src>
```
يفعل شيئين: ينسخ `FinanceAdmin.jsx` المُحدَّث، ويصحّح بوابة المدفوعات في `AdminDashboard.jsx`. **آمن لإعادة التشغيل** (يتخطّى الرقعة إن كانت مطبّقة). ثم `npm run build`.

> لمن يطبّق v108 لأول مرة: `apply-v108-client-patches.js` أصبح يشمل إصلاح البوابة تلقائيًا.

---

## توجيه اتصالات قاعدة البيانات (مهم على Supabase/Vercel)

خطأ `EMAXCONNSESSION` يعني أنك على **Supabase session mode** (pool_size=15). الإصلاحات أعلاه تقلل الطلب على الاتصالات بشدة، لكن للحل الدائم:

- **الأفضل**: استخدم **Transaction Pooler** (منفذ **6543** + `pgbouncer=true`) — تجمّع أكبر بكثير، مصمم لـserverless:
  ```
  DATABASE_URL="postgresql://postgres.xxxx:PASS@aws-0-region.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=10&sslmode=require"
  ```
  (مع `pgbouncer=true` يُلغي Prisma الجمل المُعدّة المتضاربة.)
- **أو** ارفع سقف تجمّع Supabase (خطة أعلى) إن بقيت على session mode.
- **أو** على VPS/Render طويل العمر: العميل singleton الآن يفتح حوضًا واحدًا (3 اتصالات) — كافٍ.

تحقّق من فعّاليته: بعد التطبيق، افتح «ماليتي» — يجب أن تُحمّل بلا خطأ، ولوح اتصالات Supabase لا يقترب من السقف.

---

## التحقق المنجز
- ✓ `node --check` ناجح لـ`prisma.js` و`adminFinance.js` وسكربتي الوصل.
- ✓ `FinanceAdmin.jsx` و`AdminDashboard.jsx` تُحلّلان بـesbuild بلا أخطاء.
- ✓ سكربت `apply-v1081-client-patch.js` آمن لإعادة التشغيل (يتخطّى الرقعة المطبّقة).
- ✓ بوابة المدفوعات أُزيلت في `AdminDashboard.jsx` (سطر 1881).

---

## الملفات في هذا الإصلاح
- `platform/server/src/utils/prisma.js` — singleton عالمي + connection_limit=3
- `platform/server/src/routes/adminFinance.js` — نقطة /admin/me المدمجة
- `platform/client/src/components/FinanceAdmin.jsx` — تحميل بطلب واحد
- `apply-v1081-client-patch.js` — إصلاح الواجهة لمن طبّق v108
- `apply-v108-client-patches.js` — مُحدَّث ليشمل إصلاح البوابة (للتطبيقات الجديدة)
