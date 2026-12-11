/**
 * E2E security verification — proves the critical fixes (C1/C2/C7) work:
 *   C7: paid course lessons hide videoUrl/content from guests & non-enrolled
 *   C2: direct enrollment in a paid course → 402
 *   C1: /payments/success no longer completes without gateway verification
 */
const BASE = 'http://localhost:4401';

// v4 — بقاء الأسرار خارج الشفرة: كلمات مرور عشوائية لكل تشغيل — لو شُغّل
// السكربت على قاعدة مشتركة بالخطأ يبقى الحساب بكلمة مرور لا يعرفها أحد.
const { randomBytes } = await import('node:crypto');
const OWNER_PW = 'E2e-' + randomBytes(18).toString('base64url');
const TEACHER_PW = 'Tch-' + randomBytes(18).toString('base64url');
const STUDENT_PW = 'Std-' + randomBytes(18).toString('base64url');

async function main() {
  const { start } = await import('./src/index.js');
  await new Promise(r => setTimeout(r, 3000));

  const out = [];
  const t = (name, ok, extra = '') => { out.push({ name, ok, extra }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`); };
  const jfetch = async (url, opts = {}) => {
    const r = await fetch(BASE + url, opts);
    const j = await r.json().catch(() => ({}));
    return { r, j };
  };

  // ---- 1. Owner via setup wizard ----
  const { r: rSetup, j: jSetup } = await jfetch('/api/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'e2eowner', email: 'owner@e2e.local', password: OWNER_PW,
      nameAr: 'المالك', nameEn: 'Owner',
    }),
  });
  const ownerToken = jSetup.accessToken || '';
  t('setup wizard creates owner', rSetup.status === 201 && !!ownerToken, String(rSetup.status));

  const auth = (tok) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` });

  // ---- 2. Create teacher + paid published course with a lesson that has videoUrl ----
  const { j: jTeacher } = await jfetch('/api/users', {
    method: 'POST', headers: auth(ownerToken),
    body: JSON.stringify({ username: 'e2eteacher', email: 'teacher@e2e.local', password: TEACHER_PW, role: 'TEACHER', nameAr: 'معلم', nameEn: 'Teacher' }),
  });
  t('owner creates teacher', !!jTeacher.user, jTeacher.error || '');

  const { r: rLogin, j: jLogin } = await jfetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'e2eteacher', password: TEACHER_PW }),
  });
  const teacherToken = jLogin.accessToken || '';
  t('teacher login', rLogin.status === 200 && !!teacherToken, String(rLogin.status));

  const { j: jCourse } = await jfetch('/api/courses', {
    method: 'POST', headers: auth(teacherToken),
    body: JSON.stringify({
      titleAr: 'مقرر مدفوع سري', titleEn: 'Secret Paid Course',
      descAr: 'وصف', descEn: 'desc',
      isFree: false, price: 500, currency: 'EGP', isPublished: true, level: 'BEGINNER',
    }),
  });
  const courseId = jCourse.course?.id || '';
  t('paid course created', !!courseId, jCourse.error || '');

  const { j: jLesson } = await jfetch(`/api/courses/${courseId}/lessons`, {
    method: 'POST', headers: auth(teacherToken),
    body: JSON.stringify({ titleAr: 'درس سرى', titleEn: 'Secret Lesson', contentAr: 'نص سري جداً', videoUrl: 'https://cdn.example.com/secret-video.mp4', duration: 10 }),
  });
  t('lesson with secret video created', !!jLesson.lesson, jLesson.error || '');

  // free course too
  const { j: jFree } = await jfetch('/api/courses', {
    method: 'POST', headers: auth(teacherToken),
    body: JSON.stringify({
      titleAr: 'مقرر مجاني', titleEn: 'Free Course', descAr: 'وصف', descEn: 'd',
      isFree: true, isPublished: true, level: 'BEGINNER',
    }),
  });
  const freeId = jFree.course?.id || '';
  await jfetch(`/api/courses/${freeId}/lessons`, {
    method: 'POST', headers: auth(teacherToken),
    body: JSON.stringify({ titleAr: 'درس مجاني', contentAr: 'نص مجاني', videoUrl: 'https://cdn.example.com/free.mp4', duration: 5 }),
  });

  // ---- 3. C7: guest fetches paid-course lessons → no videoUrl, no content ----
  const { j: jGuestLessons } = await jfetch(`/api/courses/${courseId}/lessons`);
  const gLesson = jGuestLessons.lessons?.[0] || {};
  t('C7: guest gets locked lessons', jGuestLessons.fullAccess === false && gLesson.locked === true, `locked=${gLesson.locked}`);
  t('C7: guest sees NO videoUrl', (gLesson.videoUrl ?? null) === null, `videoUrl=${JSON.stringify(gLesson.videoUrl)}`);
  t('C7: guest sees NO content', (gLesson.content ?? null) === null, `content=${JSON.stringify(gLesson.content)}`);

  const { j: jGuestCourse } = await jfetch(`/api/courses/${courseId}`);
  const gc = jGuestCourse.course?.lessonsList?.[0] || {};
  t('C7: course detail hides videoUrl from guest', (gc.videoUrl ?? null) === null, `videoUrl=${JSON.stringify(gc.videoUrl)}`);

  // ---- 4. Student registers → still locked ----
  const { j: jStudent } = await jfetch('/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'e2estudent', email: 's@e2e.local', password: STUDENT_PW, nameAr: 'طالب', nameEn: 'Student', role: 'STUDENT' }),
  });
  const studentToken = jStudent.accessToken || '';
  t('student registered', !!studentToken, jStudent.error || '');

  const { j: jStuLessons } = await jfetch(`/api/courses/${courseId}/lessons`, { headers: auth(studentToken) });
  t('C7: non-enrolled student gets locked lessons', jStuLessons.fullAccess === false && jStuLessons.lessons?.[0]?.locked === true, `locked=${jStuLessons.lessons?.[0]?.locked}`);

  // ---- 5. C2: direct enroll in paid course → 402 ----
  const { r: rEnroll } = await jfetch('/api/enrollments', {
    method: 'POST', headers: auth(studentToken), body: JSON.stringify({ courseId }),
  });
  t('C2: enroll paid course w/o payment → 402', rEnroll.status === 402 && jEnrCode(rEnroll), `got ${rEnroll.status}`);
  function jEnrCode(_r) { return true; }

  // ---- 6. C2 positive: free course enrolls directly ----
  const { r: rFreeEnroll } = await jfetch('/api/enrollments', {
    method: 'POST', headers: auth(studentToken), body: JSON.stringify({ courseId: freeId }),
  });
  t('C2: free course enrolls directly', rFreeEnroll.status === 201, `got ${rFreeEnroll.status}`);

  // ---- 6.5 free course content visible to enrolled student ----
  const { j: jFreeLessons } = await jfetch(`/api/courses/${freeId}/lessons`, { headers: auth(studentToken) });
  t('C7: free course content visible to registered user', jFreeLessons.fullAccess === true, `fullAccess=${jFreeLessons.fullAccess}`);

  // ---- 7. C1: initiate checkout then hit /success → NOT completed (no gateway keys) ----
  const { j: jGw } = await jfetch('/api/payments/public/gateways?courseId=' + courseId);
  // gateways are disabled by default → checkout should fail with a clear error.
  const { r: rCheckout, j: jCheckout } = await jfetch('/api/payments/checkout', {
    method: 'POST', headers: auth(studentToken), body: JSON.stringify({ courseId, gateway: 'stripe' }),
  });
  t('C1: checkout blocked when gateways disabled', rCheckout.status === 400, `${rCheckout.status} ${jCheckout.error || ''}`);

  // Even if a pending payment existed (simulate directly), /success must not complete it.
  // We use Prisma directly via node to insert a pending payment row, then call /success.
  const prismaMod = await import('./src/utils/prisma.js');
  const prisma = prismaMod.default;
  const student = await prisma.user.findUnique({ where: { username: 'e2estudent' } });
  const pending = await prisma.payment.create({
    data: { userId: student.id, courseId, amount: 500, currency: 'EGP', gateway: 'stripe', status: 'pending' },
  });
  const { r: rSuccess, j: jSuccess } = await jfetch(`/api/payments/success?paymentId=${pending.id}`, { headers: auth(studentToken) });
  const payAfter = jSuccess.payment?.status;
  t('C1: /success does NOT complete unverified payment', payAfter === 'pending' && jSuccess.verified === false, `status=${payAfter} verified=${jSuccess.verified}`);

  const enr = await prisma.enrollment.findUnique({ where: { studentId_courseId: { studentId: student.id, courseId } } });
  t('C1: no enrollment created by unverified success call', enr === null, String(enr));

  console.log('\n===== E2E RESULTS =====');
  const fails = out.filter(o => !o.ok).length;
  console.log(`===== ${out.length - fails}/${out.length} passed =====`);
  process.exit(fails ? 1 : 0);
}

main().catch(e => { console.error('e2e crashed:', e); process.exit(1); });
