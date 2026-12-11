// v120 repro — الطالب المسجَّل بلا دفع: priceNumeric في /enrollments/me
// يُشغّل الخادم الحقيقي على SQLite ويتحقق من سلوك النهايتين.
process.env.DATABASE_URL = 'file:./dev.db';
process.env.JWT_ACCESS_SECRET = 'test-a-' + 'x'.repeat(20);
process.env.JWT_REFRESH_SECRET = 'test-b-' + 'x'.repeat(20);
process.env.NODE_ENV = 'test';

import { createServer } from 'node:http';
import bcrypt from 'bcryptjs';
import app from './src/index.js';
import prisma from './src/utils/prisma.js';

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`); }
}

async function api(port, method, path, { token, body } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

async function main() {
  // تنظيف أي بقايا تشغيل سابق (السكربت idempotent)
  await prisma.course.deleteMany({ where: { titleAr: 'مقرر مدفوع تجريبي' } });
  await prisma.user.deleteMany({ where: { email: { in: ['owner-v120@test.local', 'student-v120@test.local'] } } });

  // بذر: مالك + مقرر مدفوع + طالب مسجَّل إداريًا بلا دفع
  const owner = await prisma.user.create({
    data: {
      username: 'owner', email: 'owner-v120@test.local', passwordHash: await bcrypt.hash('Owner#123', 10),
      role: 'OWNER', nameAr: 'المالك', nameEn: 'Owner',
    },
  });
  const course = await prisma.course.create({
    data: {
      titleAr: 'مقرر مدفوع تجريبي', titleEn: 'Paid Course', descAr: 'وصف', isFree: false,
      price: 2500, priceAr: '2500 ج', priceEn: '2500 EGP', currency: 'EGP',
      teacherId: owner.id, isPublished: true,
    },
  });
  await prisma.lesson.create({
    data: { courseId: course.id, titleAr: 'درس أول', contentAr: 'محتوى', order: 1 },
  });
  const student = await prisma.user.create({
    data: {
      username: 'student1', email: 'student-v120@test.local', passwordHash: await bcrypt.hash('St#12345', 10),
      role: 'STUDENT', nameAr: 'طالب مسجل',
    },
  });
  // مسجَّل إداريًا بلا دفع — حالة البلاغ بالضبط
  await prisma.enrollment.create({ data: { studentId: student.id, courseId: course.id } });

  const server = createServer(app);
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  console.log(`server on :${port}`);

  const login = await api(port, 'POST', '/api/auth/login', { body: { username: 'student1', password: 'St#12345' } });
  check('تسجيل دخول الطالب 200', login.status === 200);
  const token = login.json?.accessToken;
  check('حصل على توكن', !!token);

  // النهاية المُصلحة: /enrollments/me يجب أن تتضمن priceNumeric + currency
  const enr = await api(port, 'GET', '/api/enrollments/me', { token });
  check('GET /enrollments/me 200', enr.status === 200);
  const c0 = enr.json?.enrollments?.[0]?.course;
  check('قائمة تسجيلاتي فيها مقرر واحد', enr.json?.enrollments?.length === 1);
  check('course.priceNumeric = 2500 (كان غائبًا — سبب اختفاء الأزرار)', c0?.priceNumeric === 2500);
  check('course.currency = EGP', c0?.currency === 'EGP');
  check('course.isFree = false', c0?.isFree === false);

  // حالة الوصول: مدفوع بلا دفع → paid:true و hasAccess:false — أساس الشريط الأحمر
  const st = await api(port, 'GET', `/api/access-codes/status/${course.id}`, { token });
  check('GET /access-codes/status 200', st.status === 200);
  check('status.paid = true', st.json?.paid === true);
  check('status.hasAccess = false (المحتوى مقفل)', st.json?.hasAccess === false);
  check('status.enrolled = true (مسجَّل إداريًا)', st.json?.enrolled === true);

  // الدروس مقفلة فعلاً للطالب غير الدافع
  const ls = await api(port, 'GET', `/api/courses/${course.id}/lessons`, { token });
  check('درس واحد مُرجَع', ls.json?.lessons?.length === 1);
  check('الدرس locked:true بلا محتوى', ls.json?.lessons?.[0]?.locked === true && ls.json?.lessons?.[0]?.content == null);

  server.close();
  await prisma.$disconnect();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
