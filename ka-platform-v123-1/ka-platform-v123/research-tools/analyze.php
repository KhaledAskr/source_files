<?php
/**
 * كاشف المحتوى المولّد بالذكاء الاصطناعي - AI Content Detector
 * يحلل النص محلياً (Perplexity / Burstiness / التكرار) لتقدير احتمالية أن النص مولّد بالذكاء الاصطناعي
 * - مع فرض حدود الخطة (ضيف 100 كلمة / مجاني 200 كلمة أو 500 حرف / مدفوع بلا حدود)
 */

declare(strict_types=1);

@set_time_limit(30);
@ini_set('memory_limit', '256M');

$composerAutoload = __DIR__ . '/vendor/autoload.php';
if (file_exists($composerAutoload)) {
    require_once $composerAutoload;
}

require_once __DIR__ . '/includes/mb-polyfill.php';

$configFile = __DIR__ . '/includes/config.php';
$configFreeFile = __DIR__ . '/includes/config-free.php';
if (file_exists($configFile)) {
    require_once $configFile;
} elseif (file_exists($configFreeFile)) {
    require_once $configFreeFile;
}
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/i18n.php';
require_once __DIR__ . '/includes/plans.php';
require_once __DIR__ . '/includes/text-extractor.php';
require_once __DIR__ . '/lib/LocalAIHeuristics.php';

if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}
Auth::init();
// الضيف يدخل مباشرة بخطة الضيف (100 كلمة) بدل التحويل لصفحة الدخول
Auth::requireLoginOrGuest('index.php');
I18n::init();

$user = Auth::user();
$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

$planKey = Auth::planKey();
$plan = Plans::get($config, $planKey);
$planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
$isGuestPlan = ($planKey === 'guest');
$planMaxWords = (int) ($plan['max_words'] ?? 0);
$planMaxChars = (int) ($plan['max_chars'] ?? 0);

$analyzeResult = null;
$quotaError = null;

// ============ معالجة التحليل ============
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'analyze') {
    $extractor = new TextExtractor($config);
    $input = [
        'file' => $_FILES['document'] ?? null,
        'text' => $_POST['text'] ?? '',
    ];
    $extractResult = $extractor->extract($input);

    if (!$extractResult['success']) {
        $quotaError = ['extract_error' => true, 'message_ar' => I18n::t($extractResult['error'] ?? 'error_no_text'), 'message_en' => ''];
    } else {
        $words = Plans::countWords($extractResult['text']);
        $chars = Plans::countChars($extractResult['text']);
        $quota = Plans::checkQuota($config, $planKey, $user['username'] ?? 'guest', $words, $chars);

        if (!$quota['ok']) {
            $quotaError = $quota;
            $quotaError['words'] = $words;
            $quotaError['chars'] = $chars;
        } else {
            $heuristics = new LocalAIHeuristics();
            $analyzeResult = $heuristics->analyze($extractResult['text']);
            $analyzeResult['input_words'] = $words;
            $analyzeResult['input_chars'] = $chars;

            Plans::consume($config, $user['username'] ?? 'guest', $words, $chars);
            $planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
        }
    }
}

$probPct = $analyzeResult ? (int) round($analyzeResult['ai_probability'] * 100) : 0;
$verdictKey = $probPct >= 60 ? 'likely_ai' : ($probPct >= 35 ? 'maybe_ai' : 'likely_human');
$verdicts = [
    'likely_ai'    => ['ar' => 'مرجّح أنه مولّد بالذكاء الاصطناعي', 'en' => 'Likely AI-generated', 'color' => 'var(--danger)',  'bg' => 'var(--danger-light)'],
    'maybe_ai'     => ['ar' => 'مختلط — يحتاج مراجعة بشرية',      'en' => 'Mixed — needs human review', 'color' => 'var(--warning)', 'bg' => 'var(--warning-light)'],
    'likely_human' => ['ar' => 'مرجّح أنه مكتوب بشرياً',           'en' => 'Likely human-written', 'color' => 'var(--success)', 'bg' => 'var(--success-light)'],
];
$signalLabelsAr = [
    'Text shows natural human writing patterns' => 'النص يُظهر أنماط كتابة بشرية طبيعية',
    'Text too short for reliable analysis'      => 'النص قصير جداً لتحليل موثوق (20 كلمة على الأقل)',
    'Low perplexity (predictable word choices)' => 'إمكانية توقع عالية في اختيار الكلمات (Perplexity منخفض)',
    'Low burstiness (uniform sentence structure)' => 'بنية جمل متجانسة الطول (Burstiness منخفض)',
    'High word repetition pattern'              => 'نمط تكرار كلمات مرتفع',
    'Overuse of transition words'               => 'استخدام مفرط لأدوات الربط',
    'Consistent word length distribution'       => 'توزيع منتظم لأطوال الكلمات',
    'Low sentence length variance'              => 'تباين منخفض في أطوال الجمل',
];
$metricNames = [
    'perplexity'        => ['إمكانية التوقع (Perplexity)', 'Perplexity'],
    'burstiness'        => ['تنوّع الجمل (Burstiness)', 'Burstiness'],
    'repetition'        => ['نسبة التكرار', 'Repetition'],
    'connectives_ratio' => ['نسبة أدوات الربط', 'Connectives'],
    'avg_word_length'   => ['متوسط طول الكلمة', 'Avg word length'],
    'sentence_variance' => ['تباين أطوال الجمل', 'Sentence variance'],
];
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'كاشف الذكاء الاصطناعي' : 'AI Content Detector' ?> - <?= I18n::t('app_name') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <style>
        .ai-hero {
            background: linear-gradient(140deg, #312e81, #4f46e5 65%, #818cf8);
            color: #fff; padding: 30px 0 60px; text-align: center;
        }
        .ai-hero h1 { font-size: clamp(22px, 3.2vw, 30px); font-weight: 900; }
        .ai-hero p { color: #c7d2fe; font-size: 14.5px; max-width: 620px; margin: 6px auto 0; }
        .ai-wrap { max-width: 900px; margin: -34px auto 60px; padding: 0 20px; }
        .prob-gauge {
            background: var(--surface); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg);
            padding: 30px; display: flex; align-items: center; gap: 30px; flex-wrap: wrap; margin-bottom: 20px;
        }
        .gauge-circle {
            width: 150px; height: 150px; border-radius: 50%; flex-shrink: 0;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            font-weight: 900;
        }
        .gauge-num { font-size: 38px; line-height: 1; }
        .gauge-lbl { font-size: 12px; font-weight: 700; opacity: .8; margin-top: 4px; }
        .verdict-box { flex: 1; min-width: 220px; }
        .verdict-badge {
            display: inline-block; padding: 8px 18px; border-radius: 999px;
            font-weight: 800; font-size: 15px; margin-bottom: 12px;
        }
        .signals-list { list-style: none; margin-top: 8px; }
        .signals-list li {
            padding: 8px 0; font-size: 14px; color: var(--text-muted);
            display: flex; gap: 9px; align-items: flex-start;
            border-bottom: 1px dashed var(--border);
        }
        .signals-list li:last-child { border-bottom: none; }
        .signals-list li::before { content: '•'; color: var(--violet, #4f46e5); font-weight: 900; }
        .metrics-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
        .metric-cell { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; text-align: center; }
        .metric-val { font-size: 21px; font-weight: 900; color: var(--primary); }
        .metric-name { font-size: 12px; color: var(--text-muted); font-weight: 600; margin-top: 4px; }
        .ai-tabs { display: flex; gap: 10px; margin-bottom: 14px; }
        .file-mini {
            display: flex; align-items: center; gap: 10px; padding: 12px 16px;
            border: 1.5px dashed var(--border); border-radius: var(--radius-sm);
            font-size: 13.5px; color: var(--text-muted); cursor: pointer; transition: border-color .2s;
        }
        .file-mini:hover { border-color: var(--primary); }
        .file-mini input { display: none; }
        @media (max-width: 640px) { .metrics-grid { grid-template-columns: repeat(2, 1fr); } .gauge-circle { margin: 0 auto; } }
    </style>
</head>
<body class="dashboard-body">
    <header class="navbar">
        <div class="navbar-inner">
            <a href="landing.php" class="brand" style="color:inherit;text-decoration:none;">
                <svg viewBox="0 0 64 64" width="32" height="32" fill="none" stroke="currentColor" stroke-width="3">
                    <path d="M12 12 L12 52 L20 52 L20 24 L32 36 L44 24 L44 52 L52 52 L52 12 L32 32 Z"/>
                </svg>
                <span><?= I18n::t('app_name') ?></span>
            </a>
            <div class="navbar-actions">
                <a href="dashboard.php" class="nav-link"><?= $isRtl ? 'كاشف الانتحال' : 'Plagiarism' ?></a>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="nav-link"><?= I18n::t('switch_language') ?></a>
                <span class="user-badge">
                    <?= htmlspecialchars($user['name']) ?>
                    <span class="plan-tag plan-tag-<?= $planKey ?>"><?= htmlspecialchars($planSummary['badge']) ?></span>
                </span>
                <?php if ($planKey !== 'paid'): ?><a href="upgrade.php" class="upgrade-link"><?= $isRtl ? 'ترقية' : 'Upgrade' ?></a><?php endif; ?>
                <a href="logout.php" class="nav-link nav-link-danger"><?= I18n::t('logout') ?></a>
            </div>
        </div>
    </header>

    <section class="ai-hero">
        <h1>🤖 <?= $isRtl ? 'كاشف المحتوى المولّد بالذكاء الاصطناعي' : 'AI Content Detector' ?></h1>
        <p><?= $isRtl
            ? 'تحليل محلي فوري — يقيس إمكانية التوقع وتنوّع الجمل والتكرار لتقدير احتمالية أن النص مولّد بالذكاء الاصطناعي.'
            : 'Instant local analysis — measures predictability, sentence variation and repetition to estimate if the text is AI-generated.' ?></p>
    </section>

    <main class="ai-wrap">
        <?php if ($isGuestPlan): ?>
            <div class="plan-banner plan-banner-guest">
                <div>
                    <strong><?= $isRtl ? 'تجربة كضيف' : 'Guest trial' ?></strong> —
                    <?= $isRtl ? 'حد التحليل: ' . $planMaxWords . ' كلمة · ' . (int)$plan['daily_checks'] . ' تحليلات يومياً'
                               : 'Limit: ' . $planMaxWords . ' words · ' . (int)$plan['daily_checks'] . ' daily analyses' ?>
                </div>
                <a href="register.php" class="btn btn-primary banner-cta"><?= $isRtl ? 'حساب مجاني' : 'Free account' ?></a>
            </div>
        <?php elseif ($planKey === 'free'): ?>
            <div class="plan-banner plan-banner-free">
                <div>
                    <strong><?= $isRtl ? 'خطة مجانية' : 'Free plan' ?></strong> —
                    <?= $isRtl ? 'حد التحليل: ' . $planMaxWords . ' كلمة أو ' . $planMaxChars . ' حرف · ' . (int)$plan['daily_checks'] . ' يومياً'
                               : 'Limit: ' . $planMaxWords . ' words or ' . $planMaxChars . ' chars · ' . (int)$plan['daily_checks'] . ' daily' ?>
                </div>
                <a href="upgrade.php" class="btn btn-accent banner-cta"><?= $isRtl ? 'ترقية' : 'Upgrade' ?></a>
            </div>
        <?php endif; ?>

        <!-- ============ نموذج التحليل ============ -->
        <div class="check-form-card">
            <h2 class="section-title"><?= $isRtl ? 'حلّل نصاً' : 'Analyze text' ?></h2>

            <?php if ($quotaError): ?>
                <div class="alert alert-error">
                    <?php if (!empty($quotaError['extract_error'])): ?>
                        <strong><?= htmlspecialchars($quotaError['message_ar']) ?></strong>
                    <?php else: ?>
                        <strong>⚠️ <?= htmlspecialchars($isRtl ? $quotaError['message_ar'] : $quotaError['message_en']) ?></strong>
                        <?php if ($planKey === 'guest'): ?>
                        <div class="quota-error-cta">
                            <a href="register.php"><?= $isRtl ? '🎁 أنشئ حساباً مجانياً لحدود أعلى' : '🎁 Create a free account' ?></a>
                        </div>
                        <?php elseif ($planKey !== 'paid'): ?>
                        <div class="quota-error-cta">
                            <a href="upgrade.php"><?= $isRtl ? '⬆ ترقية للحساب المدفوع' : '⬆ Upgrade to paid' ?></a>
                        </div>
                        <?php endif; ?>
                    <?php endif; ?>
                </div>
            <?php endif; ?>

            <form method="POST" enctype="multipart/form-data" class="check-form">
                <input type="hidden" name="action" value="analyze">
                <div class="form-group">
                    <textarea name="text" rows="9" class="text-input"
                              placeholder="<?= $isRtl ? 'الصق النص المراد تحليله هنا (20 كلمة على الأقل للحصول على تحليل موثوق)...' : 'Paste the text to analyze here (at least 20 words for reliable results)...' ?>"></textarea>
                    <div class="limit-hint">
                        <span>
                            <?= $planMaxWords > 0
                                ? ($isRtl ? 'حد خطتك: ' . $planMaxWords . ' كلمة' . ($planMaxChars > 0 ? ' أو ' . $planMaxChars . ' حرف' : '') : 'Plan limit: ' . $planMaxWords . ' words' . ($planMaxChars > 0 ? ' or ' . $planMaxChars . ' chars' : ''))
                                : ($isRtl ? 'خطتك: بلا حدود' : 'Your plan: unlimited') ?>
                        </span>
                    </div>
                </div>
                <label class="file-mini">
                    <input type="file" name="document" accept=".pdf,.docx,.txt">
                    📄 <?= $isRtl ? 'أو ارفع ملف PDF / Word / نص' : 'Or upload a PDF / Word / text file' ?>
                </label>
                <div class="form-actions" style="margin-top:16px;">
                    <button type="submit" class="btn btn-primary btn-large">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h6v6H9z"/></svg>
                        <?= $isRtl ? 'تحليل النص' : 'Analyze text' ?>
                    </button>
                </div>
            </form>
        </div>

        <!-- ============ النتائج ============ -->
        <?php if ($analyzeResult): ?>
            <div class="prob-gauge">
                <div class="gauge-circle" style="background: <?= $verdicts[$verdictKey]['bg'] ?>; color: <?= $verdicts[$verdictKey]['color'] ?>;">
                    <span class="gauge-num"><?= $probPct ?>%</span>
                    <span class="gauge-lbl"><?= $isRtl ? 'احتمالية AI' : 'AI probability' ?></span>
                </div>
                <div class="verdict-box">
                    <span class="verdict-badge" style="background: <?= $verdicts[$verdictKey]['bg'] ?>; color: <?= $verdicts[$verdictKey]['color'] ?>;">
                        <?= $isRtl ? $verdicts[$verdictKey]['ar'] : $verdicts[$verdictKey]['en'] ?>
                    </span>
                    <div style="font-size:13.5px;color:var(--text-muted);">
                        <?= $isRtl
                            ? 'تحليل ' . number_format($analyzeResult['input_words']) . ' كلمة في ' . $analyzeResult['sentence_count'] . ' جملة · مقياس تقديري إرشادي وليس حكماً قاطعاً.'
                            : 'Analyzed ' . number_format($analyzeResult['input_words']) . ' words in ' . $analyzeResult['sentence_count'] . ' sentences · heuristic estimate, not a definitive verdict.' ?>
                    </div>
                    <ul class="signals-list">
                        <?php foreach ($analyzeResult['signals'] as $sig):
                            $sigAr = $signalLabelsAr[$sig] ?? null;
                        ?>
                            <li><?= $isRtl && $sigAr ? htmlspecialchars($sigAr) : htmlspecialchars($sig) ?></li>
                        <?php endforeach; ?>
                    </ul>
                </div>
            </div>

            <div class="metrics-grid">
                <?php foreach ($metricNames as $mKey => $mNames): ?>
                    <div class="metric-cell">
                        <div class="metric-val"><?= $analyzeResult[$mKey] ?></div>
                        <div class="metric-name"><?= $isRtl ? $mNames[0] : $mNames[1] ?></div>
                    </div>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
    </main>
</body>
</html>
