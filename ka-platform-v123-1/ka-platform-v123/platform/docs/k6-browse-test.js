// k6-browse-test.js — v45: سيناريو ازدحام تصفح حقيقي ضد المنصة المنشورة
//
// الهدف: محاكاة مئات إلى آلاف الطلاب يفتحون الكاتالوج ويستعرضون المقررات
// في نفس الساعة، وقياس زمن الاستجابة ونسبة الأخطاء — أرقام حقيقية بدل التخمين.
//
// التثبيت: https://k6.io — أمر واحد:
//   Windows: winget install k6 --source winget
//   macOS:   brew install k6
//   Linux:   sudo apt install k6
//
// الاستخدام (بدون حساب — يختبر الكاتالوج العام كما يراه أي زائر):
//   k6 run -e BASE_URL=https://ka-portal-one.vercel.app k6-browse-test.js
//
// مستويات الحمل (أمثلة):
//   k6 run -e BASE_URL=... -e VUS=200 -e DURATION=2m k6-browse-test.js
//   VUS=200 يعني 200 مستخدماً افتراضياً يتصفحون معاً — ارفعها تدريجياً
//   (50 → 200 → 500) وراقب p95 في النتيجة.
//
// قراءة النتيجة:
//   - http_req_duration p95 أقل من 800ms = ممتاز للتصفح، تحت 2s = مقبول
//   - http_req_failed أقل من 1% = سليم
//   - إن ظهرت 429: ارفع API_RATE_LIMIT_MAX على Vercel (راجع الدليل)
import http from 'k6/http';
import { sleep, check } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const VUS = parseInt(__ENV.VUS || '100', 10);
const DURATION = __ENV.DURATION || '1m';

export const options = {
  vus: VUS,
  duration: DURATION,
  thresholds: {
    http_req_failed: ['rate<0.01'],               // أقل من 1% أخطاء
    http_req_duration: ['p(95)<2000'],            // 95% من الطلبات تحت ثانيتين
  },
};

export default function () {
  // 1) كاتالوج المقررات — أشد نقطة ازدحاماً (كل شاشة فتح تستدعيها)
  const list = http.get(`${BASE}/api/courses`);
  check(list, {
    'الكاتالوج 200': (r) => r.status === 200,
    'مضغوط أو صغير': (r) => !!r.headers['Content-Encoding'] || r.body.length < 200000,
  });

  // 2) فتح مقرر من القائمة (لو وجد) — صفحة التفاصيل كما يفعل الطالب
  try {
    const body = list.json();
    const courses = body?.courses || [];
    if (courses.length > 0) {
      const pick = courses[Math.floor(Math.random() * courses.length)];
      const detail = http.get(`${BASE}/api/courses/${pick.id}`);
      check(detail, { 'تفاصيل المقرر 200': (r) => r.status === 200 });
    }
  } catch { /* استجابة غير متوقعة — يكفي أن الكاتالوج قيس */ }

  // 3) فحص الصحة الدوري (خفيف)
  if (__ITER % 10 === 0) {
    http.get(`${BASE}/api/health`);
  }

  sleep(2 + Math.random() * 3); // تفكير بشري: 2–5 ثوانٍ بين الصفحات
}
