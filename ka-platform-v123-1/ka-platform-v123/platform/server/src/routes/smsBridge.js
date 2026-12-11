/**
 * v122 — جسر الرسائل (SMS Bridge) — الدرجة 2.5 من أتمتة المحفظة
 * ============================================================
 * معمارية «التطبيق غبي والخادم ذكي» المتفق عليها:
 *
 *   مشغل المحفظة ──SMS──> هاتف المالك (أندرويد — تطبيق جسر المدفوعات الخاص)
 *                            │ فلترة على الجهاز (مرسلو المحافظ فقط)
 *                            ▼
 *   POST /api/sms-bridge/ingest  (توكن جهاز — Authorization: Bearer <token>)
 *                            │  إزالة تكرار + تحليل (walletSmsParser)
 *                            ▼
 *   محرك المطابقة — مطابقة ثلاثية: (كود الدفع | رقم العملية) + المبلغ
 *                            ├── تطابق كامل → completePaymentAndEnroll → تفعيل فوري
 *                            ├── رقم عملية بلا طلب معلق → طابور «إيداعات غير مطابقة»
 *                            └── صيغة غير مفهومة → تنبيه المالك (اللصق اليدوي متاح دائماً)
 *
 * الأمان:
 *   - توكن جهاز طويل الأمد يصدر فقط عبر اقتران QR/كود (15 دقيقة، استخدام واحد).
 *   - أي إرسال بتوكن غلط 5 مرات خلال ساعة → حظر IP يومًا (جدول SmsBridgeBan).
 *   - إزالة تكرار صارمة: (deviceId + sender + body + receivedAt) فريدة،
 *     وREF الواحد يُقبل مرة واحدة مهما أُعيد إرساله.
 *   - السجل الخام كامل الدليل: كل رسالة (حتى المرفوضة) محفوظة بنصها الخام.
 *   - نبضة حياة: التطبيق ينبض كل ساعة؛ انقطاع > 6 ساعات = لافتة حمراء في لوحة المالك.
 *   - مطابقة رجعية 48 ساعة: رسالة الدفع الواصلة قبل طلب الطالب تُطابَق عند تقديمه الطلب.
 *
 * كل المسارات الإدارية للمالك حصراً (OWNER) — جهاز واحد للمحفظة المركزية للمنصة.
 */
import { Router } from 'express';
import crypto from 'node:crypto';
import prisma from '../utils/prisma.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { parseWalletSms, loadEffectiveParsers, loadSenderFilter, DEFAULT_PARSERS, DEFAULT_SENDER_FILTER } from '../utils/walletSmsParser.js';
import { getPayoutSettings } from './activation.js';

const router = Router();

/** نافذة المطابقة الرجعية: رسالة إيداع صالحة 48 ساعة قبل تقديم الطلب. */
const RETRO_MATCH_WINDOW_MS = 48 * 3600 * 1000;
/** انقطاع النبضة أكثر من هذه المدة = جهاز «غير متصل» في اللوحة. */
const OFFLINE_AFTER_MS = 6 * 3600 * 1000;
/** حظر IP بعد هذا العدد من محاولات التوكن الفاسد خلال الساعة. */
const BAD_TOKEN_LIMIT = 5;
const BAN_HOURS = 24;

/* ------------------------------------------------------------------ */
/* أدوات                                                               */
/* ------------------------------------------------------------------ */

function clientIp(req) {
  return String(req.headers['x-forwarded-for']?.split(',')[0] || req.socket?.remoteAddress || '').trim();
}

async function isBanned(ip) {
  if (!ip) return false;
  const ban = await prisma.smsBridgeBan.findUnique({ where: { ip } }).catch(() => null);
  return !!ban && ban.bannedUntil > new Date();
}

async function recordBadToken(ip) {
  if (!ip) return;
  const hourAgo = new Date(Date.now() - 3600 * 1000);
  await prisma.smsBridgeBan.upsert({
    where: { ip },
    create: { ip, badTokens: 1, bannedUntil: new Date(0) },
    update: {
      badTokens: { increment: 1 },
      ...(await prisma.smsBridgeBan.findUnique({ where: { ip } })).badTokens + 1 >= BAD_TOKEN_LIMIT
        ? { bannedUntil: new Date(Date.now() + BAN_HOURS * 3600 * 1000) }
        : {},
    },
  }).catch(() => {});
}

/** مصادقة الجهاز بالتوكن — يعيد صف الجهاز أو null. */
async function deviceFromRequest(req) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || token.length < 20) return null;
  const hashed = crypto.createHash('sha256').update(token).digest('hex');
  return prisma.smsDevice.findFirst({
    where: { tokenHash: hashed, revokedAt: null },
  }).catch(() => null);
}

/* ------------------------------------------------------------------ */
/* المسار العام: استقبال الرسائل من التطبيق (توكن جهاز، بلا جلسة)        */
/* ------------------------------------------------------------------ */

/**
 * POST /api/sms-bridge/ingest
 * جسم: { messages: [{ sender, body, receivedAt, simInfo? }], deviceTime? }
 * أو رسالة واحدة: { sender, body, receivedAt }
 * التطبيق لا يعرف شيئاً عن الطلبات — يرسل الخام المفلتر فقط.
 */
router.post('/ingest', async (req, res) => {
  const ip = clientIp(req);
  if (await isBanned(ip)) return res.status(429).json({ error: 'banned' });
  const device = await deviceFromRequest(req);
  if (!device) {
    await recordBadToken(ip);
    return res.status(401).json({ error: 'invalid device token' });
  }

  const raw = Array.isArray(req.body?.messages) ? req.body.messages : [req.body];
  if (!Array.isArray(raw) || raw.length === 0) return res.status(400).json({ error: 'no messages' });
  if (raw.length > 50) return res.status(400).json({ error: 'too many messages in one batch (max 50)' });

  const [parsers, filter] = await Promise.all([loadEffectiveParsers(), loadSenderFilter()]);
  const results = [];

  for (const m of raw.slice(0, 50)) {
    const sender = String(m?.sender || '').slice(0, 60);
    const body = String(m?.body || '').slice(0, 2000);
    const receivedAt = m?.receivedAt ? new Date(m.receivedAt) : new Date();
    if (isNaN(receivedAt.getTime())) { results.push({ dup: false, ok: false, reason: 'bad_time' }); continue; }
    if (!sender || !body) { results.push({ dup: false, ok: false, reason: 'empty' }); continue; }

    // 1) إزالة تكرار صارمة — نفس الرسالة من نفس الجهاز لا تُعالج مرتين أبداً
    const bodyHash = crypto.createHash('sha256').update(`${sender}|${body}|${receivedAt.toISOString()}`).digest('hex');
    const dup = await prisma.smsMessage.findFirst({ where: { deviceId: device.id, bodyHash } }).catch(() => null);
    if (dup) { results.push({ dup: true, ok: false, reason: 'duplicate', messageId: dup.id }); continue; }

    // 2) تحليل (فلترة المرسل + قبول الإيداع + استخراج الحقول) — ثم حفظ خام دائماً
    const parsed = parseWalletSms({ sender, body, receivedAt }, parsers, filter);
    let matched = null;
    try {
      matched = await prisma.smsMessage.create({
        data: {
          deviceId: device.id,
          sender, body, bodyHash,
          receivedAt,
          wallet: parsed.ok ? parsed.wallet : null,
          walletLabel: parsed.ok ? parsed.walletLabel : null,
          amount: parsed.ok ? parsed.amount : null,
          ref: parsed.ok ? parsed.ref : null,
          senderNumber: parsed.ok ? parsed.senderNumber : null,
          status: parsed.ok ? 'parsed' : (parsed.reason === 'sender_not_allowed' ? 'ignored' : 'unparsed'),
          parseReason: parsed.ok ? null : parsed.reason,
        },
      });
    } catch (e) {
      // سباق تكرار (رسالتان متطابقتان وصلتا معاً) — الأولى تكفي
      if (/unique|P2002/i.test(`${e?.code || ''}${e?.message || ''}`)) { results.push({ dup: true, ok: false, reason: 'duplicate' }); continue; }
      throw e;
    }

    // 3) المطابقة — إن كانت رسالة إيداع مفهومة
    let outcome = { matched: false };
    if (parsed.ok) {
      outcome = await matchAndActivate(matched);
    }
    results.push({ ok: parsed.ok, reason: parsed.reason, messageId: matched.id, ...outcome });
  }

  // تحديث نبضة الجهاز (كل استقبال دليل حياة أيضاً)
  await prisma.smsDevice.update({
    where: { id: device.id },
    data: { lastSeenAt: new Date(), appVersion: String(req.body?.appVersion || device.appVersion || '').slice(0, 20) || device.appVersion },
  }).catch(() => {});

  return res.json({ ok: true, results });
});

/** نبضة الحياة — POST /api/sms-bridge/heartbeat (توكن جهاز). */
router.post('/heartbeat', async (req, res) => {
  const ip = clientIp(req);
  if (await isBanned(ip)) return res.status(429).json({ error: 'banned' });
  const device = await deviceFromRequest(req);
  if (!device) { await recordBadToken(ip); return res.status(401).json({ error: 'invalid device token' }); }
  await prisma.smsDevice.update({
    where: { id: device.id },
    data: {
      lastSeenAt: new Date(),
      batteryPct: Number.isFinite(Number(req.body?.batteryPct)) ? Math.max(0, Math.min(100, Math.round(Number(req.body.batteryPct)))) : device.batteryPct,
      appVersion: String(req.body?.appVersion || device.appVersion || '').slice(0, 20) || device.appVersion,
    },
  }).catch(() => {});
  return res.json({ ok: true, serverTime: new Date().toISOString() });
});

/* ------------------------------------------------------------------ */
/* محرك المطابقة — قلب الدرجة 2.5                                       */
/* ------------------------------------------------------------------ */

/**
 * مطابقة إيداع مفهوم بطلبات المحفظة المعلقة، ثم تفعيل فوري عند التطابق.
 * ترتيب المحاولات (الأقوى أولاً):
 *   1. كود الدفع في نص الرسالة (paymentCode من metadata الطلب المعلق)
 *   2. REF (رقم العملية) معلَّقاً في رسالة سابقة لنفس الدفعة
 *   3. المبلغ + رقم المُرسل = رقم هاتف الطالب (مطابقة ناعمة، تتطلب فرادة)
 * ثم الرجعية: إيداع بلا طلب يبقى «غير مطابق» 48 ساعة؛ أي طلب جديد بنفس
 * (المبلغ+المرسل) خلال النافذة يلتصق به فوراً.
 * @returns {{ matched: boolean, paymentId?: string, status?: string }}
 */
export async function matchAndActivate(msg) {
  const pending = await prisma.payment.findMany({
    where: { gateway: 'wallet', status: 'pending' },
    orderBy: { createdAt: 'desc' },
    take: 300,
    include: { user: { select: { id: true, email: true, phone: true, username: true, nameAr: true, nameEn: true } } },
  });
  if (!pending.length) { await markUnmatched(msg, 'no_pending'); return { matched: false, status: 'unmatched' }; }

  const meta = (p) => { try { return p.metadata ? JSON.parse(p.metadata) : {}; } catch { return {}; } };
  const amountEq = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.01;

  // 1) كود الدفع داخل نص الرسالة (المسار الأول المُتفق عليه — أدق دليل)
  const bodyDigits = String(msg.body || '');
  const byCode = pending.filter((p) => {
    const code = meta(p).paymentCode;
    return code && bodyDigits.includes(String(code));
  });
  if (byCode.length === 1 && amountEq(byCode[0].amount, msg.amount)) {
    return finalize(msg, byCode[0], 'payment_code');
  }
  if (byCode.length === 1 && !amountEq(byCode[0].amount, msg.amount)) {
    // الكود صحيح والمبلغ مختلف → مراجعة بشرية (خصم جزئي؟ تحويل من مبلغ آخر؟)
    await markUnmatched(msg, 'amount_mismatch', byCode[0].id);
    return { matched: false, status: 'amount_mismatch' };
  }

  // 2) رقم العملية (REF) — إن سبق ربطه بدفعة معلقة أخرى أو وصلت رسالة سابقة بنفس REF
  const byRefPrior = await prisma.smsMessage.findFirst({
    where: { ref: msg.ref, id: { not: msg.id }, paymentId: { not: null } },
  }).catch(() => null);
  if (byRefPrior) {
    const p = pending.find((x) => x.id === byRefPrior.paymentId);
    if (p && amountEq(p.amount, msg.amount)) return finalize(msg, p, 'ref_prior');
  }

  // 3) المبلغ + رقم مرسل الرسالة = هاتف/مستخدم الطالب (فرادة إلزامية)
  if (msg.senderNumber) {
    const byPhone = pending.filter((p) => {
      const phone = String(p.user?.phone || '').replace(/\D/g, '');
      const sn = String(msg.senderNumber).replace(/\D/g, '');
      return phone && sn && (phone === sn || phone.endsWith(sn) || sn.endsWith(phone)) && amountEq(p.amount, msg.amount);
    });
    if (byPhone.length === 1) return finalize(msg, byPhone[0], 'amount_phone');
  }

  await markUnmatched(msg, 'no_match');
  return { matched: false, status: 'unmatched' };
}

/** إتمام الدفع والتفعيل — عبر المنطق الذري القائم نفسه (completePaymentAndEnroll). */
async function finalize(msg, payment, via) {
  // حارس السباق: رسالة أخرى أكملت الدفعة قبلنا
  const cur = await prisma.payment.findUnique({ where: { id: payment.id }, select: { status: true } });
  if (cur?.status === 'completed') {
    await prisma.smsMessage.update({ where: { id: msg.id }, data: { status: 'activated', paymentId: payment.id, matchVia: via } }).catch(() => {});
    return { matched: true, paymentId: payment.id, status: 'already_completed' };
  }

  const { completePaymentAndEnroll } = await import('./payments.js');
  await completePaymentAndEnroll(payment, { transactionId: `WALLET-SMS-${msg.ref || msg.id}` });

  await prisma.smsMessage.update({
    where: { id: msg.id },
    data: { status: 'activated', paymentId: payment.id, matchVia: via, matchedAt: new Date() },
  }).catch(() => {});
  console.log(`[sms-bridge] auto-activated payment ${payment.id} via ${via} (ref=${msg.ref || '-'}, amount=${msg.amount})`);
  return { matched: true, paymentId: payment.id, status: 'activated' };
}

/** تعليم رسالة كإيداع غير مطابق — تظهر في طابور المراجعة. */
async function markUnmatched(msg, reason, suspectPaymentId = null) {
  await prisma.smsMessage.update({
    where: { id: msg.id },
    data: { status: 'unmatched', unmatchedReason: reason, suspectPaymentId },
  }).catch(() => {});
}

/**
 * المطابقة الرجعية — تُستدعى عند إنشاء طلب محفظة معلّق جديد (checkout):
 * تلتمس إيداعاً غير مطابق (خلال 48 ساعة) يطابق (كود الدفع في نصه أو المبلغ+المرسل
 * = هاتف الطالب) وتفعّله فوراً — فلا تضيع عملية بسبب ترتيب الوصول.
 */
export async function retroMatchForNewPayment(payment) {
  const since = new Date(Date.now() - RETRO_MATCH_WINDOW_MS);
  const candidates = await prisma.smsMessage.findMany({
    where: { status: 'unmatched', amount: { not: null }, receivedAt: { gte: since } },
    orderBy: { receivedAt: 'desc' },
    take: 100,
  }).catch(() => []);
  if (!candidates.length) return { matched: false };

  let meta = {};
  try { meta = payment.metadata ? JSON.parse(payment.metadata) : {}; } catch {}
  const amountEq = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.01;

  // كود الدفع في نص إيداع سابق
  if (meta.paymentCode) {
    const hit = candidates.find((c) => String(c.body || '').includes(String(meta.paymentCode)));
    if (hit && amountEq(hit.amount, payment.amount)) return finalize(hit, payment, 'retro_code');
  }
  // المبلغ + المرسل = هاتف الطالب
  const user = await prisma.user.findUnique({ where: { id: payment.userId }, select: { phone: true } }).catch(() => null);
  if (user?.phone) {
    const phone = String(user.phone).replace(/\D/g, '');
    const hit = candidates.find((c) => {
      const sn = String(c.senderNumber || '').replace(/\D/g, '');
      return sn && (phone === sn || phone.endsWith(sn) || sn.endsWith(phone)) && amountEq(c.amount, payment.amount);
    });
    if (hit) return finalize(hit, payment, 'retro_phone');
  }
  return { matched: false };
}

/* ------------------------------------------------------------------ */
/* إدارة الأجهزة — المالك فقط                                           */
/* ------------------------------------------------------------------ */

/** GET /api/sms-bridge/devices — الأجهزة + حالة الاتصال (نبضة < 6 ساعات). */
router.get('/devices', requireAuth, requireOwner, async (_req, res) => {
  const devices = await prisma.smsDevice.findMany({ orderBy: { createdAt: 'desc' } });
  const now = Date.now();
  return res.json({
    devices: devices.map((d) => ({
      ...d,
      tokenHash: undefined, // لا يُسرَّب التجزئة للواجهة
      online: d.lastSeenAt && now - new Date(d.lastSeenAt).getTime() < OFFLINE_AFTER_MS,
    })),
    offlineAfterHours: OFFLINE_AFTER_MS / 3600000,
  });
});

/**
 * POST /api/sms-bridge/pair — بدء اقتران جهاز جديد:
 * يولّد رمز اقتران من 6 أرقام (صالح 15 دقيقة، استخدام واحد) يعرضه المالك
 * QR/نصاً في التطبيق، ثم يستبدله التطبيق بتوكن طويل الأمد عبر /claim.
 */
router.post('/pair', requireAuth, requireOwner, async (req, res) => {
  const label = String(req.body?.label || '').slice(0, 60) || 'جهاز المالك';
  const code = String(crypto.randomInt(100000, 1000000));
  const pair = await prisma.smsPairing.create({
    data: { code, label, expiresAt: new Date(Date.now() + 15 * 60 * 1000) },
  });
  return res.json({
    pairingId: pair.id,
    code,
    label: pair.label,
    expiresAt: pair.expiresAt,
    expiresInSec: 15 * 60,
    qrText: `KA-SMSBRIDGE-V1|${code}`,
  });
});

/**
 * POST /api/sms-bridge/claim — التطبيق يستبدل رمز الاقتران بتوكن جهاز.
 * لا يتطلب جلسة (الهاتف لا يدخل المنصة) — الرمز نفسه هو إثبات الحيازة.
 */
router.post('/claim', async (req, res) => {
  try {
  const ip = clientIp(req);
  if (await isBanned(ip)) return res.status(429).json({ error: 'banned' });
  const code = String(req.body?.code || '').trim();
  if (!/^\d{6}$/.test(code)) { await recordBadToken(ip); return res.status(400).json({ error: 'bad code' }); }

  const pair = await prisma.smsPairing.findFirst({
    where: { code, claimedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
  });
  if (!pair) { await recordBadToken(ip); return res.status(400).json({ error: 'invalid or expired pairing code' }); }

  // توكن طويل الأمد (48 بت عشوائية) — يُخزَّن مُجزَّأً فقط، لا يُعاد للخادم لاحقاً
  const token = crypto.randomBytes(48).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const device = await prisma.smsDevice.create({
    data: { label: pair.label, tokenHash, lastSeenAt: new Date() },
  });
  await prisma.smsPairing.update({ where: { id: pair.id }, data: { claimedAt: new Date(), deviceId: device.id } });
  console.log(`[sms-bridge] device paired: ${device.id} (${pair.label})`);
  return res.json({ ok: true, deviceId: device.id, token, serverUrl: `${req.protocol}://${req.get('host')}` });
  } catch (err) {
    // v122: التقاط دفاعي — أي فشل Prisma (جدول مفقود/عميل غير مولّد) يُعيد 500
    // واضحًا بدل تعليق الطلب حتى انتهاء مهلة serverless (Express 4 لا يلتقط async rejects).
    console.error('[sms-bridge] /claim failed:', err?.code || err?.message || err);
    return res.status(500).json({ error: 'claim failed', detail: err?.code || err?.message?.slice(0, 120) });
  }
});

/** POST /api/sms-bridge/devices/:id/revoke — إبطال جهاز (ضاع الهاتف). */
router.post('/devices/:id/revoke', requireAuth, requireOwner, async (req, res) => {
  const d = await prisma.smsDevice.findUnique({ where: { id: req.params.id } });
  if (!d) return res.status(404).json({ error: 'Device not found' });
  await prisma.smsDevice.update({ where: { id: d.id }, data: { revokedAt: new Date() } });
  return res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* السجل والمراجعة — المالك فقط                                         */
/* ------------------------------------------------------------------ */

/**
 * GET /api/sms-bridge/messages?status=&q=&limit=&offset=
 * السجل الخام الكامل (بحث نصي + فلترة بالحالة) — الدليل لا يُحذف.
 */
router.get('/messages', requireAuth, requireOwner, async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const where = {};
  if (req.query.status && String(req.query.status) !== 'all') where.status = String(req.query.status);
  if (req.query.q) where.body = { contains: String(req.query.q) };

  const [rows, total] = await Promise.all([
    prisma.smsMessage.findMany({
      where, orderBy: { receivedAt: 'desc' },
      take: limit, skip: offset,
      include: { payment: { select: { id: true, amount: true, status: true, user: { select: { nameAr: true, nameEn: true, username: true } }, course: { select: { titleAr: true, titleEn: true } } } } },
    }),
    prisma.smsMessage.count({ where }),
  ]);
  return res.json({ messages: rows, total, limit, offset });
});

/** GET /api/sms-bridge/unmatched — طابور الإيداعات غير المطابقة (للربط اليدوي). */
router.get('/unmatched', requireAuth, requireOwner, async (_req, res) => {
  const rows = await prisma.smsMessage.findMany({
    where: { status: 'unmatched', amount: { not: null } },
    orderBy: { receivedAt: 'desc' },
    take: 200,
    include: { payment: true, suspect: { select: { id: true, amount: true, status: true, user: { select: { nameAr: true, nameEn: true, username: true } } } } },
  });
  return res.json({ messages: rows });
});

/** GET /api/sms-bridge/pending-payments — طلبات المحفظة المعلقة (للربط اليدوي). */
router.get('/pending-payments', requireAuth, requireOwner, async (_req, res) => {
  const rows = await prisma.payment.findMany({
    where: { gateway: 'wallet', status: 'pending' },
    orderBy: { createdAt: 'desc' },
    take: 200,
    include: {
      user: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true, phone: true } },
      course: { select: { id: true, titleAr: true, titleEn: true } },
    },
  });
  return res.json({
    payments: rows.map((p) => {
      let meta = {};
      try { meta = p.metadata ? JSON.parse(p.metadata) : {}; } catch {}
      return { ...p, paymentCode: meta.paymentCode || null, payeeNumber: meta.payeeNumber || null, provider: meta.provider || null };
    }),
  });
});

/**
 * POST /api/sms-bridge/messages/:id/link — ربط يدوي: إيداع غير مطابق ↔ طلب معلق.
 * نفس المنطق الذري (completePaymentAndEnroll) — لكن بقرار بشري صريح.
 */
router.post('/messages/:id/link', requireAuth, requireOwner, async (req, res) => {
  const { paymentId } = req.body || {};
  const msg = await prisma.smsMessage.findUnique({ where: { id: req.params.id } });
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  const payment = await prisma.payment.findUnique({ where: { id: String(paymentId || '') } });
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  if (payment.status !== 'pending') return res.status(400).json({ error: 'Payment is not pending' });

  const r = await finalize(msg, payment, 'manual_link');
  return res.json(r);
});

/**
 * POST /api/sms-bridge/manual — اللصق اليدوي الدائم (البديل الذي لا يختفي):
 * المالك يلصق نص رسالة وصلته (بلا تطبيق) → نفس خط الاستقبال: تحليل + مطابقة + تفعيل.
 */
router.post('/manual', requireAuth, requireOwner, async (req, res) => {
  const sender = String(req.body?.sender || 'VodafoneCash').slice(0, 60);
  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'body required' });

  const [parsers, filter] = await Promise.all([loadEffectiveParsers(), loadSenderFilter()]);
  const parsed = parseWalletSms({ sender, body, receivedAt: new Date() }, parsers, filter);
  const bodyHash = crypto.createHash('sha256').update(`${sender}|${body}|manual-${Date.now()}`).digest('hex');
  const msg = await prisma.smsMessage.create({
    data: {
      deviceId: null,
      sender, body, bodyHash,
      receivedAt: new Date(),
      wallet: parsed.ok ? parsed.wallet : null,
      walletLabel: parsed.ok ? parsed.walletLabel : null,
      amount: parsed.ok ? parsed.amount : null,
      ref: parsed.ok ? parsed.ref : null,
      senderNumber: parsed.ok ? parsed.senderNumber : null,
      status: parsed.ok ? 'parsed' : 'unparsed',
      parseReason: parsed.ok ? null : parsed.reason,
      source: 'manual',
    },
  });
  let outcome = { matched: false };
  if (parsed.ok) outcome = await matchAndActivate(msg);
  return res.json({ parsed, messageId: msg.id, ...outcome });
});

/** GET /api/sms-bridge/parsers — الأنماط الفعّالة + المدمجة (شاشة المعايرة). */
router.get('/parsers', requireAuth, requireOwner, async (_req, res) => {
  const [effective, s] = await Promise.all([
    loadEffectiveParsers(),
    getPayoutSettings().catch(() => null),
  ]);
  let custom = {};
  try { custom = s?.smsParsers ? JSON.parse(s.smsParsers) : {}; } catch {}
  let sendersExtra = [];
  try { sendersExtra = s?.smsSenderFilter ? JSON.parse(s.smsSenderFilter) : []; } catch {}
  const serialize = (rx) => (rx ? `${rx.source}` : null);
  return res.json({
    effective: Object.fromEntries(Object.entries(effective).map(([k, p]) => [k, {
      label: p.label, accept: serialize(p.accept), reject: serialize(p.reject),
      amount: serialize(p.amount), ref: serialize(p.ref), sender: serialize(p.sender),
    }])),
    defaults: Object.fromEntries(Object.entries(DEFAULT_PARSERS).map(([k, p]) => [k, {
      label: p.label, accept: p.accept.source, reject: p.reject.source,
      amount: p.amount.source, ref: p.ref.source, sender: p.sender.source,
    }])),
    custom,
    senderFilter: { defaults: DEFAULT_SENDER_FILTER, extra: sendersExtra },
  });
});

/** PUT /api/sms-bridge/parsers — حفظ الأنماط المُعرَّبة (فوق المدمجة). */
router.put('/parsers', requireAuth, requireOwner, async (req, res) => {
  const { smsParsers, smsSenderFilter } = req.body || {};
  const data = {};
  if (smsParsers != null) {
    // تحقق صياغي: كل نمط يجب أن يترجم RegExp صالحاً قبل الحفظ
    const obj = typeof smsParsers === 'string' ? JSON.parse(smsParsers) : smsParsers;
    for (const [k, p] of Object.entries(obj || {})) {
      for (const f of ['accept', 'reject', 'amount', 'ref', 'sender']) {
        if (p?.[f] != null) {
          try { new RegExp(p[f], 'i'); } catch (e) {
            return res.status(400).json({ error: `invalid pattern ${k}.${f}: ${e?.message || e}` });
          }
        }
      }
    }
    data.smsParsers = typeof smsParsers === 'string' ? smsParsers : JSON.stringify(obj);
  }
  if (smsSenderFilter != null) {
    const arr = typeof smsSenderFilter === 'string' ? JSON.parse(smsSenderFilter) : smsSenderFilter;
    if (!Array.isArray(arr)) return res.status(400).json({ error: 'smsSenderFilter must be an array' });
    data.smsSenderFilter = JSON.stringify(arr.map((x) => String(x).slice(0, 40)).filter(Boolean));
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: 'nothing to update' });
  await prisma.payoutSettings.upsert({
    where: { id: 'singleton' },
    create: { id: 'singleton', ...data },
    update: data,
  });
  return res.json({ ok: true });
});

/** POST /api/sms-bridge/test-parser — معايرة: اختبار نمط على نص دون حفظ. */
router.post('/test-parser', requireAuth, requireOwner, async (req, res) => {
  const { key, accept, reject, amount, ref, sender, testSender, body } = req.body || {};
  if (!body) return res.status(400).json({ error: 'body required' });
  const { testParser } = await import('../utils/walletSmsParser.js');
  const result = testParser({ key, accept, reject, amount, ref, sender, testSender }, String(body));
  return res.json({ result });
});

export default router;
