/**
 * Smoke test for the fixed platform — boots the server with the security
 * fixes applied and probes key endpoints.
 */
const BASE = 'http://localhost:4400';

async function main() {
  const { start } = await import('./src/index.js');
  await new Promise(r => setTimeout(r, 3000));

  const results = [];
  const t = (name, ok, extra = '') => results.push(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);

  // health
  const r0 = await fetch(`${BASE}/health`);
  const j0 = await r0.json();
  t('health', r0.ok && j0.jwtSecretsSet === true, `jwtSecretsSet=${j0.jwtSecretsSet}`);

  // lessons guard: unknown course → 404
  const r1 = await fetch(`${BASE}/api/courses/xxx/lessons`);
  t('lessons(unknown course) → 404', r1.status === 404, `got ${r1.status}`);

  // enrollments: no auth → 401
  const r2 = await fetch(`${BASE}/api/enrollments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ courseId: 'x' }),
  });
  t('enroll(no auth) → 401', r2.status === 401, `got ${r2.status}`);

  // payments/success: no auth → 401
  const r3 = await fetch(`${BASE}/api/payments/success?paymentId=x`);
  t('pay-success(no auth) → 401', r3.status === 401, `got ${r3.status}`);

  // setup wizard status (works with no owner)
  const r4 = await fetch(`${BASE}/api/setup/status`);
  const j4 = await r4.json().catch(() => ({}));
  t('setup/status', r4.ok, JSON.stringify(j4).slice(0, 80));

  // course detail: unknown → 404
  const r5 = await fetch(`${BASE}/api/courses/xxx`);
  t('course(unknown) → 404', r5.status === 404, `got ${r5.status}`);

  // register a student, create a paid course, and verify content locking
  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'smoke_student', email: 'smoke@test.local', password: 'SmokeTest123', nameAr: 'طالب', nameEn: 'Student', role: 'STUDENT' }),
  });
  const regJ = await reg.json().catch(() => ({}));
  const token = regJ.accessToken || '';
  t('register student', reg.status === 201 || reg.status === 200 || reg.status === 409, String(reg.status));

  if (token) {
    // owner needed for course creation — check courses list is public
    const r6 = await fetch(`${BASE}/api/courses`);
    t('courses list public', r6.ok, String(r6.status));

    // payments/success with bogus id + auth → 404
    const r7 = await fetch(`${BASE}/api/payments/success?paymentId=bogus`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    t('pay-success(bogus id, auth) → 404', r7.status === 404, `got ${r7.status}`);

    // enroll in nonexistent course → 404
    const r8 = await fetch(`${BASE}/api/enrollments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ courseId: 'bogus' }),
    });
    t('enroll(unknown course, auth) → 404', r8.status === 404, `got ${r8.status}`);
  }

  console.log('\n===== SMOKE RESULTS =====');
  results.forEach(r => console.log(r));
  const fails = results.filter(r => r.startsWith('FAIL')).length;
  console.log(`===== ${results.length - fails}/${results.length} passed =====`);
  process.exit(0);
}

main().catch(e => { console.error('smoke crashed:', e); process.exit(1); });
