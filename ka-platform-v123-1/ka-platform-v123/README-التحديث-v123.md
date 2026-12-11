# بيان التحديث v123 — إصلاح انعدام تزامن مخطط قاعدة البيانات

**التاريخ:** 2026-12-09
**الأساس:** النسخة المرفوعة على Google Drive (v122.10)
**التصنيف:** إصلاح حرج + استكمال ميزة phone/nationalId

---

## البلاغ الذي حُلّ

> «قاعدة البيانات مشغولة باستمرار»

## السبب الجذري (من قراءة الكود — لا تخمين)

كانت ميزة رقم الهاتف والرقم القومي (v122.5/v123) مكتوبة بالكامل في كود التطبيق،
لكن **مخطط قاعدة البيانات الكنسي** (`server/prisma/schema.prisma` و
`server/prisma/schema.postgres.prisma` — وهما ما يقرؤهما Prisma CLI ويولّد منهما
العميل) **كانا نسختين قديمتين لا تعرفان الحقول الجديدة**:

| الحقل | الكود يطلبه | schema الكنسي | نسخة الجذر (`server/schema.prisma`) |
|---|---|---|---|
| `User.phone` | نعم (إنشاء/تحديد/عرض) | ❌ مفقود | ✅ موجود |
| `User.nationalId` | نعم (إنشاء/تحديد/عرض) | ❌ مفقود | ❌ مفقود |
| `User.refreshTokenVersion` | نعم (تجديد/استعادة كلمة المرور) | ❌ مفقود | ✅ موجود |
| `Settings.registrationFields` | نعم (settings.js upsert) | ❌ مفقود | ✅ موجود |
| نوع `role` | `Role` enum | `Role` enum | `String` (تعارض!) |

### النتيجة في التشغيل
كل طلب تسجيل / تجديد جلسة / استعادة كلمة مرور كان يرمي خطأ Prisma
«Unknown field `phone`/`nationalId`/`refreshTokenVersion`»، ثم يُعاد عبر
`withDbRetry` عدة محاولات — فيبقى اتصال قاعدة البيانات **مشغولًا باستمرار**
بالاستعلامات الفاشلة المعادة، وهو ما رصده المالك.

## ما تم في v123

1. **توحيد المخطط الكنسي** (`server/prisma/schema.prisma` +
   `server/prisma/schema.postgres.prisma`): أُضيفت إلى `User` الحقول
   `phone String?` و`nationalId String? @unique` و`refreshTokenVersion Int @default(0)`،
   وأُضيف `registrationFields String?` إلى `Settings`. بقي `role` كـ `Role` enum
   (المتوافق مع العميل المُولَّد والكود).

2. **تزامن نسخ الجذر** (`server/schema.prisma` + `server/schema.postgres.prisma`):
   نُسخت مطابقةً للكنسي تمامًا — فزال تعارض `role String` ونقص `nationalId`.

3. **استكمال auth.js**: أُضيف `phone`/`nationalId` إلى عبارة `select` في مسار
   تجديد الجلسة (`/auth/refresh`) ليُعيدها للعميل كما يفعل `/auth/me`.

4. **ملف هجرة SQL** (`prisma/migrations/v123_registration_fields.sql` +
   `.postgres.sql`): بديل يدوي آمن (أعمدة Nullable بقيم افتراضية) لمن يفضّل
   التطبيق اليدوي بدل `prisma db push`.

## التحقق

- `node --check` ✅ على `auth.js` و`settings.js` و`middleware/auth.js`.
- `prisma validate` ✅ على `schema.prisma` و`schema.postgres.prisma` — «is valid 🚀».
- `node --input-type=module --check` ✅ على `translations.js`.

## ميزات phone/nationalId الكاملة (موجودة من v122.5/v122.10 + مُستكملة)

- **التسجيل:** حقلا `phone` + `nationalId` في نموذج التسجيل مع علامة «*» للحقول
  الإجبارية، وتمريرهما للخادم. (`RegisterPage.jsx`)
- **الخادم:** تحقّق من الإجبارية وفق إعدادات المالك (`DEFAULT_REG_FIELDS`)،
  وتحقّق صيغة رقم الهاتف المصري (`^01[0-9]{9}$`) والرقم القومي (`^[0-9]{14}$`)،
  وتفرد الرقم القومي، ثم حفظهما في `User`. (`auth.js` مسار `/register`)
- **بطاقة الطالب:** عرض رقم الهاتف والرقم القومي في بطاقة الحساب وفي صف الجدول. (`StudentsScreen.jsx`)
- **لوحة المالك:** تحكّم في كون `phone`/`nationalId` إجباريين أو اختياريين عبر
  `Settings.registrationFields` (JSON) يُقرأ عند التسجيل. (`settings.js` + `RegisterPage.jsx`)
- **الترجمة:** مفتاحا `phone` و`nationalId` بالعربية والإنجليزية. (`translations.js`)

## خطوات التطبيق على السيرفر

1. ارفع المجلد على السيرفر ثم شغّل `deploy/entrypoint.sh` (يتولّى `prisma generate`
   + `prisma db push` تلقائيًا — سيضيف الأعمدة الجديدة بلا فقدان بيانات).
2. أعد تشغيل الخدمة. أول تسجيل/تجديد بعد التحديث سيعمل بلا أخطاء ويتوقف الضغط
   عن قاعدة البيانات.

> بديل يدوي: `npx prisma db push --schema prisma/schema.postgres.prisma` أو تنفيذ
> `prisma/migrations/v123_registration_fields.postgres.sql` مباشرةً على القاعدة.
