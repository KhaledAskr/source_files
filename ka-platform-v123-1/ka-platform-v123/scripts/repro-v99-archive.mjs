#!/usr/bin/env node
/**
 * scripts/repro-v99-archive.mjs — الاختبار الحي v99 (بلاغ المالك):
 *   «في شاشة المالك لا يظهر المدرسين والمفروض يظهر المدرسين ويكون هناك
 *    ارشيف للمدرسين والطلبة والأدمن والمقررات يتم تخزينهم جميعاً علي الدرايف
 *    ويمكن استرجاع أي منها مخصص عن طريق تشكبوكس».
 *
 * العقد v99 (يُختبر هنا على خادم حقيقي + SQLite):
 *   1) شاشة المالك تظهر المدرسين (GET /users?role=TEACHER للمالك يعمل —
 *      والمدفون القديم في شاشة الطلاب ليس مكانهم الوحيد).
 *   2) الأرشيف الموحد للمالك: GET /users/trash يعرض المحذوف من كل الأدوار
 *      (مدرس + طالب + أدمن) مع role لكل صف.
 *   3) أرشيف المقررات: DELETE /courses/:id يتحول حذفاً ناعماً — المقرر
 *      يختفي من الكاتالوج + قوائم الطاقم + مقرراتي (الطالب) + باب التفاصيل
 *      404 + لا تسجيل ذاتي فيه، ولكنه في GET /courses/trash بعدّاداته.
 *   4) استعادة مخصصة بالتشكبوكس: POST /courses/trash/restore {ids} يعيد
 *      المحدد فقط (والمحدد خارج النطاق/الوهمي skipped) — والمقرر يعود
 *      بكامل علاقاته (دروس + تسجيلات + اختبارات) إلى كل القوائم.
 *   5) التنقية النهائية للمقررات: POST /courses/trash/purge — حذف صلب
 *      كاسكيد بعد محاولة لقطة (بلا مفاتيح Drive: أفضل جهد لا يمنع).
 *   6) لقطة Drive واعية بالدور: buildUserTrashSnapshot لمدرس يحتوي
 *      teacherScope (coursesOwned/testsBuilt) ولأدمن يحتوي adminScope
 *      (createdUsers) — تُنزَّل من /users/trash/:id/snapshot.
 *   7) رفع اللقطات الناقصة عند فتح الأرشيف: snapshotsUploaded يظهر في الرد
 *      (بلا مفاتيح Drive = 0 بأمان) — والحذف الجماعي الكبير لا يُعطَّل.
 *   8) حذف مدرس (ناعم) ثم استعادته بالتشكبوكس — يظهر في قائمة المدرسين مجدداً.
 *   9) نطاقات: أدمن محدود يرى أرشيف مقررات نطاقه فقط.
 *  10) التراجع الآمن: DELETE يعيد 409 على مؤرشف مسبقاً.
 *
 * التشغيل: node scripts/repro-v99-archive.mjs
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

const SERVER = '/home/z/my-project/platform/server';
const require2 = createRequire(`${SERVER}/package.json`);
const { PrismaClient } = require2('@prisma/client');
const bcrypt = require2('bcryptjs');

const DB = `${SERVER}/prisma/repro-v99.db`;
if (existsSync(DB)) rmSync(DB);
if (existsSync(`${DB}-journal`)) rmSync(`${DB}-journal`);

process.env.DATABASE_URL = `file:${DB}`;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_PRIVATE_KEY;
delete process.env.GOOGLE_DRIVE_FOLDER_ID;
const prisma = new PrismaClient({ datasources: { db: { url: `file:${DB}` } } });

const BASE = 'http://localhost:4169';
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
    env: { ...process.env, DATABASE_URL: `file:${DB}`, PORT: '4169' },
    stdio: 'pipe',
  });
  globalThis.__v99srv = srv;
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
  const owner = await prisma.user.create({ data: { username: 'v99_owner', email: 'v99_o@t.local', passwordHash: hash, role: 'OWNER', nameAr: 'المالك' } });
  const admin = await prisma.user.create({ data: { username: 'v99_admin', email: 'v99_a@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن محدود', ownerId: owner.id, permissions: JSON.stringify(['manage_students']) } });
  await prisma.user.create({ data: { username: 'v99_admin_full', email: 'v99_af@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن كامل', ownerId: owner.id, permissions: JSON.stringify(['manage_students', 'manage_courses']) } });

  const t1 = await prisma.user.create({ data: { username: 'v99_teacher', email: 'v99_t@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس حي', subjectAr: 'رياضيات', subjectEn: 'Math', createdByAdminId: admin.id } });
  const s1 = await prisma.user.create({ data: { username: 'v99_student', email: 'v99_s@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب حي', createdByAdminId: admin.id } });
  const s2 = await prisma.user.create({ data: { username: 'v99_student2', email: 'v99_s2@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب ثانٍ', createdByAdminId: null } });

  // مقررات: مقرر حي (للمدرس) + مقرر للأدمن الكامل (نطاق مختلف)
  const c1 = await prisma.course.create({ data: { titleAr: 'مقرر حي أ', titleEn: 'Live Course A', descAr: 'وصف أ', teacherId: t1.id, isFree: true, level: 'BEGINNER' } });
  const c2 = await prisma.course.create({ data: { titleAr: 'مقرر حي ب', titleEn: 'Live Course B', descAr: 'وصف ب', teacherId: t1.id, isFree: true, level: 'BEGINNER' } });
  const lesson1 = await prisma.lesson.create({ data: { courseId: c1.id, titleAr: 'درس أ١', titleEn: 'A1', order: 1 } });
  await prisma.enrollment.create({ data: { studentId: s1.id, courseId: c1.id } });
  await prisma.test.create({ data: { courseId: c1.id, teacherId: t1.id, titleAr: 'اختبار المقرر أ', status: 'published', durationMin: 30, passingScore: 50, attemptsLimit: 1, forceFullscreen: false } });

  // محذوفون مسبقون في السلة (للأرشيف الموحد للمالك)
  await prisma.user.create({ data: { username: 'v99_t_trashed', email: 'v99_tt@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس في الأرشيف', createdByAdminId: admin.id, deletedAt: new Date() } });
  const aTrashedSeed = await prisma.user.create({ data: { username: 'v99_a_trashed', email: 'v99_at@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'أدمن في الأرشيف', ownerId: owner.id, deletedAt: new Date() } });
  await prisma.user.create({ data: { username: 'v99_a_trashed_kid', email: 'v99_atk@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب أدمن محذوف', createdByAdminId: aTrashedSeed.id } });
  await prisma.user.create({ data: { username: 'v99_s_trashed', email: 'v99_st@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب في الأرشيف', createdByAdminId: admin.id, deletedAt: new Date() } });

  const { srv } = await bootServer();

  // ═══ 1) شاشة المالك تظهر المدرسين ═══
  const ownerLogin = await login('v99_owner', 'Test-1234');
  const ownerT = ownerLogin.data.accessToken;
  check('T01 دخول المالك', ownerLogin.status === 200 && !!ownerT, JSON.stringify(ownerLogin.data));

  const tlist = await req('GET', '/api/users?role=TEACHER', ownerT);
  check('T02 شاشة المالك تظهر المدرسين (GET /users?role=TEACHER)',
    tlist.status === 200 && (tlist.data.users || []).some((u) => u.username === 'v99_teacher'),
    JSON.stringify(tlist.data).slice(0, 200));

  // ═══ 2) الأرشيف الموحد: كل الأدوار للمالك ═══
  const trash1 = await req('GET', '/api/users/trash', ownerT);
  const roles = (trash1.data.trash || []).map((r) => r.role);
  check('T03 أرشيف الحسابات يعرض المدرس المحذوف للمالك',
    trash1.status === 200 && roles.includes('TEACHER'), JSON.stringify(trash1.data).slice(0, 300));
  check('T04 أرشيف الحسابات يعرض الأدمن المحذوف للمالك',
    trash1.status === 200 && roles.includes('ADMIN'), JSON.stringify(trash1.data).slice(0, 300));
  check('T05 أرشيف الحسابات يعرض الطالب المحذوف للمالك',
    trash1.status === 200 && roles.includes('STUDENT'), JSON.stringify(trash1.data).slice(0, 300));

  // ═══ 3) حذف مقرر ناعم + اختفاء من كل القوائم ═══
  const delC = await req('DELETE', `/api/courses/${c1.id}`, ownerT);
  check('T06 DELETE مقرر = حذف ناعم (archived:1)', delC.status === 200 && delC.data.archived === 1,
    JSON.stringify(delC.data));

  const catOwner = await req('GET', '/api/courses?scope=manage', ownerT);
  check('T07 المقرر المؤرشف يختفي من «إدارة المقررات»',
    catOwner.status === 200 && !(catOwner.data.courses || []).some((c) => c.id === c1.id) && (catOwner.data.courses || []).some((c) => c.id === c2.id),
    JSON.stringify((catOwner.data.courses || []).map((c) => c.id)));

  const detail = await req('GET', `/api/courses/${c1.id}`);
  check('T08 باب تفاصيل المقرر المؤرشف 404 COURSE_ARCHIVED',
    detail.status === 404 && detail.data?.code === 'COURSE_ARCHIVED', JSON.stringify(detail.data));

  const enrollMe = await login('v99_student', 'Test-1234');
  const studentT = enrollMe.data.accessToken;
  const me = await req('GET', '/api/enrollments/me', studentT);
  check('T09 مقرراتي للطالب تستثني المؤرشف (التسجيل يبقى بالقاعدة)',
    me.status === 200 && !(me.data.enrollments || []).some((e) => e.course?.id === c1.id),
    JSON.stringify(me.data.enrollments?.map((e) => e.course?.id)));

  const enrollTry = await req('POST', '/api/enrollments', studentT ? (await login('v99_student2', 'Test-1234')).data.accessToken : null, { courseId: c1.id });
  check('T10 لا تسجيل ذاتي في مقرر مؤرشف (402/404 — لا نجاح)',
    enrollTry.status !== 200, JSON.stringify(enrollTry.data));

  // ═══ 4) أرشيف المقررات + عدّاداته ═══
  const cTrash = await req('GET', '/api/courses/trash', ownerT);
  const row = (cTrash.data.trash || []).find((r) => r.id === c1.id);
  check('T11 أرشيف المقررات يعرض المقرر المحذوف بعدّاداته (دروس ١/اختبار ١/تسجيل ١)',
    cTrash.status === 200 && row && row.counts?.lessons === 1 && row.counts?.tests === 1 && row.counts?.enrollments === 1,
    JSON.stringify(cTrash.data).slice(0, 400));

  // ═══ 5) استعادة مخصصة بالتشكبوكس ═══
  const restore = await req('POST', '/api/courses/trash/restore', ownerT, { ids: [c1.id, 'nope-ghost'] });
  check('T12 استعادة المحدد فقط + الوهمي skipped',
    restore.status === 200 && restore.data.restored === 1 && (restore.data.skipped || []).some((x) => x.id === 'nope-ghost'),
    JSON.stringify(restore.data));

  const catBack = await req('GET', '/api/courses?scope=manage', ownerT);
  check('T13 المقرر المستعاد يعود إلى إدارة المقررات',
    catBack.status === 200 && (catBack.data.courses || []).some((c) => c.id === c1.id),
    JSON.stringify((catBack.data.courses || []).map((c) => c.id)));
  const meBack = await req('GET', '/api/enrollments/me', studentT);
  check('T14 المقرر المستعاد يعود في «مقرراتي» للطالب المسجل (التسجيل لم يُمس)',
    meBack.status === 200 && (meBack.data.enrollments || []).some((e) => e.course?.id === c1.id && (e.totalLessons || 0) >= 1),
    JSON.stringify(meBack.data.enrollments?.map((e) => ({ id: e.course?.id, tl: e.totalLessons }))));
  const detailBack = await req('GET', `/api/courses/${c1.id}`);
  check('T15 باب التفاصيل يعمل للمستعاد (دروسه ظاهرة lessonsList)',
    detailBack.status === 200 && (detailBack.data.course?.lessonsList?.length || 0) === 1,
    JSON.stringify(detailBack.data.course?.lessonsList?.length));

  // ═══ 6) تنقية نهائية للمقرر (حذف صلب بعد محاولة لقطة — بلا Drive بأمان) ═══
  await req('DELETE', `/api/courses/${c2.id}`, ownerT);
  const purge = await req('POST', '/api/courses/trash/purge', ownerT, { ids: [c2.id] });
  check('T16 تنقية مقرر نهائياً (purged:1 — اللقطة أفضل جهد بلا Drive)',
    purge.status === 200 && purge.data.purged === 1, JSON.stringify(purge.data));
  const c2Alive = await prisma.course.findUnique({ where: { id: c2.id } });
  check('T17 التنقية حذف صلب فعلاً (الصف مفقود من القاعدة)', c2Alive === null, String(c2Alive));

  // ═══ 7) حذف مدرس ناعم ثم استعادته (تشكبوكس أرشيف الحسابات) ═══
  const delT = await req('DELETE', `/api/users/${t1.id}`, ownerT);
  check('T18 حذف المدرس = نقل للأرشيف (trashed:1)', delT.status === 200 && delT.data.trashed === 1, JSON.stringify(delT.data));
  const tGone = await req('GET', '/api/users?role=TEACHER', ownerT);
  check('T19 المدرس المؤرشف يختفي من قائمة المدرسين',
    tGone.status === 200 && !(tGone.data.users || []).some((u) => u.id === t1.id),
    JSON.stringify((tGone.data.users || []).map((u) => u.username)));
  const restoreT = await req('POST', '/api/users/trash/restore', ownerT, { ids: [t1.id] });
  check('T20 استعادة المدرس بالتشكبوكس (restored:1)', restoreT.status === 200 && restoreT.data.restored === 1, JSON.stringify(restoreT.data));
  const tBack = await req('GET', '/api/users?role=TEACHER', ownerT);
  check('T21 المدرس المستعاد يظهر مجدداً في شاشة المالك',
    tBack.status === 200 && (tBack.data.users || []).some((u) => u.id === t1.id),
    JSON.stringify((tBack.data.users || []).map((u) => u.username)));

  // ═══ 8) لقطة Drive واعية بالدور (بلا مفاتيح Drive: snapshotReady=false بأمان) ═══
  const trash2 = await req('GET', '/api/users/trash', ownerT);
  const adminRow = (trash2.data.trash || []).find((r) => r.role === 'ADMIN');
  check('T22 فتح الأرشيف لا يرمي بلا Drive وsnapshotsUploaded ظاهر',
    trash2.status === 200 && typeof trash2.data.snapshotsUploaded === 'number', JSON.stringify(trash2.data).slice(0, 200));
  const aTrashed = await prisma.user.findFirst({ where: { username: 'v99_a_trashed' } });
  const snapAdmin = await req('GET', `/api/users/trash/${aTrashed.id}/snapshot`, ownerT);
  check('T23 لقطة حساب بلا مفاتيح Drive = NO_SNAPSHOT بأمان (لا انهيار)',
    snapAdmin.status === 400 && snapAdmin.data?.code === 'NO_SNAPSHOT', JSON.stringify(snapAdmin.data));

  // لقطة واعية بالدور — عبر مفتاح Drive محلي زائف؟ لا: نتحقق من بناء اللقطة مباشرة عبر الوحدة
  const { buildUserTrashSnapshot } = await import(`${SERVER}/src/utils/userTrash.js`);
  const tSnap = await buildUserTrashSnapshot(t1.id, { deletedBy: { id: owner.id, username: 'v99_owner', role: 'OWNER' } });
  check('T24 لقطة المدرس تحمل teacherScope (coursesOwned/testsBuilt)',
    tSnap.teacherScope && tSnap.teacherScope.counts?.testsBuilt >= 1 && tSnap.teacherScope.counts?.coursesOwned >= 1,
    JSON.stringify(tSnap.teacherScope?.counts));
  const aSnap = await buildUserTrashSnapshot(aTrashed.id, {});
  check('T25 لقطة الأدمن تحمل adminScope (createdUsers)',
    aSnap.adminScope && Array.isArray(aSnap.adminScope.createdUsers) && aSnap.adminScope.counts?.createdUsers >= 1,
    JSON.stringify(aSnap.adminScope?.counts));
  const kid = aSnap.adminScope?.createdUsers?.find((u) => u.username === 'v99_a_trashed_kid');
  check('T25b لقطة الأدمن تدرج أسماء من أنشأه فعلياً',
    !!kid && kid.role === 'STUDENT', JSON.stringify(aSnap.adminScope?.createdUsers?.map((u) => u.username)));

  const { buildCourseTrashSnapshot } = await import(`${SERVER}/src/utils/courseTrash.js`);
  const cSnap = await buildCourseTrashSnapshot(c1.id, {});
  check('T26 لقطة المقرر الكاملة: دروس+اختبارات+تسجيلات',
    cSnap.kind === 'ka-course-trash-snapshot' && cSnap.counts?.lessons === 1 && cSnap.counts?.tests === 1 && cSnap.counts?.enrollments === 1 && (cSnap.tests?.[0]?.questions || []) !== undefined,
    JSON.stringify(cSnap.counts));

  // ═══ 9) النطاقات: أدمن بلا manage_courses ممنوع من أرشيف المقررات، وذو الصلاحية يرى نطاقه ═══
  const adminLogin = await login('v99_admin', 'Test-1234');
  const adminT = adminLogin.data.accessToken;
  const cTrashDenied = await req('GET', '/api/courses/trash', adminT);
  check('T27 أدمن بلا manage_courses ممنوع من أرشيف المقررات (403)',
    cTrashDenied.status === 403, JSON.stringify(cTrashDenied.data));

  const adminFullLogin = await login('v99_admin_full', 'Test-1234');
  const adminFullT = adminFullLogin.data.accessToken;
  const cTrashFull = await req('GET', '/api/courses/trash', adminFullT);
  check('T28 أدمن بـ manage_courses يفتح الأرشيف (نطاقه — فارغ أو نطاقه حصراً)',
    cTrashFull.status === 200 && Array.isArray(cTrashFull.data.trash),
    JSON.stringify(cTrashFull.data).slice(0, 200));

  // ═══ 10) التراجع الآمن ═══
  const delAgain = await req('DELETE', `/api/courses/${c1.id}`, ownerT);
  const delThird = await req('DELETE', `/api/courses/${c1.id}`, ownerT);
  check('T29 حذف مؤرشف مسبقاً → 409 (رسالة الأرشيف)',
    delAgain.status === 200 && delThird.status === 409, `${delAgain.status}/${delThird.status} ${JSON.stringify(delThird.data)}`);
  await req('POST', '/api/courses/trash/restore', ownerT, { ids: [c1.id] }); // تنظيف

  // ═══ 11) عقود سابقة سليمة: سلة الحسابات v86 تعمل كما كانت (استعادة طالب) ═══
  const sTrashed = await prisma.user.findFirst({ where: { username: 'v99_s_trashed' } });
  const restoreS = await req('POST', '/api/users/trash/restore', ownerT, { ids: [sTrashed.id] });
  check('T30 استعادة طالب من الأرشيف كما في v86 (restored:1)',
    restoreS.status === 200 && restoreS.data.restored === 1, JSON.stringify(restoreS.data));

  srv.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== v99 حي: ${results.length - failed.length}/${results.length} PASS ===`);
  if (failed.length) { process.exit(1); }
  process.exit(0);
}

main().catch(async (e) => {
  console.error('v99 REPRO ERROR:', e);
  globalThis.__v99srv?.kill?.();
  process.exit(1);
});
