<?php
/**
 * لوحة التحكم - Dashboard
 * - واجهة الفحص الرئيسية (رفع ملف / لصق نص / فحص رابط)
 * - عرض النتائج التفصيلية
 * - تصدير التقرير
 */

declare(strict_types=1);

// إعادة ضبط مهلة التنفيذ لكل طلب (يجب أن تكون في أول سطر)
@set_time_limit(60);  // 60 ثانية (متوافق مع الاستضافة المجانية)
@ini_set('max_execution_time', '60');
@ini_set('memory_limit', '256M');

// تحميل Composer autoloader (لو موجود) - ضروري لـ smalot/pdfparser و phpoffice/phpword
$composerAutoload = __DIR__ . '/vendor/autoload.php';
if (file_exists($composerAutoload)) {
    require_once $composerAutoload;
}

require_once __DIR__ . '/includes/mb-polyfill.php';

// تحميل config: يفضل config.php (لو تم إنشاؤه بواسطة install.php)، وإلا config-free.php (النسخة المجانية)
$configFile = __DIR__ . '/includes/config.php';
$configFreeFile = __DIR__ . '/includes/config-free.php';
if (file_exists($configFile)) {
    require_once $configFile;
} elseif (file_exists($configFreeFile)) {
    require_once $configFreeFile;
} else {
    // fallback للنسخة العادية (لو موجودة)
    if (file_exists(__DIR__ . '/includes/config.php')) {
        require_once __DIR__ . '/includes/config.php';
    } else {
        die('Configuration file not found. Run install.php first.');
    }
}
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/owner.php';
require_once __DIR__ . '/includes/i18n.php';
require_once __DIR__ . '/includes/plans.php';
require_once __DIR__ . '/includes/similarity.php';
require_once __DIR__ . '/includes/keyword-extractor.php';
require_once __DIR__ . '/includes/doi-extractor.php';
require_once __DIR__ . '/includes/text-extractor.php';
require_once __DIR__ . '/includes/plagiarism-checker.php';

// الحصول على $config (مرة واحدة - تم تحميلها أعلاه)
// ملاحظة: config.php تم تضمينه أعلاه، نستخدم $config منه
// لو لم يُحمّل بعد، نحمّله الآن
if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    } else {
        die('Configuration not loaded.');
    }
}
Auth::init();
// الضيف يدخل مباشرة بخطة الضيف بدل التحويل لصفحة الدخول
Auth::requireLoginOrGuest('index.php');
I18n::init();

if (isset($_GET['lang'])) {
    I18n::setLang($_GET['lang']);
    $q = $_GET; unset($q['lang']);
    header('Location: dashboard.php');
    exit;
}

$user = Auth::user();
$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

// ============ معلومات الخطة والحصص ============
$planKey = Auth::planKey();
$plan = Plans::get($config, $planKey);
$planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
$isGuestPlan = ($planKey === 'guest');
$allowedSources = Plans::allowedSources($config, $planKey); // null = الكل
$planMaxWords = (int) ($plan['max_words'] ?? 0);
$planMaxChars = (int) ($plan['max_chars'] ?? 0);

// رسالة خطأ الحصة (لو فشل فحص سابق بسبب الحدود)
$quotaError = null;

// معالجة الفحص
$checkResult = null;
$extractInfo = null;
if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_POST['action']) && $_POST['action'] === 'check') {
    $extractor = new TextExtractor($config);
    $input = [
        'file' => $_FILES['document'] ?? null,
        'text' => $_POST['text'] ?? '',
        'url'  => $_POST['url'] ?? '',
    ];
    $extractResult = $extractor->extract($input);
    $extractInfo = $extractResult;

    if ($extractResult['success']) {
        // ============ فرض حدود الخطة قبل تنفيذ الفحص ============
        $checkWords = Plans::countWords($extractResult['text']);
        $checkChars = Plans::countChars($extractResult['text']);
        $quotaCheck = Plans::checkQuota($config, $planKey, $user['username'] ?? 'guest', $checkWords, $checkChars);

        if (!$quotaCheck['ok']) {
            // تجاوز الحد: لا ننفّذ الفحص نهائياً
            $quotaError = $quotaCheck;
            $quotaError['words'] = $checkWords;
            $quotaError['chars'] = $checkChars;
            $checkResult = null;
        } else {
        $checker = new PlagiarismChecker($config);

        // تطبيق الإعدادات الديناميكية (المصادر + الفلتر الزمني)
        $runtimeSettings = [];

        // اختيار المصادر
        if (isset($_POST['sources']) && is_array($_POST['sources'])) {
            $selectedSources = $_POST['sources'];
            // المصادر الافتراضية المفعّلة في config
            $defaultSources = $config['sources'];
            // ما الذي اختره المستخدم؟
            $runtimeSources = [];
            foreach ($defaultSources as $name => $_) {
                $runtimeSources[$name] = in_array($name, $selectedSources, true);
            }
            // ============ قصر المصادر على المسموح بها في الخطة ============
            if ($allowedSources !== null) {
                foreach ($runtimeSources as $name => $on) {
                    if ($on && !in_array($name, $allowedSources, true)) {
                        $runtimeSources[$name] = false;
                    }
                }
            }
            $runtimeSettings['sources'] = $runtimeSources;
        }

        // الفلتر الزمني - يدعم تاريخ كامل (YYYY-MM-DD)
        $dateFilter = ['enabled' => false, 'date_from' => null, 'date_to' => null, 'inclusive' => true];
        if (isset($_POST['date_filter_enabled']) && $_POST['date_filter_enabled'] === '1') {
            $dateFrom = !empty($_POST['date_from']) ? trim($_POST['date_from']) : null;
            $dateTo   = !empty($_POST['date_to']) ? trim($_POST['date_to']) : null;
            // التحقق من صحة التواريخ (YYYY-MM-DD)
            $validFrom = $dateFrom && preg_match('/^\d{4}-\d{2}-\d{2}$/', $dateFrom);
            $validTo = $dateTo && preg_match('/^\d{4}-\d{2}-\d{2}$/', $dateTo);
            // لو على الأقل حدّ واحد محدد → الفلتر مفعّل
            if ($validFrom || $validTo) {
                $dateFilter = [
                    'enabled'   => true,
                    'date_from' => $validFrom ? $dateFrom : null,
                    'date_to'   => $validTo ? $dateTo : null,
                    'inclusive' => true,
                ];
            }
        }
        $runtimeSettings['date_filter'] = $dateFilter;

        // خيار استبعاد المراجع
        if (isset($_POST['exclude_references'])) {
            $runtimeSettings['exclude_references'] = ($_POST['exclude_references'] === '1');
        }

        // عدد الكلمات في الجملة (3-8)
        if (isset($_POST['chunk_words'])) {
            $chunkWords = (int) $_POST['chunk_words'];
            // التحقق من المدى
            if ($chunkWords >= 3 && $chunkWords <= 8) {
                $runtimeSettings['chunk_words'] = $chunkWords;
            }
        }

        $checker->applyRuntimeSettings($runtimeSettings);
        $checkResult = $checker->check($extractResult['text']);
        // إضافة معلومات الاستخراج
        $checkResult['source'] = $extractResult['source'];
        $checkResult['extracted_word_count'] = $extractResult['word_count'];

        // ============ تسجيل الاستهلاك (عدّاد الفحوصات والكلمات) ============
        Plans::consume($config, $user['username'] ?? 'guest', $checkWords, $checkChars);
        $planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
        }
    }
}
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= I18n::t('app_name') ?> - <?= I18n::t('dashboard') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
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
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="nav-link">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                    </svg>
                    <?= I18n::t('switch_language') ?>
                </a>
                <span class="user-badge">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
                    </svg>
                    <?= htmlspecialchars($user['name']) ?>
                    <span class="role-tag"><?= $user['role'] ?></span>
                    <span class="plan-tag plan-tag-<?= $planKey ?>"><?= htmlspecialchars($planSummary['badge']) ?></span>
                </span>
                <?php if ($planKey !== 'paid'): ?>
                    <a href="upgrade.php" class="upgrade-link" title="<?= $isRtl ? 'ترقية الخطة' : 'Upgrade plan' ?>">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
                        <?= $isRtl ? 'ترقية' : 'Upgrade' ?>
                    </a>
                <?php endif; ?>
                <?php if ($user['role'] === 'admin'): ?>
                    <?php $ssoUrl = KaOwner::ssoUrl($config); ?>
                    <?php if ($ssoUrl): ?>
                        <a href="<?= htmlspecialchars($ssoUrl) ?>" target="_blank" rel="noopener" class="nav-link" title="<?= $isRtl ? 'دخول تلقائي للمنصة التعليمية بحساب المالك الموحد — بدون كتابة البيانات مرة أخرى' : 'Auto sign-in to the educational platform with the unified owner account' ?>" style="color:#065f46;font-weight:700;">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12.5v4.5c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>
                            <?= $isRtl ? 'المنصة التعليمية (دخول مباشر)' : 'Edu Platform (auto sign-in)' ?>
                        </a>
                    <?php endif; ?>
                    <a href="admin-settings.php" class="nav-link" title="<?= $isRtl ? 'إعدادات البوابة' : 'Portal settings' ?>" style="color:var(--primary);font-weight:700;">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                        <?= $isRtl ? 'الإعدادات' : 'Settings' ?>
                    </a>
                    <a href="admin-users.php" class="nav-link" title="<?= $isRtl ? 'إدارة المستخدمين' : 'Manage users' ?>">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                        <?= $isRtl ? 'المستخدمون' : 'Users' ?>
                    </a>
                <?php endif; ?>
                <a href="logout.php" class="nav-link nav-link-danger">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>
                    </svg>
                    <?= I18n::t('logout') ?>
                </a>
            </div>
        </div>
    </header>

    <main class="container">
        <!-- ============ لافتة الخطة (ضيف / مجاني) ============ -->
        <?php if ($isGuestPlan): ?>
            <div class="plan-banner plan-banner-guest">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;margin-top:2px;"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                <div>
                    <strong><?= $isRtl ? 'أنت تستخدم نسخة التجربة كضيف' : 'You are using the guest trial' ?></strong><br>
                    <?= $isRtl
                        ? 'حد الفحص: ' . $planMaxWords . ' كلمة للفحص الواحد · ' . (int)$plan['daily_checks'] . ' فحوصات يومياً · مصدران علميان. أنشئ حساباً مجانياً لحدود أعلى.'
                        : 'Check limit: ' . $planMaxWords . ' words per check · ' . (int)$plan['daily_checks'] . ' daily checks · 2 sources. Create a free account for higher limits.' ?>
                </div>
                <a href="register.php" class="btn btn-primary banner-cta"><?= $isRtl ? 'حساب مجاني' : 'Free account' ?></a>
            </div>
        <?php elseif ($planKey === 'free'): ?>
            <div class="plan-banner plan-banner-free">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;margin-top:2px;"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
                <div>
                    <strong><?= $isRtl ? 'خطة مجانية' : 'Free plan' ?></strong><br>
                    <?= $isRtl
                        ? 'حد الفحص: ' . $planMaxWords . ' كلمة أو ' . $planMaxChars . ' حرف · ' . (int)$plan['daily_checks'] . ' فحوصات يومياً. رقِّ للخطة المدفوعة لفحوصات غير محدودة وكل المصادر.'
                        : 'Check limit: ' . $planMaxWords . ' words or ' . $planMaxChars . ' chars · ' . (int)$plan['daily_checks'] . ' daily checks. Upgrade for unlimited checks & all sources.' ?>
                </div>
                <a href="upgrade.php" class="btn btn-accent banner-cta"><?= $isRtl ? 'ترقية الحساب' : 'Upgrade' ?></a>
            </div>
        <?php endif; ?>

        <!-- ============ بطاقات الإحصاء السريع ============ -->
        <?php if ($checkResult && $checkResult['success']): ?>
            <?php
            // متوسط confidence
            $avgConfidence = 0;
            if (!empty($checkResult['top_matches'])) {
                $confSum = array_sum(array_column($checkResult['top_matches'], 'confidence'));
                $avgConfidence = round(($confSum / count($checkResult['top_matches'])) * 100, 1);
            }
            $doiCount = $checkResult['stats']['doi_matches'] ?? 0;
            ?>
            <section class="stats-row">
                <div class="stat-card stat-card-primary">
                    <div class="stat-label"><?= I18n::t('overall_similarity') ?></div>
                    <div class="stat-value <?= $checkResult['classification'] ?>">
                        <?= $checkResult['overall_percent'] ?>%
                    </div>
                    <div class="stat-sub <?= $checkResult['classification'] ?>">
                        <?= I18n::t($checkResult['classification']) ?>
                    </div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= $isRtl ? 'متوسط الثقة' : 'Avg Confidence' ?></div>
                    <div class="stat-value"><?= $avgConfidence ?>%</div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= I18n::t('words_analyzed') ?></div>
                    <div class="stat-value"><?= $checkResult['stats']['total_words'] ?></div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= I18n::t('chunks_analyzed') ?></div>
                    <div class="stat-value"><?= $checkResult['stats']['total_chunks'] ?></div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= I18n::t('chunks_matched') ?></div>
                    <div class="stat-value"><?= $checkResult['stats']['matched_chunks'] ?></div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= $isRtl ? 'مطابقات DOI' : 'DOI Matches' ?></div>
                    <div class="stat-value"><?= $doiCount ?></div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= I18n::t('sources_checked') ?></div>
                    <div class="stat-value"><?= $checkResult['stats']['sources_count'] ?></div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><?= I18n::t('processing_time') ?></div>
                    <div class="stat-value"><?= $checkResult['stats']['processing_time_sec'] ?>s</div>
                </div>
            </section>
        <?php endif; ?>

        <!-- ============ نموذج الفحص ============ -->
        <section class="check-form-card" id="checkForm">
            <h2 class="section-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
                </svg>
                <?= I18n::t('new_check') ?>
            </h2>

            <?php if ($extractInfo && isset($extractInfo['error'])): ?>
                <div class="alert alert-error">
                    <strong><?= I18n::t($extractInfo['error']) ?></strong>
                    <?php if (!empty($extractInfo['message'])): ?>
                        <div style="margin-top: 8px; padding: 10px; background: rgba(220, 38, 38, 0.05); border-radius: 6px; font-family: monospace; font-size: 12px; white-space: pre-wrap; max-height: 300px; overflow-y: auto;">
                            <?= nl2br(htmlspecialchars($extractInfo['message'])) ?>
                        </div>
                    <?php endif; ?>
                </div>
            <?php endif; ?>

            <?php if ($quotaError): ?>
                <div class="alert alert-error">
                    <strong>⚠️ <?= htmlspecialchars($isRtl ? $quotaError['message_ar'] : $quotaError['message_en']) ?></strong>
                    <div style="margin-top:6px;font-size:13px;opacity:.85;">
                        <?= $isRtl
                            ? 'النص المُدخل: ' . $quotaError['words'] . ' كلمة / ' . $quotaError['chars'] . ' حرف'
                            : 'Submitted text: ' . $quotaError['words'] . ' words / ' . $quotaError['chars'] . ' chars' ?>
                    </div>
                    <?php if ($planKey === 'guest'): ?>
                    <div class="quota-error-cta">
                        <a href="register.php">
                            <?= $isRtl ? '🎁 أنشئ حساباً مجانياً لحدود أعلى' : '🎁 Create a free account for higher limits' ?>
                        </a>
                    </div>
                    <?php elseif ($planKey !== 'paid'): ?>
                    <div class="quota-error-cta">
                        <a href="upgrade.php">
                            <?= $isRtl ? '⬆ ترقية للحساب المدفوع — بلا حدود' : '⬆ Upgrade to paid — unlimited' ?>
                        </a>
                    </div>
                    <?php endif; ?>
                </div>
            <?php endif; ?>

            <form method="POST" enctype="multipart/form-data" class="check-form" id="checkFormInner">
                <input type="hidden" name="action" value="check">

                <div class="tabs" role="tablist">
                    <button type="button" class="tab active" data-tab="upload">
                        <?= I18n::t('upload_document') ?>
                    </button>
                    <button type="button" class="tab" data-tab="text">
                        <?= I18n::t('paste_text') ?>
                    </button>
                    <button type="button" class="tab" data-tab="url">
                        <?= I18n::t('check_url') ?>
                    </button>
                </div>

                <div class="tab-content active" id="tab-upload">
                    <label class="file-upload-area">
                        <input type="file" name="document" accept=".pdf,.docx,.txt" id="fileInput">
                        <div class="file-upload-content">
                            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>
                            </svg>
                            <div class="upload-text">
                                <strong><?= I18n::t('choose_file') ?></strong>
                                <span class="upload-hint"><?= I18n::t('file_types') ?> · <?= I18n::t('max_size') ?></span>
                            </div>
                            <div class="file-name" id="fileName"></div>
                        </div>
                    </label>
                </div>

                <div class="tab-content" id="tab-text">
                    <textarea name="text" rows="8" class="text-input"
                              placeholder="<?= I18n::t('or_paste_text_here') ?>"></textarea>
                    <div class="limit-hint">
                        <span id="limitHint">
                            <?= $planMaxWords > 0
                                ? ($isRtl
                                    ? 'حد خطتك: ' . $planMaxWords . ' كلمة' . ($planMaxChars > 0 ? ' أو ' . $planMaxChars . ' حرف' : '')
                                    : 'Plan limit: ' . $planMaxWords . ' words' . ($planMaxChars > 0 ? ' or ' . $planMaxChars . ' chars' : ''))
                                : ($isRtl ? 'خطتك: بلا حدود' : 'Your plan: unlimited') ?>
                        </span>
                        <span id="textCounterWrap"><span id="textCounter">0</span> <?= $isRtl ? 'حرف' : 'chars' ?></span>
                    </div>
                </div>

                <div class="tab-content" id="tab-url">
                    <input type="url" name="url" class="text-input"
                           placeholder="https://example.com/article" />
                    <div class="input-hint">
                        <?= $isRtl ? 'سيتم استخراج النص من الصفحة' : 'Text will be extracted from the page' ?>
                    </div>
                </div>

                <!-- ============ إعدادات الفحص المتقدمة ============ -->
                <details class="advanced-settings">
                    <summary>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="3"/>
                            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                        </svg>
                        <?= $isRtl ? 'إعدادات متقدمة (المصادر + الفترة الزمنية)' : 'Advanced Settings (Sources + Date Range)' ?>
                    </summary>

                    <div class="settings-panel">
                        <!-- اختيار المصادر -->
                        <div class="settings-group">
                            <h4>
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0H5a2 2 0 0 1-2-2v-4m6 6h10a2 2 0 0 0 2-2v-4"/>
                                </svg>
                                <?= $isRtl ? 'المصادر العلمية (اختر ما تريد فحصه)' : 'Scientific Sources (select what to check)' ?>
                            </h4>
                            <div class="sources-grid">
                                <?php foreach ($config['sources'] as $srcName => $srcEnabled):
                                    $srcLocked = ($allowedSources !== null && !in_array($srcName, $allowedSources, true));
                                ?>
                                    <label class="source-checkbox <?= $srcEnabled ? '' : 'disabled-default' ?> <?= $srcLocked ? 'locked' : '' ?>"
                                           title="<?= $srcLocked ? ($isRtl ? 'متاح في الخطة المدفوعة فقط' : 'Available in the paid plan only') : '' ?>">
                                        <input type="checkbox" name="sources[]" value="<?= $srcName ?>"
                                               <?= ($srcEnabled && !$srcLocked) ? 'checked' : '' ?> <?= $srcLocked ? 'disabled' : '' ?>
                                               class="source-cb">
                                        <span class="source-checkbox-content">
                                            <span class="source-color-dot source-<?= $srcName ?>"></span>
                                            <span class="source-name"><?= I18n::t('source_' . $srcName) ?></span>
                                            <?php if ($srcLocked): ?>
                                                <span class="lock-hint">🔒 <?= $isRtl ? 'مدفوع' : 'Pro' ?></span>
                                            <?php endif; ?>
                                        </span>
                                    </label>
                                <?php endforeach; ?>
                            </div>
                            <div class="sources-hint">
                                <small>
                                    <?= $isRtl
                                        ? '💡 نصيحة: فعّل 2-3 مصادر فقط للحصول على فحص أسرع. Crossref و OpenAlex هما الأشمل والأسرع.'
                                        : '💡 Tip: Enable only 2-3 sources for faster checking. Crossref and OpenAlex are the most comprehensive and fastest.' ?>
                                </small>
                            </div>
                        </div>

                        <!-- الفلتر الزمني -->
                        <div class="settings-group">
                            <h4>
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <rect x="3" y="4" width="18" height="18" rx="2"/>
                                    <line x1="16" y1="2" x2="16" y2="6"/>
                                    <line x1="8" y1="2" x2="8" y2="6"/>
                                    <line x1="3" y1="10" x2="21" y2="10"/>
                                </svg>
                                <?= $isRtl ? 'تحديد فترة زمنية للفحص' : 'Date Range Filter' ?>
                            </h4>
                            <div class="date-filter-row">
                                <label class="date-filter-toggle">
                                    <input type="checkbox" name="date_filter_enabled" value="1" id="dateFilterToggle">
                                    <span><?= $isRtl ? 'تفعيل الفلتر الزمني' : 'Enable date filter' ?></span>
                                </label>
                            </div>
                            <div class="date-range-inputs" id="dateRangeInputs" style="display:none;">
                                <div class="date-input-group">
                                    <label for="date_from">
                                        <?= $isRtl ? 'من تاريخ:' : 'From date:' ?>
                                    </label>
                                    <input type="date" name="date_from" id="date_from"
                                           min="1900-01-01" max="2100-12-31">
                                    <small class="date-hint"><?= $isRtl ? 'مثلا: 2021-01-01' : 'e.g. 2021-01-01' ?></small>
                                </div>
                                <div class="date-input-group">
                                    <label for="date_to">
                                        <?= $isRtl ? 'إلى تاريخ:' : 'To date:' ?>
                                    </label>
                                    <input type="date" name="date_to" id="date_to"
                                           min="1900-01-01" max="2100-12-31">
                                    <small class="date-hint">
                                        <?= $isRtl ? 'اتركها فارغة = حتى تاريخ الفحص' : 'Leave empty = until check date' ?>
                                    </small>
                                </div>
                            </div>
                            <div class="date-filter-info" id="dateFilterInfo" style="display:none;">
                                <small>
                                    <?= $isRtl
                                        ? '🔍 سيتم البحث عن المطابقات فقط في الأبحاث المنشورة خلال هذه الفترة. مثال: لو حددت "2021-01-01 إلى 2021-08-31" فلن تظهر نتائج قبل يناير أو بعد أغسطس 2021.'
                                        : '🔍 Matches will only be searched within publications dated in this range. Example: if you set "2021-01-01 to 2021-08-31", no results outside Jan-Aug 2021 will be shown.' ?>
                                </small>
                            </div>
                        </div>

                        <!-- عدد الكلمات في الجملة + استبعاد المراجع -->
                        <div class="settings-group">
                            <h4>
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M3 6h18M19 6l-1.5 14a2 2 0 0 1-2 1.85h-7a2 2 0 0 1-2-1.85L5 6M10 11v6M14 11v6M9 6V3a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v3"/>
                                </svg>
                                <?= $isRtl ? 'إعدادات الفحص المتقدمة' : 'Advanced Check Settings' ?>
                            </h4>

                            <!-- شريط تمرير لعدد الكلمات في الجملة -->
                            <div class="slider-group">
                                <div class="slider-header">
                                    <label for="chunkWords">
                                        <?= $isRtl ? 'عدد الكلمات في الجملة:' : 'Words per sentence:' ?>
                                    </label>
                                    <span class="slider-value" id="chunkWordsDisplay">6</span>
                                </div>
                                <input type="range" name="chunk_words" id="chunkWords"
                                       min="3" max="8" step="1" value="6"
                                       class="slider">
                                <div class="slider-labels">
                                    <small>3 <?= $isRtl ? '(دقة عالية - أبطأ)' : '(high accuracy - slower)' ?></small>
                                    <small><?= $isRtl ? 'متوازن' : 'balanced' ?></small>
                                    <small>8 <?= $isRtl ? '(أسرع - أقل دقة)' : '(faster - less accurate)' ?></small>
                                </div>
                                <input type="hidden" name="chunk_words_value" id="chunkWordsValue" value="6">
                                <div class="slider-info">
                                    <small>
                                        <?= $isRtl
                                            ? 'يحدد عدد الكلمات في كل قطعة تُقارن بالمصادر العلمية. أقل عدد = فحص أدق ولكن أبطأ.'
                                            : 'Controls how many words per chunk compared against scientific sources. Lower = more accurate but slower.' ?>
                                    </small>
                                </div>
                            </div>

                            <!-- خانة اختيار استبعاد المراجع -->
                            <div class="date-filter-row" style="margin-top:18px;">
                                <label class="date-filter-toggle">
                                    <input type="checkbox" name="exclude_references" value="1" id="excludeReferencesToggle">
                                    <span><?= $isRtl ? 'استبعاد المراجع من الفحص' : 'Exclude references section' ?></span>
                                </label>
                            </div>
                            <div class="date-filter-info">
                                <small>
                                    <?= $isRtl
                                        ? '🚫 يحذف قسم المراجع (References / المراجع) من النص قبل الفحص. مفيد جداً للأبحاث التي تحوي قائمة مراجع مع DOIs لأنها تطابقات طبيعية لا تُعد انتحالاً.'
                                        : '🚫 Removes the References/Bibliography section from text before checking. Useful for academic papers with DOI citations which are natural matches, not plagiarism.' ?>
                                </small>
                            </div>
                        </div>
                    </div>
                </details>

                <div class="form-actions">
                    <button type="reset" class="btn btn-secondary">
                        <?= I18n::t('reset') ?>
                    </button>
                    <button type="submit" class="btn btn-primary btn-large" id="checkBtn">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
                        </svg>
                        <?= I18n::t('start_check') ?>
                    </button>
                </div>
            </form>
        </section>

        <!-- ============ النتائج ============ -->
        <?php if ($checkResult && $checkResult['success']): ?>
            <section class="results-section">
                <h2 class="section-title">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
                    </svg>
                    <?= I18n::t('results') ?>
                </h2>

                <div class="result-banner <?= $checkResult['classification'] ?>">
                    <div class="banner-score"><?= $checkResult['overall_percent'] ?>%</div>
                    <div class="banner-text">
                        <div class="banner-title"><?= I18n::t($checkResult['classification']) ?></div>
                        <div class="banner-sub">
                            <?= $checkResult['stats']['matched_chunks'] ?> / <?= $checkResult['stats']['total_chunks'] ?>
                            <?= I18n::t('chunks_matched') ?>
                            ·
                            <?= $checkResult['stats']['total_matches'] ?>
                            <?= I18n::t('matched_sources') ?>
                        </div>
                    </div>
                </div>

                <div class="results-actions">
                    <!-- عرض الإعدادات المطبقة -->
                    <?php if (!empty($checkResult['applied_settings'])): ?>
                        <div class="applied-settings">
                            <span class="applied-label"><?= $isRtl ? 'الفحص بناءً على:' : 'Checked against:' ?></span>
                            <?php
                            $appliedSources = $checkResult['applied_settings']['sources'] ?? [];
                            $dateFilter = $checkResult['applied_settings']['date_filter'] ?? ['enabled' => false];
                            ?>
                            <?php foreach ($appliedSources as $src): ?>
                                <span class="applied-source-tag source-<?= $src ?>"><?= I18n::t('source_' . $src) ?></span>
                            <?php endforeach; ?>
                            <?php if (!empty($dateFilter['enabled'])): ?>
                                <span class="applied-date-tag">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/>
                                    </svg>
                                    <?= $dateFilter['date_from'] ?? '?' ?> → <?= $dateFilter['date_to'] ?? date('Y-m-d') ?>
                                </span>
                            <?php endif; ?>
                            <?php if (!empty($checkResult['applied_settings']['exclude_references'])): ?>
                                <span class="applied-exclude-tag">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <path d="M3 6h18M19 6l-1.5 14a2 2 0 0 1-2 1.85h-7a2 2 0 0 1-2-1.85L5 6"/>
                                    </svg>
                                    <?= $isRtl ? 'بدون مراجع' : 'No references' ?>
                                    (<?php
                                    $excludedChars = $checkResult['applied_settings']['excluded_chars'] ?? 0;
                                    $excludedWords = round($excludedChars / 6); // تقدير
                                    echo $isRtl ? "استُبعد ~$excludedWords كلمة" : "~$excludedWords words excluded";
                                    ?>)
                                </span>
                            <?php endif; ?>
                            <?php
                            $appliedChunkWords = $checkResult['applied_settings']['chunk_words'] ?? 6;
                            $chunkingMode = $checkResult['applied_settings']['chunking_mode'] ?? 'sentences';
                            ?>
                            <span class="applied-chunk-tag">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M4 7h16M4 12h16M4 17h10"/>
                                </svg>
                                <?= $isRtl
                                    ? "كل جملة = $appliedChunkWords كلمات"
                                    : "$appliedChunkWords words/sentence" ?>
                            </span>
                        </div>
                    <?php endif; ?>

                    <button type="button" class="btn btn-secondary" onclick="exportJSON()">
                        <?= I18n::t('export_json') ?>
                    </button>
                    <button type="button" class="btn btn-secondary" onclick="exportHTML()">
                        <?= I18n::t('export_html') ?>
                    </button>
                </div>

                <!-- توزيع المصادر -->
                <?php if (!empty($checkResult['stats']['sources_distribution'])): ?>
                    <div class="sources-distribution">
                        <h3><?= $isRtl ? 'توزيع المتطابقات حسب المصدر' : 'Matches by source' ?></h3>
                        <div class="source-bars">
                            <?php
                            $maxCount = max($checkResult['stats']['sources_distribution']);
                            foreach ($checkResult['stats']['sources_distribution'] as $src => $count):
                                $widthPct = ($count / $maxCount) * 100;
                            ?>
                                <div class="source-bar-row">
                                    <span class="source-name"><?= I18n::t('source_' . $src) ?></span>
                                    <div class="source-bar-bg">
                                        <div class="source-bar-fill source-<?= $src ?>" style="width: <?= $widthPct ?>%"></div>
                                    </div>
                                    <span class="source-count"><?= $count ?></span>
                                </div>
                            <?php endforeach; ?>
                        </div>
                    </div>
                <?php endif; ?>

                <!-- أهم المتطابقات -->
                <?php if (!empty($checkResult['top_matches'])): ?>
                    <h3 class="subsection-title"><?= I18n::t('matched_sources') ?></h3>
                    <div class="matches-list">
                        <?php foreach (array_slice($checkResult['top_matches'], 0, 15) as $match): ?>
                            <?php
                            $isDoiMatch = ($match['match_type'] ?? '') === 'doi_direct';
                            $sourceCount = $match['source_count'] ?? 1;
                            ?>
                            <article class="match-card <?= $isDoiMatch ? 'match-card-doi' : '' ?>">
                                <div class="match-header">
                                    <span class="match-source-tag source-<?= $match['source'] ?>">
                                        <?= I18n::t('source_' . $match['source']) ?>
                                    </span>
                                    <?php if ($isDoiMatch): ?>
                                        <span class="match-type-badge match-type-doi">DOI</span>
                                    <?php endif; ?>
                                    <?php if ($sourceCount >= 2): ?>
                                        <span class="match-type-badge match-type-multi" title="<?= $isRtl ? 'موجود في' : 'Found in' ?> <?= $sourceCount ?> <?= $isRtl ? 'مصادر' : 'sources' ?>">
                                            ×<?= $sourceCount ?> <?= $isRtl ? 'مصادر' : 'sources' ?>
                                        </span>
                                    <?php endif; ?>
                                    <span class="match-similarity <?= $match['classification'] ?>">
                                        <?= $match['similarity_percent'] ?>%
                                        <small>(<?= I18n::t($match['classification']) ?>)</small>
                                    </span>
                                </div>
                                <div class="match-confidence-bar">
                                    <span class="confidence-label"><?= $isRtl ? 'الثقة:' : 'Confidence:' ?> <?= $match['confidence_percent'] ?? 0 ?>%</span>
                                    <div class="confidence-progress">
                                        <div class="confidence-fill" style="width: <?= $match['confidence_percent'] ?? 0 ?>%"></div>
                                    </div>
                                </div>
                                <h4 class="match-title">
                                    <a href="<?= htmlspecialchars($match['url']) ?>" target="_blank" rel="noopener">
                                        <?= htmlspecialchars($match['title']) ?>
                                    </a>
                                </h4>
                                <div class="match-meta">
                                    <?php if (!empty($match['authors'])): ?>
                                        <span class="meta-item">
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
                                            </svg>
                                            <?= htmlspecialchars(implode(', ', array_slice($match['authors'], 0, 3))) ?>
                                        </span>
                                    <?php endif; ?>
                                    <?php if (!empty($match['year'])): ?>
                                        <span class="meta-item">
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                                <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
                                            </svg>
                                            <?= htmlspecialchars($match['year']) ?>
                                        </span>
                                    <?php endif; ?>
                                    <?php if (!empty($match['journal'])): ?>
                                        <span class="meta-item">
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
                                            </svg>
                                            <?= htmlspecialchars($match['journal']) ?>
                                        </span>
                                    <?php endif; ?>
                                    <?php if (!empty($match['doi'])): ?>
                                        <span class="meta-item">
                                            <a href="https://doi.org/<?= htmlspecialchars($match['doi']) ?>" target="_blank">DOI: <?= htmlspecialchars($match['doi']) ?></a>
                                        </span>
                                    <?php endif; ?>
                                </div>
                                <?php if (!empty($match['abstract'])): ?>
                                    <div class="match-abstract">
                                        <?= htmlspecialchars(mb_substr($match['abstract'], 0, 300)) ?>
                                        <?= mb_strlen($match['abstract']) > 300 ? '...' : '' ?>
                                    </div>
                                <?php endif; ?>
                            </article>
                        <?php endforeach; ?>
                    </div>
                <?php else: ?>
                    <div class="alert alert-success">
                        <?= I18n::t('no_matches') ?>
                    </div>
                <?php endif; ?>

                <!-- تفصيل القطع -->
                <?php if (!empty($checkResult['chunks'])): ?>
                    <details class="chunks-details">
                        <summary>
                            <h3 class="subsection-title">
                                <?= $isRtl ? 'تفصيل القطع (' . count($checkResult['chunks']) . ')' : 'Chunks detail (' . count($checkResult['chunks']) . ')' ?>
                            </h3>
                        </summary>
                        <div class="chunks-list">
                            <?php foreach ($checkResult['chunks'] as $chunk): ?>
                                <div class="chunk-row <?= $chunk['is_plagiarized'] ? 'plagiarized' : 'clean' ?>">
                                    <div class="chunk-meta">
                                        <span class="chunk-index">#<?= $chunk['chunk_index'] + 1 ?></span>
                                        <span class="chunk-status">
                                            <?= $chunk['is_plagiarized'] ? ($isRtl ? 'مشتبه' : 'suspect') : ($isRtl ? 'نظيف' : 'clean') ?>
                                        </span>
                                        <?php if ($chunk['is_plagiarized']): ?>
                                            <span class="chunk-score"><?= $chunk['best_percent'] ?>%</span>
                                        <?php endif; ?>
                                    </div>
                                    <div class="chunk-preview-text">
                                        <?= htmlspecialchars($chunk['chunk_preview']) ?>
                                    </div>
                                    <?php if (!empty($chunk['matches'])): ?>
                                        <ul class="chunk-matches">
                                            <?php foreach ($chunk['matches'] as $m): ?>
                                                <li>
                                                    <span class="match-source-mini source-<?= $m['source'] ?>"><?= I18n::t('source_' . $m['source']) ?></span>
                                                    <span class="match-score-mini <?= $m['classification'] ?>"><?= $m['similarity_percent'] ?>%</span>
                                                    <a href="<?= htmlspecialchars($m['url']) ?>" target="_blank"><?= htmlspecialchars(mb_substr($m['title'], 0, 80)) ?></a>
                                                </li>
                                            <?php endforeach; ?>
                                        </ul>
                                    <?php endif; ?>
                                </div>
                            <?php endforeach; ?>
                        </div>
                    </details>
                <?php endif; ?>
            </section>
        <?php endif; ?>
    </main>

    <script>
        // إخفاء بيانات النتائج للاستخدام في JavaScript
        // 🔐 HARDENING (H): JSON_HEX_TAG/AMP يمنع كسر سياق <script> أو
        // إقحام </script> عبر أي نص قادم من المستخدم داخل بيانات النتيجة.
        const checkResultData = <?= $checkResult ? json_encode($checkResult, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) : 'null' ?>;
        const lang = <?= json_encode($lang, JSON_HEX_TAG) ?>;
        const dir = <?= json_encode($dir, JSON_HEX_TAG) ?>;
        // حدود الخطة الحالية (للتحذير المباشر في عدّاد النص)
        window.kaPlanLimits = { maxWords: <?= (int) $planMaxWords ?>, maxChars: <?= (int) $planMaxChars ?> };
    </script>
    <script src="assets/js/app.js"></script>
</body>
</html>
