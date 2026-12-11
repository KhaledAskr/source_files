/**
 * Vercel Serverless entry — نقطة دخول المنصة التعليمية على Vercel
 * ============================================================
 * كل طلب /api/* يُوجَّه هنا (vercel.json → rewrites). تطبيق Express
 * نفسه هو معالج الطلب — لا منفذ ولا Socket.io في بيئة Lambda.
 *
 * لماذا التهيئة هنا؟
 *   نظام ملفات Lambda معزول وقصير العمر، لذا قبل أول طلب على كل
 *   نسخة باردة نضمن:
 *     1) مخطط القاعدة جاهز (يُزامن أثناء البناء عبر vercel-build.sh —
 *        هنا مجرد تحقق سريع).
 *     2) رفّة حالة البوابة: استعادة users.json / settings.json /
 *        resets.json / bridge-secret.txt من جدول PortalState إلى /tmp
 *        (PORTAL_DATA_DIR) — بتوقعها يعمل جسر المالك الموحد وSSO فوراً.
 *
 * المتغيرات التي تُضبط هنا إجبارياً (القرص للقراءة فقط ما عدا /tmp):
 *   PORTAL_DATA_DIR → /tmp/ka-portal-data   (ملفات بوابة الخدمات المستعادة)
 *   UPLOAD_DIR      → /tmp/ka-uploads       (مرفقات محلية مؤقتة؛
 *                                            الملفات الدائمة على Cloudinary)
 *   RESET_STORE_DIR → /tmp/ka-resets        (متجر روابط الاسترجاع + مرآة القاعدة)
 */

// تُضبط قبل استيراد كود الخادم (config.js/upload.js/ownerBridge.js تقرأها وقت الاستيراد)
process.env.PORTAL_DATA_DIR = process.env.PORTAL_DATA_DIR || '/tmp/ka-portal-data';
process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/ka-uploads';
process.env.RESET_STORE_DIR = process.env.RESET_STORE_DIR || '/tmp/ka-resets';

let readyPromise = null;

/** تهيئة مرة واحدة لكل نسخة lambda (كل الطلبات تنتظرها) */
function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const prisma = (await import('../platform/server/src/utils/prisma.js')).default;
      try {
        const { bootstrap } = await import('../platform/server/src/bootstrap.js');
        await bootstrap();
      } catch (e) {
        console.error('serverless bootstrap failed (non-fatal):', e?.message || e);
      }
      try {
        const { bootstrapRaft } = await import('../platform/server/src/utils/portalRaft.js');
        const r = await bootstrapRaft(prisma);
        if (r?.restored?.length) console.log(' raft restored:', r.restored.join(', '));
      } catch (e) {
        console.error('serverless raft bootstrap failed (non-fatal):', e?.message || e);
      }
    })().catch((e) => {
      // اترك الوعد مُستهلكاً حتى لا تتكرر التهيئة عند كل فشل
      console.error('serverless warm-up error:', e?.message || e);
    });
  }
  return readyPromise;
}

export default async function handler(req, res) {
  await ensureReady();
  const app = (await import('../platform/server/src/index.js')).default;
  return app(req, res);
}
