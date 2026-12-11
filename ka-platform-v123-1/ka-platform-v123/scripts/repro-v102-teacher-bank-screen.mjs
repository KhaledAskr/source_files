#!/usr/bin/env node
/**
 * scripts/repro-v102-teacher-bank-screen.mjs — الاختبار الحي v102 (بلاغ المالك):
 *   «في شاشة بنوك الأسئلة للمعلم لا يظهر امكانية رفع بنك أسئلة أو لينك علي
 *    الدرايف كما في حالة الأدمن والمالك»
 *
 * عقد v102 (على خادم حقيقي + SQLite + ملف بنك محلي):
 *   1) تكافؤ المعلم مع الأدمن/المالك على كل نداء تفعله الشاشة الجديدة:
 *      - GET /question-bank/banks        → canManage=true (بيانات الشاشة)
 *      - POST /question-bank/source      → ربط رابط Drive/مباشر 201 («ربط الملف»)
 *      - POST /question-bank/source/file → مسار الرفع مفتوح للمعلم (NO_CLOUD
 *        بلا مفاتيح سحابية = اجتاز الحرس ولم يُمنع 403)
 *      - GET /courses?scope=manage       → مبدّل المقررات يشمل المسودات ومقررات
 *        المشاركة (v102: الشاشة تقرأ نطاق الإدارة بدل الكاتالوج المنشور حصراً)
 *   2) الأدمن والمالك نفس المسارات تعمل لهم (تكافؤ كامل).
 *   3) الحرس باقٍ: طالب 403، ومعلم بلا صلاحيات [] 403، وفرعيات v97 تُقاس
 *      (banks فقط لا يمنح حذف الأسئلة — questions تمنحه).
 *
 * التشغيل: node scripts/repro-v102-teacher-bank-screen.mjs
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import http from 'node:http';

const SERVER = '/home/z/my-project/platform/server';
const require2 = createRequire(`${SERVER}/package.json`);
const { PrismaClient } = require2('@prisma/client');
const bcrypt = require2('bcryptjs');
const XLSX = require2('xlsx');

const DB = `${SERVER}/prisma/repro-v102.db`;
if (existsSync(DB)) rmSync(DB);
if (existsSync(`${DB}-journal`)) rmSync(`${DB}-journal`);

process.env.DATABASE_URL = `file:${DB}`;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_PRIVATE_KEY;
delete process.env.GOOGLE_DRIVE_FOLDER_ID;
delete process.env.CLOUDINARY_CLOUD_NAME;
delete process.env.CLOUDINARY_API_KEY;
delete process.env.CLOUDINARY_API_SECRET;
const prisma = new PrismaClient({ datasources: { db: { url: `file:${DB}` } } });

const BASE = 'http://localhost:4152';
const FILE_PORT = 4154;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${ok ? '' : ' — ' + String(detail).slice(0, 300)}`);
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

/** رفع multipart حقيقي بنفس صيغة الواجهة (FormData + Blob) */
async function uploadFile(path, token, filename, buffer, fields = {}) {
  const fd = new FormData();
  fd.append('file', new Blob([buffer]), filename);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const r = await fetch(`${BASE}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  let data = null;
  try { data = await r.json(); } catch { /* بلا جسم */ }
  return { status: r.status, data };
}

const login = (u, p) => req('POST', '/api/auth/login', null, { username: u, password: p });

// ── ملف بنك محلي (صيغة v101: كل خيار في عمود مستقل) يُخدَم عبر http ──
function bankBuffer(bankTag, rows) {
  const aoa = [['type', 'text', 'points', 'option1', 'option2', 'option3', 'option4', 'correct', 'category', 'difficulty']];
  for (const [chapter, n, prefix] of rows) {
    for (let i = 1; i <= n; i++) {
      aoa.push(['single_choice', `${prefix} — ${chapter} — سؤال ${i} (${bankTag})`, '1', 'أ', 'ب', 'ج', 'د', '1', chapter, '2']);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Bank');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

const files = {
  '/bank-t.xlsx': bankBuffer('T', [['Chapter 1', 4, 'بنك المعلم'], ['Chapter 2', 2, 'بنك المعلم']]),
  '/bank-a.xlsx': bankBuffer('A', [['Chapter 2', 2, 'بنك الأدمن']]),
  '/bank-o.xlsx': bankBuffer('O', [['Chapter 3', 3, 'بنك المالك']]),
};

function startFileServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((rq, rs) => {
      const buf = files[rq.url.split('?')[0]];
      if (!buf) { rs.writeHead(404); rs.end('no'); return; }
      rs.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length });
      rs.end(buf);
    });
    srv.listen(FILE_PORT, () => resolve(srv));
  });
}

async function bootServer() {
  const srv = spawn('node', ['src/index.js'], {
    cwd: SERVER,
    env: { ...process.env, DATABASE_URL: `file:${DB}`, PORT: '4152' },
    stdio: 'pipe',
  });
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
  // ═══ 0) دفع المخطط + خادم ملفات + بذر ═══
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

  const fileSrv = await startFileServer();

  const hash = bcrypt.hashSync('Test-1234', 8);
  const owner = await prisma.user.create({ data: { username: 'v102_owner', email: 'v102_owner@test.local', passwordHash: hash, role: 'OWNER', nameAr: 'المالك' } });
  const admin = await prisma.user.create({ data: { username: 'v102_admin', email: 'v102_admin@test.local', passwordHash: hash, role: 'ADMIN', nameAr: 'الأدمن', ownerId: owner.id, permissions: JSON.stringify(['manage_courses']) } });
  const teacher = await prisma.user.create({ data: { username: 'v102_teacher', email: 'v102_teacher@test.local', passwordHash: hash, role: 'TEACHER', nameAr: 'المعلم الكامل', createdByAdminId: admin.id } });
  const noPerm = await prisma.user.create({ data: { username: 'v102_noperm', email: 'v102_noperm@test.local', passwordHash: hash, role: 'TEACHER', nameAr: 'معلم بلا صلاحيات', createdByAdminId: admin.id, permissions: '[]' } });
  const banksOnly = await prisma.user.create({ data: { username: 'v102_bankonly', email: 'v102_bankonly@test.local', passwordHash: hash, role: 'TEACHER', nameAr: 'فرعية بنوك فقط', createdByAdminId: admin.id, permissions: JSON.stringify(['teach_questionbank/banks']) } });
  const questionsOnly = await prisma.user.create({ data: { username: 'v102_qonly', email: 'v102_qonly@test.local', passwordHash: hash, role: 'TEACHER', nameAr: 'فرعية أسئلة فقط', createdByAdminId: admin.id, permissions: JSON.stringify(['teach_questionbank/questions']) } });
  const coteacher = await prisma.user.create({ data: { username: 'v102_coteacher', email: 'v102_coteacher@test.local', passwordHash: hash, role: 'TEACHER', nameAr: 'معلم مشارك', createdByAdminId: admin.id } });
  const student = await prisma.user.create({ data: { username: 'v102_student', email: 'v102_student@test.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب' } });

  // مقرر المعلم الأساسي — منشور + مقرر مسودة (يشملهما scope=manage حصراً)
  const course = await prisma.course.create({ data: { titleAr: 'مقرر v102 المنشور', titleEn: 'v102 published', descAr: 'وصف', descEn: 'd', isPublished: true, isFree: true, teacherId: teacher.id } });
  const draft = await prisma.course.create({ data: { titleAr: 'مقرر v102 مسودة', titleEn: 'v102 draft', descAr: 'وصف', descEn: 'd', isPublished: false, isFree: true, teacherId: teacher.id } });
  // مقرر المشاركة: المعلم المشارك عضو CourseTeacher
  const shared = await prisma.course.create({ data: { titleAr: 'مقرر المشاركة', titleEn: 'shared', descAr: 'وصف', descEn: 'd', isPublished: true, isFree: true, teacherId: teacher.id } });
  await prisma.courseTeacher.create({ data: { courseId: shared.id, teacherId: coteacher.id } });
  // مدرسا الفرعيات (T13–T15) عضوان في المقرر نفسه كي يختبر الحرس الصلاحي لا حرس الطاقم
  await prisma.courseTeacher.create({ data: { courseId: course.id, teacherId: banksOnly.id } });
  await prisma.courseTeacher.create({ data: { courseId: course.id, teacherId: questionsOnly.id } });
  await prisma.enrollment.create({ data: { studentId: student.id, courseId: course.id } });

  let { srv } = await bootServer();
  const ownerT = (await login('v102_owner', 'Test-1234')).data.accessToken;
  const adminT = (await login('v102_admin', 'Test-1234')).data.accessToken;
  const teacherT = (await login('v102_teacher', 'Test-1234')).data.accessToken;
  const noPermT = (await login('v102_noperm', 'Test-1234')).data.accessToken;
  const banksOnlyT = (await login('v102_bankonly', 'Test-1234')).data.accessToken;
  const qOnlyT = (await login('v102_qonly', 'Test-1234')).data.accessToken;
  const coT = (await login('v102_coteacher', 'Test-1234')).data.accessToken;
  const studentT = (await login('v102_student', 'Test-1234')).data.accessToken;

  const C = `/api/courses/${course.id}`;

  // ═══ 1) بيانات الشاشة للمعلم — نفس نداءات شاشة الأدمن/المالك ═══
  const b0 = await req('GET', `${C}/question-bank/banks`, teacherT);
  check('T01 المعلم يقرأ شاشة البنك: canManage=true وقائمة فارغة قبل الربط',
    b0.status === 200 && b0.data?.canManage === true && Array.isArray(b0.data?.banks), JSON.stringify(b0.data));

  // v102 — مبدّل المقررات يقرأ scope=manage: يشمل مسودة المعلم + مقرر المشاركة للمعلم المشارك
  const mgT = await req('GET', '/api/courses?scope=manage', teacherT);
  const mgIds = (mgT.data?.courses || []).map(c => c.id);
  check('T02 scope=manage للمعلم: مقرره المنشور والمسودة كلاهما ظاهران (كان الكاتالوج يخفي المسودة)',
    mgT.status === 200 && mgIds.includes(course.id) && mgIds.includes(draft.id), JSON.stringify({ n: mgIds.length }));

  const mgCo = await req('GET', '/api/courses?scope=manage', coT);
  check('T03 المعلم المشارك يرى مقرر المشاركة في المبدّل (teachers[] في formatCourse)',
    mgCo.status === 200 && (mgCo.data?.courses || []).some(c => c.id === shared.id), JSON.stringify((mgCo.data?.courses || []).map(c => c.title?.ar)));

  // ═══ 2) «ربط الملف» — رابط Drive/مباشر — بالمعلم ═══
  const l1 = await req('POST', `${C}/question-bank/source`, teacherT, { url: `http://localhost:${FILE_PORT}/bank-t.xlsx`, name: 'بنك المعلم الأساسي' });
  check('T04 المعلم يربط بنكاً برابط مباشر: 201 ومفتاحه main وtotal=6',
    l1.status === 201 && l1.data?.bank?.key === 'main' && l1.data?.total === 6, JSON.stringify(l1.data));

  const b1 = await req('GET', `${C}/question-bank/banks`, teacherT);
  check('T05 بعد الربط: شاشة المعلم تُظهر البنك باسمه ورابطه الأصلي وحالته ready',
    b1.data?.banks?.length === 1 && b1.data?.banks?.[0]?.originalUrl?.includes('/bank-t.xlsx') && b1.data?.banks?.[0]?.status === 'ready', JSON.stringify(b1.data?.banks));

  // ═══ 3) مسار الرفع السحابي مفتوح للمعلم (يُجرب إضافة بنك برفع ملف) ═══
  const up = await uploadFile(`${C}/question-bank/source/file`, teacherT, 'bank-a.xlsx', files['/bank-a.xlsx'], { name: 'بنك مرفوع' });
  // بلا مفاتيح Cloudinary: NO_CLOUD (400) — دليل أن الحرس مرّ به (403 كانت تعني منعاً)
  check('T06 رفع ملف بالمعلم: يبلغ مُخزّن السحابة وليس حرس الصلاحيات (NO_CLOUD وليس 403)',
    up.status === 400 && up.data?.code === 'NO_CLOUD', JSON.stringify(up.data));

  // ═══ 4) تكافؤ الأدمن والمالك على المسارات نفسها ═══
  const l2 = await req('POST', `${C}/question-bank/source`, adminT, { url: `http://localhost:${FILE_PORT}/bank-a.xlsx`, name: 'بنك الأدمن' });
  check('T07 الأدمن يربط بنكاً ثانياً للمقرر نفسه: 201 بمفتاح ≠ main',
    l2.status === 201 && l2.data?.bank?.key && l2.data?.bank?.key !== 'main', JSON.stringify(l2.data));
  const adminKey = l2.data?.bank?.key;

  const l3 = await req('POST', `${C}/question-bank/source`, ownerT, { url: `http://localhost:${FILE_PORT}/bank-o.xlsx`, name: 'بنك المالك' });
  check('T08 المالك يربط بنكاً ثالثاً: 201', l3.status === 201 && l3.data?.total === 3, JSON.stringify(l3.data));

  const b2 = await req('GET', `${C}/question-bank/banks`, teacherT);
  check('T09 شاشة المعلم ترى البنوك الثلاثة (الروابط والأسماء) كالأدمن/المالك',
    b2.data?.banks?.length === 3 && b2.data?.banks?.every(b => b.originalUrl && b.status === 'ready'), JSON.stringify(b2.data?.banks?.map(b => b.name)));

  // ═══ 5) معاينة الأسئلة وسحب الاختبار — تعمل بالمعلم ═══
  const q1 = await req('GET', `${C}/question-bank/questions?page=1&pageSize=50`, teacherT);
  check('T10 معاينة أسئلة البنك للمعلم: filtered=11 (6+2+3)',
    q1.status === 200 && q1.data?.filtered === 11, JSON.stringify({ f: q1.data?.filtered }));

  // ═══ 6) الحرس باقٍ بالفرعيات (v97) — لا انفتاح عام ═══
  const sAdd = await req('POST', `${C}/question-bank/source`, studentT, { url: `http://localhost:${FILE_PORT}/bank-t.xlsx` });
  check('T11 الطالب لا يضيف بنكاً: 403', sAdd.status === 403, JSON.stringify({ s: sAdd.status }));

  const np = await req('POST', `${C}/question-bank/source`, noPermT, { url: `http://localhost:${FILE_PORT}/bank-t.xlsx` });
  check('T12 معلم بلا صلاحيات []: 403 (الربط محكوم بالصلاحيات)', np.status === 403, JSON.stringify({ s: np.status }));

  // فرعية v97: banks فقط → الربط يمر، وحذف الأسئلة لا يمر؛ questions فقط → العكس
  const bo = await req('POST', `${C}/question-bank/source`, banksOnlyT, { url: `http://localhost:${FILE_PORT}/bank-t.xlsx` });
  check('T13 معلم بفرعية teach_questionbank/banks فقط: الربط يمر 201 (طاقم المقرر)', bo.status === 201, JSON.stringify({ s: bo.status, d: bo.data }));

  const qRow = q1.data.questions.find(q => q.bank === 'main');
  const boDel = await req('DELETE', `${C}/question-bank/questions/${encodeURIComponent(qRow.id)}?bank=main`, banksOnlyT);
  check('T14 فرعية banks وحدها لا تسمح بحذف الأسئلة: 403', boDel.status === 403, JSON.stringify({ s: boDel.status }));

  const qoDel = await req('DELETE', `${C}/question-bank/questions/${encodeURIComponent(qRow.id)}?bank=main`, qOnlyT);
  check('T15 فرعية teach_questionbank/questions تسمح بحذف السؤال: 200', qoDel.status === 200, JSON.stringify(qoDel.data));

  const qRest = await req('POST', `${C}/question-bank/questions/${encodeURIComponent(qRow.id)}/restore?bank=main`, teacherT);
  check('T16 المعلم الكامل يستعيد السؤال المحذوف: 200', qRest.status === 200, JSON.stringify(qRest.data));

  // ═══ 7) حذف بنك بالمعلم — نفس إدارة الأدمن/المالك ═══
  const dAll = await req('DELETE', `${C}/question-bank/source?bank=${adminKey}`, teacherT);
  const b3 = await req('GET', `${C}/question-bank/banks`, teacherT);
  // أربعة بنوك قبل الحذف (main + أدمن + مالك + بنك T13) — يبقى ثلاثة
  check('T17 المعلم يحذف بنكاً من المنصة (الملف الأصلي لا يُمس): بقي ثلاثة من أربعة',
    dAll.status === 200 && b3.data?.banks?.length === 3 && !b3.data?.banks?.some(b => b.key === adminKey), JSON.stringify({ s: dAll.status, n: b3.data?.banks?.length }));

  // ═══ الخلاصة ═══
  const failed = results.filter(r => !r.ok);
  console.log('\n═══════ الخلاصة ═══════');
  console.log(`نجح ${results.length - failed.length}/${results.length}`);
  if (failed.length) {
    console.log('الفاشل:');
    for (const f of failed) console.log(` - ${f.name} :: ${f.detail}`);
  }

  srv.kill('SIGTERM');
  fileSrv.close();
  await prisma.$disconnect();
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
