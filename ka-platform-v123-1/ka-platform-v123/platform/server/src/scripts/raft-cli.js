/**
 * raft-cli — يُشغَّل من deploy/entrypoint.sh قبل إقلاع Apache.
 * المهمة: استعادة ملفات بوابة الخدمات من قاعدة البيانات الخارجية
 * (Neon/Turso) إن فُقدت مع نظام الملفات المؤقت للخطة المجانية،
 * ثم تسجيل النسخ الحالية في القاعدة، وأخيراً محاذاة صف المالك.
 *
 * الاستخدام: node src/scripts/raft-cli.js
 */
import prisma from '../utils/prisma.js';
import { bootstrapRaft } from '../utils/portalRaft.js';
import { applySyncFile, masterOwner } from '../utils/ownerBridge.js';

try {
  const result = await bootstrapRaft(prisma);
  if (result.skipped === 'no_table') {
    console.log(' raft: قاعدة بلا جدول PortalState — سيُنشأ مع أول db push ثم يعمل الرفّة');
  }
  // محاذاة صف المالك من ملف المزامنة — فقط لمالك مُهيأ فعلاً
  // (حساب bootstrap غير المهيأ لا يُنشئ صف OWNER إطلاقاً — حماية كلمة المرور المعروفة)
  const master = masterOwner();
  if (master && master.record && master.record.initialized) {
    try {
      const synced = await applySyncFile(prisma);
      if (synced) console.log(' raft: OWNER row aligned from portal sync');
    } catch (e) {
      console.log(' raft: owner row alignment skipped (non-fatal):', e?.message?.split('\n')[0]);
    }
  }
} catch (e) {
  // لا نُسقط الحاوية — البوابة تعمل بدون رفّة لكن بلا استمرارية
  console.error(' raft bootstrap failed (non-fatal):', e?.message || e);
} finally {
  try { await prisma.$disconnect(); } catch { /* */ }
}
process.exit(0);
