#!/usr/bin/env node
// test-v96-tdz.mjs — حارس v96: لا استخدام قبل التصريح لـ TEACHER_PERMS في AdminDashboard (TDZ)
// الخلفية: منذ v93 كان emptyTF يستخدم [...TEACHER_PERMS] قبل التصريح عنه في نفس
// النطاق → «Cannot access 'TEACHER_PERMS' before initialization» عند أول رسم
// للوحة (يظهر مضغوطاً كـ «Cannot access 'Rt' before initialization»).
// هذا الحارس يفشل إذا عاد الترتيب كما كان أو أُضيف استخدام مبكر جديد.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcPath = join(here, '..', '..', 'client', 'src', 'pages', 'AdminDashboard.jsx');
const src = readFileSync(srcPath, 'utf8');
const lines = src.split('\n');

let fails = 0;
const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };

const declLine = lines.findIndex(l => /^ {0,4}const TEACHER_PERMS *=/.test(l));
const declPos = declLine === -1 ? -1 : lines.slice(0, declLine + 1).join('\n').length;
const usePos = src.indexOf('permissions: [...TEACHER_PERMS]');

ok(declLine !== -1, 'تعريف TEACHER_PERMS موجود');
ok(usePos !== -1, 'الاستخدام في emptyTF موجود');
ok(declPos !== -1 && usePos !== -1 && declPos < usePos,
   `التعريف (سطر ${declLine + 1}) قبل الاستخدام (سطر ${usePos === -1 ? '?' : src.slice(0, usePos).split('\n').length}) — لا TDZ`);

// حارس مزدوج: لا أي استخدام فعلي لـ TEACHER_PERMS قبل سطر التعريف (يتجاهل التعليقات)
let early = -1;
for (let i = 0; i < declLine; i++) {
  const t = lines[i].trim();
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
  if (lines[i].includes('TEACHER_PERMS')) { early = i + 1; break; }
}
ok(early === -1,
   `لا استخدام لـ TEACHER_PERMS قبل سطر التعريف (${declLine + 1})` +
   (early !== -1 ? ` — وُجد مبكراً في السطر ${early}` : ''));

ok(src.includes('FIX (v96)'), 'علامة الإصلاح FIX (v96) موجودة');

if (fails) { console.log(`فشل حارس v96 (${fails})`); process.exit(1); }
console.log('حارس v96 سليم — TEACHER_PERMS معرّف قبل كل استخداماته');
