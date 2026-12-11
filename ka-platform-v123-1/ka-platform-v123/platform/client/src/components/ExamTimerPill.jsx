// v76 — شارة الوقت العائمة الثابتة لسطحَي الاختبار (صفحة «اختباراتي» + مشغّل الدروس)
//
// لماذا مكوّن مستقل؟ شارة الوقت السطرية في الرأس تغادر مجال عين الطالب مع أي
// تمرير في صفحات الأسئلة الطويلة، والطالب يحتاج رؤية الوقت المتبقي في كل لحظة
// دون رفع اليد أو الرجوع لأول الصفحة. هذه الشارة مثبّتة (fixed) في زاوية
// الشاشة العلوية فلا تختفي أبداً مهما تمرّر المحتوى، وتُوضع داخل حاوية منع
// الغش في مشغّل الدروس فتبقى مرئية حتى في وضع ملء الشاشة.
//
// لا تعتمد على أي Context (عرض مجرد فقط) — الموضع والظهور يتحكمان بالخصائص.

/**
 * تنسيق الوقت المتبقي للعرض على الشارة:
 *   - أقل من ساعة : MM:SS    (مثال: 04:59)
 *   - ساعة فأكثر  : H:MM:SS  (مثال: 1:04:59) — الساعات بلا حشو أصفار
 * القيم الشاذة (سالبة / ناقصة / كسورية / غير رقمية) تُطأن بأمان إلى صفر.
 */
export function formatExamTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * ExamTimerPill — الشارة العائمة الثابتة.
 * الخصائص:
 *   secondsLeft — الثواني المتبقية من الخادم (null = اختبار بلا وقت: لا تُرسم
 *                 الشارة إطلاقاً وتبقى شارة «بلا وقت ∞» في الرأس كما هي).
 *   topClass    — مسافة النزول من أعلى الشاشة (صنف Tailwind). الافتراض top-20
 *                 لصفحة «اختباراتي»، ومشغّل الدروس يمرّر top-24 لأن رأسه أعلى.
 */
export default function ExamTimerPill({ secondsLeft, topClass = 'top-20' }) {
  if (secondsLeft === null || secondsLeft === undefined) return null;
  const danger = secondsLeft < 60;
  return (
    <div className={`fixed ${topClass} end-4 z-[60] pointer-events-none`}>
      <div
        role="timer"
        className={`flex items-center gap-2 px-4 py-2 rounded-2xl font-black text-lg tabular-nums shadow-lg border transition-colors ${
          danger
            ? 'bg-rose2-50 text-rose2 border-rose2 animate-pulse'
            : 'bg-white text-pri border-pri-100'
        }`}
      >
        <i className="fas fa-stopwatch" />
        <span>{formatExamTime(secondsLeft)}</span>
      </div>
    </div>
  );
}
