/**
 * v23 — تقارير الدرجات للطباعة / حفظ PDF
 *
 * الفكرة: نبني HTML عربي RTL كامل التنسيق ثم نكتبه في iframe مخفي ونطبع.
 * نافذة طباعة المتصفح تتيح «حفظ باسم PDF» مباشرة — بهذا يحصل المعلم/الطالب
 * على تقرير PDF رسمي بلا أي مكتبات إضافية (jsPDF لا يشكّل العربية، أما
 * محرك الطباعة فيعرض العربية بشكل مثالي).
 *
 * تُستخدم من:
 *   - GradesRoster (شاشة المعلم): كشف كامل لكل الطلاب + تقرير فردي لكل طالب
 *   - MyGrades (مشغّل المقرر): تقرير نتائج الطالب نفسه
 */

const PRINT_CSS = `
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: 'Tajawal', 'Cairo', 'Segoe UI', Tahoma, 'Noto Sans Arabic', 'Noto Kufi Arabic', Arial, sans-serif;
    color: #1e293b; margin: 0; direction: rtl;
  }
  .doc { max-width: 100%; }
  .head {
    display: flex; align-items: center; justify-content: space-between;
    border-bottom: 3px solid #00036B; padding-bottom: 10px; margin-bottom: 14px;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .logo {
    width: 46px; height: 46px; border-radius: 14px; background: #00036B; color: #fff;
    display: flex; align-items: center; justify-content: center; font-size: 22px; font-weight: 900;
  }
  .brand-name { font-size: 16px; font-weight: 900; color: #00036B; line-height: 1.35; }
  .brand-sub { font-size: 10.5px; color: #64748b; font-weight: 700; }
  .doc-title { text-align: left; }
  .doc-title h1 { font-size: 19px; margin: 0 0 4px; color: #00036B; font-weight: 900; }
  .doc-title p { font-size: 11px; color: #64748b; margin: 0; font-weight: 700; }
  .meta { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  .chip {
    background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 999px;
    padding: 5px 12px; font-size: 11.5px; font-weight: 800; color: #334155;
  }
  .chip b { color: #00036B; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 8px; text-align: center; }
  thead th { background: #00036B; color: #fff; font-weight: 900; font-size: 11.5px; }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  td.name { text-align: right; font-weight: 800; color: #0f172a; }
  td.empty { color: #94a3b8; }
  tfoot td { background: #FCF9DE; font-weight: 900; border-color: #d9c108; }
  .totals { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
  .tcard {
    flex: 1; min-width: 130px; border: 1.5px solid #e2e8f0; border-radius: 12px;
    padding: 10px 12px; text-align: center;
  }
  .tcard .lbl { font-size: 10.5px; color: #64748b; font-weight: 800; margin-bottom: 3px; }
  .tcard .val { font-size: 19px; font-weight: 900; color: #00036B; }
  .tcard .val.gold { color: #A16207; }
  .tcard .val.green { color: #0E8273; }
  .tcard .val.red { color: #be123c; }
  .note { margin-top: 10px; font-size: 10.5px; color: #64748b; font-weight: 700; }
  .sig { display: flex; justify-content: space-between; margin-top: 34px; gap: 30px; }
  .sig div {
    flex: 1; text-align: center; font-size: 11.5px; font-weight: 800; color: #334155;
    border-top: 1.5px dashed #94a3b8; padding-top: 6px; max-width: 200px;
  }
  .foot {
    margin-top: 22px; border-top: 1px solid #e2e8f0; padding-top: 6px;
    font-size: 9.5px; color: #94a3b8; display: flex; justify-content: space-between; font-weight: 700;
  }
  @media print { .no-print { display: none !important; } }
`;

/** تمرير HTML إلى iframe مخفي ثم استدعاء طباعة المتصفح (حفظ باسم PDF متاح) */
export function printHtml(html) {
  let frame = document.getElementById('ka-print-frame');
  if (frame) frame.remove();
  frame = document.createElement('iframe');
  frame.id = 'ka-print-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();
  const win = frame.contentWindow;
  const cleanup = () => setTimeout(() => frame && frame.remove(), 400);
  win.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch (e) {
      console.error('print failed:', e);
    }
  }, 400);
  // سندات أمان: إزالة الإطار بعد دقيقتين كحد أقصى إن لم يُطلق afterprint
  setTimeout(() => frame && frame.remove(), 120000);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmt(n) {
  if (n === null || n === undefined || n === '') return '';
  const v = Math.round(Number(n) * 100) / 100;
  return String(v);
}

function gradeLabel(pct) {
  if (pct >= 90) return 'ممتاز';
  if (pct >= 80) return 'جيد جداً';
  if (pct >= 70) return 'جيد';
  if (pct >= 60) return 'مقبول';
  if (pct >= 50) return 'ضعيف';
  return 'راسب';
}

function gradeColor(pct) {
  if (pct >= 60) return 'green';
  if (pct >= 50) return 'gold';
  return 'red';
}

function shell(title, subtitle, bodyHtml) {
  const dateStr = new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
  return `<!doctype html>
<html dir="rtl" lang="ar"><head><meta charset="utf-8" />
<title>${esc(title)}</title><style>${PRINT_CSS}</style></head>
<body><div class="doc">
  <div class="head">
    <div class="brand">
      <div class="logo">ك</div>
      <div>
        <div class="brand-name">منصة أكاديمية المعرفة التعليمية</div>
        <div class="brand-sub">Knowledge Academy EduPlatform</div>
      </div>
    </div>
    <div class="doc-title">
      <h1>${esc(title)}</h1>
      <p>${esc(subtitle)}</p>
    </div>
  </div>
  ${bodyHtml}
  <div class="foot"><span>تاريخ الطباعة: ${esc(dateStr)}</span><span>منصة أكاديمية المعرفة التعليمية</span></div>
</div></body></html>`;
}

/**
 * تقرير نتائج طالب واحد (يُستخدم للطالب نفسه ومن شاشة المعلم)
 * data = { courseTitle, teacherName, studentName, rows: [{name, maxScore, score}], }
 */
export function printStudentGradeReport(data) {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const maxTotal = rows.reduce((s, r) => s + Number(r.maxScore || 0), 0);
  let total = 0; let hasAny = false;
  for (const r of rows) {
    if (r.score !== null && r.score !== undefined && r.score !== '') { total += Number(r.score); hasAny = true; }
  }
  const pct = maxTotal > 0 ? Math.round((total / maxTotal) * 1000) / 10 : 0;

  const bodyRows = rows.map((r, i) => `
    <tr>
      <td>${i + 1}</td>
      <td class="name">${esc(r.name)}</td>
      <td>${fmt(r.maxScore)}</td>
      <td>${r.score === null || r.score === undefined || r.score === '' ? '<span class="empty">لم تُسجل</span>' : fmt(r.score)}</td>
    </tr>`).join('');

  const body = `
    <div class="meta">
      <span class="chip">المقرر: <b>${esc(data.courseTitle)}</b></span>
      ${data.teacherName ? `<span class="chip">المعلم: <b>${esc(data.teacherName)}</b></span>` : ''}
      <span class="chip">الطالب: <b>${esc(data.studentName)}</b></span>
      ${data.className ? `<span class="chip">${esc(data.className)}</span>` : ''}
    </div>
    <table>
      <thead><tr><th style="width:36px">م</th><th>النشاط / التقييم</th><th style="width:110px">الدرجة النهائية</th><th style="width:110px">درجة الطالب</th></tr></thead>
      <tbody>${bodyRows || '<tr><td colspan="4" class="empty">لم تُسجل أي درجات بعد</td></tr>'}</tbody>
      ${rows.length ? `<tfoot><tr><td colspan="2">المجموع الكلي</td><td>${fmt(maxTotal)}</td><td>${hasAny ? fmt(total) : '—'}</td></tr></tfoot>` : ''}
    </table>
    ${rows.length ? `
    <div class="totals">
      <div class="tcard"><div class="lbl">النسبة المئوية</div><div class="val ${hasAny ? gradeColor(pct) : ''}">${hasAny ? `${pct}%` : '—'}</div></div>
      <div class="tcard"><div class="lbl">التقدير</div><div class="val ${hasAny ? gradeColor(pct) : ''}">${hasAny ? gradeLabel(pct) : '—'}</div></div>
      <div class="tcard"><div class="lbl">الحالة</div><div class="val ${hasAny ? (pct >= 50 ? 'green' : 'red') : ''}">${hasAny ? (pct >= 50 ? 'ناجح' : 'راسب') : '—'}</div></div>
    </div>` : ''}
    <div class="sig"><div>توقيع المعلم</div><div>توقيع ولي الأمر / الطالب</div><div>ختم الإدارة</div></div>`;
  printHtml(shell('كشف نتائج الطالب', 'تقرير رسمي بدرجات أنشطة التقييم — يمكن حفظه PDF من نافذة الطباعة', body));
}

/**
 * كشف الدرجات الكامل لكل الطلاب (شاشة المعلم — طباعة/حفظ PDF)
 * data = { courseTitle, teacherName, columns: [{name,maxScore}],
 *          students: [{name, username, scores: [..], total, hasAny}] }
 */
export function printGradesRoster(data) {
  const cols = Array.isArray(data.columns) ? data.columns : [];
  const maxTotal = cols.reduce((s, c) => s + Number(c.maxScore || 0), 0);

  const headCells = cols.map((c) => `<th>${esc(c.name)}<br/><span style="font-weight:700;font-size:9.5px">(${fmt(c.maxScore)})</span></th>`).join('');
  const bodyRows = (data.students || []).map((st, i) => {
    const tds = cols.map((c, j) => {
      const v = st.scores[j];
      return `<td>${v === null || v === undefined || v === '' ? '<span class="empty">—</span>' : fmt(v)}</td>`;
    }).join('');
    const pct = st.hasAny && maxTotal > 0 ? Math.round((st.total / maxTotal) * 1000) / 10 : 0;
    return `<tr>
      <td>${i + 1}</td>
      <td class="name">${esc(st.name)}${st.username ? `<br/><span style="font-weight:600;font-size:9.5px;color:#94a3b8">${esc(st.username)}</span>` : ''}</td>
      ${tds}
      <td>${st.hasAny ? fmt(st.total) : '<span class="empty">—</span>'}</td>
      <td>${st.hasAny ? `${pct}%` : '<span class="empty">—</span>'}</td>
      <td>${st.hasAny ? gradeLabel(pct) : '<span class="empty">—</span>'}</td>
    </tr>`;
  }).join('');

  const body = `
    <div class="meta">
      <span class="chip">المقرر: <b>${esc(data.courseTitle)}</b></span>
      ${data.teacherName ? `<span class="chip">المعلم: <b>${esc(data.teacherName)}</b></span>` : ''}
      <span class="chip">عدد الطلاب: <b>${(data.students || []).length}</b></span>
    </div>
    <table>
      <thead><tr>
        <th style="width:30px">م</th><th style="min-width:130px">اسم الطالب</th>
        ${headCells}
        <th style="width:60px">المجموع</th><th style="width:56px">النسبة</th><th style="width:64px">التقدير</th>
      </tr></thead>
      <tbody>${bodyRows || `<tr><td colspan="${cols.length + 5}" class="empty">لا يوجد طلاب مسجلون</td></tr>`}</tbody>
      ${cols.length ? `<tfoot><tr><td colspan="2">الدرجة النهائية</td>${cols.map((c) => `<td>${fmt(c.maxScore)}</td>`).join('')}<td>${fmt(maxTotal)}</td><td>100%</td><td>—</td></tr></tfoot>` : ''}
    </table>
    <div class="sig"><div>توقيع المعلم</div><div>ختم الإدارة</div></div>`;
  printHtml(shell('كشف درجات المقرر', 'سجل كامل بنتائج الطلاب في أنشطة التقييم — يمكن حفظه PDF من نافذة الطباعة', body));
}

export { gradeLabel, gradeColor };

/**
 * v61 — تقرير بيانات الطلاب (طباعة المتصفح → «حفظ باسم PDF»)
 * بنية عامة تخدم تقريرين: بيانات الطلاب المسجلة على المنصة (لوحة الأدمن)
 * وبيانات طلاب المقرر (شاشة إدارة الطلاب). عربية RTL كاملة التنسيق.
 * data = {
 *   title,                        // عنوان التقرير
 *   subtitle?,                    // سطر تحت العنوان
 *   meta: [{label, value}],       // شرائح المعلومات أعلى الجدول
 *   columns: [اسم العمود, ...],
 *   rows: [[خلية, ...], ...],     // خلية string|number|null
 *   summary?: [{label, value, color?}],  // بطاقات إحصاء أسفل الجدول (اختياري)
 * }
 */
export function printStudentsReport(data) {
  const columns = Array.isArray(data.columns) ? data.columns : [];
  const rows = Array.isArray(data.rows) ? data.rows : [];

  const metaHtml = (data.meta || [])
    .map((m) => `<span class="chip">${esc(m.label)}: <b>${esc(m.value)}</b></span>`)
    .join('');

  const bodyRows = rows.map((r, i) => `
    <tr>
      <td>${i + 1}</td>
      ${columns.map((_, j) => {
        const v = r[j];
        return `<td${j === 0 ? ' class="name"' : ''}>${v === null || v === undefined || v === '' ? '<span class="empty">—</span>' : esc(v)}</td>`;
      }).join('')}
    </tr>`).join('');

  const summaryHtml = (data.summary || []).length ? `
    <div class="totals">
      ${(data.summary || []).map((s) => `
        <div class="tcard"><div class="lbl">${esc(s.label)}</div><div class="val ${s.color || ''}">${esc(s.value)}</div></div>`).join('')}
    </div>` : '';

  const body = `
    <div class="meta">${metaHtml}</div>
    <table>
      <thead><tr>
        <th style="width:32px">م</th>
        ${columns.map((c) => `<th>${esc(c)}</th>`).join('')}
      </tr></thead>
      <tbody>${bodyRows || `<tr><td colspan="${columns.length + 1}" class="empty">لا توجد بيانات</td></tr>`}</tbody>
    </table>
    ${summaryHtml}
    <div class="sig"><div>توقيع المسؤول</div><div>ختم الإدارة</div></div>`;
  printHtml(shell(
    data.title || 'تقرير بيانات الطلاب',
    data.subtitle || 'تقرير رسمي ببيانات الطلاب — يمكن حفظه PDF من نافذة الطباعة',
    body,
  ));
}
