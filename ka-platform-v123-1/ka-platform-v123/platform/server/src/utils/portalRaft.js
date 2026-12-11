/**
 * Portal State Raft — رفّة حالة بوابة الخدمات
 * ============================================================
 * المشكلة: على الخطة المجانية في Render نظام الملفات مؤقت — يُمسح مع كل
 * إقلاع بارد (spin-up بعد النوم أو إعادة نشر). ملفات بوابة الخدمات
 * (users.json / settings.json / resets.json / bridge-secret.txt) ستُفقد
 * مع كل نوم، وسيُطالَب المالك بإعادة «تهيئة النظام» من الصفر.
 *
 * الحل: قاعدة البيانات الخارجية (Neon/Turso) تُستخدم نسخةً احتياطية دائمة:
 *   1) عند الإقلاع (raft-cli / bootstrapRaft): أي ملف مفقود أو غير مهيأ
 *      يُستعاد من القاعدة، ثم تُسجَّل النسخ الحالية في القاعدة.
 *   2) عند كل تغيير من PHP (تسجيل/خطط/إعدادات/استرجاع): البوابة ترسل
 *      الملفات إلى POST /api/internal/portal-state (موقّعة HMAC بسر
 *      الجسر) فتُحدَّث النسخ في القاعدة فوراً.
 *   3) عند كل تغيير من جهة المنصة (معالج الإعداد/تغيير كلمة المالك):
 *      خطاف setPortalWriteHook يسجل النسخ الجديدة.
 *
 * النتيجة: الحاوية عديمة الحالة بالكامل — يمكن حذفها وإعادة إنشائها
 * دون فقدان أي بيانات، وتعمل الخطة المجانية بلا قرص مدفوع.
 * ============================================================
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Router } from 'express';
import { portalDataDir, getBridgeSecret, masterOwner, syncOwnerRow } from './ownerBridge.js';

const KEYS = {
  users: 'users_json',
  settings: 'settings_json',
  resets: 'resets_json',
  secret: 'bridge_secret',
};

function portalDir() {
  const dir = portalDataDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch { /* موجود */ }
  return dir;
}

function readFileSafe(file) {
  try {
    const s = fs.readFileSync(file, 'utf8');
    return s.trim() === '' ? null : s;
  } catch {
    return null;
  }
}

function writeFileSafe(file, content) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    return true;
  } catch (e) {
    console.error(`raft: فشل كتابة ${path.basename(file)}:`, e?.message || e);
    return false;
  }
}

/** هل users.json يحتوي مالكاً مُهيأً؟ */
function hasInitializedAdmin(usersJson) {
  if (!usersJson) return false;
  try {
    const users = JSON.parse(usersJson);
    return Object.values(users || {}).some((u) => u && u.role === 'admin' && u.initialized);
  } catch {
    return false;
  }
}

function readCurrentState() {
  const dir = portalDir();
  return {
    dir,
    users: readFileSafe(path.join(dir, 'users.json')),
    settings: readFileSafe(path.join(dir, 'settings.json')),
    resets: readFileSafe(path.join(dir, 'resets.json')),
    secret: readFileSafe(path.join(dir, 'bridge-secret.txt')),
  };
}

async function upsertState(prisma, id, value) {
  if (!value) return;
  await prisma.portalState.upsert({
    where: { id },
    update: { value },
    create: { id, value },
  });
}

/** تسجيل الملفات الموجودة حالياً في القاعدة (يُستدعى من كل المسارات) */
export async function backupPortalState(prisma) {
  const state = readCurrentState();
  const saved = [];
  if (state.users) { await upsertState(prisma, KEYS.users, state.users); saved.push('users'); }
  if (state.settings) { await upsertState(prisma, KEYS.settings, state.settings); saved.push('settings'); }
  if (state.resets) { await upsertState(prisma, KEYS.resets, state.resets); saved.push('resets'); }
  if (state.secret) { await upsertState(prisma, KEYS.secret, state.secret); saved.push('bridge_secret'); }
  return saved;
}

/**
 * توليد users.json + owner-sync.json من صف OWNER في قاعدة المنصة
 * (مسار الاسترداد حين تكون القاعدة هي المصدر الوحيد الباقي)
 */
async function synthesizePortalUsersFromDbOwner(prisma) {
  const owner = await prisma.user.findFirst({ where: { role: 'OWNER' } });
  if (!owner) return false;
  const phpHash = String(owner.passwordHash).replace(/^\$2[ab]\$/, '$2y$');
  const users = {
    [owner.username]: {
      password: phpHash,
      role: 'admin',
      name: owner.nameAr || owner.username,
      email: owner.email || '',
      plan: 'paid',
      api_key: 'spc_owner_' + crypto.randomBytes(10).toString('hex'),
      created: (owner.createdAt || new Date()).toISOString().slice(0, 19).replace('T', ' '),
      initialized: true,
    },
  };
  const dir = portalDir();
  writeFileSafe(path.join(dir, 'users.json'), JSON.stringify(users, null, 2));
  writeFileSafe(
    path.join(dir, 'owner-sync.json'),
    JSON.stringify(
      {
        username: owner.username,
        passwordHash: phpHash,
        email: owner.email || '',
        name: owner.nameAr || 'مالك المنصة',
        initialized: true,
        updated: new Date().toISOString(),
      },
      null,
      2
    )
  );
  console.log(` raft: users.json regenerated from DB owner "${owner.username}"`);
  return true;
}

/**
 * إقلاع الرفّة: استعادة ما فُقد من الملفات ثم تسجيل الحالة الحالية.
 * تعيد ملخصاً للسجلات لعرضه في اللوق.
 */
export async function bootstrapRaft(prisma) {
  const state = readCurrentState();
  const restored = [];
  const rows = {};
  for (const key of Object.values(KEYS)) {
    try {
      const row = await prisma.portalState.findUnique({ where: { id: key } });
      rows[key] = row && row.value ? row.value : null;
    } catch (e) {
      // جدول PortalState غير موجود بعد (قاعدة قديمة) — تجاهل بلطف
      console.log(' raft: PortalState table not ready — skipping restore', e?.message?.split('\n')[0]);
      return { restored, backed: [], skipped: 'no_table' };
    }
  }

  // 1) users.json: استعادة إذا مفقود أو غير مهيأ والقاعدة تملك نسخة مهيأة
  if (rows[KEYS.users] && hasInitializedAdmin(rows[KEYS.users]) && !hasInitializedAdmin(state.users)) {
    if (writeFileSafe(path.join(state.dir, 'users.json'), rows[KEYS.users])) restored.push('users');
  }
  // 2) settings.json / resets.json / bridge-secret: استعادة عند الفقدان
  if (rows[KEYS.settings] && !state.settings) {
    if (writeFileSafe(path.join(state.dir, 'settings.json'), rows[KEYS.settings])) restored.push('settings');
  }
  if (rows[KEYS.resets] && !state.resets) {
    if (writeFileSafe(path.join(state.dir, 'resets.json'), rows[KEYS.resets])) restored.push('resets');
  }
  if (rows[KEYS.secret] && !state.secret) {
    if (writeFileSafe(path.join(state.dir, 'bridge-secret.txt'), rows[KEYS.secret])) restored.push('bridge_secret');
  }

  // 2-ب) owner-sync.json ملف مشتق من users.json — يُعاد توليده لو فُقد
  const usersAfter = readFileSafe(path.join(state.dir, 'users.json'));
  const syncAfter = readFileSafe(path.join(state.dir, 'owner-sync.json'));
  if (hasInitializedAdmin(usersAfter) && !syncAfter) {
    try {
      const users = JSON.parse(usersAfter);
      const [username, rec] = Object.entries(users).find(([, u]) => u.role === 'admin' && u.initialized);
      writeFileSafe(
        path.join(state.dir, 'owner-sync.json'),
        JSON.stringify(
          {
            username,
            passwordHash: rec.password,
            email: rec.email || '',
            name: rec.name || username,
            initialized: true,
            updated: new Date().toISOString(),
          },
          null,
          2
        )
      );
      restored.push('owner_sync(derived)');
    } catch { /* لا يعطل الإقلاع */ }
  }

  // 3) لا نسخة في القاعدة ولا ملف مهيأ؟ ولّد من صف OWNER في القاعدة إن وجد
  const afterUsers = readFileSafe(path.join(state.dir, 'users.json'));
  if (!hasInitializedAdmin(afterUsers) && !rows[KEYS.users]) {
    try {
      if (await synthesizePortalUsersFromDbOwner(prisma)) restored.push('users(from DB OWNER)');
    } catch (e) {
      console.log(' raft: DB owner synthesis skipped:', e?.message?.split('\n')[0]);
    }
  }

  // 4) سجّل الحالة الحالية (الملفات هي الأحدث دائماً عند الإقلاع)
  let backed = [];
  try {
    backed = await backupPortalState(prisma);
  } catch (e) {
    console.log(' raft: backup failed (non-fatal):', e?.message?.split('\n')[0]);
  }

  if (restored.length) console.log(` raft: restored → ${restored.join(', ')}`);
  if (backed.length) console.log(` raft: backed up → ${backed.join(', ')}`);
  return { restored, backed: backed, skipped: null };
}

/**
 * سحب أحدث نسخة من حالة البوابة من القاعدة إلى الملفات المحلية.
 * ----------------------------------------------------------------
 * على Vercel كل نسخة lambda معزولة بنظام ملفات خاص — الملفات المستعادة
 * عند الإقلاع قد تصبح قديمة إذا غيّر المالك بياناته من البوابة (إنفينيتيفري)
 * أو من نسخة lambda أخرى. يُستدعى قبل فحوصات دخول المالك الموحد
 * (تسجيل دخول / SSO) فتضمن القراءة أحدث بيانات معروفة للنظام كله.
 *
 * قواعد الأمان:
 *   - users.json: لا تُستبدل إلا بنسخة مهيأة (initialised admin) ومختلفة.
 *   - settings/resets: تُستبدل عند الاختلاف فقط (لا تعدّلها المنصة محلياً).
 *   - bridge-secret.txt: يُستعاد عند الفقد فقط — البيئة (BRIDGE_SECRET)
 *     تتفوق عليه دائماً عند القراءة (انظر ownerBridge.bridgeSecret).
 */
// v61 — مهلة الكاش قابلة للضبط بيئياً (60 ثانية افتراضياً — كانت 30) ودُرّجت
// في /api/health للتشخيص: كل دخول لم يعد يقرأ 4 صفوف كبيرة من PortalState.
export const PORTAL_HYDRATE_TTL_MS = parseInt(process.env.PORTAL_HYDRATE_TTL_MS || '60000', 10);
let lastHydrateAt = 0;
export async function hydratePortalState(prisma) {
  const dir = portalDir();
  // ذاكرة قصيرة (30ث) — الدخول المتكرر لا يعيد 4 قراءات في كل مرة.
  // ⚠ لا تُطبَّق إذا كان users.json مفقوداً محلياً (نسخة باردة لم تُستعرد
  // بعد) — في هذه الحالة يكون السحب إجبارياً وإلا ظل المالك «مجهولاً».
  const haveLocal = fs.existsSync(path.join(dir, 'users.json'));
  if (haveLocal && Date.now() - lastHydrateAt < PORTAL_HYDRATE_TTL_MS) {
    return { refreshed: [], skipped: 'ttl' };
  }
  lastHydrateAt = Date.now();
  const rows = {};
  try {
    for (const key of Object.values(KEYS)) {
      const row = await prisma.portalState.findUnique({ where: { id: key } });
      rows[key] = row && row.value ? row.value : null;
    }
  } catch (e) {
    return { refreshed: [], skipped: 'no_table' };
  }

  const refreshed = [];
  const localUsers = readFileSafe(path.join(dir, 'users.json'));

  if (rows[KEYS.users] && hasInitializedAdmin(rows[KEYS.users]) && rows[KEYS.users] !== localUsers) {
    if (writeFileSafe(path.join(dir, 'users.json'), rows[KEYS.users])) refreshed.push('users');
  }
  if (rows[KEYS.settings] && rows[KEYS.settings] !== readFileSafe(path.join(dir, 'settings.json'))) {
    if (writeFileSafe(path.join(dir, 'settings.json'), rows[KEYS.settings])) refreshed.push('settings');
  }
  if (rows[KEYS.resets] && rows[KEYS.resets] !== readFileSafe(path.join(dir, 'resets.json'))) {
    if (writeFileSafe(path.join(dir, 'resets.json'), rows[KEYS.resets])) refreshed.push('resets');
  }
  if (rows[KEYS.secret] && !readFileSafe(path.join(dir, 'bridge-secret.txt'))) {
    if (writeFileSafe(path.join(dir, 'bridge-secret.txt'), rows[KEYS.secret])) refreshed.push('bridge_secret');
  }

  // owner-sync.json مشتق من users.json — أعد توليده إن اختلف المصدر
  if (refreshed.includes('users')) {
    try {
      const users = JSON.parse(readFileSafe(path.join(dir, 'users.json')));
      const entry = Object.entries(users || {}).find(([, u]) => u && u.role === 'admin' && u.initialized);
      if (entry) {
        const [username, rec] = entry;
        writeFileSafe(
          path.join(dir, 'owner-sync.json'),
          JSON.stringify(
            {
              username,
              passwordHash: rec.password,
              email: rec.email || '',
              name: rec.name || username,
              initialized: true,
              updated: new Date().toISOString(),
            },
            null,
            2
          )
        );
      }
    } catch { /* لا يعطل الطلب */ }
  }

  if (refreshed.length) console.log(` raft: hydrated from DB → ${refreshed.join(', ')}`);
  return { refreshed, skipped: null };
}

/**
 * راوتر API الداخلي — يستقبل نسخ الملفات من PHP بعد كل تغيير.
 * الحماية: توقيع HMAC-SHA256 للجسم الخام بسر الجسر المشترك.
 * (الجسم الخام يُلتقط عبر خيار verify في express.json — انظر index.js)
 */
export function portalStateRouter(prisma) {
  const router = Router();

  /** قراءة موقّعة للحالة (يجذبها PHP من البوابة عند الدخول — سحب تغييرات المنصة) */
  router.get('/portal-state', async (req, res) => {
    try {
      const ts = String(req.headers['x-ka-timestamp'] || '');
      const sig = String(req.headers['x-ka-signature'] || '');
      const secret = getBridgeSecret();
      const tsNum = Number(ts);
      if (!ts || !Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 120) {
        return res.status(401).json({ error: 'Stale or missing timestamp' });
      }
      const expected = crypto.createHmac('sha256', secret).update(ts).digest('hex');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (!sig || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ error: 'Invalid signature' });
      }
      const rows = {};
      for (const key of Object.values(KEYS)) {
        if (key === KEYS.secret) continue; // سر الجسر لا يُصدَّر أبداً
        try {
          const row = await prisma.portalState.findUnique({ where: { id: key } });
          if (row && row.value) rows[key] = row.value;
        } catch { /* جدول غير جاهز */ }
      }
      return res.json({ ok: true, state: rows });
    } catch (e) {
      console.error('portal-state GET error:', e?.message || e);
      return res.status(500).json({ error: 'portal-state read failed' });
    }
  });

  router.post('/portal-state', async (req, res) => {
    try {
      const sig = String(req.headers['x-ka-signature'] || '');
      const secret = getBridgeSecret();
      const expected = crypto.createHmac('sha256', secret).update(req.rawBody || Buffer.alloc(0)).digest('hex');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (!sig || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ error: 'Invalid signature' });
      }

      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const saved = [];
      if (typeof body.users === 'string' && body.users.trim().startsWith('{')) {
        await upsertState(prisma, KEYS.users, body.users); saved.push('users');
      }
      if (typeof body.settings === 'string' && body.settings.trim().startsWith('{')) {
        await upsertState(prisma, KEYS.settings, body.settings); saved.push('settings');
      }
      if (typeof body.resets === 'string' && body.resets.trim().startsWith('{')) {
        await upsertState(prisma, KEYS.resets, body.resets); saved.push('resets');
      }
      // سر الجسر لا يسافر في الحمولة (لا داعي) — يُقرأ من البيئة/ملف البوابة
      // ويُخزَّن مع كل إشعار ليستعيده الإقلاع البارد على الخطة المجانية
      try {
        const secret = getBridgeSecret();
        if (secret) {
          await upsertState(prisma, KEYS.secret, secret);
          if (!saved.includes('bridge_secret')) saved.push('bridge_secret');
        }
      } catch { /* لا سر بعد — نظام غير مهيأ */ }
      return res.json({ ok: true, saved });
    } catch (e) {
      console.error('portal-state API error:', e?.message || e);
      return res.status(500).json({ error: 'portal-state failed' });
    }
  });

  return router;
}
