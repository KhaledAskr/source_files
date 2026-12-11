/**
 * b9 — repair-materials-data.mjs
 * ---------------------------------------------------------------------------
 * يرمّم صفوف CourseMaterial القديمة التي حُفظت قبل إضافة أعمدة المخطط،
 * فتحمل NULL في titleAr/url/fileName — وهي التي كانت:
 *   1) تجمّد `prisma db push` عند كل نشر:
 *      «Made the column `titleAr` ... required, but there are N NULL values»
 *      → تُلغى المزامنة كاملةً (ذريّة) → أي أعمدة/جداول جديدة لا تُطبق أبداً
 *      → GET قائمة المواد يفشل (لافتة «تعذر تحميل قائمة المواد»).
 *   2) تُخفي ملفاً مرفوعاً فعلاً من القائمة («الرفع الوهمي»).
 *
 * الاستخدام:
 *   - مرحلة البناء (vercel-build.sh):  node scripts/repair-materials-data.mjs
 *   - قابل للاستيراد من bootstrap.js   :  repairMaterialsData(prisma)
 *
 * آمن للتكرار (idempotent): يعدّل فقط الصفوف التي فيها NULL فعلاً،
 * ولا يلمس أي شيء آخر. لا يفشل أبداً بخطأ قاتل (exit 0 دائماً في CLI)
 * حتى لا يُسقط البناء أو الإقلاع — فقط يسجّل ما فعله.
 */

const TITLE_FALLBACK = 'مادة بدون عنوان';

/** يبني شروط الأعمدة الموجودة فعلاً في الجدول (يتسامح مع قواعد ناقصة الأعمدة) */
export async function repairMaterialsData(prisma, log = console.log) {
  const fixes = [];
  try {
    // هل الجدول موجود أصلاً؟ (قواعد جديدة قبل أول push)
    const table = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('"CourseMaterial"') AS t`
    ).catch(() => null);

    if (table && table[0] && table[0].t) {
      // ---- PostgreSQL ----
      // titleAr ← fileName (اسم الملف أصدق عنوان متاح) وإلا «مادة بدون عنوان»
      let r = await prisma.$executeRawUnsafe(
        `UPDATE "CourseMaterial"
         SET "titleAr" = COALESCE(NULLIF("fileName", ''), '${TITLE_FALLBACK}')
         WHERE "titleAr" IS NULL`
      );
      if (r) fixes.push(`titleAr:${r}`);

      // url ← '' (سلسلة فارغة أفضل من NULL للصفوف القديمة المحلية)
      r = await prisma.$executeRawUnsafe(
        `UPDATE "CourseMaterial" SET "url" = '' WHERE "url" IS NULL`
      );
      if (r) fixes.push(`url:${r}`);

      // fileName ← 'file'
      r = await prisma.$executeRawUnsafe(
        `UPDATE "CourseMaterial" SET "fileName" = 'file' WHERE "fileName" IS NULL`
      );
      if (r) fixes.push(`fileName:${r}`);
    } else {
      // ---- SQLite (تطوير محلي) — الجدول موجود يعني عموده موجود؛
      // إن لم يوجد الجدول أصلاً فلا شيء لترميمه ----
      try {
        let r = await prisma.$executeRawUnsafe(
          `UPDATE "CourseMaterial"
           SET "titleAr" = COALESCE(NULLIF("fileName", ''), '${TITLE_FALLBACK}')
           WHERE "titleAr" IS NULL`
        );
        if (r) fixes.push(`titleAr:${r}`);
        r = await prisma.$executeRawUnsafe(
          `UPDATE "CourseMaterial" SET "url" = '' WHERE "url" IS NULL`
        );
        if (r) fixes.push(`url:${r}`);
        r = await prisma.$executeRawUnsafe(
          `UPDATE "CourseMaterial" SET "fileName" = 'file' WHERE "fileName" IS NULL`
        );
        if (r) fixes.push(`fileName:${r}`);
      } catch {
        // جدول SQLite غير موجود بعد — لا شيء مطلوب
      }
    }

    if (fixes.length) {
      log(`│  ✓ b9 repair: backfilled legacy NULLs → ${fixes.join(', ')}`);
    } else {
      log('│  ⓘ b9 repair: no legacy NULL rows to fix');
    }
    return fixes;
  } catch (e) {
    log(`│  ⚠ b9 repair failed (non-fatal): ${String(e?.message || e).split('\n')[0]}`);
    return fixes;
  }
}

// ---- CLI: node scripts/repair-materials-data.mjs ----
if (process.argv[1] && process.argv[1].endsWith('repair-materials-data.mjs')) {
  const run = async () => {
    const { default: prisma } = await import('../src/utils/prisma.js');
    const n = await repairMaterialsData(prisma, (m) => console.log(m.replace(/^│\s{2}/, '')));
    console.log(`repair done: ${n.length ? n.join(', ') : 'nothing to fix'}`);
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  run().catch((e) => {
    console.error('repair failed (non-fatal):', e?.message || e);
    process.exit(0); // لا نُسقط البناء أبداً — الفحص الحقيقي يأتي من db push
  });
}
