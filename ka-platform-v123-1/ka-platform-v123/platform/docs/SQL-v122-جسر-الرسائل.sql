-- ============================================================
-- v122 — جسر الرسائل (SMS Bridge) — الدرجة 2.5 من أتمتة المحفظة
-- ============================================================
-- جداول جديدة فقط + عمودان اختياريان في PayoutSettings — لا يمسّ أي بيانات قائمة.
-- متوافق مع prisma db push وبقاعدة قائمة (SQLite/Postgres — الأنواع أدناه بصيغة
-- SQLite المتبعة في المنصة؛ على Postgres استخدموا prisma db push مباشرة).

-- 1) أجهزة أندرويد مقترنة (هاتف المالك) — التوكن يُخزَّن SHA-256 فقط
CREATE TABLE IF NOT EXISTS "SmsDevice" (
    "id"          TEXT NOT NULL PRIMARY KEY,
    "label"       TEXT NOT NULL DEFAULT 'جهاز المالك',
    "tokenHash"   TEXT NOT NULL UNIQUE,
    "lastSeenAt"  DATETIME,
    "batteryPct"  INTEGER,
    "appVersion"  TEXT,
    "createdAt"   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt"   DATETIME
);
CREATE INDEX IF NOT EXISTS "SmsDevice_revokedAt_idx" ON "SmsDevice"("revokedAt");

-- 2) رموز الاقتران (6 أرقام، 15 دقيقة، استخدام واحد)
CREATE TABLE IF NOT EXISTS "SmsPairing" (
    "id"        TEXT NOT NULL PRIMARY KEY,
    "code"      TEXT NOT NULL,
    "label"     TEXT NOT NULL DEFAULT 'جهاز المالك',
    "expiresAt" DATETIME NOT NULL,
    "claimedAt" DATETIME,
    "revokedAt" DATETIME,
    "deviceId"  TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "SmsPairing_code_idx" ON "SmsPairing"("code");
CREATE INDEX IF NOT EXISTS "SmsPairing_expiresAt_idx" ON "SmsPairing"("expiresAt");

-- 3) السجل الخام الكامل — كل رسالة وصلت (حتى المرفوضة) بنصها: الدليل لا يُحذف
CREATE TABLE IF NOT EXISTS "SmsMessage" (
    "id"               TEXT NOT NULL PRIMARY KEY,
    "deviceId"         TEXT REFERENCES "SmsDevice"("id") ON DELETE SET NULL,
    "source"           TEXT NOT NULL DEFAULT 'device',   -- device | manual
    "sender"           TEXT NOT NULL,
    "body"             TEXT NOT NULL,
    "bodyHash"         TEXT NOT NULL,                     -- SHA-256(sender|body|receivedAt)
    "receivedAt"       DATETIME NOT NULL,
    "wallet"           TEXT,
    "walletLabel"      TEXT,
    "amount"           REAL,
    "ref"              TEXT,
    "senderNumber"     TEXT,
    "status"           TEXT NOT NULL DEFAULT 'unparsed',  -- parsed|unmatched|activated|ignored|unparsed
    "parseReason"      TEXT,
    "unmatchedReason"  TEXT,
    "paymentId"        TEXT,
    "suspectPaymentId" TEXT,
    "matchVia"         TEXT,
    "matchedAt"        DATETIME,
    UNIQUE("deviceId", "bodyHash")
);
CREATE INDEX IF NOT EXISTS "SmsMessage_status_idx"    ON "SmsMessage"("status");
CREATE INDEX IF NOT EXISTS "SmsMessage_ref_idx"       ON "SmsMessage"("ref");
CREATE INDEX IF NOT EXISTS "SmsMessage_receivedAt_idx" ON "SmsMessage"("receivedAt");
CREATE INDEX IF NOT EXISTS "SmsMessage_paymentId_idx" ON "SmsMessage"("paymentId");

-- 4) حظر IP (5 محاولات توكن فاسد خلال ساعة → حظر يوم)
CREATE TABLE IF NOT EXISTS "SmsBridgeBan" (
    "ip"          TEXT NOT NULL PRIMARY KEY,
    "badTokens"   INTEGER NOT NULL DEFAULT 0,
    "bannedUntil" DATETIME NOT NULL DEFAULT '1970-01-01 00:00:00',
    "updatedAt"   DATETIME NOT NULL
);

-- 5) عمودا معايرة الأنماط في إعدادات المحرك المالي (JSON نصي)
ALTER TABLE "PayoutSettings" ADD COLUMN "smsParsers" TEXT;      -- أنماط المحلّلات فوق المدمجة
ALTER TABLE "PayoutSettings" ADD COLUMN "smsSenderFilter" TEXT; -- مرسلون إضافيون مسموحون
