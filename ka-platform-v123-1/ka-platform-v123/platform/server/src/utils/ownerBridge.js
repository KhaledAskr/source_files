import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Unified Owner Bridge — جسر المالك الموحد
 * ============================================================
 * بوابة الخدمات البحثية (PHP) هي صاحبة حساب المالك الرئيسي:
 *   research-tools/data/users.json  (الدور admin)
 *   research-tools/data/owner-sync.json  (نسخة مزامنة للمنصة)
 *   research-tools/data/bridge-secret.txt (سر توقيع روابط SSO)
 *
 * المنصة التعليمية (LMS) تحافظ على صف OWNER في قاعدتها لأغراض
 * العلاقات، لكن بيانات الدخول تُزامَن دائماً من البوابة:
 *   - عند الإقلاع (bootstrap) ← ملف المزامنة
 *   - عند كل تسجيل دخول      ← users.json مباشرة (الأحدث دائماً)
 *   - عند رابط SSO من الهبوط  ← توكن موقّع HMAC-SHA256
 * وبالعكس: إنشاء المالك من معالج المنصة أو تغيير كلمة مروره من
 * لوحة المنصة يُكتب رجوعاً إلى ملفات البوابة (مزامنة ثنائية).
 * ============================================================
 */

/** مواقع محتملة لمجلد بيانات البوابة */
function candidateDirs() {
  const list = [];
  if (process.env.PORTAL_DATA_DIR) list.push(process.env.PORTAL_DATA_DIR);
  // src/utils → ka-portal/research-tools/data
  list.push(path.resolve(__dirname, '../../../../research-tools/data'));
  // cwd = platform/server → ka-portal/research-tools/data
  list.push(path.resolve(process.cwd(), '../../research-tools/data'));
  return list;
}

let resolvedDir = null;
function dataDir() {
  if (resolvedDir) return resolvedDir;
  for (const dir of candidateDirs()) {
    if (fs.existsSync(path.join(dir, 'users.json'))) {
      resolvedDir = dir;
      return dir;
    }
  }
  resolvedDir = candidateDirs()[0];
  return resolvedDir;
}

/** مجلد بيانات البوابة (للاستخدام الخارجي: raft الحالة الدائمة) */
export function portalDataDir() {
  return dataDir();
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** حساب المالك الرئيسي من users.json (الدور admin) */
export function masterOwner() {
  const users = readJson(path.join(dataDir(), 'users.json'));
  if (!users || typeof users !== 'object') return null;
  for (const [username, rec] of Object.entries(users)) {
    if (rec && rec.role === 'admin') {
      return { username, record: rec };
    }
  }
  return null;
}

/**
 * هل المستخدم وكلمتا المرور يطابقان المالك الموحد للنظام؟
 * يعيد سجل المالك أو null. هاشات PHP هي $2y$ — bcryptjs يتحقق منها.
 */
export async function verifyMaster(username, password) {
  const m = masterOwner();
  if (!m || m.username !== username) return null;
  const hash = String(m.record.password || '');
  try {
    if (await bcrypt.compare(String(password), hash)) return m.record;
  } catch { /* hash تالف */ }
  return null;
}

/** هل الاسم يطابق اسم المالك الموحد؟ (لأخذ الأسبقية في الدخول) */
export function isMasterUsername(username) {
  const m = masterOwner();
  return !!m && m.username === String(username);
}

/** قراءة ملف المزامنة (يُكتب من PHP) */
export function readSyncFile() {
  return readJson(path.join(dataDir(), 'owner-sync.json'));
}

/** تحويل $2b$/$2a$ إلى $2y$ (نفس الخوارزمية — PHP password_verify لا يفهم $2b$) */
function toPhpHash(hash) {
  return String(hash).replace(/^\$2[ab]\$/, '$2y$');
}

/** تحويل $2y$ إلى $2b$ (bcryptjs يفهم الاثنين، لكن نوحّد التخزين) */
function toNodeHash(hash) {
  return String(hash).replace(/^\$2y\$/, '$2b$');
}

/**
 * مزامنة صف المالك في قاعدة المنصة مع بيانات المالك المعطاة
 * (من users.json أو ملف المزامنة أو معالج الإعداد)
 */
export async function syncOwnerRow(prisma, { username, passwordHash, email, name }) {
  if (!username || !passwordHash) return null;
  const data = {
    username,
    email: email || `${username}@academy.local`,
    nameAr: name || 'مالك المنصة',
    nameEn: 'Platform Owner',
    passwordHash: toNodeHash(passwordHash),
    role: 'OWNER',
  };
  const existingOwner = await prisma.user.findFirst({ where: { role: 'OWNER' } });
  if (existingOwner) {
    return prisma.user.update({ where: { id: existingOwner.id }, data });
  }
  return prisma.user.create({ data: { ...data, color: '#0C4A6E' } });
}

/** تطبيق ملف المزامنة عند الإقلاع (إن وُجد) */
export async function applySyncFile(prisma) {
  const sync = readSyncFile();
  if (!sync || !sync.username || !sync.passwordHash) return false;
  const owner = await prisma.user.findFirst({ where: { role: 'OWNER' } });
  // لا تُلمس إن كان المالك متطابقاً أصلاً (الاسم + الهاش)
  if (
    owner &&
    owner.username === sync.username &&
    owner.passwordHash === toNodeHash(sync.passwordHash)
  ) {
    return false;
  }
  await syncOwnerRow(prisma, sync);
  return true;
}

/**
 * خطاف اختياري يُستدعى بعد كل كتابة لملفات البوابة من جهة Node
 * (يضبطه index.js ليسجّل النسخة في قاعدة البيانات — raft الحالة الدائمة)
 */
let portalWriteHook = null;
export function setPortalWriteHook(fn) {
  portalWriteHook = typeof fn === 'function' ? fn : null;
}
function notifyPortalWrite() {
  try {
    if (portalWriteHook) portalWriteHook();
  } catch (e) {
    console.error('portal write hook failed (non-fatal):', e?.message || e);
  }
}

/** كتابة بيانات المالك رجوعاً إلى ملفات البوابة (مزامنة عكسية) */
export function writeSync({ username, passwordHash, email, name }) {
  if (!username || !passwordHash) return false;
  const dir = dataDir();
  const usersFile = path.join(dir, 'users.json');
  const users = readJson(usersFile) || {};

  // إزالة أي حسابات admin قديمة — مالك واحد فقط
  for (const [k, rec] of Object.entries(users)) {
    if (rec && rec.role === 'admin') delete users[k];
  }
  users[username] = {
    ...(users[username] || {}),
    password: toPhpHash(passwordHash),
    role: 'admin',
    name: name || 'مالك المنصة',
    email: email || '',
    plan: 'paid',
    api_key: users[username]?.api_key || `spc_owner_${crypto.randomBytes(10).toString('hex')}`,
    created: users[username]?.created || new Date().toISOString().slice(0, 19).replace('T', ' '),
    initialized: true,
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'owner-sync.json'),
    JSON.stringify({
      username,
      passwordHash: toPhpHash(passwordHash),
      email: email || '',
      name: name || 'مالك المنصة',
      initialized: true,
      updated: new Date().toISOString(),
    }, null, 2),
    'utf8'
  );
  // حالة البوابة تغيّرت من جهة المنصة → سجّلها في القاعدة (raft)
  notifyPortalWrite();
  return true;
}

/** سر الجسر المشترك (للاستخدام الخارجي: توقيع API الحالة الداخلي) */
export function getBridgeSecret() {
  return bridgeSecret();
}

/**
 * سر الجسر المشترك — ترتيب الأولوية:
 *   1) متغير البيئة BRIDGE_SECRET (نشر Vercel: يُلصق من بوابة الخدمات
 *      بعد التهيئة الأولى — قبل وصول أول إشعار مزامنة، لذا يجب أن يكون
 *      متطابقاً مع bridge-secret.txt على بوابة الخدمات حرفياً)
 *   2) ملف bridge-secret.txt في مجلد بيانات البوابة (يُستعاد من القاعدة
 *      عبر رفّة الحالة عند الإقلاع البارد)
 *   3) توليد عشوائي وحفظه (تطوير محلي فقط — يجب ألا يحدث في النشر)
 */
function bridgeSecret() {
  const envSecret = (process.env.BRIDGE_SECRET || '').trim();
  if (envSecret) return envSecret;
  const f = path.join(dataDir(), 'bridge-secret.txt');
  try {
    const s = fs.readFileSync(f, 'utf8').trim();
    if (s) return s;
  } catch { /* غير موجود */ }
  const s = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(f, s, 'utf8');
  } catch { /* نظام ملفات للقراءة فقط — نستخدم سر الجلسة */ }
  return s;
}

/** التحقق من توكن SSO القادم من البوابة — يعيد اسم المالك أو null */
export function verifySsoToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', bridgeSecret()).update(payload).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    let json = payload.replace(/-/g, '+').replace(/_/g, '/');
    while (json.length % 4) json += '=';
    const data = JSON.parse(Buffer.from(json, 'base64').toString('utf8'));
    if (!data.u || !data.exp || Date.now() / 1000 > Number(data.exp)) return null;
    const m = masterOwner();
    if (!m || m.username !== data.u) return null; // المالك تغيّر بعد إصدار التوكن
    return data.u;
  } catch {
    return null;
  }
}
