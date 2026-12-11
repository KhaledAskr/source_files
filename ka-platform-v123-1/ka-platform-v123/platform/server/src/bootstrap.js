/**
 * Auto-bootstrap: ensures the database schema is pushed before the server
 * starts accepting requests.
 *
 * Why this exists:
 *   On a fresh install, the user might run `npm run dev` without first
 *   running `npx prisma db push` and `npm run seed`. This caused the server
 *   to start, but every API call failed with "The table `main.User` does
 *   not exist" or "Environment variable not found: DATABASE_URL" — which
 *   from the user's perspective looked like "Owner login disappeared".
 *
 * What this does:
 *   1. Tries a trivial DB query (prisma.user.count()).
 *   2. If it fails (table missing or DB not initialized), runs
 *      `npx prisma db push --skip-generate --accept-data-loss` synchronously
 *      to create the schema.
 *   3. Ensures baseline data exists (Settings + payment gateways) — but
 *      NEVER creates user accounts.
 *   4. If no OWNER exists, the frontend automatically shows the first-run
 *      Setup Wizard where the owner creates his own username/password.
 *      (Optional): set OWNER_USERNAME + OWNER_PASSWORD + OWNER_EMAIL in .env
 *      to pre-provision the owner account silently instead of the wizard.
 *   5. If anything fails, logs a clear error and returns — the server will
 *      still start, but the user will see HTTP 500s with helpful messages.
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma from './utils/prisma.js';
import { hashPassword } from './utils/password.js';
import { applySyncFile } from './utils/ownerBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function bootstrap() {
  console.log('┌─ Bootstrap check ────────────────────────────');

  // Step 1: probe DB schema
  let needsSchema = false;
  try {
    await prisma.user.count({ where: { role: 'OWNER' } });
    console.log('│  ✓ DB schema OK');
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes('does not exist') || msg.includes('no such table') || msg.includes('database') || msg.includes('DATABASE_URL')) {
      needsSchema = true;
      console.log('│  ⚠ DB schema missing or DB not initialized');
    } else {
      console.log('│  ⚠ DB probe failed (non-fatal):', msg.split('\n')[0]);
    }
  }

  // Step 2: push schema if missing
  // (على Vercel لا يوجد prisma CLI داخل lambda — مزامنة المخطط تجري في
  //  مرحلة البناء عبر scripts/vercel-build.sh، ونكتفي هنا بالتحذير)
  if (needsSchema) {
    if (process.env.VERCEL === '1') {
      console.error('│  ✗ DB schema missing on Vercel — the build step should have run');
      console.error('│    `prisma db push`. Check the Deployment Build Logs and the');
      console.error('│    DATABASE_URL environment variable, then redeploy.');
      console.log('└───────────────────────────────────────────────');
      return;
    }
    try {
      console.log('│  → Running `npx prisma db push` to create schema...');
      execSync('npx prisma db push --skip-generate --accept-data-loss', {
        cwd: path.resolve(__dirname, '..'),
        stdio: 'inherit',
        timeout: 60000,
      });
      console.log('│  ✓ Schema pushed');
    } catch (e) {
      console.error('│  ✗ Schema push failed:', e?.message || e);
      console.error('│    The server will start, but DB queries will fail.');
      console.error('│    Run `npx prisma db push` manually in the server folder.');
      console.log('└───────────────────────────────────────────────');
      return;
    }
  }

  // ── Step 1.5: v4.6 materials schema self-heal (PostgreSQL only) ──────
  // لماذا؟ قواعد بيانات أُنشئت قبل v4.6 تفتقد قطعتَي المخطط الإضافيتين:
  //   عمود CourseMaterial.lessonIds + جدول CourseMaterialBlob.
  // مزامنة البناء (prisma db push في vercel-build.sh) تتجاهلهما عمداً إن
  // كان التغيير الكامل سيتطلب حذفاً (سياسة additive-only تفشل بهدوء) —
  // فيظل عمود lessonIds ناقصاً ويفشل كل استعلام مواد بخطأ
  // "column lessonIds does not exist" (وهو سبب توستات خطأ المواد).
  // العبارات هنا إضافية فقط (IF NOT EXISTS / DROP IF EXISTS) → آمنة
  // للتكرار عند كل إقلاع بارد على كل الأنظمة. محلياً (SQLite dev) نُغادر
  // المزامنة لـ prisma db push كالعادة — لذا الحارس: بادئة postgres فقط.
  if (String(process.env.DATABASE_URL || '').startsWith('postgres')) {
    try {
      const cmTable = await prisma.$queryRawUnsafe(
        `SELECT to_regclass('"CourseMaterial"') AS t`
      );
      if (cmTable?.[0]?.t) {
        // كل أعمدة الموديل إضافية وIF NOT EXISTS → آمنة مهما كان عمر القاعدة.
        // (count في /api/health لا يلمس الأعمدة؛ findMany يقرأها كلها —
        //  أي عمود ناقص يعني 500 على كل استعلام مواد حتى لو الأعلام true)
        const CM_COLUMNS = [
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "lessonId" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "lessonIds" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "uploadedById" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "titleAr" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "titleEn" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "descAr" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "descEn" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "url" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "fileName" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "mimeType" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "size" INTEGER DEFAULT 0`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "category" TEXT DEFAULT 'other'`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "status" TEXT DEFAULT 'approved'`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "reviewNote" TEXT`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "canDownload" BOOLEAN DEFAULT TRUE`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "order" INTEGER DEFAULT 0`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP`,
          `ALTER TABLE "CourseMaterial" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3)`,
        ];
        for (const sql of CM_COLUMNS) await prisma.$executeRawUnsafe(sql);
        // b9 — ترميم الصفوف القديمة المحفوظة قبل إضافة الأعمدة (titleAr/url/
        // fileName = NULL): كانت تُجمّد db push عند كل نشر وتُخفي ملفاً
        // مرفوعاً فعلاً من القائمة. نملأ titleAr باسم الملف ليظهر في القائمة.
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE "CourseMaterial"
             SET "titleAr" = COALESCE(NULLIF("fileName", ''), 'مادة بدون عنوان')
             WHERE "titleAr" IS NULL`
          );
          await prisma.$executeRawUnsafe(
            `UPDATE "CourseMaterial" SET "url" = '' WHERE "url" IS NULL`
          );
          await prisma.$executeRawUnsafe(
            `UPDATE "CourseMaterial" SET "fileName" = 'file' WHERE "fileName" IS NULL`
          );
          console.log('│  ✓ b9 repair: legacy NULL material rows normalized');
        } catch (e9) {
          console.error('│  ⚠ b9 repair failed (non-fatal):', String(e9?.message || e9).split('\n')[0]);
        }
        await prisma.$executeRawUnsafe(
          `CREATE TABLE IF NOT EXISTS "CourseMaterialBlob" (
             "materialId" TEXT NOT NULL,
             "data" TEXT NOT NULL,
             "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
             CONSTRAINT "CourseMaterialBlob_pkey" PRIMARY KEY ("materialId")
           )`
        );
        const fkExists = await prisma.$queryRawUnsafe(
          `SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
           WHERE c.conname = 'CourseMaterialBlob_materialId_fkey'
             AND t.relname = 'CourseMaterialBlob' LIMIT 1`
        );
        if (!fkExists?.length) {
          await prisma.$executeRawUnsafe(
            `ALTER TABLE "CourseMaterialBlob" ADD CONSTRAINT "CourseMaterialBlob_materialId_fkey"
             FOREIGN KEY ("materialId") REFERENCES "CourseMaterial"("id")
             ON DELETE CASCADE ON UPDATE CASCADE`
          );
        }
        // b6 — تطبيع القيود: قواعد أقدم كانت تحمل أعمدة NOT NULL من مخططات
        // سابقة (مثل title/type NOT NULL) لا يكتبها الكود الحالي — فيفشل
        // INSERT عند إنشاء أي مادة بـ P2011 (Null constraint violation)
        // حتى بعد اكتمال أعمدة الـ 18. العلاج: كسر NOT NULL عن كل عمود
        // غير أساسي (id/courseId/createdAt/updatedAt فقط تبقى إلزامية).
        // البيانات لا تُمس — تغيير قيود فقط، إضافي وآمن للتكرار.
        try {
          const REQUIRED_NOT_NULL = new Set(['id', 'courseId', 'createdAt', 'updatedAt']);
          const stale = await prisma.$queryRawUnsafe(
            `SELECT column_name FROM information_schema.columns
             WHERE table_name = 'CourseMaterial' AND is_nullable = 'NO'`
          );
          let normalized = 0;
          for (const row of stale || []) {
            const col = row?.column_name;
            if (!col || REQUIRED_NOT_NULL.has(col)) continue;
            await prisma.$executeRawUnsafe(
              `ALTER TABLE "CourseMaterial" ALTER COLUMN "${col}" DROP NOT NULL`
            );
            normalized++;
          }
          if (normalized > 0) {
            console.log(`│  ✓ b6 normalization: relaxed NOT NULL on ${normalized} legacy CourseMaterial column(s)`);
          }
        } catch (e2) {
          console.error('│  ⚠ b6 normalization failed (non-fatal):', String(e2?.message || e2).split('\n')[0]);
        }
        console.log('│  ✓ v4.6 materials schema self-heal OK (all columns + CourseMaterialBlob)');
      } else {
        console.log('│  ⓘ CourseMaterial table absent — fresh DB; build-time db push owns creation');
      }
    } catch (e) {
      console.error('│  ⚠ materials self-heal failed (non-fatal):', String(e?.message || e).split('\n')[0]);
    }
  }

  // ── Step 1.6: v44 — self-heal لمخطط كشف الدرجات وطلاب المقرر ─────────
  // العلة التي يعالجها: «فشل عرض درجات الطلاب / الطلاب المنتسبين في شاشة
  //   المعلم» بينما كل ما عداهما يعمل. السبب: مزامنة البناء (prisma db push
  //   في vercel-build.sh) غير قاتلة عمداً — إن فشلت مرة (تعليق اتصال Pooler
  //   مثلاً) تكمل البنية بشعار تحذير فقط فلا تُنشأ جداول v23 (GradeColumn /
  //   GradeEntry) — وهما جدولان لا يلمسهما إلا /students (لتقييم v26) و/grades
  //   (كشف v23) و/grades/me — فينجح كل شيء ويُشل هذان الشاشان تحديداً.
  //   نفس قصة b9 مع المواد حرفياً.
  // ماذا يفعل (إضافي فقط، آمن للتكرار، يلفظ لهجتي postgres وsqlite):
  //   - CREATE TABLE IF NOT EXISTS لـ GradeColumn / GradeEntry / LessonProgress
  //   - إضافة أي عمود ناقص على نسخ أقدم (ADD COLUMN IF NOT EXISTS في pg،
  //     وفحص pragma ثم إضافة في sqlite)
  //   - الفهارس الفريدة اللازمة لـ upsert الدرجات وتقدم الدروس
  //   - تحقق ختامي: نفس الاستعلامات التي تفشل في الإنتاج تُجرَّب وتُسجَّل
  // لا يلمس أي بيانات: إنشاء هياكل ناقصة فقط — والفهارس الافتراضية كما في المخطط.
  {
    const url = String(process.env.DATABASE_URL || '');
    const isPg = url.startsWith('postgres');
    const isSqlite = url.startsWith('file:');
    if (isPg || isSqlite) {
      try {
        const tableExists = async (name) => {
          try {
            if (isPg) {
              const r = await prisma.$queryRawUnsafe(`SELECT to_regclass('"${name}"') AS t`);
              return !!r?.[0]?.t;
            }
            const r = await prisma.$queryRawUnsafe(
              `SELECT name FROM sqlite_master WHERE type='table' AND name='${name}'`
            );
            return !!(r && r.length);
          } catch {
            return false;
          }
        };
        const columnExists = async (table, col) => {
          try {
            if (isPg) {
              const r = await prisma.$queryRawUnsafe(
                `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
              );
              return !!(r && r.length);
            }
            const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
            return !!(r || []).some((c) => c.name === col);
          } catch {
            return false;
          }
        };
        // إضافة عمود ناقص — pg يدعم IF NOT EXISTS، sqlite نفحصه يدوياً.
        // كل نداء محاط بـ try مستقل: فشل إضافة عمود واحد لا يوقف البقية.
        const addColumn = async (table, col, pgDdl, sqliteDdl) => {
          try {
            if (await columnExists(table, col)) return false;
            const ddl = isPg ? pgDdl : sqliteDdl;
            await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN ${ddl}`);
            return true;
          } catch (e) {
            console.error(`│  ⚠ v44 heal: add ${table}.${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
            return false;
          }
        };
        const idx = async (sql) => {
          try {
            await prisma.$executeRawUnsafe(sql);
          } catch (e) {
            console.error('│  ⚠ v44 heal: index failed (non-fatal):', String(e?.message || e).split('\n')[0]);
          }
        };

        const created = [];

        // 1) GradeColumn — أعمدة كشف الدرجات (v23)
        if (!(await tableExists('GradeColumn'))) {
          await prisma.$executeRawUnsafe(isPg
            ? `CREATE TABLE "GradeColumn" ("id" TEXT NOT NULL, "courseId" TEXT NOT NULL, "name" TEXT NOT NULL, "maxScore" DOUBLE PRECISION NOT NULL DEFAULT 100, "order" INTEGER NOT NULL DEFAULT 0, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "GradeColumn_pkey" PRIMARY KEY ("id"))`
            : `CREATE TABLE IF NOT EXISTS "GradeColumn" ("id" TEXT NOT NULL PRIMARY KEY, "courseId" TEXT NOT NULL, "name" TEXT NOT NULL, "maxScore" REAL NOT NULL DEFAULT 100, "order" INTEGER NOT NULL DEFAULT 0, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL)`);
          created.push('GradeColumn');
        }
        await addColumn('GradeColumn', 'maxScore',
          '"maxScore" DOUBLE PRECISION NOT NULL DEFAULT 100', '"maxScore" REAL NOT NULL DEFAULT 100');
        await addColumn('GradeColumn', 'order',
          '"order" INTEGER NOT NULL DEFAULT 0', '"order" INTEGER NOT NULL DEFAULT 0');
        await addColumn('GradeColumn', 'createdAt',
          '"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP', '"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP');
        await addColumn('GradeColumn', 'updatedAt',
          '"updatedAt" TIMESTAMP(3) NOT NULL', '"updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP');
        await idx(`CREATE INDEX IF NOT EXISTS "GradeColumn_courseId_idx" ON "GradeColumn"("courseId")`);

        // 1.5) v56 — أعمدة اختبارات الدروس + checkbox «يُحتسب في المجموع»:
        //      بلاها فشل أي استعلام كشف درجات على القواعد الأقدم (نفس علة v44)
        await addColumn('GradeColumn', 'testId', '"testId" TEXT', '"testId" TEXT');
        await addColumn('GradeColumn', 'auto', '"auto" BOOLEAN NOT NULL DEFAULT false', '"auto" BOOLEAN NOT NULL DEFAULT 0');
        await addColumn('GradeColumn', 'includeInTotal', '"includeInTotal" BOOLEAN NOT NULL DEFAULT true', '"includeInTotal" BOOLEAN NOT NULL DEFAULT 1');
        await idx(`CREATE INDEX IF NOT EXISTS "GradeColumn_testId_idx" ON "GradeColumn"("testId")`);
        if (isPg) {
          try {
            const fkg = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM pg_constraint WHERE conname='GradeColumn_testId_fkey' LIMIT 1`);
            if (!fkg?.length) {
              await prisma.$executeRawUnsafe(
                `ALTER TABLE "GradeColumn" ADD CONSTRAINT "GradeColumn_testId_fkey" FOREIGN KEY ("testId") REFERENCES "Test"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
            }
          } catch (e) {
            console.error('│  ⚠ v44 heal: GradeColumn FKs failed (non-fatal):', String(e?.message || e).split('\n')[0]);
          }
        }

        // 2) GradeEntry — درجة الطالب لكل نشاط (v23) — الفهرس الفريد
        //    (columnId,studentId) إلزامي لأن PUT /grades/entries upsert بمفتاح مزدوج
        if (!(await tableExists('GradeEntry'))) {
          await prisma.$executeRawUnsafe(isPg
            ? `CREATE TABLE "GradeEntry" ("id" TEXT NOT NULL, "columnId" TEXT NOT NULL, "studentId" TEXT NOT NULL, "score" DOUBLE PRECISION, "note" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "GradeEntry_pkey" PRIMARY KEY ("id"))`
            : `CREATE TABLE IF NOT EXISTS "GradeEntry" ("id" TEXT NOT NULL PRIMARY KEY, "columnId" TEXT NOT NULL REFERENCES "GradeColumn"("id") ON DELETE CASCADE ON UPDATE CASCADE, "studentId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE, "score" REAL, "note" TEXT, "updatedAt" DATETIME NOT NULL)`);
          created.push('GradeEntry');
        }
        await addColumn('GradeEntry', 'score', '"score" DOUBLE PRECISION', '"score" REAL');
        await addColumn('GradeEntry', 'note', '"note" TEXT', '"note" TEXT');
        await addColumn('GradeEntry', 'updatedAt',
          '"updatedAt" TIMESTAMP(3) NOT NULL', '"updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP');
        if (isPg) {
          // المراجع تُضاف كقيود إن لم توجد (نسخة الجداول الفاقدة FKs)
          try {
            const fk1 = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM pg_constraint WHERE conname='GradeEntry_columnId_fkey' LIMIT 1`);
            if (!fk1?.length) {
              await prisma.$executeRawUnsafe(
                `ALTER TABLE "GradeEntry" ADD CONSTRAINT "GradeEntry_columnId_fkey" FOREIGN KEY ("columnId") REFERENCES "GradeColumn"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
            }
            const fk2 = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM pg_constraint WHERE conname='GradeEntry_studentId_fkey' LIMIT 1`);
            if (!fk2?.length) {
              await prisma.$executeRawUnsafe(
                `ALTER TABLE "GradeEntry" ADD CONSTRAINT "GradeEntry_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
            }
          } catch (e) {
            console.error('│  ⚠ v44 heal: GradeEntry FKs failed (non-fatal):', String(e?.message || e).split('\n')[0]);
          }
        }
        await idx(`CREATE UNIQUE INDEX IF NOT EXISTS "GradeEntry_columnId_studentId_key" ON "GradeEntry"("columnId", "studentId")`);
        await idx(`CREATE INDEX IF NOT EXISTS "GradeEntry_studentId_idx" ON "GradeEntry"("studentId")`);

        // 3) LessonProgress — تقدم الدروس (يغذي حضور المحتوى في تقييم /students)
        if (!(await tableExists('LessonProgress'))) {
          await prisma.$executeRawUnsafe(isPg
            ? `CREATE TABLE "LessonProgress" ("id" TEXT NOT NULL, "enrollmentId" TEXT NOT NULL, "lessonId" TEXT NOT NULL, "completed" BOOLEAN NOT NULL DEFAULT false, "completedAt" TIMESTAMP(3), CONSTRAINT "LessonProgress_pkey" PRIMARY KEY ("id"))`
            : `CREATE TABLE IF NOT EXISTS "LessonProgress" ("id" TEXT NOT NULL PRIMARY KEY, "enrollmentId" TEXT NOT NULL REFERENCES "Enrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE, "lessonId" TEXT NOT NULL REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE, "completed" BOOLEAN NOT NULL DEFAULT 0, "completedAt" DATETIME)`);
          created.push('LessonProgress');
        }
        await addColumn('LessonProgress', 'completed',
          '"completed" BOOLEAN NOT NULL DEFAULT false', '"completed" BOOLEAN NOT NULL DEFAULT 0');
        await addColumn('LessonProgress', 'completedAt', '"completedAt" TIMESTAMP(3)', '"completedAt" DATETIME');
        if (isPg) {
          try {
            const fk3 = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM pg_constraint WHERE conname='LessonProgress_enrollmentId_fkey' LIMIT 1`);
            if (!fk3?.length) {
              await prisma.$executeRawUnsafe(
                `ALTER TABLE "LessonProgress" ADD CONSTRAINT "LessonProgress_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
            }
            const fk4 = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM pg_constraint WHERE conname='LessonProgress_lessonId_fkey' LIMIT 1`);
            if (!fk4?.length) {
              await prisma.$executeRawUnsafe(
                `ALTER TABLE "LessonProgress" ADD CONSTRAINT "LessonProgress_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
            }
          } catch (e) {
            console.error('│  ⚠ v44 heal: LessonProgress FKs failed (non-fatal):', String(e?.message || e).split('\n')[0]);
          }
        }
        await idx(`CREATE UNIQUE INDEX IF NOT EXISTS "LessonProgress_enrollmentId_lessonId_key" ON "LessonProgress"("enrollmentId", "lessonId")`);
        await idx(`CREATE INDEX IF NOT EXISTS "LessonProgress_lessonId_idx" ON "LessonProgress"("lessonId")`);

        // 4) أعمدة TestAttempt الناقصة على القواعد الأقدم (تغذي /students و/grades
        //    ونتائج الاختبارات: أفضل محاولة = percentage + وقت التصحيح gradedAt)
        await addColumn('TestAttempt', 'gradedAt', '"gradedAt" TIMESTAMP(3)', '"gradedAt" DATETIME');
        await addColumn('TestAttempt', 'gradedBy', '"gradedBy" TEXT', '"gradedBy" TEXT');
        await addColumn('TestAttempt', 'score', '"score" DOUBLE PRECISION NOT NULL DEFAULT 0', '"score" REAL NOT NULL DEFAULT 0');
        await addColumn('TestAttempt', 'maxScore', '"maxScore" DOUBLE PRECISION NOT NULL DEFAULT 0', '"maxScore" REAL NOT NULL DEFAULT 0');
        await addColumn('TestAttempt', 'percentage', '"percentage" DOUBLE PRECISION NOT NULL DEFAULT 0', '"percentage" REAL NOT NULL DEFAULT 0');
        await addColumn('TestAttempt', 'passed', '"passed" BOOLEAN NOT NULL DEFAULT false', '"passed" BOOLEAN NOT NULL DEFAULT 0');
        await addColumn('TestAttempt', 'feedbackAr', '"feedbackAr" TEXT', '"feedbackAr" TEXT');
        await addColumn('TestAttempt', 'feedbackEn', '"feedbackEn" TEXT', '"feedbackEn" TEXT');

        // 4.5) v46 — أعمدة أرشفة Google Drive على القواعد الأقدم (لقطة + تفريغ + وقت):
        //      انظر utils/driveArchive.js — بلاها فشل أي استعلام يحمل الأعمدة الجديدة
        await addColumn('TestAttempt', 'archiveFileId', '"archiveFileId" TEXT', '"archiveFileId" TEXT');
        await addColumn('TestAttempt', 'answersArchived', '"answersArchived" BOOLEAN NOT NULL DEFAULT false', '"answersArchived" BOOLEAN NOT NULL DEFAULT 0');
        await addColumn('TestAttempt', 'archivedAt', '"archivedAt" TIMESTAMP(3)', '"archivedAt" DATETIME');

        // 5) تحقق ختامي — نفس الاستعلامات التي كانت تفشل في الإنتاج
        let ok = true;
        try {
          await prisma.gradeColumn.findMany({ take: 1, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] });
          // v56 — أعمدة اختبارات الدروس جزء من التحقق الختامي كذلك
          await prisma.gradeColumn.findFirst({ select: { testId: true, auto: true, includeInTotal: true } });
          await prisma.gradeEntry.findMany({
            take: 1,
            select: { studentId: true, columnId: true, score: true, note: true, updatedAt: true },
          });
          await prisma.lessonProgress.findFirst({ select: { lessonId: true, completed: true, completedAt: true } });
          await prisma.testAttempt.findFirst({
            select: { score: true, maxScore: true, percentage: true, gradedAt: true },
          });
          // v46 — أعمدة الأرشفة جزء من التحقق الختامي كذلك
          await prisma.testAttempt.findFirst({
            select: { archiveFileId: true, answersArchived: true, archivedAt: true },
          });
        } catch (ev) {
          ok = false;
          console.error('│  ✗ v44 heal verify failed:', String(ev?.message || ev).split('\n')[0]);
        }
        if (created.length || ok) {
          console.log(`│  ✓ v44 grades schema self-heal OK${created.length ? ` — created: ${created.join(', ')}` : ' — schema complete'}${ok ? '' : ' (verify had errors)'}`);
        }
      } catch (e) {
        console.error('│  ⚠ v44 grades self-heal failed (non-fatal):', String(e?.message || e).split('\n')[0]);
      }
    }
  }

  // ── Step 1.9: v74 — مرونة الانقطاع: عمودا زمن المحاولة العادل ──────────
  // بلاغ المالك: «عندما يفصل النت … يتم العودة من حيث انتهي الطالب ويكمل
  // باقي الوقت». العلاج يخزن على المحاولة: extraTimeSec (التعويض الممنوح
  // لفجوات الانقطاع) + lastSeenAt (آخر نبض حفظ تلقائي) — انظر routes/tests.js.
  // العمودان يُدفعان من مزامنة البناء (prisma db push في vercel-build.sh)
  // وهذه خطوة إضافية آمنة للتكرار تضمنهما لو فشل الدفع بصمت. بلا العمودين
  // يتدهور الخادم رشيقًا (الحفظ التلقائي يعمل بلا تعويض) — وبهمما يُرد زمن
  // القطع للطالب تلقائياً فلا يأكل الانقطاع من مدته.
  try {
    const url74 = String(process.env.DATABASE_URL || '');
    const isPg74 = url74.startsWith('postgres');
    const isSqlite74 = url74.startsWith('file:');
    if (isPg74 || isSqlite74) {
      const colExists74 = async (table, col) => {
        try {
          if (isPg74) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const healed74 = [];
      const add74 = async (col, pgDdl, sqliteDdl) => {
        try {
          if (await colExists74('TestAttempt', col)) return;
          await prisma.$executeRawUnsafe(`ALTER TABLE "TestAttempt" ADD COLUMN ${isPg74 ? pgDdl : sqliteDdl}`);
          healed74.push(col);
        } catch (e) {
          console.error(`│  ⚠ v74 heal: add TestAttempt.${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
        }
      };
      await add74('extraTimeSec', '"extraTimeSec" INTEGER NOT NULL DEFAULT 0', '"extraTimeSec" INTEGER NOT NULL DEFAULT 0');
      await add74('lastSeenAt', '"lastSeenAt" TIMESTAMP(3)', '"lastSeenAt" DATETIME');
      // تحقق ختامي خفيف — نفس القراءة التي يعتمد عليها حساب الوقت المتبقي
      try {
        await prisma.testAttempt.findFirst({ select: { extraTimeSec: true, lastSeenAt: true } });
        console.log(`│  ✓ v74 resilient-attempt columns OK${healed74.length ? ` — added: ${healed74.join(', ')}` : ''}`);
      } catch (ev74) {
        console.error('│  ⚠ v74 heal verify failed (non-fatal):', String(ev74?.message || ev74).split('\n')[0]);
      }
    }
  } catch (e74) {
    console.error('│  ⚠ v74 resilient-attempt heal failed (non-fatal):', String(e74?.message || e74).split('\n')[0]);
  }

  // ── Step 1.95: v80 — كلمة المرور الافتراضية المؤقتة (الرست الجماعي) ─────
  // عمودا User: mustChangePassword (إجبار تغيير الكلمة عند الدخول) و
  // defaultPasswordExpiresAt (سقف صلاحية الكلمة الافتراضية). يُدفعان من
  // مزامنة البناء (prisma db push في vercel-build.sh) وهذه خطوة إضافية
  // آمنة للتكرار تضمنهما لو فشل الدفع بصمت — بلا العمودين يفشل مسار
  // bulk-password الجماعي بالكامل (أعمدة غير موجودة في القاعدة).
  try {
    const url80 = String(process.env.DATABASE_URL || '');
    const isPg80 = url80.startsWith('postgres');
    const isSqlite80 = url80.startsWith('file:');
    if (isPg80 || isSqlite80) {
      const colExists80 = async (table, col) => {
        try {
          if (isPg80) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const healed80 = [];
      const add80 = async (col, pgDdl, sqliteDdl) => {
        try {
          if (await colExists80('User', col)) return;
          await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN ${isPg80 ? pgDdl : sqliteDdl}`);
          healed80.push(col);
        } catch (e) {
          console.error(`│  ⚠ v80 heal: add User.${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
        }
      };
      await add80('mustChangePassword', '"mustChangePassword" BOOLEAN NOT NULL DEFAULT false', '"mustChangePassword" BOOLEAN NOT NULL DEFAULT 0');
      await add80('defaultPasswordExpiresAt', '"defaultPasswordExpiresAt" TIMESTAMP(3)', '"defaultPasswordExpiresAt" DATETIME');
      // تحقق ختامي خفيف — نفس القراءة التي يعتمد عليها مسار الرست الجماعي
      try {
        await prisma.user.findFirst({ select: { mustChangePassword: true, defaultPasswordExpiresAt: true } });
        console.log(`│  ✓ v80 temporary-password columns OK${healed80.length ? ` — added: ${healed80.join(', ')}` : ''}`);
      } catch (ev80) {
        console.error('│  ⚠ v80 heal verify failed (non-fatal):', String(ev80?.message || ev80).split('\n')[0]);
      }
    }
  } catch (e80) {
    console.error('│  ⚠ v80 temporary-password heal failed (non-fatal):', String(e80?.message || e80).split('\n')[0]);
  }

  // ── Step 1.97: v86 — سلة المحذوفات (حذف ناعم + لقطة Drive) ─────────────
  // ثلاثة أعمدة على User: deletedAt (وقت النقل للسلة — null = حساب حي)،
  // trashSnapshotFileId (معرف لقطة Google Drive)، trashSnapshotAt (وقت
  // الرفع). يُدفعون من مزامنة البناء (prisma db push) وهذه خطوة إضافية آمنة
  // للتكرار تضمنهم لو فشل الدفع بصمت — بلا deletedAt يفشل كل مسار سلة
  // (قوائم/استعادة/تنقية) وفشل العمود يسقط أيضًا فلاتر المحذوف في الدخول.
  try {
    const url86 = String(process.env.DATABASE_URL || '');
    const isPg86 = url86.startsWith('postgres');
    const isSqlite86 = url86.startsWith('file:');
    if (isPg86 || isSqlite86) {
      const colExists86 = async (table, col) => {
        try {
          if (isPg86) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const healed86 = [];
      const add86 = async (col, pgDdl, sqliteDdl) => {
        try {
          if (await colExists86('User', col)) return;
          await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN ${isPg86 ? pgDdl : sqliteDdl}`);
          healed86.push(col);
        } catch (e) {
          console.error(`│  ⚠ v86 heal: add User.${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
        }
      };
      await add86('deletedAt', '"deletedAt" TIMESTAMP(3)', '"deletedAt" DATETIME');
      await add86('trashSnapshotFileId', '"trashSnapshotFileId" TEXT', '"trashSnapshotFileId" TEXT');
      await add86('trashSnapshotAt', '"trashSnapshotAt" TIMESTAMP(3)', '"trashSnapshotAt" DATETIME');
      // فهرس deletedAt على Postgres (اختياري — فشله غير قاتل)
      if (isPg86) {
        try {
          await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "User_deletedAt_idx" ON "User"("deletedAt")`);
        } catch (e) {
          console.error('│  ⚠ v86 heal: deletedAt index failed (non-fatal):', String(e?.message || e).split('\n')[0]);
        }
      }
      // تحقق ختامي خفيف — نفس القراءة التي يعتمد عليها مسار السلة
      try {
        await prisma.user.findFirst({ select: { deletedAt: true, trashSnapshotFileId: true, trashSnapshotAt: true } });
        console.log(`│  ✓ v86 trash columns OK${healed86.length ? ` — added: ${healed86.join(', ')}` : ''}`);
      } catch (ev86) {
        console.error('│  ⚠ v86 heal verify failed (non-fatal):', String(ev86?.message || ev86).split('\n')[0]);
      }
    }
  } catch (e86) {
    console.error('│  ⚠ v86 trash heal failed (non-fatal):', String(e86?.message || e86).split('\n')[0]);
  }

  // ── Step 1.98: v87 — الإزالة الناعمة من المقرر (مزامنة قائمة الإكسل) ───
  // عمود removedAt على Enrollment: الصف يبقى بعد الإزالة من المقرر (تقدم
  // الدروس/المواد/الاختبارات مرتبط به كاسكيداً فلولاه لحُذفت أنشطة الطالب)
  // وإعادة التسجيل تعيد تفعيله. بلا العمود يفشل كل استعلام removedAt: null
  // (قوائم المقرر/كشف الدرجات/باب الوصول/مزامنة الإكسل).
  try {
    const url87 = String(process.env.DATABASE_URL || '');
    const isPg87 = url87.startsWith('postgres');
    const isSqlite87 = url87.startsWith('file:');
    if (isPg87 || isSqlite87) {
      const colExists87 = async (table, col) => {
        try {
          if (isPg87) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      let healed87 = false;
      try {
        if (!(await colExists87('Enrollment', 'removedAt'))) {
          await prisma.$executeRawUnsafe(`ALTER TABLE "Enrollment" ADD COLUMN ${isPg87 ? '"removedAt" TIMESTAMP(3)' : '"removedAt" DATETIME'}`);
          healed87 = true;
        }
      } catch (e) {
        console.error('│  ⚠ v87 heal: add Enrollment.removedAt failed (non-fatal):', String(e?.message || e).split('\n')[0]);
      }
      // فهرس removedAt على Postgres (اختياري — فشله غير قاتل)
      if (isPg87) {
        try {
          await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Enrollment_removedAt_idx" ON "Enrollment"("removedAt")`);
        } catch (e) {
          console.error('│  ⚠ v87 heal: removedAt index failed (non-fatal):', String(e?.message || e).split('\n')[0]);
        }
      }
      // تحقق ختامي خفيف — نفس القراءة التي تعتمد عليها فلاتر الإزالة
      try {
        await prisma.enrollment.findFirst({ select: { removedAt: true } });
        console.log(`│  ✓ v87 removedAt column OK${healed87 ? ' — added' : ''}`);
      } catch (ev87) {
        console.error('│  ⚠ v87 heal verify failed (non-fatal):', String(ev87?.message || ev87).split('\n')[0]);
      }
    }
  } catch (e87) {
    console.error('│  ⚠ v87 removedAt heal failed (non-fatal):', String(e87?.message || e87).split('\n')[0]);
  }

  // ── Step 1.99: v92 — أكثر من بنك أسئلة لنفس المقرر + حذف الأسئلة ───────
  // (أ) CourseBankSource: عمودا key/name — ورفع فريدية courseId وحدها إلى
  //     فريدية (courseId,key): البنك الأول المهاجر يأخذ key='main'.
  // (ب) جدول CourseBankQuestionFlag: حجب الأسئلة المحذوفة من بنك المقرر
  //     (الملف الخارجي لا تلمسه المنصة — الحجب بالمعرّف المستقر للسؤال).
  // آمن للتكرار على كل الأنظمة — وفشله غير قاتل (db push يطبق المخطط كاملاً).
  try {
    const url92 = String(process.env.DATABASE_URL || '');
    const isPg92 = url92.startsWith('postgres');
    const isSqlite92 = url92.startsWith('file:');
    if (isPg92 || isSqlite92) {
      const colExists92 = async (table, col) => {
        try {
          if (isPg92) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const tExists92 = async (name) => {
        try {
          if (isPg92) {
            const r = await prisma.$queryRawUnsafe(`SELECT to_regclass('"${name}"') AS t`);
            return !!r?.[0]?.t;
          }
          const r = await prisma.$queryRawUnsafe(
            `SELECT name FROM sqlite_master WHERE type='table' AND name='${name}'`);
          return !!(r && r.length);
        } catch { return false; }
      };
      let healed92 = [];
      // (أ-1) عمودا key/name على CourseBankSource (إن وُجد الجدول)
      if (await tExists92('CourseBankSource')) {
        try {
          if (!(await colExists92('CourseBankSource', 'key'))) {
            await prisma.$executeRawUnsafe(isPg92
              ? `ALTER TABLE "CourseBankSource" ADD COLUMN "key" TEXT NOT NULL DEFAULT 'main'`
              : `ALTER TABLE "CourseBankSource" ADD COLUMN "key" TEXT NOT NULL DEFAULT 'main'`);
            healed92.push('key');
          }
          if (!(await colExists92('CourseBankSource', 'name'))) {
            await prisma.$executeRawUnsafe(`ALTER TABLE "CourseBankSource" ADD COLUMN "name" TEXT`);
            healed92.push('name');
          }
          // احتياط: أي صف قديم بلا مفتاح يُثبَّت على 'main'
          await prisma.$executeRawUnsafe(`UPDATE "CourseBankSource" SET "key"='main' WHERE "key" IS NULL`).catch(() => {});
        } catch (e) {
          console.error('│  ⚠ v92 heal: CourseBankSource columns failed (non-fatal):', String(e?.message || e).split('\n')[0]);
        }
        // (أ-2) تبديل الفريدية: إسقاط فريدية courseId وحدها وإضافة (courseId,key)
        if (isPg92) {
          try {
            const uniq = await prisma.$queryRawUnsafe(
              `SELECT indexname FROM pg_indexes WHERE tablename='CourseBankSource' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%("courseId")%'`
            );
            for (const row of uniq || []) {
              await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "${row.indexname}"`).catch(() => {});
              healed92.push(`dropped ${row.indexname}`);
            }
            await prisma.$executeRawUnsafe(
              `CREATE UNIQUE INDEX IF NOT EXISTS "CourseBankSource_courseId_key_key" ON "CourseBankSource"("courseId", "key")`
            ).catch(() => {});
          } catch (e) {
            console.error('│  ⚠ v92 heal: unique swap failed (non-fatal):', String(e?.message || e).split('\n')[0]);
          }
        } else {
          // sqlite: فهرس فريد مركّب (القيد القديم يُصلحه prisma db push عند التشغيل المحلي)
          try {
            await prisma.$executeRawUnsafe(
              `CREATE UNIQUE INDEX IF NOT EXISTS "CourseBankSource_courseId_key_key" ON "CourseBankSource"("courseId", "key")`
            );
          } catch { /* غير قاتل */ }
        }
      }
      // (ب) جدول حجب الأسئلة المحذوفة
      if (!(await tExists92('CourseBankQuestionFlag'))) {
        try {
          await prisma.$executeRawUnsafe(isPg92
            ? `CREATE TABLE "CourseBankQuestionFlag" ("id" TEXT NOT NULL, "courseId" TEXT NOT NULL, "key" TEXT NOT NULL DEFAULT 'main', "questionId" TEXT NOT NULL, "deletedById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "CourseBankQuestionFlag_pkey" PRIMARY KEY ("id"))`
            : `CREATE TABLE "CourseBankQuestionFlag" ("id" TEXT NOT NULL PRIMARY KEY, "courseId" TEXT NOT NULL REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE, "key" TEXT NOT NULL DEFAULT 'main', "questionId" TEXT NOT NULL, "deletedById" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
          if (isPg92) {
            for (const [cname, csql] of [
              ['CourseBankQuestionFlag_pkey', `ALTER TABLE "CourseBankQuestionFlag" ADD CONSTRAINT "CourseBankQuestionFlag_pkey" PRIMARY KEY ("id")`],
              ['CourseBankQuestionFlag_courseId_fkey', `ALTER TABLE "CourseBankQuestionFlag" ADD CONSTRAINT "CourseBankQuestionFlag_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
            ]) {
              try {
                const dup = await prisma.$queryRawUnsafe(`SELECT 1 FROM pg_constraint WHERE conname='${cname}' LIMIT 1`);
                if (!dup?.length) await prisma.$executeRawUnsafe(csql);
              } catch (e) {
                console.error(`│  ⚠ v92 heal: constraint ${cname} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
              }
            }
          }
          try { await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "CourseBankQuestionFlag_courseId_key_questionId_key" ON "CourseBankQuestionFlag"("courseId", "key", "questionId")`); } catch { /* pg: القيد أعلاه يكفي */ }
          try { await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CourseBankQuestionFlag_courseId_idx" ON "CourseBankQuestionFlag"("courseId")`); } catch { /* غير حرج */ }
          healed92.push('CourseBankQuestionFlag');
        } catch (e) {
          console.error('│  ⚠ v92 heal: CourseBankQuestionFlag create failed (non-fatal):', String(e?.message || e).split('\n')[0]);
        }
      }
      // تحقق ختامي خفيف
      try {
        await prisma.courseBankSource.findFirst({ select: { key: true, name: true } });
        console.log(`│  ✓ v92 multi-bank heal OK${healed92.length ? ` — ${healed92.join(', ')}` : ' (nothing to do)'}`);
      } catch (ev92) {
        console.error('│  ⚠ v92 heal verify failed (non-fatal):', String(ev92?.message || ev92).split('\n')[0]);
      }
    }
  } catch (e92) {
    console.error('│  ⚠ v92 multi-bank heal failed (non-fatal):', String(e92?.message || e92).split('\n')[0]);
  }

  // ── Step 1.992: v93 — صلاحيات الطالب لكل بنك (تشكبوكسات الطاقم) ──────────
  // CourseBankSource: أربعة أعمدة جديدة — studentVisible/allowCopy/allowDownload
  // (منطقية افتراضي false) وvisibleUntil (تاريخ نافذة الظهور بالأيام/الساعات).
  // آمن للتكرار على كل الأنظمة — وفشله غير قاتل (db push يطبق المخطط كاملاً).
  try {
    const url93 = String(process.env.DATABASE_URL || '');
    const isPg93 = url93.startsWith('postgres');
    const isSqlite93 = url93.startsWith('file:');
    if (isPg93 || isSqlite93) {
      const colExists93 = async (table, col) => {
        try {
          if (isPg93) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const healed93 = [];
      if (await prisma.$queryRawUnsafe(isPg93
        ? `SELECT to_regclass('"CourseBankSource"') AS t`
        : `SELECT name FROM sqlite_master WHERE type='table' AND name='CourseBankSource'`).then(r => !!(r && r.length)).catch(() => false)) {
        const boolCols93 = [['studentVisible', 'false'], ['allowCopy', 'false'], ['allowDownload', 'false']];
        for (const [col, def] of boolCols93) {
          if (!(await colExists93('CourseBankSource', col))) {
            try {
              await prisma.$executeRawUnsafe(isPg93
                ? `ALTER TABLE "CourseBankSource" ADD COLUMN "${col}" BOOLEAN NOT NULL DEFAULT ${def}`
                : `ALTER TABLE "CourseBankSource" ADD COLUMN "${col}" BOOLEAN NOT NULL DEFAULT 0`);
              healed93.push(col);
            } catch (e) {
              console.error(`│  ⚠ v93 heal: column ${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
            }
          }
        }
        if (!(await colExists93('CourseBankSource', 'visibleUntil'))) {
          try {
            await prisma.$executeRawUnsafe(isPg93
              ? `ALTER TABLE "CourseBankSource" ADD COLUMN "visibleUntil" TIMESTAMP(3)`
              : `ALTER TABLE "CourseBankSource" ADD COLUMN "visibleUntil" DATETIME`);
            healed93.push('visibleUntil');
          } catch (e) {
            console.error('│  ⚠ v93 heal: column visibleUntil failed (non-fatal):', String(e?.message || e).split('\n')[0]);
          }
        }
      }
      // تحقق ختامي خفيف
      try {
        await prisma.courseBankSource.findFirst({ select: { studentVisible: true, allowCopy: true, allowDownload: true, visibleUntil: true } });
        console.log(`│  ✓ v93 student-access heal OK${healed93.length ? ` — ${healed93.join(', ')}` : ' (nothing to do)'}`);
      } catch (ev93) {
        console.error('│  ⚠ v93 heal verify failed (non-fatal):', String(ev93?.message || ev93).split('\n')[0]);
      }
    }
  } catch (e93) {
    console.error('│  ⚠ v93 student-access heal failed (non-fatal):', String(e93?.message || e93).split('\n')[0]);
  }

  // ── Step 1.993: v94 — حمايات المحتوى والاختبار (تشكبوكسات الطاقم) ────────
  // عمودان جديدان: Course.protectContent (قفل محتوى Drive بنسخ محمية) و
  // Test.lockNewTab (قفل أسئلة الاختبار من الفتح في تبويب جديد).
  // آمن للتكرار على كل الأنظمة — وفشله غير قاتل (db push يطبق المخطط كاملاً).
  try {
    const url94 = String(process.env.DATABASE_URL || '');
    const isPg94 = url94.startsWith('postgres');
    const isSqlite94 = url94.startsWith('file:');
    if (isPg94 || isSqlite94) {
      const colExists94 = async (table, col) => {
        try {
          if (isPg94) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const healed94 = [];
      const boolTables94 = [['Course', 'protectContent'], ['Test', 'lockNewTab']];
      for (const [tbl, col] of boolTables94) {
        if (!(await colExists94(tbl, col))) {
          try {
            await prisma.$executeRawUnsafe(isPg94
              ? `ALTER TABLE "${tbl}" ADD COLUMN "${col}" BOOLEAN NOT NULL DEFAULT false`
              : `ALTER TABLE "${tbl}" ADD COLUMN "${col}" BOOLEAN NOT NULL DEFAULT 0`);
            healed94.push(`${tbl}.${col}`);
          } catch (e) {
            console.error(`│  ⚠ v94 heal: ${tbl}.${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
          }
        }
      }
      // تحقق ختامي خفيف
      try {
        await prisma.course.findFirst({ select: { protectContent: true } });
        await prisma.test.findFirst({ select: { lockNewTab: true } });
        console.log(`│  ✓ v94 content-protection heal OK${healed94.length ? ` — ${healed94.join(', ')}` : ' (nothing to do)'}`);
      } catch (ev94) {
        console.error('│  ⚠ v94 heal verify failed (non-fatal):', String(ev94?.message || ev94).split('\n')[0]);
      }
    }
  } catch (e94) {
    console.error('│  ⚠ v94 content-protection heal failed (non-fatal):', String(e94?.message || e94).split('\n')[0]);
  }


  // ── Step 1.994: v99 — أرشيف المقررات (حذف ناعم + لقطة Drive) ────────────
  // طلب المالك: «أرشيف للمدرسين والطلبة والأدمن والمقررات يتم تخزينهم جميعاً
  // على الدرايف ويمكن استرجاع أي منها مخصصاً عن طريق تشكبوكس». ثلاثة أعمدة
  // على Course بنفس قواعد أعمدة سلة الحسابات (v86/Step 1.97): deletedAt
  // (وقت النقل إلى الأرشيف — null = مقرر حي)، trashSnapshotFileId (معرف لقطة
  // Google Drive الكاملة للمقرر)، trashSnapshotAt (وقت الرفع). بلاها يفشل كل
  // مسار أرشفة المقررات (قائمة/استعادة/تنقية) ويسقط فلاتر المحذوف في الكاتالوج.
  try {
    const url99 = String(process.env.DATABASE_URL || '');
    const isPg99 = url99.startsWith('postgres');
    const isSqlite99 = url99.startsWith('file:');
    if (isPg99 || isSqlite99) {
      const colExists99 = async (table, col) => {
        try {
          if (isPg99) {
            const r = await prisma.$queryRawUnsafe(
              `SELECT 1 FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}' LIMIT 1`
            );
            return !!(r && r.length);
          }
          const r = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
          return !!(r || []).some((c) => c.name === col);
        } catch { return false; }
      };
      const healed99 = [];
      const add99 = async (col, pgDdl, sqliteDdl) => {
        try {
          if (await colExists99('Course', col)) return;
          await prisma.$executeRawUnsafe(`ALTER TABLE "Course" ADD COLUMN ${isPg99 ? pgDdl : sqliteDdl}`);
          healed99.push(col);
        } catch (e) {
          console.error(`│  ⚠ v99 heal: add Course.${col} failed (non-fatal):`, String(e?.message || e).split('\n')[0]);
        }
      };
      await add99('deletedAt', '"deletedAt" TIMESTAMP(3)', '"deletedAt" DATETIME');
      await add99('trashSnapshotFileId', '"trashSnapshotFileId" TEXT', '"trashSnapshotFileId" TEXT');
      await add99('trashSnapshotAt', '"trashSnapshotAt" TIMESTAMP(3)', '"trashSnapshotAt" DATETIME');
      // فهرس deletedAt على Postgres (اختياري — فشله غير قاتل)
      if (isPg99) {
        try {
          await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Course_deletedAt_idx" ON "Course"("deletedAt")`);
        } catch (e) {
          console.error('│  ⚠ v99 heal: deletedAt index failed (non-fatal):', String(e?.message || e).split('\n')[0]);
        }
      }
      // تحقق ختامي خفيف — نفس القراءة التي يعتمد عليها مسار أرشفة المقررات
      try {
        await prisma.course.findFirst({ select: { deletedAt: true, trashSnapshotFileId: true, trashSnapshotAt: true } });
        console.log(`│  ✓ v99 course archive columns OK${healed99.length ? ` — added: ${healed99.join(', ')}` : ''}`);
      } catch (ev99) {
        console.error('│  ⚠ v99 heal verify failed (non-fatal):', String(ev99?.message || ev99).split('\n')[0]);
      }
    }
  } catch (e99) {
    console.error('│  ⚠ v99 course archive heal failed (non-fatal):', String(e99?.message || e99).split('\n')[0]);
  }


  // ── Step 2.7: v61 — جدول أكواد الوصول AccessCode (علاج ذاتي إضافي) ──
  // المخطط يُدفع من مرحلة بناء Vercel (vercel-build.sh → prisma db push) لكن
  // لو فشل الدفع بصمت (سياسة additive) تظل قاعدة الإنتاج بلا الجدول فيفشل
  // كل مسار أكواد بـ «table does not exist». العلاج هنا إضافي فقط (IF NOT
  // EXISTS / فحص قبل الإنشاء) → آمن للتكرار عند كل إقلاع بارد على كل الأنظمة.
  try {
    const url61 = String(process.env.DATABASE_URL || '');
    const isPg61 = url61.startsWith('postgres');
    const isSqlite61 = url61.startsWith('file:');
    if (isPg61 || isSqlite61) {
      const tExists61 = async (name) => {
        try {
          if (isPg61) {
            const r = await prisma.$queryRawUnsafe(`SELECT to_regclass('"${name}"') AS t`);
            return !!r?.[0]?.t;
          }
          const r = await prisma.$queryRawUnsafe(
            `SELECT name FROM sqlite_master WHERE type='table' AND name='${name}'`);
          return !!(r && r.length);
        } catch { return false; }
      };
      if (!(await tExists61('AccessCode'))) {
        await prisma.$executeRawUnsafe(isPg61
          ? `CREATE TABLE "AccessCode" ("id" TEXT NOT NULL, "code" TEXT NOT NULL, "studentId" TEXT NOT NULL, "courseId" TEXT, "durationDays" INTEGER NOT NULL DEFAULT 30, "note" TEXT, "createdBy" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL, "activatedAt" TIMESTAMP(3), "expiresAt" TIMESTAMP(3), "revokedAt" TIMESTAMP(3), CONSTRAINT "AccessCode_pkey" PRIMARY KEY ("id"))`
          : `CREATE TABLE IF NOT EXISTS "AccessCode" ("id" TEXT NOT NULL PRIMARY KEY, "code" TEXT NOT NULL, "studentId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE, "courseId" TEXT REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE, "durationDays" INTEGER NOT NULL DEFAULT 30, "note" TEXT, "createdBy" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL, "activatedAt" DATETIME, "expiresAt" DATETIME, "revokedAt" DATETIME)`);
        if (isPg61) {
          // القيود على pg تُضاف بعد إنشاء الجدول (مطابق لنمط v44) — كل واحد try مستقل
          for (const [cname, csql] of [
            ['AccessCode_pkey', `ALTER TABLE "AccessCode" ADD CONSTRAINT "AccessCode_pkey" PRIMARY KEY ("id")`],
            ['AccessCode_code_key', `ALTER TABLE "AccessCode" ADD CONSTRAINT "AccessCode_code_key" UNIQUE ("code")`],
            ['AccessCode_studentId_fkey', `ALTER TABLE "AccessCode" ADD CONSTRAINT "AccessCode_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
            ['AccessCode_courseId_fkey', `ALTER TABLE "AccessCode" ADD CONSTRAINT "AccessCode_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
          ]) {
            try {
              const dup = await prisma.$queryRawUnsafe(
                `SELECT 1 FROM pg_constraint WHERE conname='${cname}' LIMIT 1`);
              if (!dup?.length) await prisma.$executeRawUnsafe(csql);
            } catch (e61) {
              console.error(`│  ⚠ v61 heal: constraint ${cname} failed (non-fatal):`, String(e61?.message || e61).split('\n')[0]);
            }
          }
        }
        try { await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "AccessCode_code_key" ON "AccessCode"("code")`); } catch { /* pg: القيد أعلاه يكفي */ }
        try { await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "AccessCode_studentId_idx" ON "AccessCode"("studentId")`); } catch { /* غير حرج */ }
        try { await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "AccessCode_courseId_idx" ON "AccessCode"("courseId")`); } catch { /* غير حرج */ }
        console.log('│  ✓ v61 heal: AccessCode table created (access codes ready)');
      }
    }
  } catch (e61) {
    console.error('│  ⚠ v61 AccessCode self-heal failed (non-fatal):', String(e61?.message || e61).split('\n')[0]);
  }

  // ── Step 2.8: v65 — كود «لجميع المقررات»: عمود courseId يقبل null ──
  // الجداول القديمة (قبل v65) وُلدت بـ courseId NOT NULL — العلاج هنا يرفع
  // القيد فتقبل أكواد «الجميع» (courseId=null). آمن للتكرار: DROP NOT NULL
  // على عمود قابل للإبطال بالفعل عملية لا شيء في Postgres، وفشله غير قاتل.
  try {
    const url65 = String(process.env.DATABASE_URL || '');
    if (url65.startsWith('postgres')) {
      const col65 = await prisma.$queryRawUnsafe(
        `SELECT is_nullable FROM information_schema.columns WHERE table_name='AccessCode' AND column_name='courseId'`);
      if (col65?.[0]?.is_nullable === 'NO') {
        await prisma.$executeRawUnsafe(`ALTER TABLE "AccessCode" ALTER COLUMN "courseId" DROP NOT NULL`);
        console.log('│  ✓ v65 heal: AccessCode.courseId is now nullable (all-courses codes ready)');
      }
    }
  } catch (e65) {
    console.error('│  ⚠ v65 AccessCode courseId heal failed (non-fatal):', String(e65?.message || e65).split('\n')[0]);
  }

  // ── Step 2.9: v69 — إلغاء الاختبارات الافتراضية (طلب المالك) ──
  // «عايزين نلغي الاختبارات الافتراضية زي الميد الترم والشفوي والعملي ويبقي
  // فقط الاختبارات التي يقوم بإنشاءها المدرس أو الأدمن أو المالك».
  // 1) لم تعد تُنشأ أعمدة افتراضية عند فتح كشف الدرجات (أزيل الاستدعاء من grades.js).
  // 2) العلاج هنا: أعمدة الافتراضيات القائمة (أسماء v59 الرسمية + الأسماء
  //    القديمة بأصواتها) تُحذف إن كانت فارغة تماماً (بلا أي درجة محفوظة) —
  //    وما عليها درجات يبقى بدرجاته (لا مس في البيانات) ويستطيع الطاقم حذفه
  //    يدوياً من الكشف إن رغب. idempotent (لا فارغ بعد أول تشغيل) وفشله غير قاتل.
  try {
    const { normalizeArabic, assignmentKeyOf } = await import('./utils/gradesImport.js');
    const defaultFamilyKeys = new Set([
      'التحريري النهائي', 'الشفوي النهائي', 'الاعمال النهائية',
      'الاختبار العملي النهائي', 'Assginment-1',
      'أعمال السنة', 'الاعمال الفصلية', 'الميد ترم', 'التحريرى النهائى',
      'العملى', 'الشفوى النهائى', 'الاختبار الشفوى',
    ].map((n) => normalizeArabic(n)));
    const cols69 = await prisma.gradeColumn.findMany({
      where: { auto: false },
      select: { id: true, name: true },
    });
    const targets69 = cols69.filter(
      (c) => defaultFamilyKeys.has(normalizeArabic(c.name)) || assignmentKeyOf(c.name) === 'assignment:1',
    );
    if (targets69.length) {
      const counts69 = await prisma.gradeEntry.groupBy({
        by: ['columnId'],
        where: { columnId: { in: targets69.map((c) => c.id) } },
        _count: { _all: true },
      });
      const cnt69 = new Map(counts69.map((g) => [g.columnId, g._count?._all || 0]));
      const emptyIds69 = targets69.filter((c) => (cnt69.get(c.id) || 0) === 0).map((c) => c.id);
      if (emptyIds69.length) {
        const del69 = await prisma.gradeColumn.deleteMany({ where: { id: { in: emptyIds69 } } });
        console.log(`│  ✓ v69 heal: removed ${del69.count} empty default grade column(s) — defaults cancelled (owner request)`);
      }
    }
  } catch (e69) {
    console.error('│  ⚠ v69 default-columns heal failed (non-fatal):', String(e69?.message || e69).split('\n')[0]);
  }

  // Step 3: ensure baseline rows (Settings + payment gateways) — never users
  try {
    await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: {},
      create: {
        id: 'singleton',
        platformNameAr: 'منصة أكاديمية المعرفة التعليمية',
        platformNameEn: 'Knowledge Academy EduPlatform',
        defaultCurrency: 'EGP',
      },
    });
    console.log('│  ✓ Settings singleton ensured');
  } catch (e) {
    console.error('│  ✗ Settings bootstrap failed:', e?.message || e);
  }

  // Step 4: owner account policy —
  //   a) If OWNER_USERNAME + OWNER_PASSWORD (+ OWNER_EMAIL) are set in .env
  //      and no owner exists, pre-provision that owner silently.
  //   b) Otherwise the frontend shows the first-run Setup Wizard so the
  //      owner creates his own credentials (no demo accounts ever exist).
  try {
    const ownerCount = await prisma.user.count({ where: { role: 'OWNER' } });
    if (ownerCount === 0) {
      const envUser = process.env.OWNER_USERNAME;
      const envPass = process.env.OWNER_PASSWORD;
      const envEmail = process.env.OWNER_EMAIL;
      if (envUser && envPass && envEmail) {
        if (envPass.length < 8) {
          console.log('│  ⚠ OWNER_PASSWORD must be at least 8 characters — skipping pre-provision.');
          console.log('│    The Setup Wizard will appear instead.');
        } else {
          await prisma.user.create({
            data: {
              username: envUser,
              email: envEmail,
              passwordHash: await hashPassword(envPass),
              role: 'OWNER',
              nameAr: process.env.OWNER_NAME_AR || 'مالك المنصة',
              nameEn: process.env.OWNER_NAME_EN || 'Platform Owner',
              color: '#4C1D95',
            },
          });
          console.log(`│  ✓ Owner account pre-provisioned from .env: ${envUser}`);
        }
      } else {
        console.log('│  ⓘ No OWNER account yet — the first-run Setup Wizard');
        console.log('│    will open so the owner creates his own credentials.');
      }
    } else {
      console.log(`│  ✓ OWNER account exists (count=${ownerCount})`);
    }
  } catch (e) {
    console.error('│  ✗ Owner check failed:', e?.message || e);
  }

  // Step 4.5: unified-owner sync — the services portal (PHP) owns the master
  // owner account; if its owner-sync.json differs from our OWNER row (e.g. the
  // owner re-initialized or changed his credentials on the portal), align now.
  try {
    const applied = await applySyncFile(prisma);
    if (applied) {
      console.log('│  ✓ Unified owner synced from services portal (owner-sync.json)');
    }
  } catch (e) {
    console.error('│  ⚠ Owner sync check failed (non-fatal):', e?.message || e);
  }

  // ── Step 4.6: v37 — مسح لمرة واحدة لأسئلة البنك القديم المخزنة ─────────
  // «الحفاظ على النسخة مع إزالة الأسئلة فقط»: عند أول إقلاع بعد الترقية تُمسَح
  //   (1) صفوف البنك الشخصي القديم QuestionBank (بنك v24) — الواجهة والمسارات
  //       تبقى كما هي، يُمسح المحتوى المخزَّن فقط (أسئلة البنك لا تعيش في القاعدة)
  //   (2) جدول CourseBankQuestion إن كان لا يزال موجوداً (نسخة بنك المقرر المخزنة
  //       من v32-v34 — أُزيل من المخطط في v37 لكن سياسة النشر الإضافية قد تتركه)
  // ويُسجَّل علم PortalState ('v37-bank-purge') حتى لا يتكرر المسح مرة أخرى.
  // لا يُمسَّ شيء آخر إطلاقاً: أسئلة الاختبارات القائمة (Question) ومحاولاتها
  // ونتائجها وروابط مصادر البنك (CourseBankSource) كلها كما هي.
  try {
    const PURGE_FLAG = 'v37-bank-purge';
    const purgeFlag = await prisma.portalState.findUnique({ where: { id: PURGE_FLAG } }).catch(() => null);
    if (!purgeFlag) {
      let purgedRows = 0;
      try {
        const r = await prisma.questionBank.deleteMany({});
        purgedRows = r?.count || 0;
      } catch (e) {
        console.log('│  ⓘ v37 purge: QuestionBank table not ready —', String(e?.message || e).split('\n')[0]);
      }
      // إسقاط جدول نسخة البنك المخزنة إن بقي (صيغة postgres وsqlite معاً — أحدهما ينجح)
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "CourseBankQuestion"').catch(() => {});
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS CourseBankQuestion').catch(() => {});
      await prisma.portalState.create({
        data: { id: PURGE_FLAG, value: new Date().toISOString() },
      }).catch(() => {});
      console.log(`│  ✓ v37 bank purge: removed ${purgedRows} legacy bank question row(s) — one-time`);
    }
  } catch (e) {
    console.error('│  ⚠ v37 bank purge failed (non-fatal):', String(e?.message || e).split('\n')[0]);
  }

  console.log('└───────────────────────────────────────────────');
}
