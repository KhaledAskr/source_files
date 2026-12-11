#!/usr/bin/env node
/**
 * scripts/repro-v100-bulk-delete.mjs — الاختبار الحي v100 (بلاغ المالك):
 *   «في شاشة الملك والأدمن لا يوجد حذف جماعي سواء للطلبة أو المقررات أو
 *    المدرسين. المطلوب إمكانية الحذف الجماعي للمدرسين والطلبة والمقررات
 *    من شاشة المالك والأدمن».
 *
 * العقد v100 (يُختبر هنا على خادم حقيقي + SQLite):
 *   1) POST /users/teachers/bulk-delete — حذف جماعي للمدرسين {ids}/{all}
 *      بحذف ناعم: يختفيون من القائمة ويظهرون في الأرشيف (/users/trash)
 *      والاستعادة بالتشكبوكس تعيدهم — نفس عقد v84 للطلبة.
 *   2) الحذف الجماعي للطلبة (v84) يبقى يعمل كما كان — لا كسر للعقد القديم.
 *   3) POST /courses/bulk-delete — حذف جماعي للمقررات {ids}/{all} بحذف
 *      ناعم: يختفون من إدارة المقررات ويظهرون في /courses/trash،
 *      والاستعادة المخصصة بالتشكبوكس تعيد المحدد فقط.
 *   4) المكرر/المؤرشف مسبقاً/الوهمي → skipped بلا فشل كلي.
 *   5) البوابات الخادمية: أدمن بلا delete_teachers ← 403 للمدرسين،
 *      أدمن بلا manage_courses/create_courses ← 403 للمقررات،
 *      والمعلم ممنوع من النقاطين (البلاغ طلب المالك والأدمن حصراً).
 *   6) النطاقات: أدمن المدرسين يحذف من أنشأه + المسجلون ذاتياً فقط
 *      (مطابق قائمة المدرسين)، وأدمن المقررات بلا الرئيسي يحذف مقررات
 *      معلميه حصراً — الخارج عن النطاق skipped.
 *
 * التشغيل: node scripts/repro-v100-bulk-delete.mjs
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

const SERVER = '/home/z/my-project/platform/server';
const require2 = createRequire(`${SERVER}/package.json`);
const { PrismaClient } = require2('@prisma/client');
const bcrypt = require2('bcryptjs');

const DB = `${SERVER}/prisma/repro-v100.db`;
if (existsSync(DB)) rmSync(DB);
if (existsSync(`${DB}-journal`)) rmSync(`${DB}-journal`);

process.env.DATABASE_URL = `file:${DB}`;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_PRIVATE_KEY;
delete process.env.GOOGLE_DRIVE_FOLDER_ID;
const prisma = new PrismaClient({ datasources: { db: { url: `file:${DB}` } } });

const BASE = 'http://localhost:4170';
const PORT = '4170';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${ok ? '' : ' — ' + String(detail).slice(0, 400)}`);
}

async function req(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { /* بلا جسم */ }
  return { status: r.status, data };
}
const login = (u, p) => req('POST', '/api/auth/login', null, { username: u, password: p });

async function bootServer() {
  const srv = spawn('node', ['src/index.js'], {
    cwd: SERVER,
    env: { ...process.env, DATABASE_URL: `file:${DB}`, PORT },
    stdio: 'pipe',
  });
  globalThis.__v100srv = srv;
  let srvOut = '';
  srv.stdout.on('data', (d) => (srvOut += d));
  srv.stderr.on('data', (d) => (srvOut += d));
  for (let i = 0; i < 40; i += 1) {
    try { const h = await fetch(`${BASE}/api/health`); if (h.ok) return { srv, srvOut }; } catch { /* لم يجهز */ }
    await sleep(300);
  }
  throw new Error('server did not start: ' + srvOut.slice(-800));
}

async function main() {
  // ═══ 0) دفع المخطط + بذر ═══
  const push = spawn('npx', ['prisma', 'db', 'push'], {
    cwd: SERVER,
    env: { ...process.env, DATABASE_URL: `file:${DB}` },
    stdio: 'pipe',
  });
  await new Promise((res, rej) => {
    let out = '';
    push.stdout.on('data', (d) => (out += d));
    push.stderr.on('data', (d) => (out += d));
    push.on('exit', (c) => (c === 0 ? res() : rej(new Error('db push failed: ' + out.slice(-400)))));
  });

  const hash = bcrypt.hashSync('Test-1234', 8);
  const owner = await prisma.user.create({ data: { username: 'v100_owner', email: 'v100_o@t.local', passwordHash: hash, role: 'OWNER', nameAr: 'المالك' } });
  const adminA = await prisma.user.create({ data: { username: 'v100_admin_a', email: 'v100_aa@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن مدرسين', ownerId: owner.id, permissions: JSON.stringify(['manage_teachers']) } });
  const adminB = await prisma.user.create({ data: { username: 'v100_admin_b', email: 'v100_ab@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن طلبة فقط', ownerId: owner.id, permissions: JSON.stringify(['manage_students']) } });
  const adminC = await prisma.user.create({ data: { username: 'v100_admin_c', email: 'v100_ac@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن مقررات كامل', ownerId: owner.id, permissions: JSON.stringify(['manage_courses']) } });
  const adminD = await prisma.user.create({ data: { username: 'v100_admin_d', email: 'v100_ad@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن مقررات فرعي', ownerId: owner.id, permissions: JSON.stringify(['manage_courses/create_courses']) } });

  // مدرسون: اثنان لأدمنA، واحد لأدمنB (خارج نطاق أدمنA)، واحد مسجل ذاتياً (null)
  const t1 = await prisma.user.create({ data: { username: 'v100_t1', email: 'v100_t1@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس واحد', subjectAr: 'رياضيات', createdByAdminId: adminA.id } });
  const t2 = await prisma.user.create({ data: { username: 'v100_t2', email: 'v100_t2@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس اثنان', subjectAr: 'فيزياء', createdByAdminId: adminA.id } });
  const t3 = await prisma.user.create({ data: { username: 'v100_t3', email: 'v100_t3@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس أدمن آخر', subjectAr: 'كيمياء', createdByAdminId: adminB.id } });
  const t4 = await prisma.user.create({ data: { username: 'v100_t4', email: 'v100_t4@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس ذاتي', subjectAr: 'أحياء', createdByAdminId: null } });
  const t5 = await prisma.user.create({ data: { username: 'v100_t5', email: 'v100_t5@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس خامس', subjectAr: 'حاسب', createdByAdminId: adminA.id } });

  const s1 = await prisma.user.create({ data: { username: 'v100_s1', email: 'v100_s1@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب v100', createdByAdminId: adminA.id } });
  const teacherLogin = await (async () => {
    // معلم بكلمة مرور للتحقق من منع دور المعلم من النقاطين
    const u = await prisma.user.create({ data: { username: 'v100_teacher_login', email: 'v100_tl@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'معلم دخول', subjectAr: 'هندسة', createdByAdminId: adminA.id } });
    return u;
  })();

  // مقررات: c1+c2 لمدرس أدمنA، c3 لمدرس أدمنB، c4 لمدرس أدمنD
  const c1 = await prisma.course.create({ data: { titleAr: 'مقرر أ', titleEn: 'Course A', descAr: 'وصف', teacherId: t1.id, isFree: true, level: 'BEGINNER' } });
  const c2 = await prisma.course.create({ data: { titleAr: 'مقرر ب', titleEn: 'Course B', descAr: 'وصف', teacherId: t2.id, isFree: true, level: 'BEGINNER' } });
  const c3 = await prisma.course.create({ data: { titleAr: 'مقرر ج', titleEn: 'Course C', descAr: 'وصف', teacherId: t3.id, isFree: true, level: 'BEGINNER' } });
  const tD = await prisma.user.create({ data: { username: 'v100_td', email: 'v100_td@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس أدمن د', subjectAr: 'فلك', createdByAdminId: adminD.id } });
  const c4 = await prisma.course.create({ data: { titleAr: 'مقرر د', titleEn: 'Course D', descAr: 'وصف', teacherId: tD.id, isFree: true, level: 'BEGINNER' } });
  await prisma.lesson.create({ data: { courseId: c1.id, titleAr: 'درس أ١', titleEn: 'A1', order: 1 } });
  await prisma.enrollment.create({ data: { studentId: s1.id, courseId: c1.id } });

  const { srv } = await bootServer();

  // ═══ 1) المالك: حذف جماعي للمدرسين بالتشكبوكس ═══
  const ownerLogin = await login('v100_owner', 'Test-1234');
  const ownerT = ownerLogin.data.accessToken;
  check('T01 دخول المالك', ownerLogin.status === 200 && !!ownerT, JSON.stringify(ownerLogin.data).slice(0, 120));

  const bdT = await req('POST', '/api/users/teachers/bulk-delete', ownerT, { ids: [t1.id, t2.id, 'ghost-id'] });
  check('T02 حذف جماعي للمدرسين {ids}: trashed=2 والوهمي skipped',
    bdT.status === 200 && bdT.data.trashed === 2 && (bdT.data.skipped || []).some((x) => x.id === 'ghost-id'),
    JSON.stringify(bdT.data));

  const tList1 = await req('GET', '/api/users?role=TEACHER', ownerT);
  const tListUsernames = (tList1.data.users || []).map((u) => u.username);
  check('T03 المدرسون المحذوفون اختفوا من قائمة المدرسين',
    tList1.status === 200 && !tListUsernames.includes('v100_t1') && !tListUsernames.includes('v100_t2') && tListUsernames.includes('v100_t3'),
    JSON.stringify(tListUsernames));

  const trashT = await req('GET', '/api/users/trash', ownerT);
  const trashUsernames = (trashT.data.trash || []).map((r) => r.username);
  check('T04 المدرسون المحذوفون جماعياً في الأرشيف (سلة v99 الموحدة)',
    trashT.status === 200 && trashUsernames.includes('v100_t1') && trashUsernames.includes('v100_t2'),
    JSON.stringify(trashUsernames));

  const restoreT = await req('POST', '/api/users/trash/restore', ownerT, { ids: [t1.id] });
  const tList2 = await req('GET', '/api/users?role=TEACHER', ownerT);
  check('T05 استعادة المدرس بالتشكبوكس تعيده للقائمة (والآخر يبقى بالأرشيف)',
    restoreT.status === 200 && restoreT.data.restored === 1
      && (tList2.data.users || []).some((u) => u.username === 'v100_t1')
      && !(tList2.data.users || []).some((u) => u.username === 'v100_t2'),
    JSON.stringify({ r: restoreT.data, l: (tList2.data.users || []).map((u) => u.username) }));

  // ═══ 2) عقد v84 القديم سليم: الحذف الجماعي للطلبة ═══
  const bdS = await req('POST', '/api/users/bulk-delete', ownerT, { ids: [s1.id] });
  check('T06 الحذف الجماعي للطلبة (v84) يعمل كما كان: trashed=1',
    bdS.status === 200 && bdS.data.trashed === 1, JSON.stringify(bdS.data));

  // ═══ 3) حذف جماعي «كل المدرسين» (all=true) + نطاق المالك ═══
  const bdTAll = await req('POST', '/api/users/teachers/bulk-delete', ownerT, { all: true });
  check('T07 {all:true} يحذف كل المدرسين الأحياء في نطاق المالك (t1..t5 الأحياء)',
    bdTAll.status === 200 && bdTAll.data.trashed >= 4, JSON.stringify(bdTAll.data));
  const tList3 = await req('GET', '/api/users?role=TEACHER', ownerT);
  check('T08 قائمة المدرسين فارغة بعد {all:true}',
    tList3.status === 200 && (tList3.data.users || []).length === 0,
    JSON.stringify((tList3.data.users || []).map((u) => u.username)));

  // ═══ 4) المالك: حذف جماعي للمقررات بالتشكبوكس ═══
  const bdC = await req('POST', '/api/courses/bulk-delete', ownerT, { ids: [c1.id, c3.id, 'ghost-course'] });
  check('T09 حذف جماعي للمقررات {ids}: archived=2 والوهمي skipped',
    bdC.status === 200 && bdC.data.archived === 2 && (bdC.data.skipped || []).some((x) => x.id === 'ghost-course'),
    JSON.stringify(bdC.data));

  const manage1 = await req('GET', '/api/courses?scope=manage', ownerT);
  const manageIds = (manage1.data.courses || []).map((c) => c.id);
  check('T10 المقررات المحذوفة جماعياً اختفت من إدارة المقررات',
    manage1.status === 200 && !manageIds.includes(c1.id) && !manageIds.includes(c3.id) && manageIds.includes(c2.id) && manageIds.includes(c4.id),
    JSON.stringify(manageIds));

  const cTrash1 = await req('GET', '/api/courses/trash', ownerT);
  const cTrashIds = (cTrash1.data.trash || []).map((r) => r.id);
  check('T11 المقررات المحذوفة جماعياً في أرشيف المقررات بعدّاداتها',
    cTrash1.status === 200 && cTrashIds.includes(c1.id) && cTrashIds.includes(c3.id)
      && (cTrash1.data.trash || []).find((r) => r.id === c1.id)?.counts?.lessons === 1,
    JSON.stringify(cTrash1.data).slice(0, 400));

  const restoreC = await req('POST', '/api/courses/trash/restore', ownerT, { ids: [c1.id] });
  const manage2 = await req('GET', '/api/courses?scope=manage', ownerT);
  check('T12 استعادة المقرر بالتشكبوكس تعيده لإدارة المقررات (والآخر يبقى بالأرشيف)',
    restoreC.status === 200 && restoreC.data.restored === 1
      && (manage2.data.courses || []).some((c) => c.id === c1.id)
      && !(manage2.data.courses || []).some((c) => c.id === c3.id),
    JSON.stringify({ r: restoreC.data, l: (manage2.data.courses || []).map((c) => c.id) }));

  // التسجيل الدرس بعد الاستعادة سليمان (عقد v99)
  const enrCheck = await prisma.enrollment.findFirst({ where: { studentId: s1.id, courseId: c1.id } });
  const lessonCheck = await prisma.lesson.findFirst({ where: { courseId: c1.id } });
  check('T13 علاقات المقرر المستعاد سليمة (تسجيل + درس)',
    !!enrCheck && !!lessonCheck, JSON.stringify({ e: !!enrCheck, l: !!lessonCheck }));

  // ═══ 5) المكرر/المؤرشف مسبقاً → skipped ═══
  const bdCAgain = await req('POST', '/api/courses/bulk-delete', ownerT, { ids: [c3.id, c2.id] });
  check('T14 دفعة ثانية: المؤرشف مسبقاً skipped والحي archived',
    bdCAgain.status === 200 && bdCAgain.data.archived === 1 && (bdCAgain.data.skipped || []).some((x) => x.id === c3.id),
    JSON.stringify(bdCAgain.data));

  const bdCAll = await req('POST', '/api/courses/bulk-delete', ownerT, { all: true });
  check('T15 {all:true} للمقررات: الأحياء فقط تؤرشف (c1+c4) والمؤرشف مسبقاً خارج النطاق أصلاً',
    bdCAll.status === 200 && bdCAll.data.archived === 2 && (bdCAll.data.skipped || []).length === 0,
    JSON.stringify(bdCAll.data));

  // ═══ 6) بوابات الأدمن: المدرسون ═══
  const adminALogin = await login('v100_admin_a', 'Test-1234');
  const adminAT = adminALogin.data.accessToken;
  const adminBLogin = await login('v100_admin_b', 'Test-1234');
  const adminBT = adminBLogin.data.accessToken;

  const bdTNoPerm = await req('POST', '/api/users/teachers/bulk-delete', adminBT, { ids: [t3.id] });
  check('T16 أدمن بلا delete_teachers ممنوع من حذف المدرسين جماعاً (403)',
    bdTNoPerm.status === 403, JSON.stringify(bdTNoPerm.data));

  // استعادة كل المدرسين أولاً كي يختبر النطاق على أحياء
  await req('POST', '/api/users/trash/restore', ownerT, { all: true });
  const bdTScope = await req('POST', '/api/users/teachers/bulk-delete', adminAT, { ids: [t3.id, t4.id, 'ghost-x'] });
  const bdTScopeUsernames = (bdTScope.data && bdTScope.data.skipped || []).map((x) => x.id);
  check('T17 أدمن مدرسين: خارج نطاقه (مدرس أدمن آخر) skipped والذاتي في النطاق trashed',
    bdTScope.status === 200 && bdTScope.data.trashed === 1 && bdTScopeUsernames.includes(t3.id) && bdTScopeUsernames.includes('ghost-x'),
    JSON.stringify(bdTScope.data));

  // ═══ 7) بوابات الأدمن: المقررات ═══
  const adminCLogin = await login('v100_admin_c', 'Test-1234');
  const adminCT = adminCLogin.data.accessToken;
  const adminDLogin = await login('v100_admin_d', 'Test-1234');
  const adminDT = adminDLogin.data.accessToken;

  const bdCNoPerm = await req('POST', '/api/courses/bulk-delete', adminBT, { ids: [c4.id] });
  check('T18 أدمن بلا manage_courses/create_courses ممنوع من حذف المقررات جماعاً (403)',
    bdCNoPerm.status === 403, JSON.stringify(bdCNoPerm.data));

  // أدمنD (فرعية create_courses فقط): نطاقه مقررات معلميه حصراً — c4 لمدرسه، وc1/c2 لمدرسي أدمنA
  // c1+c4 مؤرشفان من T15 (all=true) — استعادتهما أولاً لاختبار النطاق على أحياء
  await req('POST', '/api/courses/trash/restore', ownerT, { ids: [c4.id, c1.id] });
  const bdDScope = await req('POST', '/api/courses/bulk-delete', adminDT, { ids: [c4.id, c1.id, c2.id] });
  check('T19 أدمن فرعية: مقرر معلميه archived ومقررات الآخرين skipped',
    bdDScope.status === 200 && bdDScope.data.archived === 1
      && (bdDScope.data.skipped || []).some((x) => x.id === c1.id) && (bdDScope.data.skipped || []).some((x) => x.id === c2.id),
    JSON.stringify(bdDScope.data));
  await req('POST', '/api/courses/trash/restore', ownerT, { ids: [c4.id] }); // تنظيف — إعادة c4 الحي لاختبار النطاق الواسع

  // أدمنC (الرئيسي manage_courses): كل المقررات في نطاقه — c1 لا زال مؤرشفاً من T15، يُستعاد أولاً
  await req('POST', '/api/courses/trash/restore', ownerT, { ids: [c1.id] });
  const bdCScope = await req('POST', '/api/courses/bulk-delete', adminCT, { ids: [c1.id, c4.id] });
  check('T20 أدمن بالرئيسي manage_courses يحذف أي مقرر (archived=2)',
    bdCScope.status === 200 && bdCScope.data.archived === 2, JSON.stringify(bdCScope.data));
  await req('POST', '/api/courses/trash/restore', ownerT, { all: true }); // تنظيف

  // ═══ 8) المعلم ممنوع من النقاطين (البلاغ: المالك والأدمن حصراً) ═══
  const teacherAuth = await login('v100_teacher_login', 'Test-1234');
  const teacherT = teacherAuth.data.accessToken;
  const bdTTeacher = await req('POST', '/api/users/teachers/bulk-delete', teacherT, { ids: [t1.id] });
  const bdCTeacher = await req('POST', '/api/courses/bulk-delete', teacherT, { ids: [c1.id] });
  check('T21 المعلم ممنوع من النقاطين (403)',
    bdTTeacher.status === 403 && bdCTeacher.status === 403,
    JSON.stringify({ t: bdTTeacher.status, c: bdCTeacher.status }));

  // ═══ 9) تحقق مباشر: طلب بلا ids وبلا all ← 400 ═══
  const bdBad = await req('POST', '/api/users/teachers/bulk-delete', ownerT, {});
  const bdCBad = await req('POST', '/api/courses/bulk-delete', ownerT, {});
  check('T22 طلب شارد ← 400 في النقاطين',
    bdBad.status === 400 && bdCBad.status === 400, JSON.stringify({ u: bdBad.data, c: bdCBad.data }));

  srv.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== v100 حي: ${results.length - failed.length}/${results.length} PASS ===`);
  if (failed.length) { process.exit(1); }
  process.exit(0);
}

main().catch(async (e) => {
  console.error('v100 REPRO ERROR:', e);
  globalThis.__v100srv?.kill?.();
  process.exit(1);
});
