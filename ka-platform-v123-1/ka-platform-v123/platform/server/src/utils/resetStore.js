/**
 * Password-reset token store (file-based).
 *
 * Why a file instead of extra columns on the User model?
 *   - Zero-migration upgrade: installs of v9 keep working with no
 *     `prisma db push` / client regeneration dance.
 *   - Reset tokens are short-lived transient data (60 minutes) — they
 *     don't belong in the relational model anyway.
 *
 * Security model:
 *   - Only the SHA-256 hash of the token is stored, never the token itself.
 *   - Tokens are 256-bit random (crypto.randomBytes), single-use, and expire.
 *   - The store file lives outside the API surface and is purged of expired
 *     entries on every access.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.RESET_STORE_DIR || path.resolve(__dirname, '../../data'));
const STORE_FILE = path.join(DATA_DIR, 'password-resets.json');

export const RESET_TTL_MINUTES = parseInt(process.env.RESET_TTL_MINUTES || '60', 10);
const TTL_MS = RESET_TTL_MINUTES * 60 * 1000;

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function load() {
  try {
    // على Vercel (بعد resetStoreReady) الملف مستعاد من القاعدة إن وُجدت روابط
    if (!fs.existsSync(STORE_FILE)) return {};
    return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function save(map) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STORE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, STORE_FILE);
  mirrorToDb();
}

// ------------------------------------------------------------------
// مرآة القاعدة (PortalState.lms_resets_json) — بدونها تُفقد روابط
// الاسترجاع عند الإقلاع البارد على Vercel. الكتابة معزولة بلا انتظار
// (fire-and-forget) والفشل صامت (قاعدة غير جاهزة بعد db push).
// ------------------------------------------------------------------
export const RESETS_STATE_KEY = 'lms_resets_json';
let mirrorTimer = null;

function mirrorToDb() {
  if (mirrorTimer) clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(async () => {
    mirrorTimer = null;
    try {
      const { default: prisma } = await import('./prisma.js');
      const value = fs.readFileSync(STORE_FILE, 'utf8');
      await prisma.portalState.upsert({
        where: { id: RESETS_STATE_KEY },
        update: { value },
        create: { id: RESETS_STATE_KEY, value },
      });
    } catch { /* غير حرج */ }
  }, 400);
  // لا تترك مؤقتاً معلقاً يمنع إنهاء العملية
  if (typeof mirrorTimer.unref === 'function') mirrorTimer.unref();
}

/**
 * استعادة واحدة عند الإقلاع: إن كان ملف المتجر مفقوداً والقاعدة تملك نسخة
 * (رابط صادر قبل إقلاع بارد) تُكتب محلياً. المسارات التي تلمس المتجر تنتظر
 * هذا الوعد أولاً — انظر routes/auth.js (forgot-password / reset-password).
 */
export const resetStoreReady = (async () => {
  try {
    if (fs.existsSync(STORE_FILE)) return;
    const { default: prisma } = await import('./prisma.js');
    const row = await prisma.portalState.findUnique({ where: { id: RESETS_STATE_KEY } });
    if (row?.value && !fs.existsSync(STORE_FILE)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(STORE_FILE, row.value, 'utf8');
    }
  } catch { /* غير حرج: قاعدة محلية قديمة بلا جدول PortalState */ }
})();

function purgeExpired(map) {
  const now = Date.now();
  let changed = false;
  for (const [hash, rec] of Object.entries(map)) {
    if (!rec?.expiresAt || new Date(rec.expiresAt).getTime() < now) {
      delete map[hash];
      changed = true;
    }
  }
  return changed;
}

/**
 * Issue a reset token for a user.
 * @param {{ id: string, username: string, email: string }} user
 * @returns {{ token: string, expiresAt: Date }}
 */
export function issueResetToken(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = sha256(token);
  const expiresAt = new Date(Date.now() + TTL_MS);

  const map = load();
  // One active token per user: drop any previous token for this user
  for (const [h, rec] of Object.entries(map)) {
    if (rec?.userId === user.id) delete map[h];
  }
  map[hash] = {
    userId: user.id,
    username: user.username,
    email: user.email,
    expiresAt: expiresAt.toISOString(),
    createdAt: new Date().toISOString(),
  };
  purgeExpired(map);
  save(map);
  return { token, expiresAt };
}

/**
 * Validate and consume a reset token (single-use).
 * @param {string} token
 * @returns {{ userId: string, username: string } | null}
 */
export function consumeResetToken(token) {
  if (!token || typeof token !== 'string') return null;
  const map = load();
  purgeExpired(map);
  const rec = map[sha256(token.trim())];
  if (!rec) {
    save(map);
    return null;
  }
  // Single-use: delete on read
  delete map[sha256(token.trim())];
  save(map);
  return { userId: rec.userId, username: rec.username };
}
