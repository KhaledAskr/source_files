# Knowledge Academy — 3-Tier Educational Platform

منصة أكاديمية المعرفة التعليمية — منصة تعليمية كاملة بـ React + Express + Prisma

## نظرة عامة

منصة تعليمية ثلاثية الطبقات (3-tier) مبنية على:

| الطبقة | التقنية |
|---|---|
| **Frontend** | React 18 + Vite 6 + Tailwind CSS 4 |
| **Backend** | Express 4 + Prisma 6 ORM + JWT |
| **Database** | SQLite (تطوير) / MySQL 8 (إنتاج) |

### المميزات

- ✅ **3 لوحات تحكم** (مدير / معلم / طالب) — كل واحدة بتصميم مخصص
- ✅ **ثنائي اللغة** (عربي + إنجليزي) مع تبديل فوري و RTL/LTR
- ✅ **JWT + Refresh Tokens** — access token (15 دقيقة) + refresh cookie (7 أيام)
- ✅ **إدارة كاملة للمستخدمين** — CRUD للمعلمين والكورسات والدروس
- ✅ **نظام التسجيل في الكورسات** مع تتبع التقدم
- ✅ **التقييمات** (1-5 نجوم) مع تحديث متوسط التقييم تلقائياً
- ✅ **رفع ملفات** عبر Multer (صور، PDF، فيديو)
- ✅ **إعدادات المنصة** (اسم المنصة بالعربي والإنجليزي)
- ✅ **حماية المسارات** (role-based access control)
- ✅ **نظام الاختبارات والامتحانات الكامل** — إنشاء، تقديم، تصحيح تلقائي + يدوي
- ✅ **بنك أسئلة مشترك** بين كورسات المعلم لإعادة استخدام الأسئلة
- ✅ **استيراد الأسئلة من Excel** — قالب جاهز + دعم .xlsx/.xls/.csv
- ✅ **منع الغش** — ملء الشاشة الإلزامي، حظر النسخ/اللصق، كشف تبديل التبويب، تسليم تلقائي
- ✅ **شهادات PDF تلقائية للناجحين** — إصدار فوري مع كود تحقق فريد
- ✅ **تصدير النتائج CSV** — تشمل أعمدة مخالفات مكافحة الغش
- ✅ **بث مباشر + بوابات دفع** (Agora + Stripe/Paymob) + بنية متعددة المستأجرين
- ✅ **نسيت كلمة المرور + بريد الاسترجاع** — توكن آمن يُستخدم مرة واحدة (60 دقيقة)، بريد SMTP حقيقي عبر متغيرات البيئة أو صندوق بريد محلي `server/data/outbox` في التشغيل المحلي، ردّ عام لا يكشف وجود الحساب

## بنية المشروع (Monorepo)

```
knowledge-academy/
├── client/                      # React + Vite frontend
│   ├── src/
│   │   ├── components/          # 9 reusable UI components
│   │   ├── contexts/            # Auth, Data, Lang, Toast
│   │   ├── pages/               # Login + 3 dashboards
│   │   ├── lib/api.js           # Axios instance + auto-refresh
│   │   ├── data/translations.js # AR/EN dictionary
│   │   └── index.css            # Tailwind + custom design tokens
│   ├── .env                     # VITE_API_URL
│   └── vite.config.js           # Dev proxy → :4000
│
├── server/                      # Express + Prisma backend
│   ├── src/
│   │   ├── routes/              # auth, users, courses, lessons,
│   │   │                        #   enrollments, reviews, settings, stats
│   │   ├── middleware/          # auth (JWT), upload (Multer)
│   │   ├── utils/               # prisma, jwt, password, formatters
│   │   ├── config.js
│   │   └── index.js             # Express app entry
│   ├── prisma/
│   │   ├── schema.prisma        # 7 models (User, Course, Lesson, ...)
│   │   └── seed.js              # Demo data (admin + 3 teachers + 3 students + 6 courses)
│   ├── uploads/                 # Multer file storage
│   └── .env                     # DATABASE_URL + JWT secrets
│
├── deploy.sh                    # VPS Ubuntu deployment script
├── .env.example
└── package.json                 # Workspace scripts
```

## التشغيل المحلي (Development)

### المتطلبات
- Node.js 20+
- npm 10+

### الخطوات

```bash
# 1. تثبيت كل الحزم
cd knowledge-academy
npm run install:all

# 2. إعداد قاعدة البيانات
cd server
cp ../.env.example .env
npx prisma db push           # ينشئ prisma/dev.db
npm run seed                 # يضيف البيانات التجريبية

# 3. تشغيل الـ backend (port 4000)
npm run dev

# في terminal آخر:
# 4. تشغيل الـ frontend (port 5173)
cd ../client
npm run dev
```

افتح المتصفح على: **http://localhost:5173**

### حساب المالك (أول تشغيل)

لا توجد حسابات تجريبية — عند أول فتح للمنصة سيظهر **معالج الإعداد (Setup Wizard)**
تلقائياً لإنشاء حساب المالك (اسم مستخدم + كلمة مرور من اختيارك، 8 أحرف على الأقل).
بعد إنشائه تدخل لوحة التحكم مباشرة، ويمكنك تغيير كلمة المرور وإعدادات المنصة من تبويب **إعدادات المنصة**.

> (اختياري) لإنشاء المالك تلقائياً بدون المعالج: أنشئ `server/.env` بالمتغيرات
> `OWNER_USERNAME` + `OWNER_PASSWORD` + `OWNER_EMAIL` قبل أول تشغيل.

المدراء والمعلمون والطلاب يُنشَؤون من لوحة المالك، أو عبر التسجيل الذاتي (معلم/طالب).

## النشر على VPS Ubuntu

انظر إلى ملف `deploy.sh` — سكريبت كامل يفعّل:
1. Node.js 20 + Nginx + MySQL 8 + PM2
2. قاعدة البيانات + المستخدم
3. بناء الـ frontend
4. تشغيل الـ migrations + seed
5. PM2 process + Nginx reverse proxy
6. SSL مجاني عبر Let's Encrypt

```bash
# 1. ارفع المشروع للسيرفر
scp -r knowledge-academy root@YOUR_SERVER_IP:/var/www/

# 2. عدّل إعدادات deploy.sh (domain, DB password)
ssh root@YOUR_SERVER_IP
cd /var/www/knowledge-academy
nano deploy.sh  # ← عدّل DOMAIN و DB_PASS

# 3. شغّل السكريبت
sudo bash deploy.sh
```

## API Endpoints

### Auth
- `POST /api/auth/login` — login (returns accessToken + sets refresh cookie)
- `POST /api/auth/refresh` — get new accessToken from refresh cookie
- `POST /api/auth/logout` — clear refresh cookie
- `POST /api/auth/forgot-password` — send password-reset email `{ identifier }` (email or username)
- `POST /api/auth/reset-password` — consume reset token `{ token, newPassword }`
- `GET  /api/auth/me` — current user (auth required)
- `PATCH /api/auth/me` — update own profile
- `PATCH /api/auth/password` — change own password

### Users (admin)
- `GET /api/users` — list users (?role=TEACHER&search=)
- `POST /api/users` — create user
- `PATCH /api/users/:id` — update user
- `DELETE /api/users/:id` — delete user

### Courses
- `GET /api/courses` — list published courses (?level=&teacherId=&search=)
- `GET /api/courses/:id` — course details + lessons + reviews
- `POST /api/courses` — create (teacher/admin)
- `PATCH /api/courses/:id` — update (owner/admin)
- `DELETE /api/courses/:id` — delete (owner/admin)

### Lessons
- `GET /api/courses/:courseId/lessons` — list lessons
- `POST /api/courses/:courseId/lessons` — create lesson (owner/admin)

### Enrollments (student)
- `GET /api/enrollments/me` — my enrollments + progress
- `POST /api/enrollments` — enroll (body: {courseId})
- `DELETE /api/enrollments/:courseId` — unenroll
- `POST /api/enrollments/lessons/:lessonId/progress` — mark lesson complete

### Reviews
- `GET /api/courses/:courseId/reviews` — list reviews
- `POST /api/courses/:courseId/reviews` — create review (must be enrolled)

### Settings
- `GET /api/settings` — public platform name
- `PATCH /api/settings` — update (admin)

### Stats
- `GET /api/stats/overview` — admin stats
- `GET /api/stats/teacher` — teacher stats (own courses)
- `GET /api/stats/student` — student stats (own enrollments)

## التقنيات المستخدمة

**Frontend:** React 18, Vite 6, Tailwind CSS 4, Axios, React Router (optional)

**Backend:** Express 4, Prisma 6, JSON Web Tokens, bcryptjs, Multer, Helmet, CORS, Morgan, Cookie Parser, Zod

**Database:** SQLite (dev) / MySQL 8 (prod)

**Deployment:** Ubuntu 22.04, Nginx, PM2, Let's Encrypt (certbot)

## الأمان

- 🔒 كلمات المرور مشفّرة بـ bcrypt (10 rounds)
- 🔒 JWT access tokens (15min) + refresh tokens في httpOnly cookies (7d)
- 🔒 CORS whitelist + Helmet headers
- 🔒 Role-based access control على كل route
- 🔒 SQL injection protection عبر Prisma parameterized queries
- 🔒 File upload restrictions (extensions + size limit)

⚠ ** مهم في الإنتاج: **
1. غيّر `JWT_ACCESS_SECRET` و `JWT_REFRESH_SECRET` بقيم عشوائية قوية
2. غيّر كلمة مرور الـ admin بعد أول تسجيل دخول
3. فعّل `sameSite: 'strict'` للكوكيز (مفعّل تلقائياً في production)
4. استخدم HTTPS فقط (السكريبت يفعّل Let's Encrypt تلقائياً)
