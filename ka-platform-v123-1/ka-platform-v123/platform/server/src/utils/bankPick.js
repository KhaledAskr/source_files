/**
 * v33 — محرك السحب من بنك أسئلة المقرر (مشترك)
 *
 * هذا الملف يحمل حرفياً محرك b24/v28/v31 المستخدم في tests.js
 * (shuffled / parseDifficultyPercent / normalizeDigits / difficultyLevel /
 *  difficultyQuotas / selectByDifficulty) حتى يتشارك بين:
 *   1) POST /courses/:id/tests/from-bank  (v32 — إنشاء اختبار من البنك)
 *   2) GET  /courses/:id/question-bank/pick (v33 — السحب الآلي داخل منشئ الاختبار)
 * لا تغيير في السلوك — نقل حرفي + غلاف pickFromBankPool المشترك.
 */

// الأرقام العربية-الهندية ← لاتينية (يدعم إدخال ١..٥ في عمود difficulty)
const ARABIC_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
export function normalizeDigits(s) {
  return String(s).replace(/[٠-٩]/g, d => ARABIC_DIGITS[d] || d);
}

export function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * تحويل مدخل نسبة الصعوبة إلى قيمة صالحة أو null:
 *   '' / undefined / null / 0 ← null (الميزة معطلة — اختيار عشوائي متساوٍ)
 *   1..100 (رقم أو نص رقمي) ← مقيدة إلى 1..100
 */
export function parseDifficultyPercent(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(100, Math.max(1, n));
}

/**
 * b24/v28/v31 — تطبيع صعوبة السؤال إلى مستوى 1..5:
 * يقبل كسراً 0..1 (صيغة الملف المرجعي: 0.3←2 ، 0.5←3 ، 0.7←4) أو أرقام 1..5
 * أو نسبة مئوية "30%"/"50%" (v31) أو عدد مجرد 6..100 يُقرأ كنسبة (v31)
 * أو beginner/easy/intermediate/medium/hard/advanced أو العربية (سهل/متوسط/صعب
 * وأشكالها). غير المعروف ← null (يُعامل كمتوسط 3 داخل المحرك).
 */
export function difficultyLevel(q) {
  const raw = normalizeDigits(q.difficulty || '').trim().toLowerCase();
  if (!raw) return null;
  // v31 — نسبة مئوية نصية "30%" / "100%" (تصدير CSV أو قيم قديمة مخزنة خام)
  const pm = raw.match(/^(\d+(?:[.,]\d+)?)\s*[%٪]$/);
  if (pm) {
    const n = Number(pm[1].replace(',', '.'));
    if (Number.isFinite(n) && n > 0) return Math.min(5, Math.max(1, Math.round((n / 100) * 5)));
  }
  const n = Number(raw);
  if (Number.isFinite(n)) {
    // v28 — كسر 0..1 بفاصلة عشرية ← يُضرب في 5 على مقياس 1..5
    if (raw.includes('.') && n > 0 && n < 1) return Math.min(5, Math.max(1, Math.round(n * 5)));
    // v31 — عدد مجرد 6..100 يُقرأ كنسبة مئوية (30 ← 0.3 ← مستوى 2) — و1..5 مستويات كما هي
    if (n > 5 && n <= 100) return Math.min(5, Math.max(1, Math.round((n / 100) * 5)));
    return Math.min(5, Math.max(1, Math.round(n)));
  }
  if (/(beginner|novice|very\s*easy|مبتدئ|سهل جدا)/.test(raw)) return 1;
  if (/(easy|سهل)/.test(raw)) return 2;
  if (/(intermediate|medium|moderate|متوسط)/.test(raw)) return 3;
  if (/(advanced|expert|very\s*hard|very\s*difficult|متقدم|صعب جدا)/.test(raw)) return 5;
  if (/(hard|difficult|صعب)/.test(raw)) return 4;
  return null;
}

/**
 * توزيع n سؤالاً على المستويات 1..5 بمتوسط مستهدف m — توزيع مثلثي حول m
 * بأكبر البواقي: يعطي خليطاً متنوعاً من الدرجات (سهل/متوسط/صعب) لا مستوى واحداً.
 */
export function difficultyQuotas(n, m) {
  const quotas = [0, 0, 0, 0, 0];
  const weights = [];
  for (let lv = 1; lv <= 5; lv++) {
    weights.push(Math.max(0, 1 - Math.abs(lv - m) / 3));
  }
  const wSum = weights.reduce((a, b) => a + b, 0);
  if (wSum <= 0) {
    quotas[Math.min(5, Math.max(1, Math.round(m))) - 1] = n;
    return quotas;
  }
  const exact = weights.map(w => (w * n) / wSum);
  let used = 0;
  for (let i = 0; i < 5; i++) { quotas[i] = Math.floor(exact[i]); used += quotas[i]; }
  const rest = exact.map((x, i) => ({ i, f: x - Math.floor(x) })).sort((a, b) => b.f - a.f);
  for (let k = 0; used < n; k++, used++) quotas[rest[k % 5].i]++;
  return quotas;
}

/**
 * b24 — الاختيار الموزون بالصعوبة:
 *   1) حصص لكل مستوى من difficultyQuotas (غير المحدد يُجمع مع المتوسط 3)
 *   2) سحب عشوائي من كل مستوى بحصته، والنقص يُسد من الأقرب إليه
 *   3) موازاة نهائية بالتبديل مع المتبقي لتقريب المتوسط من الهدف
 * تُعاد مجموعة مضبوطة العدد (أو أقل إن نفد البنك)، والترتيب للخلط اللاحق.
 */
export function selectByDifficulty(questions, count, percent) {
  const byLevel = [[], [], [], [], []];
  for (const q of questions) {
    const lv = difficultyLevel(q) || 3;
    byLevel[lv - 1].push(q);
  }
  for (let i = 0; i < 5; i++) byLevel[i] = shuffled(byLevel[i]);

  const n = Math.min(count, questions.length);
  const m = Math.min(5, Math.max(1, (percent / 100) * 5));
  const quotas = difficultyQuotas(n, m);

  const selected = [];
  const deficits = [];
  for (let lv = 1; lv <= 5; lv++) {
    const take = Math.min(quotas[lv - 1], byLevel[lv - 1].length);
    selected.push(...byLevel[lv - 1].splice(0, take));
    if (quotas[lv - 1] > take) deficits.push({ lv, deficit: quotas[lv - 1] - take });
  }
  // سد النقص من أقرب مستوى متاح
  for (const { lv, deficit } of deficits) {
    for (let k = 0; k < deficit; k++) {
      const near = [1, -1, 2, -2, 3, -3, 4]
        .map(o => lv + o)
        .filter(x => x >= 1 && x <= 5 && byLevel[x - 1].length);
      if (!near.length) break;
      selected.push(byLevel[near[0] - 1].splice(0, 1)[0]);
    }
  }
  // موازاة نهائية: بدّل عنصراً أدنى من الهدف بأعلى منه (أو العكس) من المتبقي
  const targetSum = Math.round(n * m);
  const sumOf = (arr) => arr.reduce((a, q) => a + (difficultyLevel(q) || 3), 0);
  let guard = 4 * n + 8;
  while (guard-- > 0) {
    const cur = sumOf(selected);
    if (cur === targetSum) break;
    const needUp = cur < targetSum;
    let best = null;
    for (let i = 0; i < selected.length; i++) {
      const curLv = difficultyLevel(selected[i]) || 3;
      for (let lv = 1; lv <= 5; lv++) {
        const bucket = byLevel[lv - 1];
        if (!bucket.length) continue;
        const delta = needUp ? lv - curLv : curLv - lv;
        if (delta <= 0) continue;
        const next = needUp ? cur + delta : cur - delta;
        if (needUp ? next <= targetSum : next >= targetSum) {
          if (!best || delta > best.delta) best = { i, bucket, delta };
        }
      }
    }
    if (!best) break;
    const [replacement] = best.bucket.splice(0, 1);
    selected[best.i] = replacement;
  }
  return selected;
}

/**
 * v33 — الغلاف المشترك للسحب من حمّالة البنك:
 *   pool  : أسئلة البنك المؤهلة (مصفوفة صفوف بنك موحدة — من المصدر الخارجي)
 *   count : 0/غائب = كل الحمّالة ؛ >0 = سحب هذا العدد
 *   percent: نسبة صعوبة 1..100 لتوجيه السحب (اختياري)
 * يعيد { picked, pct } — نفس قواعد from-bank (v32) حرفياً.
 */
export function pickFromBankPool(pool, { count = 0, percent = null } = {}) {
  const pct = parseDifficultyPercent(percent);
  let picked = pool;
  const want = Math.max(0, Number(count) || 0);
  if (want > 0 && want < pool.length) {
    picked = pct > 0
      ? selectByDifficulty(pool, want, pct)
      : shuffled(pool).slice(0, want);
  } else if (want >= pool.length && want > 0) {
    picked = shuffled(pool);
  }
  return { picked, pct };
}
