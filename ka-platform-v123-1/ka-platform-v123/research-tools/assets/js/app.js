/* ============================================================
   Scientific Plagiarism Checker - Frontend JS
   ============================================================ */

(function() {
    'use strict';

    const isRtl = document.documentElement.dir === 'rtl';

    /* ---------- Tab switching ---------- */
    const tabs = document.querySelectorAll('.tab');
    const tabContents = document.querySelectorAll('.tab-content');
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const target = tab.dataset.tab;
            tabs.forEach(t => t.classList.remove('active'));
            tabContents.forEach(c => c.classList.remove('active'));
            tab.classList.add('active');
            const panel = document.getElementById('tab-' + target);
            if (panel) panel.classList.add('active');
        });
    });

    /* ---------- Date filter toggle ---------- */
    const dateFilterToggle = document.getElementById('dateFilterToggle');
    const dateRangeInputs = document.getElementById('dateRangeInputs');
    const dateFilterInfo = document.getElementById('dateFilterInfo');

    if (dateFilterToggle && dateRangeInputs) {
        dateFilterToggle.addEventListener('change', () => {
            if (dateFilterToggle.checked) {
                dateRangeInputs.style.display = 'flex';
                dateFilterInfo.style.display = 'block';
            } else {
                dateRangeInputs.style.display = 'none';
                dateFilterInfo.style.display = 'none';
            }
        });
    }

    /* ---------- Chunk words slider ---------- */
    const chunkWordsSlider = document.getElementById('chunkWords');
    const chunkWordsDisplay = document.getElementById('chunkWordsDisplay');
    const chunkWordsValue = document.getElementById('chunkWordsValue');

    if (chunkWordsSlider && chunkWordsDisplay) {
        // تحديث القيمة المعروضة عند تحريك الشريط
        chunkWordsSlider.addEventListener('input', () => {
            const value = chunkWordsSlider.value;
            chunkWordsDisplay.textContent = value;
            if (chunkWordsValue) chunkWordsValue.value = value;
            saveSettings();
        });
    }

    /* ---------- Save/restore settings to localStorage ---------- */
    const STORAGE_KEY = 'spc_check_settings';
    function saveSettings() {
        const settings = {
            sources: Array.from(document.querySelectorAll('input[name="sources[]"]:checked')).map(cb => cb.value),
            dateFilterEnabled: document.getElementById('dateFilterToggle')?.checked || false,
            dateFrom: document.getElementById('date_from')?.value || '',
            dateTo: document.getElementById('date_to')?.value || '',
            excludeReferences: document.getElementById('excludeReferencesToggle')?.checked || false,
            chunkWords: document.getElementById('chunkWords')?.value || '6',
        };
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch(e) {}
    }
    function restoreSettings() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
            if (saved.sources && Array.isArray(saved.sources)) {
                document.querySelectorAll('input[name="sources[]"]').forEach(cb => {
                    cb.checked = saved.sources.includes(cb.value);
                });
            }
            if (saved.dateFilterEnabled && dateFilterToggle && dateRangeInputs && dateFilterInfo) {
                dateFilterToggle.checked = true;
                dateRangeInputs.style.display = 'flex';
                dateFilterInfo.style.display = 'block';
                if (saved.dateFrom) document.getElementById('date_from').value = saved.dateFrom;
                if (saved.dateTo) document.getElementById('date_to').value = saved.dateTo;
            }
            // استعادة خيار استبعاد المراجع
            if (saved.excludeReferences) {
                const excludeToggle = document.getElementById('excludeReferencesToggle');
                if (excludeToggle) excludeToggle.checked = true;
            }
            // استعادة عدد الكلمات في الجملة
            if (saved.chunkWords) {
                const slider = document.getElementById('chunkWords');
                const display = document.getElementById('chunkWordsDisplay');
                const valueField = document.getElementById('chunkWordsValue');
                if (slider) slider.value = saved.chunkWords;
                if (display) display.textContent = saved.chunkWords;
                if (valueField) valueField.value = saved.chunkWords;
            }
        } catch(e) {}
    }

    // استعادة الإعدادات المحفوظة عند فتح الصفحة
    restoreSettings();

    // حفظ الإعدادات عند تغييرها
    document.querySelectorAll('input[name="sources[]"]').forEach(cb => {
        cb.addEventListener('change', saveSettings);
    });
    if (dateFilterToggle) dateFilterToggle.addEventListener('change', saveSettings);
    ['date_from', 'date_to'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('input', saveSettings);
    });
    const excludeRefsToggle = document.getElementById('excludeReferencesToggle');
    if (excludeRefsToggle) excludeRefsToggle.addEventListener('change', saveSettings);

    // حفظ قبل إرسال النموذج
    const form = document.getElementById('checkFormInner');
    if (form) form.addEventListener('submit', saveSettings);

    /* ---------- File upload preview ---------- */
    const fileInput = document.getElementById('fileInput');
    const fileName = document.getElementById('fileName');

    // متغير تتبع حالة الملف (للتأكد من رفع الملف حتى لو لم يُسجّل في files[0])
    let selectedFileName = '';
    let selectedFileSize = 0;

    if (fileInput) {
        fileInput.addEventListener('change', e => {
            const file = e.target.files && e.target.files[0];
            if (file) {
                const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
                fileName.textContent = `${file.name} (${sizeMB} MB)`;
                // حفظ اسم الملف للاستخدام في التحقق
                selectedFileName = file.name;
                selectedFileSize = file.size;
            } else {
                fileName.textContent = '';
                selectedFileName = '';
                selectedFileSize = 0;
            }
        });

        // التحقق كل مرة من حالة الملف (backup في حال تغير بدون إطلاق change event)
        fileInput.addEventListener('click', () => {
            // سيتم تنفيذ change بعد اختيار الملف
        });
    }

    /* ---------- Text counter + live word/char limit check ---------- */
    const textArea = document.querySelector('textarea[name="text"]');
    const textCounter = document.getElementById('textCounter');
    const limitHint = document.getElementById('limitHint');
    const planLimits = window.kaPlanLimits || { maxWords: 0, maxChars: 0 };

    function unicodeWordCount(text) {
        const t = text.replace(/\s+/g, ' ').trim();
        if (!t) return 0;
        const m = t.match(/[\p{L}\p{N}]+/gu);
        return m ? m.length : 0;
    }

    if (textArea && textCounter) {
        const updateCounters = () => {
            const chars = textArea.value.length;
            const words = unicodeWordCount(textArea.value);
            textCounter.textContent = isRtl
                ? words + ' كلمة · ' + chars + ' حرف'
                : words + ' words · ' + chars + ' chars';

            // تحذير مباشر عند تجاوز الحد (إن وجد)
            if (limitHint && (planLimits.maxWords > 0 || planLimits.maxChars > 0)) {
                const overWords = planLimits.maxWords > 0 && words > planLimits.maxWords;
                const overChars = planLimits.maxChars > 0 && chars > planLimits.maxChars;
                if (overWords || overChars) {
                    limitHint.innerHTML = isRtl
                        ? '⚠️ تجاوزت حد خطتك (' + planLimits.maxWords + ' كلمة أو ' + planLimits.maxChars + ' حرف) — <a href="upgrade.php" style="font-weight:700;">قم بالترقية</a>'
                        : '⚠️ Over your plan limit (' + planLimits.maxWords + ' words or ' + planLimits.maxChars + ' chars) — <a href="upgrade.php" style="font-weight:700;">upgrade</a>';
                    limitHint.classList.add('limit-exceeded');
                } else {
                    limitHint.classList.remove('limit-exceeded');
                    limitHint.textContent = isRtl
                        ? 'حد خطتك: ' + planLimits.maxWords + ' كلمة' + (planLimits.maxChars > 0 ? ' أو ' + planLimits.maxChars + ' حرف' : '')
                        : 'Plan limit: ' + planLimits.maxWords + ' words' + (planLimits.maxChars > 0 ? ' or ' + planLimits.maxChars + ' chars' : '');
                }
            }
        };
        textArea.addEventListener('input', updateCounters);
        updateCounters();
    }

    /* ---------- Check button loading state ---------- */
    const checkBtn = document.getElementById('checkBtn');
    const checkForm = document.getElementById('checkFormInner');
    let checkBtnOriginalHTML = '';
    let resetBtnTimer = null;

    if (checkBtn) checkBtnOriginalHTML = checkBtn.innerHTML;

    // إعادة تفعيل الزر عند فشل الطلب أو بعد تحميل النتائج
    function resetCheckButton() {
        if (checkBtn) {
            checkBtn.disabled = false;
            if (checkBtnOriginalHTML) checkBtn.innerHTML = checkBtnOriginalHTML;
        }
        if (resetBtnTimer) { clearTimeout(resetBtnTimer); resetBtnTimer = null; }
    }

    // راقب تغييرات الصفحة - لو عادت الصفحة (نتيجة الفحص)، أعد تفعيل الزر
    if (checkBtn) {
        // لو الصفحة بها نتائج (موجودة في DOM عند تحميل)، تأكد من أن الزر مفعّل
        document.addEventListener('DOMContentLoaded', resetCheckButton);
        // عند أي تحميل للصفحة
        window.addEventListener('pageshow', resetCheckButton);
        // عند العودة للصفحة بعد الفحص
        window.addEventListener('load', resetCheckButton);
    }

    if (checkBtn && checkForm) {
        checkForm.addEventListener('submit', e => {
            // التحقق من وجود إدخال - متعدد المصادر لزيادة المتانة
            const file = (fileInput && fileInput.files && fileInput.files[0]) || null;
            const text = textArea ? textArea.value.trim() : '';
            const urlInput = document.querySelector('input[name="url"]');
            const url = urlInput ? urlInput.value.trim() : '';

            // التحقق من الملف بعدة طرق
            // 1) fileInput.files[0] (الأكثر موثوقية)
            // 2) fileInput.value (يدعم بعض المتصفحات)
            // 3) selectedFileName (متغير تتبع من change event)
            const hasFile = file ||
                            (fileInput && fileInput.value && fileInput.value !== '') ||
                            (selectedFileName && selectedFileName !== '');

            // للتشخيص: لو لو يوجد ملف، اعرض رسالة أوضح
            if (!hasFile && !text && !url) {
                e.preventDefault();
                const msg = (window.translations && window.translations.error_no_input) ||
                            (lang === 'ar' ? 'يرجى رفع ملف، أو لصق نص، أو إدخال رابط' : 'Please upload a file, paste text, or enter a URL');
                alert(msg);
                return;
            }

            // حالة التحميل
            checkBtn.disabled = true;
            checkBtn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="spin"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> ${window.translations && window.translations.checking || 'Checking...'}`;

            // إعادة الزر تلقائياً بعد 90 ثانية كأقصى حد (لو فشل الخادم في الرد)
            resetBtnTimer = setTimeout(resetCheckButton, 90000);
        });
    }

    // راقب لو ظهر خطأ في الصفحة (مثلاً alert) - أعد الزر
    window.addEventListener('error', resetCheckButton);
    window.addEventListener('unhandledrejection', resetCheckButton);

    /* ---------- Reset button when user changes input ---------- */
    if (fileInput) fileInput.addEventListener('change', resetCheckButton);
    if (textArea) textArea.addEventListener('input', resetCheckButton);
    const urlInputEl = document.querySelector('input[name="url"]');
    if (urlInputEl) urlInputEl.addEventListener('input', resetCheckButton);

    /* ---------- Export JSON ---------- */
    window.exportJSON = function() {
        if (!window.checkResultData) return;
        const blob = new Blob([JSON.stringify(window.checkResultData, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `plagiarism-report-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
    };

    /* ---------- Export HTML ---------- */
    window.exportHTML = function() {
        if (!window.checkResultData) return;
        const data = window.checkResultData;
        const isRtl = window.dir === 'rtl';
        const lang = window.lang || 'ar';

        const title = isRtl ? 'تقرير كشف الانتحال' : 'Plagiarism Report';
        const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${window.dir}">
<head>
<meta charset="UTF-8">
<title>${title} - ${new Date().toISOString().slice(0,10)}</title>
<style>
body { font-family: ${isRtl ? "'Tajawal', sans-serif" : "'Inter', sans-serif"}; max-width: 900px; margin: 40px auto; padding: 20px; color: #333; line-height: 1.6; }
h1, h2, h3 { color: #1a56db; }
.banner { padding: 20px; border-radius: 8px; color: white; margin: 20px 0; }
.banner.no_plagiarism { background: #16a34a; }
.banner.potential_plagiarism { background: #d97706; }
.banner.extensive_plagiarism { background: #dc2626; }
.score { font-size: 36px; font-weight: bold; }
.stats { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0; }
.stat { padding: 10px 14px; background: #f1f5f9; border-radius: 6px; flex: 1; min-width: 140px; }
.stat-label { font-size: 11px; color: #666; text-transform: uppercase; }
.stat-value { font-size: 22px; font-weight: bold; }
.match { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin: 12px 0; }
.match h4 { margin: 0 0 8px; }
.match a { color: #1a56db; }
.meta { font-size: 12px; color: #666; margin: 6px 0; }
.source-tag { display: inline-block; padding: 2px 8px; color: white; border-radius: 12px; font-size: 11px; margin-inline-end: 8px; }
.source-crossref { background: #ed5c00; }
.source-openalex { background: #0064b6; }
.source-semantic_scholar { background: #1857B2; }
.source-pubmed { background: #20558a; }
.source-doaj { background: #6f2b8c; }
.source-google_scholar { background: #4285f4; }
</style>
</head>
<body>
<h1>${title}</h1>
<p>${isRtl ? 'تاريخ التقرير:' : 'Report date:'} ${new Date().toLocaleString(isRtl ? 'ar-EG' : 'en-US')}</p>

<div class="banner ${data.classification}">
    <div class="score">${data.overall_percent}%</div>
    <strong>${isRtl ? 'نسبة التشابه الإجمالية' : 'Overall Similarity'}</strong>
    <p>${isRtl ? 'التصنيف:' : 'Classification:'} ${data.classification}</p>
</div>

<div class="stats">
    <div class="stat"><div class="stat-label">${isRtl ? 'كلمات' : 'Words'}</div><div class="stat-value">${data.stats.total_words}</div></div>
    <div class="stat"><div class="stat-label">${isRtl ? 'قطع' : 'Chunks'}</div><div class="stat-value">${data.stats.total_chunks}</div></div>
    <div class="stat"><div class="stat-label">${isRtl ? 'متطابقة' : 'Matched'}</div><div class="stat-value">${data.stats.matched_chunks}</div></div>
    <div class="stat"><div class="stat-label">${isRtl ? 'مصادر' : 'Sources'}</div><div class="stat-value">${data.stats.sources_count}</div></div>
    <div class="stat"><div class="stat-label">${isRtl ? 'زمن (ث)' : 'Time (s)'}</div><div class="stat-value">${data.stats.processing_time_sec}</div></div>
</div>

<h2>${isRtl ? 'أهم المتطابقات' : 'Top Matches'}</h2>
${(data.top_matches || []).slice(0, 20).map(m => `
<div class="match">
    <span class="source-tag source-${m.source}">${m.source}</span>
    <span style="font-weight:bold; color:${m.classification === 'high' ? '#dc2626' : m.classification === 'moderate' ? '#d97706' : '#64748b'};">${m.similarity_percent}%</span>
    <h4><a href="${m.url}" target="_blank">${escapeHtml(m.title)}</a></h4>
    ${m.authors && m.authors.length ? `<div class="meta">${isRtl ? 'المؤلفون' : 'Authors'}: ${escapeHtml(m.authors.join(', '))}</div>` : ''}
    ${m.journal ? `<div class="meta">${isRtl ? 'المجلة' : 'Journal'}: ${escapeHtml(m.journal)} (${m.year || 'N/A'})</div>` : ''}
    ${m.doi ? `<div class="meta">DOI: <a href="https://doi.org/${m.doi}" target="_blank">${escapeHtml(m.doi)}</a></div>` : ''}
    ${m.abstract ? `<div class="meta">${isRtl ? 'ملخص' : 'Abstract'}: ${escapeHtml(m.abstract.slice(0, 300))}${m.abstract.length > 300 ? '...' : ''}</div>` : ''}
</div>
`).join('')}

</body>
</html>`;

        const blob = new Blob([html], { type: 'text/html' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `plagiarism-report-${Date.now()}.html`;
        a.click();
        URL.revokeObjectURL(a.href);
    };

    function escapeHtml(s) {
        return String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }

    /* ---------- Auto-select first tab if URL/text empty on load ---------- */
    if (!fileInput || !fileInput.files.length) {
        // Active tab already set in HTML
    }

    /* ---------- Spinner animation ---------- */
    const styleEl = document.createElement('style');
    styleEl.textContent = `
        @keyframes spin { to { transform: rotate(360deg); } }
        .spin { animation: spin 0.8s linear infinite; }
    `;
    document.head.appendChild(styleEl);
})();
