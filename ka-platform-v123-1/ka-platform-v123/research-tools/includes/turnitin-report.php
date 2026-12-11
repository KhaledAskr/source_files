<?php
/**
 * تقرير الأصالة بنمط Turnitin — Turnitin-style Originality Report
 * ================================================================
 * يعرض نتيجة فحص الانتحال بالتنسيق المتعارف عليه في تقارير Turnitin:
 *
 *   ┌────────────────────────────────────────────────────────────┐
 *   │ [اسم الملف] by المؤلف          ORIGINALITY REPORT          │
 *   ├────────────────────────────────────────────────────────────┤
 *   │ تاريخ الإرسال | رقم الإرسال | الملف (الحجم) | كلمات | أحرف │
 *   │ Exclude quotes Off · Exclude bibliography On · …           │
 *   ├──────────────────────────────┬─────────────────────────────┤
 *   │  النص المفحوص مع التظليل      │  43% SIMILARITY INDEX       │
 *   │  الملون وأرقام المطابقات      │  31% INTERNET SOURCES       │
 *   │  (مثل عرض Turnitin للوثيقة)   │  38% PUBLICATIONS           │
 *   │                              │  0%  PREPRINTS              │
 *   │                              │  PRIMARY SOURCES            │
 *   │                              │  1 3%  وصف المصدر Publication│
 *   └──────────────────────────────┴─────────────────────────────┘
 *
 * - المصدر الأساسي لكل قطعة متطابقة = أعلى مطابقة فيها (matches[0])
 * - نسبة كل مصدر أساسي = كلمات القطع المنسوبة إليه ÷ إجمالي كلمات النص
 * - نسب الفئات الثلاث (منشورات/برينبرينت/إنترنت) اتحادية: القطعة تحسب
 *   لكل فئة وردت في أي مطابقة منها (لذا مجموعها قد يفوق المؤشر — كما في Turnitin)
 * - مؤشر التشابه الكبير = تغطية اتحادية (كلمات القطع المتطابقة ÷ الكل)
 *   مع إظهار درجة المحرك المرجحة في التذييل
 *
 * يُستخدم في موضعين: dashboard.php (مدمج) و export-report.php (ملف مستقل)
 * الأنماط في assets/css/report.css (وتُدمج حرفياً في الملف المستقل)
 */

declare(strict_types=1);

if (!class_exists('TurnitinReport')) {

class TurnitinReport
{
    /** فئات المصادر → بطاقات التوزيع الثلاث */
    private const SOURCE_CATEGORIES = [
        // قواعد بيانات المنشورات العلمية (المحكّمة)
        'crossref' => 'publications', 'openalex' => 'publications', 'semantic_scholar' => 'publications',
        'pubmed' => 'publications', 'doaj' => 'publications', 'europepmc' => 'publications',
        'eric' => 'publications', 'datacite' => 'publications', 'dblp' => 'publications',
        'inspire' => 'publications', 'springer' => 'publications', 'ieee' => 'publications',
        'scopus' => 'publications',
        // مستودعات البرينبرينت (قبل مراجعة الأقران)
        'arxiv' => 'preprints', 'biorxiv' => 'preprints', 'medrxiv' => 'preprints',
        'chemrxiv' => 'preprints', 'research_square' => 'preprints', 'preprints_org' => 'preprints',
        'ssrn' => 'preprints', 'openreview' => 'preprints', 'epmc_preprint' => 'preprints',
        // إنترنت ومستودعات عامة
        'google_scholar' => 'internet', 'openaire' => 'internet', 'zenodo' => 'internet',
        'hal' => 'internet', 'figshare' => 'internet', 'core' => 'internet',
    ];

    /** لوحة ألوان التظليل (30 لوناً فاتحاً بنمط Turnitin، تدور بعد النفاد) */
    private const PALETTE = [
        '#f6cfd0', '#f6dfc0', '#f5eec0', '#ddf0c0', '#c8ecd0', '#c6e8e2', '#c6e0f0', '#d4cdf0',
        '#e9cdf0', '#f5cde4', '#f6d2c8', '#f6e4bb', '#f2f2c5', '#dff2bb', '#c9f2c5', '#bfeee6',
        '#c2def2', '#d8d2f4', '#ecd2f4', '#f8d2e7', '#f9d9cf', '#f9e9c3', '#f7f7c9', '#e5f7c3',
        '#d0f7c9', '#c9f5ec', '#cde8f7', '#dee0f9', '#f0ddf9', '#fadcef',
    ];

    /** نصوص ثنائية اللغة [عربي, إنجليزي] — متوافقة مع i18n.php */
    private const T = [
        'originality_report' => ['تقرير الأصالة', 'ORIGINALITY REPORT'],
        'similarity_index'   => ['مؤشر التشابه', 'SIMILARITY INDEX'],
        'internet_sources'   => ['مصادر الإنترنت', 'INTERNET SOURCES'],
        'publications'       => ['منشورات علمية', 'PUBLICATIONS'],
        'preprints'          => ['برينبرينت', 'PREPRINTS'],
        'primary_sources'    => ['المصادر الأساسية', 'PRIMARY SOURCES'],
        'submission_date'    => ['تاريخ الإرسال', 'SUBMISSION DATE'],
        'submission_id'      => ['رقم الإرسال', 'SUBMISSION ID'],
        'file_name'          => ['اسم الملف', 'FILE NAME'],
        'word_count'         => ['عدد الكلمات', 'WORD COUNT'],
        'character_count'    => ['عدد الأحرف', 'CHARACTER COUNT'],
        'by'                 => ['بواسطة', 'by'],
        'no_plagiarism'      => ['لم يتم كشف انتحال', 'No plagiarism detected'],
        'potential_plagiarism' => ['انتحال محتمل', 'Potential plagiarism'],
        'extensive_plagiarism' => ['انتحال واسع', 'Extensive plagiarism'],
        'exclude_quotes'     => ['استبعاد الاقتباسات', 'Exclude quotes'],
        'exclude_bibliography' => ['استبعاد المراجع', 'Exclude bibliography'],
        'exclude_matches'    => ['استبعاد المطابقات', 'Exclude matches'],
        'on'                 => ['مفعّل', 'On'],
        'off'                => ['متوقف', 'Off'],
        'document_text'      => ['النص المفحوص', 'DOCUMENT TEXT'],
        'type_publications' => ['منشور علمي', 'Publication'],
        'type_preprints'    => ['برينبرينت', 'Preprint'],
        'type_internet'     => ['مصدر إنترنت', 'Internet Source'],
        'no_matches'         => ['لم يتم العثور على تطابقات — لم يُعثر على نص مشابه في المصادر المفحوصة', 'No matches found — no similar text was found in the checked sources'],
        'net_warning'        => ['نتيجة غير موثوقة: لم يُستعلم عن أي مصدر علمي أثناء هذا الفحص (مشكلة اتصال) — النسب لا تعني أصالة النص', 'Unreliable result: no scientific source was reachable during this check (connection issue) — the percentages do not mean originality'],
        'partial_warning'    => ['نتيجة جزئية: نفدت الميزانية الزمنية قبل فحص كل النص، والنسب تعبّر عن الجزء المفحوص فقط', 'Partial result: the time budget ran out before checking the whole text; percentages reflect the checked part only'],
        'arabic_note'        => [
            'ملاحظة حول تغطية العربية: النص في معظمه بالعربية، والقواعد الأكاديمية المفتوحة المفحوصة (Crossref وOpenAlex وPubMed وغيرها) تغطيتها للمحتوى العربي محدودة جداً، لذا فنسبة الأصالة المرتفعة هنا أضعف دلالة منها للنصوص الإنجليزية ولا تنفي وجود مصادر عربية غير مفهرسة في هذه القواعد',
            'Arabic coverage note: the text is mostly Arabic, and the open academic databases checked (Crossref, OpenAlex, PubMed, etc.) have very limited Arabic content coverage. A high originality score here is weaker evidence than for English text and does not rule out Arabic sources not indexed in these databases',
        ],
        'chunks_checked'     => ['قطع مفحوصة', 'chunks checked'],
        'chunks_matched'     => ['قطع متطابقة', 'matched'],
        'sources_responded'  => ['مصادر استجابت', 'sources responded'],
        'processing_time'    => ['زمن الفحص', 'scan time'],
        'engine_score'       => ['درجة المحرك المرجحة', 'weighted engine score'],
        'checked_against'    => ['فُحص ضد', 'checked against'],
        'matched_words'      => ['كلمات متطابقة', 'matched words'],
        'not_checked'        => ['غير مفحوصة (نفد الوقت)', 'not checked (time budget)'],
        'doi_citation'       => ['مطابقة اقتباس DOI', 'DOI citation match'],
        'show_in_text'       => ['إظهار في النص', 'show in text'],
        'generated_by'       => ['وُلّد بواسطة', 'Generated by'],
        // 🎯 أطول سلسلة حرفية متطابقة (كلمات متتالية) لكل مصدر أساسي
        'longest_streak'     => ['أطول تطابق حرفي', 'longest verbatim run'],
        // 📄 شفافية إعادة الفحص (حل لبس «النسبة الثانية أعلى = تخزين الملفات؟»)
        'no_storage_note'    => [
            'الوثائق المفحوصة لا تُخزَّن ولا تُقارن ببعضها إطلاقاً: كل فحص يجري مباشرة ضد قواعد البيانات العلمية الخارجية فقط، والنسب لا ترتفع أبداً بسبب تخزين الملفات. ولضمان ثبات النتيجة عند إعادة الفحص: الاستعلامات الناجحة تُحفظ مؤقتاً (24 ساعة) والإخفاقات (مهلة/حجب/تجاوز حد) تُذكر 10 دقائق — فأي إعادة فحص خلال 10 دقائق تعطي نفس النتيجة تماماً. بعد انقضائها تُعاد محاولة المصادر المتعثرة، فقد تتحسن التغطية وترتفع النسبة قليلاً لأن مصدراً استجاب هذه المرة بعد أن فشل سابقاً — وهذا تحسّن حقيقي في دقة الفحص وليس تخزيناً لوثيقتك',
            'Checked documents are never stored or compared against each other: every check runs live against external academic databases only, and scores never rise because of file storage. To guarantee stable re-checks: successful queries are cached for 24 hours and failures (timeouts/blocks/rate limits) are memoized for 10 minutes — re-checking within 10 minutes returns exactly the same result. After that window, previously failing sources are retried, so coverage may improve and the score may rise slightly because a source responded this time after failing before — a genuine scan improvement, never storage of your document',
        ],
        'coverage_note_pre'  => ['تقلّص تلقائي للمصادر حمايةً للتغطية الكاملة — أُسقط', 'Auto-reduced sources to protect full coverage — dropped'],
        'coverage_note_post' => ['ليكتمل فحص الوثيقة كاملة ضمن الميزانية الزمنية بدل ترك أجزاء بلا فحص', 'so the whole document completes within the time budget instead of leaving parts unchecked'],
    ];

    /* ============================================================
     * البناء: نموذج التقرير من نتيجة الفحص
     * ============================================================ */

    /**
     * @param array $r نتيجة PlagiarismChecker::check() (مع chunks/doi_matches/stats/meta)
     * @return array نموذج التقرير (مصادر مرقمة + نسب + خريطة تظليل القطع)
     */
    public static function build(array $r): array
    {
        $chunks = $r['chunks'] ?? [];
        if (!is_array($chunks)) $chunks = [];

        $totalWords = 0;
        $matchedWords = 0;
        $papers = [];                     // key => بيانات المصدر الأساسي
        $catWords = ['publications' => 0, 'preprints' => 0, 'internet' => 0];
        $chunkAttr = [];                  // chunk_index => ['key'=>..] للقطع المتطابقة
        $skippedCount = 0;

        // ترتيب القطع بفهرسها الأصلي ليعرض النص بترتيبه الصحيح
        uasort($chunks, fn($a, $b) => ($a['chunk_index'] ?? 0) <=> ($b['chunk_index'] ?? 0));

        foreach ($chunks as $c) {
            $w = self::words($c['chunk_text'] ?? '');
            $totalWords += $w;
            if (!empty($c['skipped'])) { $skippedCount++; continue; }

            $matches = $c['matches'] ?? [];
            if (empty($matches) || !is_array($matches)) continue;
            $matchedWords += $w;

            // نسب الفئات اتحادياً: القطعة تُحسب لأي فئة وردت ضمن مطابقاتها
            $cats = [];
            foreach ($matches as $m) {
                $cats[self::categorize((string)($m['source'] ?? ''))] = true;
            }
            foreach (array_keys($cats) as $cat) {
                if (isset($catWords[$cat])) $catWords[$cat] += $w;
            }

            // المصدر الأساسي للقطعة = أعلى مطابقة (matches مرتبة تنازلياً من المحرك)
            $top = $matches[0];
            $key = self::paperKey($top);
            if (!isset($papers[$key])) {
                $papers[$key] = self::paperRow($top) + ['words' => 0, 'chunks' => 0, 'is_doi' => false];
            }
            $papers[$key]['_key'] = $key;
            $papers[$key]['words'] += $w;
            $papers[$key]['chunks']++;
            $sim = (float)($top['similarity'] ?? 0);
            if ($sim > $papers[$key]['max_similarity']) $papers[$key]['max_similarity'] = $sim;
            // 🎯 أطول سلسلة حرفية متطابقة مع هذا المصدر — تُعرض بجوار المصدر
            $streak = (int)($top['streak'] ?? 0);
            if ($streak > (int)($papers[$key]['max_streak'] ?? 0)) $papers[$key]['max_streak'] = $streak;

            $chunkAttr[(int)($c['chunk_index'] ?? 0)] = ['key' => $key, 'pct' => $top['similarity_percent'] ?? 0];
        }

        // مطابقات DOI المباشرة (اقتباسات) — ليست منسوبة لقطع نصية
        foreach (($r['doi_matches'] ?? []) as $d) {
            if (!is_array($d)) continue;
            $key = self::paperKey($d);
            if (!isset($papers[$key])) {
                $papers[$key] = self::paperRow($d) + ['words' => 0, 'chunks' => 0, 'is_doi' => true];
                $papers[$key]['_key'] = $key;
            }
        }

        // الترتيب: التغطية (كلمات) ثم قوة أعلى مطابقة — ثم الترقيم والتلوين
        usort($papers, fn($a, $b) =>
            ($b['words'] <=> $a['words']) ?: ($b['max_similarity'] <=> $a['max_similarity']));
        $papers = array_slice($papers, 0, 200);

        $numByKey = [];
        foreach ($papers as $i => &$p) {
            $p['num'] = $i + 1;
            $p['color'] = self::PALETTE[$i % count(self::PALETTE)];
            $p['category'] = self::categorize($p['source']);
            $p['percent'] = $totalWords > 0 ? ($p['words'] / $totalWords) * 100 : 0.0;
            $p['percent_label'] = self::percentLabel($p['percent'], $p['is_doi']);
            if (!empty($p['_key'])) $numByKey[$p['_key']] = $p['num'];
        }
        unset($p);

        // أرقام القطع بعد الترقيم النهائي (ورقة خارج أول 200 لا رقم لها → بلا تظليل رقمي)
        foreach ($chunkAttr as $idx => $a) {
            $chunkAttr[$idx]['num'] = $numByKey[$a['key']] ?? null;
        }

        $catPct = [];
        foreach ($catWords as $cat => $w) {
            $catPct[$cat] = $totalWords > 0 ? (int)round(($w / $totalWords) * 100) : 0;
        }

        $coverage = $totalWords > 0 ? min(100.0, ($matchedWords / $totalWords) * 100) : 0.0;

        return [
            'total_words'    => $totalWords,
            'matched_words'  => $matchedWords,
            'coverage_percent' => round($coverage, 0),
            'classification' => self::classifyCoverage($coverage),
            'categories'     => $catPct,
            'papers'         => $papers,
            'chunk_attr'     => $chunkAttr,
            'skipped_chunks' => $skippedCount,
            'total_chunks'   => count($chunks),
        ];
    }

    /* ============================================================
     * العرض
     * ============================================================ */

    /**
     * عرض التقرير (يُدمج في dashboard أو في الملف المستقل)
     *
     * @param array $r    نتيجة الفحص
     * @param array $m    نموذج build()
     * @param array $meta ميتا الإرسال (submission_id, author, file_name, ...)
     * @param array $opts [standalone=>bool, alerts=>bool,
     *                     inline_colors=>bool (ألوان مضمّنة للتوافق مع Word)،
     *                     doc=>bool (تخطيط صديق لـ Word: بلا SVG وروابط)،
     *                     side_first=>bool (الملخص قبل النص — لرصّ Word العمودي)]
     */
    public static function render(array $r, array $m, array $meta, array $opts = []): string
    {
        $isRtl = (($meta['dir'] ?? 'rtl') === 'rtl');
        $L = fn(string $k): string => self::T[$k][$isRtl ? 0 : 1];
        $e = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');

        // أوضاع العرض (تُستخدم لملف Word الذي لا يفهم متغيرات CSS ولا SVG)
        $ic        = !empty($opts['inline_colors']);
        $doc       = !empty($opts['doc']);
        $sideFirst = !empty($opts['side_first']);

        $stats = $r['stats'] ?? [];
        $paperName = $meta['file_name'] ?? ($isRtl ? 'نص مُدخل' : 'Pasted text');
        $fileSize = (int)($meta['file_size'] ?? 0);
        $sizeLabel = $fileSize > 0 ? ' (' . self::humanSize($fileSize) . ')' : '';
        $ts = (int)($meta['submitted_at'] ?? time());
        $dateLabel = date('j-M-Y h:iA', $ts) . ' (UTC' . date('O', $ts) . ')';
        $subId = (string)($meta['submission_id'] ?? ('' . (100000000 + (crc32('x') % 899999999))));
        $author = $meta['author'] ?? '—';
        $cls = $m['classification'] ?? 'no_plagiarism';
        $excludeRefs = !empty($r['applied_settings']['exclude_references']);

        // ── الترويسة: اسم الملف + العنوان (وسوم HTML4 كلاسيكية في وضع Word) ──
        $h  = $doc ? '<div class="tr-report" id="tr-report">' : '<section class="tr-report" id="tr-report">';
        if ($doc) {
            // Word/LibreOffice لا يرسمان خلفيات div → جدول بخلفية خلايا صلبة
            $h .= '<table class="tr-head" cellspacing="0" cellpadding="0" width="100%"><tr>'
                . '<td bgcolor="#16304f" style="background-color:#16304f;color:#ffffff;padding:12px 16px;font-size:15px;font-weight:700;">'
                . $e($paperName)
                . '<div style="font-size:11px;font-weight:400;">' . $e($L('by')) . ' ' . $e($author) . '</div>'
                . '</td>'
                . '<td bgcolor="#16304f" style="background-color:#16304f;color:#ffffff;padding:12px 16px;text-align:' . ($isRtl ? 'left' : 'right') . ';font-size:11px;font-weight:700;white-space:nowrap;">'
                . $e($L('originality_report'))
                . '</td>'
                . '</tr></table>';
        } else {
            $h .= '<header class="tr-head">'
                . '<div class="tr-doc">'
                . '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>'
                . '<div><div class="tr-doc-name">' . $e($paperName) . '</div>'
                . '<div class="tr-doc-by">' . $e($L('by')) . ' <b>' . $e($author) . '</b></div></div>'
                . '</div>'
                . '<div class="tr-title">' . $e($L('originality_report')) . '</div>'
                . '</header>';
        }

        // ── بيانات الإرسال ──
        $metaItems = [
            [$L('submission_date'), $dateLabel],
            [$L('submission_id'), $subId],
            [$L('file_name'), $e($paperName) . $e($sizeLabel)],
            [$L('word_count'), (string)($stats['total_words'] ?? $m['total_words'])],
            [$L('character_count'), (string)($stats['total_chars'] ?? 0)],
        ];
        $h .= '<div class="tr-meta">';
        foreach ($metaItems as [$label, $value]) {
            $h .= '<div><label>' . $e($label) . '</label><b>' . $value . '</b></div>';
        }
        $h .= '</div>';

        // ── شريط خيارات الاستبعاد (كما في تذييل Turnitin) ──
        $h .= '<div class="tr-filters">'
            . '<span>' . $e($L('exclude_quotes')) . ' <b class="off">' . $e($L('off')) . '</b></span>'
            . '<span>' . $e($L('exclude_bibliography')) . ' <b class="' . ($excludeRefs ? 'on' : 'off') . '">' . $e($excludeRefs ? $L('on') : $L('off')) . '</b></span>'
            . '<span>' . $e($L('exclude_matches')) . ' <b class="off">' . $e($L('off')) . '</b></span>'
            . '</div>';

        // ── تحذيرات (للملف المستقل فقط — في اللوحة تظهر أعلى الصفحة) ──
        if (!empty($opts['alerts'])) {
            if (!empty($stats['network_failure']) || !empty($stats['no_queries_built'])) {
                $h .= '<div class="tr-alert tr-alert-red"><b>' . $e($L('net_warning')) . '</b></div>';
            } elseif (!empty($stats['time_budget_exceeded'])) {
                $h .= '<div class="tr-alert tr-alert-amber"><b>' . $e($L('partial_warning')) . '</b></div>';
            }
            // 📡 توضيح تغطية العربية: نص عربي + تشابه شبه معدوم + مصادر استجابت
            // فعلاً = الأصالة المرتفعة مفسّرة هنا بحدود تغطية القواعد المفتوحة
            // للعربية (تفسير صادق بدل شك «هل الـ100% أصالة حقيقية؟»)
            $arabicRatio = (float)($stats['text_arabic_ratio'] ?? 0);
            $overallPct  = (float)($r['overall_percent'] ?? 0);
            if ($arabicRatio > 0.50
                && $overallPct < 5.0
                && (int)($stats['sources_responded'] ?? 0) > 0
                && empty($stats['network_failure'])) {
                $h .= '<div class="tr-alert tr-alert-blue"><b>' . $e($L('arabic_note')) . '</b></div>';
            }
        }

        // ── الجسم: النص + الشريط الجانبي (يُبنيان بشكل منفصل للسماح بتقديم الملخص في Word) ──
        $paperHtml = '';
        $sideHtml  = '';

        // (1) النص المفحوص مع التظليل
        // 📊 وضع البلوكات: عند توفر بنية المستند (فقرات + جداول — من استخراج
        // DOCX المهيكل) يُعرض المستند بهيئته الأصلية: الجداول «جداول» حقيقية
        // بتظليل ملون على مستوى الخلية، والفقرات بنصها الكامل مع تظليل مقاطع
        // القطع المتطابقة داخلها. الوضع القديم (تتابع نصوص القطع) يبقى
        // احتياطاً للنتائج بلا بنية (نتائج قديمة / نص ملصق بلا فقرات).
        $docBlocks = (isset($r['blocks']) && is_array($r['blocks']) && $r['blocks'] !== [])
            ? $r['blocks'] : null;
        $paperHtml .= '<div class="tr-paper"><h3 class="tr-paper-title">' . $e($L('document_text')) . '</h3><div class="tr-text' . ($docBlocks !== null ? ' tr-blocks' : '') . '">';
        if ($docBlocks !== null) {
            $paperHtml .= self::renderBlocksDocument($r, $m, $docBlocks, $doc, $ic, $e, $L);
        } else {
        $chunks = $r['chunks'] ?? [];
        if (!is_array($chunks) || empty($chunks)) {
            $paperHtml .= '<p class="tr-empty">—</p>';
        } else {
            uasort($chunks, fn($a, $b) => ($a['chunk_index'] ?? 0) <=> ($b['chunk_index'] ?? 0));
            foreach ($chunks as $c) {
                $idx = (int)($c['chunk_index'] ?? 0);
                $text = (string)($c['chunk_text'] ?? '');
                if ($text === '') continue;
                $attr = $m['chunk_attr'][$idx] ?? null;
                $num = $attr['num'] ?? null;
                if ($attr && $num !== null) {
                    $paper = self::findPaper($m['papers'], (int)$num);
                    $color = $paper['color'] ?? '#e8e8e8';
                    $tip = $paper ? (($attr['pct'] ?? 0) . '% — ' . $paper['title']) : '';
                    // Word لا يفهم متغيرات CSS (--tr-c) → ألوان مضمّنة مباشرة
                    $tag = $doc ? 'span' : 'mark';
                    $colorAttr = $ic ? 'background-color:' . $color : '--tr-c:' . $color;
                    $flag = $doc
                        ? '<span class="tr-flag" style="background:#33455e;color:#fff">' . (int)$num . '</span>'
                        : '<a class="tr-flag" href="#tr-src-' . (int)$num . '" title="' . $e($L('show_in_text')) . '">' . (int)$num . '</a>';
                    $paperHtml .= '<' . $tag . ' class="tr-m" id="tr-chunk-' . $idx . '" style="' . $colorAttr . '" title="' . $e($tip) . '">'
                        . $flag
                        . $e($text) . '</' . $tag . '> ';
                } elseif ($attr) {
                    // متطابقة لكن ورقتها خارج قائمة المصادر الأساسية (نادر جداً) — تظليل محايد
                    $tag = $doc ? 'span' : 'mark';
                    $paperHtml .= '<' . $tag . ' class="tr-m tr-m-neutral"' . ($ic ? ' style="background-color:#eceff3"' : '') . ' title="' . $e((string)($attr['pct'] ?? 0)) . '%">' . $e($text) . '</' . $tag . '> ';
                } elseif (!empty($c['skipped'])) {
                    $paperHtml .= '<span class="tr-chunk tr-skip" dir="auto"' . ($ic ? ' style="background-color:#eceff3"' : '') . ' title="' . $e($L('not_checked')) . '">' . $e($text) . '</span> ';
                } else {
                    $paperHtml .= '<span class="tr-chunk" dir="auto">' . $e($text) . '</span> ';
                }
            }
        }
        }
        $paperHtml .= '</div></div>';

        // (2) الشريط الجانبي: المؤشر + الفئات + المصادر الأساسية (div في وضع Word)
        $sideHtml .= $doc ? '<div class="tr-side">' : '<aside class="tr-side">';
        if ($doc) {
            // بطاقة المؤشر كجدول بخلفية صلبة + لون التصنيف
            $clsColor = match ($cls) {
                'no_plagiarism' => '#16a34a',
                'potential_plagiarism' => '#d97706',
                default => '#dc2626',
            };
            $sideHtml .= '<table class="tr-index" cellspacing="0" cellpadding="0" width="100%"><tr>'
                . '<td bgcolor="#16304f" style="background-color:#16304f;color:#ffffff;padding:14px 10px;text-align:center;">'
                . '<div style="font-size:36px;font-weight:800;line-height:1.1;">' . (int)$m['coverage_percent'] . '%</div>'
                . '<div style="font-size:10px;font-weight:700;">' . $e($L('similarity_index')) . '</div>'
                . '<div style="font-size:11px;font-weight:700;margin-top:6px;color:' . $clsColor . ';">' . $e($L($cls)) . '</div>'
                . '</td></tr></table>'
                . '<div style="font-size:4px;line-height:4px;">&nbsp;</div>'
                . '<table class="tr-cats" cellspacing="0" cellpadding="0" width="100%"><tr>';
            foreach ([['internet', 'internet_sources'], ['publications', 'publications'], ['preprints', 'preprints']] as [$catKey, $tKey]) {
                $sideHtml .= '<td bgcolor="#e9f0f8" style="background-color:#e9f0f8;border:1px solid #d3e0ee;padding:8px 3px;text-align:center;width:33%;">'
                    . '<b style="font-size:16px;color:#16304f;">' . (int)($m['categories'][$catKey] ?? 0) . '%</b>'
                    . '<div style="font-size:9px;color:#4c617e;font-weight:700;">' . $e($L($tKey)) . '</div>'
                    . '</td>';
            }
            $sideHtml .= '</tr></table><div style="font-size:6px;line-height:6px;">&nbsp;</div>';
        } else {
            $sideHtml .= '<div class="tr-index tr-cls-' . $e($cls) . '">'
                . '<div class="tr-idx-num">' . (int)$m['coverage_percent'] . '%</div>'
                . '<div class="tr-idx-label">' . $e($L('similarity_index')) . '</div>'
                . '<div class="tr-idx-cls">' . $e($L($cls)) . '</div>'
                . '</div>';

            $sideHtml .= '<div class="tr-cats">'
                . '<div class="tr-cat"><b>' . (int)($m['categories']['internet'] ?? 0) . '%</b><span>' . $e($L('internet_sources')) . '</span></div>'
                . '<div class="tr-cat"><b>' . (int)($m['categories']['publications'] ?? 0) . '%</b><span>' . $e($L('publications')) . '</span></div>'
                . '<div class="tr-cat"><b>' . (int)($m['categories']['preprints'] ?? 0) . '%</b><span>' . $e($L('preprints')) . '</span></div>'
                . '</div>';
        }

        $papers = $m['papers'] ?? [];
        $sideHtml .= '<div class="tr-ps-head"><span>' . $e($L('primary_sources')) . '</span><span>(' . count($papers) . ')</span></div>';

        if (empty($papers)) {
            $sideHtml .= '<div class="tr-no-sources">' . $e($L('no_matches')) . '</div>';
        } else {
            $sideHtml .= '<ol class="tr-list">';
            foreach ($papers as $p) {
                $typeKey = 'type_' . $p['category'];
                $firstChunk = self::firstChunkOf($m, (int)$p['num']);
                $chipStyle = $ic ? 'background-color:' . $p['color'] : '--tr-c:' . $p['color'];
                if ($firstChunk !== null && !$doc) {
                    $numChip = '<a class="tr-num" style="' . $chipStyle . '" href="#tr-chunk-' . (int)$firstChunk . '">' . (int)$p['num'] . '</a>';
                } else {
                    $numChip = '<span class="tr-num" style="' . $chipStyle . '">' . (int)$p['num'] . '</span>';
                }
                $sideHtml .= '<li id="tr-src-' . (int)$p['num'] . '">'
                    . $numChip
                    . '<span class="tr-pct">' . $e($p['percent_label']) . '</span>'
                    . '<div class="tr-desc">'
                    . self::renderPaperDesc($p, $e, $isRtl)
                    . '<div class="tr-type">' . $e($L($typeKey)) . ($p['is_doi'] ? ' · ' . $e($L('doi_citation')) : '') . ' · ' . $e($p['source'])
                    . ((int)($p['max_streak'] ?? 0) > 0 ? ' · ' . $e($L('longest_streak')) . ': ' . (int)$p['max_streak'] : '')
                    . '</div>'
                    . '</div>'
                    . '</li>';
            }
            $sideHtml .= '</ol>';
        }
        $sideHtml .= $doc ? '</div>' : '</aside>';

        // في Word تُرصّ الأعمدة عمودياً → نُقدّم الملخص (الشريط الجانبي) على النص
        $h .= '<div class="tr-body">' . ($sideFirst ? $sideHtml . $paperHtml : $paperHtml . $sideHtml) . '</div>';

        // ── التذييل: إحصاءات المحرك + المصادر المستخدمة ──
        $responded = (int)($stats['sources_responded'] ?? ($stats['sources_count'] ?? 0));
        $queried = (int)($stats['sources_queried'] ?? $responded);
        $checkedChunks = (int)($stats['chunks_checked'] ?? ($m['total_chunks'] - ($m['skipped_chunks'] ?? 0)));
        $enginePct = (string)($r['overall_percent'] ?? '0');
        $engineCls = (string)($r['classification'] ?? 'no_plagiarism');
        $srcList = implode(' · ', array_map('strval', (array)($r['applied_settings']['sources'] ?? [])));

        $foot = [
            $checkedChunks . '/' . $m['total_chunks'] . ' ' . $L('chunks_checked'),
            (string)($stats['matched_chunks'] ?? 0) . ' ' . $L('chunks_matched'),
            $m['matched_words'] . '/' . $m['total_words'] . ' ' . $L('matched_words'),
            $responded . '/' . $queried . ' ' . $L('sources_responded'),
            ($stats['processing_time_sec'] ?? 0) . 's ' . $L('processing_time'),
            $L('engine_score') . ': ' . $enginePct . '% (' . $L($engineCls) . ')',
        ];
        $h .= ($doc ? '<div class="tr-foot">' : '<footer class="tr-foot">') . '<span>' . $e(implode(' · ', $foot)) . '</span>'
            . ($srcList !== '' ? '<span class="tr-foot-src">' . $e($L('checked_against')) . ': ' . $e($srcList) . '</span>' : '')
            . ($doc ? '</div>' : '</footer>');

        // 📄 توضيح التقليص التلقائي للمصادر (حماية التغطية الكاملة)
        $autoReduced = (array)($stats['sources_auto_reduced'] ?? []);
        if (!empty($autoReduced)) {
            $h .= '<div class="tr-note"><b>' . $e($L('coverage_note_pre')) . ' '
                . $e(implode(' · ', array_map('strval', array_keys($autoReduced))))
                . '</b> — ' . $e($L('coverage_note_post')) . '</div>';
        }

        // 📄 شفافية إعادة الفحص والخصوصية: الوثائق لا تُخزَّن ولا تُقارن
        // ببعضها إطلاقاً — يعالج الالتباس «لماذا نسبة الفحص الثاني أعلى؟»
        // (السبب: كاش استعلامات 24 ساعة يجعل كل المصادر تجيب فوراً، لا تخزين)
        $h .= '<div class="tr-note tr-note-privacy">' . $e($L('no_storage_note')) . '</div>';

        $h .= $doc ? '</div>' : '</section>';
        return $h;
    }

    /**
     * الملف المستقل القابل للطباعة/المشاركة (يستخدمه export-report.php)
     *
     * @param array $opts [print=>bool] فتح نافذة الطباعة تلقائياً بعد التحميل
     *                    (مسار «تصدير PDF»: يختار المستخدم حفظ بصيغة PDF)
     */
    public static function renderStandalone(array $r, array $m, array $meta, array $opts = []): string
    {
        $isRtl = (($meta['dir'] ?? 'rtl') === 'rtl');
        $dir = $isRtl ? 'rtl' : 'ltr';
        $lang = $isRtl ? 'ar' : 'en';
        $appName = (string)($meta['app_name'] ?? ($isRtl ? 'فاحص الانتحال العلمي' : 'Scientific Plagiarism Checker'));
        $subId = (string)($meta['submission_id'] ?? '');
        $e = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
        $print = !empty($opts['print']);

        $cssFile = __DIR__ . '/../assets/css/report.css';
        $css = is_file($cssFile) ? (string)file_get_contents($cssFile) : '';

        $title = ($meta['file_name'] ?? 'document') . ' — ' . self::T['originality_report'][$isRtl ? 0 : 1] . ' ' . $subId;

        // شريط أدوات لا يُطبع: إرشاد حفظ PDF + زر طباعة يدوي (لو حُجب التلقائي)
        $printBar = '<div class="tr-printbar no-print">'
            . '<span>'
            . ($isRtl
                ? 'لحفظ التقرير كملف PDF كامل: اختر في نافذة الطباعة «حفظ بصيغة PDF» أو طابعة «Microsoft Print to PDF»'
                : 'To save the full report as PDF: pick "Save as PDF" or "Microsoft Print to PDF" in the print dialog')
            . '</span>'
            . '<button type="button" onclick="window.print()">'
            . ($isRtl ? 'طباعة / حفظ PDF' : 'Print / Save PDF')
            . '</button>'
            . '</div>';

        // فتح نافذة الطباعة تلقائياً بعد عرض الصفحة (بدون أي أقواس زاوية داخل النص)
        $autoPrint = $print
            ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.print();},450);});</script>'
            : '';

        $x  = '<!DOCTYPE html><html lang="' . $lang . '" dir="' . $dir . '"><head><meta charset="UTF-8">'
            . '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
            . '<title>' . $e($title) . '</title>'
            . '<style>' . $css . '</style>'
            . '<style>'
            . 'body{margin:0;background:#eef2f7;font-family:"Tajawal","Segoe UI",Tahoma,Arial,sans-serif;color:#1f2d3d;padding:24px 12px;}'
            . '.tr-page{max-width:1060px;margin:0 auto;}'
            . '.tr-brand{font-size:12.5px;color:#51637c;margin:0 4px 10px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;}'
            . '.tr-brand b{color:#1e3a5f}'
            . '</style></head><body>'
            . $printBar
            . '<div class="tr-page">'
            . '<div class="tr-brand"><span>' . $e(self::T['originality_report'][$isRtl ? 0 : 1]) . ' #' . $e($subId) . '</span>'
            . '<span>' . $e(self::T['generated_by'][$isRtl ? 0 : 1]) . ' <b>' . $e($appName) . '</b></span></div>'
            . self::render($r, $m, $meta, ['standalone' => true, 'alerts' => true])
            . '</div>'
            . $autoPrint
            . '</body></html>';
        return $x;
    }

    /**
     * نسخة Word ‏(‎.doc) — HTML متوافق مع Microsoft Word وGoogle Docs
     * ====================================================================
     * - نفس تقرير الأصالة لكن بألوان مضمّنة (Word لا يفهم متغيرات CSS)
     * - الملخص أولاً: Word يرصّ الأعمدة عمودياً فيظهر المؤشر والمصادر قبل النص
     * - بلا SVG (دعمه في Word غير موثوق) مع الحفاظ على الأرقام والروابط
     */
    public static function renderWord(array $r, array $m, array $meta): string
    {
        $isRtl = (($meta['dir'] ?? 'rtl') === 'rtl');
        $dir = $isRtl ? 'rtl' : 'ltr';
        $lang = $isRtl ? 'ar' : 'en';
        $appName = (string)($meta['app_name'] ?? ($isRtl ? 'فاحص الانتحال العلمي' : 'Scientific Plagiarism Checker'));
        $subId = (string)($meta['submission_id'] ?? '');
        $e = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');

        $cssFile = __DIR__ . '/../assets/css/report.css';
        $css = is_file($cssFile) ? (string)file_get_contents($cssFile) : '';

        $title = ($meta['file_name'] ?? 'document') . ' — ' . self::T['originality_report'][$isRtl ? 0 : 1] . ' ' . $subId;

        // تجاوزات خاصة بـ Word: التدرجات اللونية ومتغيرات CSS وGrid غير مدعومة
        // (الألوان الأساسية صارت مضمّنة عبر خيار inline_colors في render)
        $wordCss = ''
            . 'body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;}'
            . '.tr-head,.tr-index{background:#16304f !important;}'
            . '.tr-cat b,.tr-pct{color:#16304f !important;}'
            . '.tr-brand{font-size:12.5px;color:#51637c;margin:0 0 10px;display:block;}'
            . '.tr-brand b{color:#1e3a5f}'
            . '.tr-body{display:block !important;}'
            . '.tr-cats{display:block !important;}'
            . '.tr-cat{display:inline-block !important;min-width:130px;margin:4px 6px 4px 0;vertical-align:top;}'
            . '.tr-meta{display:block !important;}'
            . '.tr-meta > div{display:inline-block !important;min-width:180px;margin:2px 10px 2px 0;border:none !important;}'
            . '.tr-list li{display:block !important;}'
            . '.tr-foot{display:block !important;}'
            . '.tr-printbar{display:none !important;}'
            . 'div.WordSection1{page:WordSection1;}'
            . '@page WordSection1{size:21.0cm 29.7cm;margin:2.0cm 1.6cm 2.0cm 1.6cm;}';

        $body = self::render($r, $m, $meta, [
            'standalone'    => true,
            'alerts'        => true,
            'inline_colors' => true,
            'doc'           => true,
            'side_first'    => true,
        ]);

        return '<!DOCTYPE html><html lang="' . $lang . '" dir="' . $dir . '"'
            . ' xmlns:o="urn:schemas-microsoft-com:office:office"'
            . ' xmlns:w="urn:schemas-microsoft-com:office:word"'
            . ' xmlns="http://www.w3.org/TR/REC-html40">'
            . '<head><meta charset="UTF-8">'
            . '<meta name="ProgId" content="Word.Document">'
            . '<meta name="Generator" content="Microsoft Word 15">'
            . '<title>' . $e($title) . '</title>'
            . '<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->'
            . '<style>' . $css . '</style>'
            . '<style>' . $wordCss . '</style>'
            . '</head><body>'
            . '<div class="WordSection1">'
            . '<div class="tr-brand"><span>' . $e(self::T['originality_report'][$isRtl ? 0 : 1]) . ' #' . $e($subId) . '</span>'
            . '<span>' . $e(self::T['generated_by'][$isRtl ? 0 : 1]) . ' <b>' . $e($appName) . '</b></span></div>'
            . $body
            . '</div></body></html>';
    }

    /* ============================================================
     * مساعدات خاصة
     * ============================================================ */

    /* ============================================================
     * 📊 عرض المستند بالبنية الأصلية (فقرات + جداول)
     * ============================================================
     * المدخل: r['blocks'] من استخراج DOCX المهيكل — قائمة مرتبة من:
     *   ['type'=>'p', 'text'=>...]                 فقرة
     *   ['type'=>'table', 'rows'=>[[خلية,خلية…]]]   جدول (صفوف × خلايا)
     *
     * المنهج: نص كل قطعة فحص يُقسم لجُمله، وكل جملة تُطابق حرفياً على
     * نصوص البلوكات المطبعة (نفس الأسلوب الذي بُني به النص المسطح) —
     * فتُظلَّل فقرات بمقاطع دقيقة موضعياً، وتُظلَّل خلايا الجدول المغطاة
     * بجمل متطابقة. النص المعروض هو النص الأصلي كاملاً — حتى الجمل
     * القصيرة التي لم تُشكل قطع فحص — فلا يضيع شيء من المستند.
     */

    /** عرض نص المستند من بلوكاته (فقرات بنص أصلي + جداول HTML حقيقية) */
    private static function renderBlocksDocument(array $r, array $m, array $blocks, bool $doc, bool $ic, callable $e, callable $L): string
    {
        // 1) تهيئة البلوكات: نص أصلي للعرض + نص مطبَّع للمطابقة الحرفية
        $prepared = [];
        foreach ($blocks as $b) {
            if (!is_array($b)) continue;
            if (($b['type'] ?? '') === 'table') {
                $rows = [];
                $rowsNorm = [];
                $rowsFlat = [];
                foreach (($b['rows'] ?? []) as $row) {
                    if (!is_array($row)) continue;
                    $cells = [];
                    $cellsNorm = [];
                    foreach ($row as $cell) {
                        $orig = trim((string)$cell);
                        $cells[] = $orig;
                        $cellsNorm[] = self::normBytes($orig);
                    }
                    if (implode('', $cells) === '') continue; // صف فارغ كلياً
                    $rows[] = $cells;
                    $rowsNorm[] = $cellsNorm;
                    $rowsFlat[] = implode(' | ', $cellsNorm);
                }
                if ($rows === []) continue;
                $prepared[] = [
                    'type' => 'table', 'rows' => $rows,
                    'rows_norm' => $rowsNorm, 'rows_flat' => $rowsFlat,
                    'norm' => implode(' ', $rowsFlat),
                    'cells_attr' => [],
                ];
            } else {
                $text = (string)($b['text'] ?? '');
                if (trim($text) === '') continue;
                [$norm, $map] = self::normWithMap($text);
                if ($norm === '') continue;
                $prepared[] = ['type' => 'p', 'text' => $text, 'norm' => $norm, 'map' => $map, 'intervals' => []];
            }
        }
        if ($prepared === []) return '<p class="tr-empty">—</p>';

        // 2) توزيع جُمل القطع على البلوكات (مؤشر متحرك — الجمل بترتيب المستند)
        $chunks = is_array($r['chunks'] ?? null) ? $r['chunks'] : [];
        uasort($chunks, fn($a, $b) => ($a['chunk_index'] ?? 0) <=> ($b['chunk_index'] ?? 0));
        $pi = 0;
        foreach ($chunks as $c) {
            if (!is_array($c)) continue;
            $cIdx = (int)($c['chunk_index'] ?? 0);
            $attr = $m['chunk_attr'][$cIdx] ?? null;
            $num = ($attr['num'] ?? null) !== null ? (int)$attr['num'] : null;
            $paper = ($num !== null) ? self::findPaper($m['papers'] ?? [], $num) : null;
            $color = (string)($paper['color'] ?? '#e8e8e8');
            $pct = (float)($attr['pct'] ?? 0);
            $kind = 'plain';
            if ($num !== null) $kind = 'match';
            elseif ($attr !== null) $kind = 'neutral';
            elseif (!empty($c['skipped'])) $kind = 'skip';

            foreach (self::chunkSentences((string)($c['chunk_text'] ?? '')) as $sentNorm) {
                $target = self::findBlockForSentence($prepared, $sentNorm, $pi);
                if ($target === null) continue; // جملة بلا مقابل بالبنية (نادرة)
                $pi = $target;
                if ($prepared[$target]['type'] === 'p') {
                    self::attachParagraphSentence($prepared[$target], $sentNorm, $kind, $num, $color, $pct, $cIdx);
                } else {
                    self::attachTableSentence($prepared[$target], $sentNorm, $kind, $num, $color, $pct, $cIdx);
                }
            }
        }

        // 3) عرض البلوكات بترتيب المستند
        $html = '';
        foreach ($prepared as $pb) {
            $html .= $pb['type'] === 'p'
                ? self::renderParagraphBlock($pb, $doc, $ic, $e)
                : self::renderTableBlock($pb, $doc, $ic, $e, $L);
        }
        return $html;
    }

    /** نص مطبَّع للمطابقة الحرفية: بلا محارف تحكم ومسافات مفردة — بنفس حالة الأحرف وترميز البايتات الأصلي */
    private static function normBytes(string $s): string
    {
        $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $s) ?? $s;
        $s = preg_replace('/\s+/u', ' ', $s) ?? $s;
        return trim($s);
    }

    /**
     * مثل normBytes مع خريطة إرجاع: لكل بايت من النص المطبع، موضع بايته
     * في النص الأصلي — تُستخدم لتحويل موضع التطابق إلى مقطع مُظلَّل بالنص
     * الأصلي المعروض (بترميز البايتات فالمقاطع multibyte آمنة).
     *
     * @return array{0: string, 1: int[]}
     */
    private static function normWithMap(string $s): array
    {
        $norm = '';
        $map = [];
        $len = strlen($s);
        $pendingWs = false;
        for ($i = 0; $i < $len; $i++) {
            $o = ord($s[$i]);
            if ($o === 9 || $o === 10 || $o === 13 || $o === 32) {
                $pendingWs = true; // المسافة توضع عند أول حرف بعدها
                continue;
            }
            if ($o < 32 || $o === 127) continue; // محارف تحكم — حذف
            if ($norm !== '' && $pendingWs) {
                $norm .= ' ';
                $map[] = $i;
            }
            $pendingWs = false;
            $norm .= $s[$i];
            $map[] = $i;
        }
        return [$norm, $map];
    }

    /** جمل القطعة مطبَّعة (تقسيم بحدود الجمل نفسها المستخدمة في المحرك) */
    private static function chunkSentences(string $chunkText): array
    {
        $out = [];
        $parts = preg_split('/(?<=[.!?؟۔])\s+/u', $chunkText);
        if (!is_array($parts)) $parts = [$chunkText];
        foreach ($parts as $p) {
            $n = self::normBytes((string)$p);
            if ($n !== '') $out[] = $n;
        }
        return $out;
    }

    /** أول بلوك يحتوي الجملة (بحث من المؤشر المتحرك ثم من البداية) */
    private static function findBlockForSentence(array $prepared, string $sent, int $pi): ?int
    {
        $n = count($prepared);
        if ($n === 0 || $sent === '') return null;
        for ($k = max(0, $pi - 1); $k < $n; $k++) {
            if (self::blockContains($prepared[$k], $sent)) return $k;
        }
        for ($k = 0, $until = max(0, $pi - 1); $k < $until; $k++) {
            if (self::blockContains($prepared[$k], $sent)) return $k;
        }
        return null;
    }

    /** هل البلوك يحتوي الجملة؟ (فقرة: احتواء مباشر؛ جدول: بالفواصل وبلا فواصل الخلايا ثم تراكب كلمات) */
    private static function blockContains(array $b, string $sent): bool
    {
        if ($sent === '') return false;
        if ($b['type'] === 'p') {
            return strpos($b['norm'], $sent) !== false;
        }
        if (strpos($b['norm'], $sent) !== false) return true;
        $stripped = self::stripPipes($sent);
        if ($stripped === '') return false;
        if (strpos($b['norm'], $stripped) !== false) return true;
        foreach (($b['rows_flat'] ?? []) as $rf) {
            if (strpos($rf, $sent) !== false || strpos($rf, $stripped) !== false) return true;
        }
        foreach (($b['rows_norm'] ?? []) as $cells) {
            foreach ($cells as $cn) {
                if ($cn !== '' && (strpos($cn, $stripped) !== false || strpos($stripped, $cn) !== false)) {
                    return true;
                }
            }
        }
        return self::wordCoverageRatio($b['norm'], $stripped) >= 0.5;
    }

    /** إزالة فواصل الخلايا «|» وتطبيع المسافات بعدها */
    private static function stripPipes(string $s): string
    {
        return self::normBytes(str_replace('|', ' ', $s));
    }

    /** نسبة كلمات B الموجودة في A (تغطية A لكلمات B) */
    private static function wordCoverageRatio(string $a, string $b): float
    {
        $wa = self::wordSet($a);
        $wb = self::wordSet($b);
        if ($wb === []) return 0.0;
        $hit = 0;
        foreach (array_keys($wb) as $w) {
            if (isset($wa[$w])) $hit++;
        }
        return $hit / count($wb);
    }

    /** مجموعة كلمات مطبَّعة (أحرف صغيرة — عربية وإنجليزية) */
    private static function wordSet(string $s): array
    {
        $s = function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
        $tokens = preg_split('/[^\p{L}\p{N}]+/u', $s, -1, PREG_SPLIT_NO_EMPTY);
        if (!is_array($tokens) || $tokens === []) return [];
        return array_fill_keys($tokens, true);
    }

    /** إلحاق جملة قطعة بفقرة: مقطع [بداية، نهاية] في نص الفقرة الأصلي */
    private static function attachParagraphSentence(array &$b, string $sentNorm, string $kind, ?int $num, string $color, float $pct, int $chunkIndex): void
    {
        $pos = strpos($b['norm'], $sentNorm);
        if ($pos === false) return;
        $endIdx = $pos + strlen($sentNorm) - 1;
        $map = $b['map'];
        $start = $map[$pos] ?? 0;
        $end = ($endIdx >= 0 && $endIdx < count($map)) ? ((int)$map[$endIdx] + 1) : strlen($b['text']);
        if ($end <= $start) return;
        $b['intervals'][] = [
            'start' => $start, 'end' => $end,
            'kind' => $kind, 'num' => $num, 'color' => $color, 'pct' => $pct,
            'chunk_index' => $chunkIndex,
        ];
    }

    /** إلحاق جملة قطعة بجدول: تظليل الخلايا المغطاة بها (أقوى سمة تفوز بالخلية) */
    private static function attachTableSentence(array &$b, string $sentNorm, string $kind, ?int $num, string $color, float $pct, int $chunkIndex): void
    {
        $stripped = self::stripPipes($sentNorm);
        foreach ($b['rows_norm'] as $ri => $cells) {
            foreach ($cells as $ci => $cn) {
                if ($cn === '') continue;
                // خلية داخل الجملة (خلايا قصيرة: EW) أو الجملة داخل الخلية (خلايا طويلة)
                $covered = ($stripped !== ''
                    && (strpos($stripped, $cn) !== false || strpos($cn, $stripped) !== false));
                if (!$covered) {
                    // تغطية كلمات: أغلب كلمات الخلية موجودة ضمن الجملة
                    $covered = self::wordCoverageRatio($stripped, $cn) >= 0.6;
                }
                if (!$covered) continue;
                $key = $ri . ':' . $ci;
                $cand = ['kind' => $kind, 'num' => $num, 'color' => $color, 'pct' => $pct, 'chunk_index' => $chunkIndex];
                $cur = $b['cells_attr'][$key] ?? null;
                if ($cur === null || self::attrPriority($cand) > self::attrPriority($cur)) {
                    $b['cells_attr'][$key] = $cand;
                }
            }
        }
    }

    /** أولوية سمة تظليل: مطابقة أقوى > محايدة > متروكة */
    private static function attrPriority(array $a): int
    {
        $p = ($a['kind'] === 'match') ? 1000 : ((($a['kind'] ?? '') === 'neutral') ? 500 : (($a['kind'] ?? '') === 'skip' ? 100 : 0));
        return $p + (int) round(((float)($a['pct'] ?? 0)) * 10);
    }

    /**
     * حسم تداخل مقاطع التظليل (نوافذ الكلمات المتداخلة / جمل تعبر بلوكين):
     * الأقوى أولاً، المتروكة (نفاد الوقت) آخراً؛ ثم فرز بالموقع ودمج
     * المتلاصقات من نفس المصدر والنوع (فاصل مسافات فقط بينهما).
     *
     * @return array<int, array{start:int,end:int,kind:string,num:?int,color:string,pct:float,chunk_index:int}>
     */
    private static function resolveIntervals(array $intervals, string $text): array
    {
        if ($intervals === []) return [];
        usort($intervals, fn($a, $b) => self::attrPriority($b) <=> self::attrPriority($a));
        $accepted = [];
        foreach ($intervals as $iv) {
            $ok = true;
            foreach ($accepted as $acc) {
                if ($iv['start'] < $acc['end'] && $acc['start'] < $iv['end']) {
                    $ok = false;
                    break;
                }
            }
            if ($ok) $accepted[] = $iv;
        }
        usort($accepted, fn($a, $b) => ($a['start'] <=> $b['start']) ?: ($a['end'] <=> $b['end']));
        $merged = [];
        foreach ($accepted as $iv) {
            if ($merged !== []) {
                $lastIdx = count($merged) - 1;
                $last = $merged[$lastIdx];
                $gap = (string) substr($text, $last['end'], $iv['start'] - $last['end']);
                if ($iv['start'] >= $last['end'] && trim($gap) === ''
                    && ($last['kind'] === $iv['kind'])
                    && ((string)$last['num'] === (string)$iv['num'])) {
                    $merged[$lastIdx] = [
                        'start' => $last['start'],
                        'end' => max($last['end'], $iv['end']),
                        'kind' => $last['kind'],
                        'num' => $last['num'],
                        'color' => $last['color'],
                        'pct' => max((float)$last['pct'], (float)$iv['pct']),
                        'chunk_index' => $last['chunk_index'],
                    ];
                    continue;
                }
            }
            $merged[] = $iv;
        }
        return $merged;
    }

    /** عرض فقرة بنصها الأصلي مع مقاطع التظليل الملونة داخلها */
    private static function renderParagraphBlock(array $b, bool $doc, bool $ic, callable $e): string
    {
        $text = (string)$b['text'];
        $ivs = self::resolveIntervals($b['intervals'] ?? [], $text);
        if ($ivs === []) {
            return '<p class="tr-p" dir="auto">' . $e($text) . '</p>';
        }
        $html = '';
        $pos = 0;
        foreach ($ivs as $iv) {
            if ($iv['start'] > $pos) {
                $html .= $e(substr($text, $pos, $iv['start'] - $pos));
            }
            $seg = (string) substr($text, $iv['start'], $iv['end'] - $iv['start']);
            if ($seg !== '') {
                $html .= self::wrapSegment($seg, $iv, $doc, $ic, $e);
            }
            if ($iv['end'] > $pos) $pos = $iv['end'];
        }
        if ($pos < strlen($text)) {
            $html .= $e(substr($text, $pos));
        }
        return '<p class="tr-p" dir="auto">' . $html . '</p>';
    }

    /** تغليف مقطع من نص فقرة بعلامة التظليل المناسبة (مطابقة/محايدة/متروكة) */
    private static function wrapSegment(string $seg, array $iv, bool $doc, bool $ic, callable $e): string
    {
        $kind = (string)($iv['kind'] ?? 'plain');
        if ($kind === 'skip') {
            return '<span class="tr-chunk tr-skip" dir="auto"' . ($ic ? ' style="background-color:#eceff3"' : '') . '>'
                . $e($seg) . '</span>';
        }
        if ($kind === 'neutral') {
            $tag = $doc ? 'span' : 'mark';
            return '<' . $tag . ' class="tr-m tr-m-neutral"' . ($ic ? ' style="background-color:#eceff3"' : '') . '>'
                . $e($seg) . '</' . $tag . '>';
        }
        if ($kind !== 'match') return $e($seg);
        $tag = $doc ? 'span' : 'mark';
        $color = (string)$iv['color'];
        $colorAttr = $ic ? 'background-color:' . $color : '--tr-c:' . $color;
        $num = (int)$iv['num'];
        $flag = $doc
            ? '<span class="tr-flag" style="background:#33455e;color:#fff">' . $num . '</span>'
            : '<a class="tr-flag" href="#tr-src-' . $num . '">' . $num . '</a>';
        return '<' . $tag . ' class="tr-m" id="tr-chunk-' . (int)$iv['chunk_index'] . '" style="' . $colorAttr . '"'
            . ' title="' . $e((string)($iv['pct'] ?? 0)) . '%">'
            . $flag . $e($seg) . '</' . $tag . '>';
    }

    /** عرض جدول بصفوفه وخلاياه الأصلية مع تظليل الخلايا المتطابقة */
    private static function renderTableBlock(array $b, bool $doc, bool $ic, callable $e, callable $L): string
    {
        $cellsAttr = $b['cells_attr'] ?? [];
        if ($doc) {
            // Word: جدول بسمة border وألوان خلفية صلبة مضمّنة
            $h = '<table class="tr-table" border="1" cellspacing="0" cellpadding="5" dir="auto" style="border-collapse:collapse;width:100%;margin:10px 0;">';
        } else {
            // dir=auto: اتجاه الجدول (ترتيب الأعمدة) يتبع لغة محتواه — جدول
            // إنجليزي داخل واجهة عربية يظهر بأعمدته الأصلية لا معكوساً
            $h = '<div class="tr-table-wrap"><table class="tr-table" dir="auto">';
        }
        $idsPlaced = [];
        foreach ($b['rows'] as $ri => $cells) {
            $h .= '<tr>';
            foreach ($cells as $ci => $cellText) {
                $a = $cellsAttr[$ri . ':' . $ci] ?? null;
                $idAttr = '';
                if ($a !== null && ($a['kind'] ?? '') === 'match' && !empty($a['chunk_index'])) {
                    $cid = 'tr-chunk-' . (int)$a['chunk_index'];
                    if (!isset($idsPlaced[$cid])) {
                        $idAttr = ' id="' . $cid . '"';
                        $idsPlaced[$cid] = true;
                    }
                }
                if ($a !== null && ($a['kind'] ?? '') === 'match') {
                    $num = (int)$a['num'];
                    $flag = $doc
                        ? '<span class="tr-flag" style="background:#33455e;color:#fff">' . $num . '</span> '
                        : '<a class="tr-flag" href="#tr-src-' . $num . '" title="' . $e($L('show_in_text')) . '">' . $num . '</a> ';
                    $color = (string)$a['color'];
                    $h .= $doc
                        ? '<td' . $idAttr . ' bgcolor="' . $e($color) . '" style="background-color:' . $e($color) . ';" dir="auto">' . $flag . $e($cellText) . '</td>'
                        : '<td' . $idAttr . ' class="tr-td-m" style="--tr-c:' . $e($color) . '" dir="auto">' . $flag . $e($cellText) . '</td>';
                    continue;
                }
                if ($a !== null && ($a['kind'] ?? '') === 'skip') {
                    $h .= $doc
                        ? '<td style="background-color:#eceff3;" dir="auto">' . $e($cellText) . '</td>'
                        : '<td class="tr-td-skip" dir="auto">' . $e($cellText) . '</td>';
                    continue;
                }
                if ($a !== null && ($a['kind'] ?? '') === 'neutral') {
                    $h .= $doc
                        ? '<td style="background-color:#eceff3;" dir="auto">' . $e($cellText) . '</td>'
                        : '<td class="tr-td-m tr-td-neutral" dir="auto">' . $e($cellText) . '</td>';
                    continue;
                }
                $h .= '<td dir="auto">' . $e($cellText) . '</td>';
            }
            $h .= '</tr>';
        }
        $h .= '</table>';
        if (!$doc) $h .= '</div>';
        return $h;
    }

    private static function renderPaperDesc(array $p, callable $e, bool $isRtl): string
    {
        $authors = '';
        if (!empty($p['authors']) && is_array($p['authors'])) {
            $names = array_slice($p['authors'], 0, 3);
            $authors = $e(implode(', ', $names));
            if (count($p['authors']) > 3) $authors .= ' et al.';
        }

        $title = trim((string)$p['title']);
        $url = self::safeUrl($p['url'] ?? '');
        $venue = trim((string)($p['journal'] ?? ''));
        $year = trim((string)($p['year'] ?? ''));

        $desc = $authors !== '' ? $authors . '. ' : '';
        $titleText = $title !== '' ? $title : ($isRtl ? '(بدون عنوان)' : '(untitled)');
        $desc .= '«' . $e($titleText) . '»';
        if ($venue !== '') $desc .= ', ' . $e($venue);
        if ($year !== '') $desc .= ', ' . $e($year);

        if ($url !== '') {
            return '<a class="tr-desc-link" href="' . $e($url) . '" target="_blank" rel="noopener">' . $desc . '</a>';
        }
        return '<span class="tr-desc-link">' . $desc . '</span>';
    }

    private static function findPaper(array $papers, int $num): ?array
    {
        foreach ($papers as $p) {
            if ((int)$p['num'] === $num) return $p;
        }
        return null;
    }

    private static function firstChunkOf(array $m, int $num): ?int
    {
        foreach (($m['chunk_attr'] ?? []) as $idx => $a) {
            if (($a['num'] ?? null) === $num) return (int)$idx;
        }
        return null;
    }

    private static function paperRow(array $match): array
    {
        // strip_tags: عناوين Crossref قد تحمل ترميز JATS مثل <i>..</i> —
        // كانت ستظهر كنص حرفي داخل التقرير (مُهربة لكنها مشوهة للعرض)
        return [
            'title'          => strip_tags((string)($match['title'] ?? '')),
            'authors'        => is_array($match['authors'] ?? null) ? $match['authors'] : [],
            'journal'        => strip_tags((string)($match['journal'] ?? '')),
            'year'           => (string)($match['year'] ?? ''),
            'doi'            => (string)($match['doi'] ?? ''),
            'url'            => (string)($match['url'] ?? ''),
            'source'         => (string)($match['source'] ?? ''),
            'max_similarity' => (float)($match['similarity'] ?? 0),
            'max_streak'     => (int)($match['streak'] ?? 0),
        ];
    }

    private static function paperKey(array $match): string
    {
        $doi = trim((string)($match['doi'] ?? ''));
        if ($doi !== '') return 'doi:' . strtolower($doi);
        $url = trim((string)($match['url'] ?? ''));
        if ($url !== '') return 'url:' . $url;
        return 't:' . md5((string)($match['title'] ?? '') . '|' . (string)($match['source'] ?? ''));
    }

    private static function categorize(string $source): string
    {
        return self::SOURCE_CATEGORIES[$source] ?? 'publications';
    }

    private static function words(string $text): int
    {
        preg_match_all('/[\p{L}\p{N}]+/u', $text, $m);
        return count($m[0]);
    }

    /** تنسيق النسبة كما في Turnitin: 3% / 2% / <1% */
    private static function percentLabel(float $pct, bool $isDoiOnly): string
    {
        if ($pct >= 1.0) return round($pct) . '%';
        if ($pct > 0 || $isDoiOnly) return '<1%';
        return '0%';
    }

    private static function classifyCoverage(float $pct): string
    {
        if ($pct < 10.0) return 'no_plagiarism';
        if ($pct < 30.0) return 'potential_plagiarism';
        return 'extensive_plagiarism';
    }

    private static function humanSize(int $bytes): string
    {
        if ($bytes >= 1048576) return round($bytes / 1048576, 2) . 'M';
        if ($bytes >= 1024) return round($bytes / 1024, 1) . 'K';
        return $bytes . 'B';
    }

    /** روابط http/https فقط (منع javascript: وغيرها) */
    private static function safeUrl(string $u): string
    {
        $u = trim($u);
        if ($u === '') return '';
        if (preg_match('~^https?://~i', $u)) return $u;
        if (preg_match('~^[a-z][a-z0-9+.-]*:~i', $u)) return ''; // مخطط غير آمن
        return '';
    }
}

}
