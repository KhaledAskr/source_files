<?php
/**
 * صفحة الترقية - Upgrade Plans Page
 * - عرض الخطة الحالية والاستهلاك اليومي
 * - مقارنة الخطط الثلاث
 * - تعليمات الدفع + استبدال كود التفعيل
 */

declare(strict_types=1);

@set_time_limit(30);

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

if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}
Auth::init();
I18n::init();

if (isset($_GET['lang'])) {
    I18n::setLang($_GET['lang']);
    header('Location: upgrade.php');
    exit;
}

// صفحة الترقية متاحة للجميع — الضيف يُفتح له إصدار ضيف تلقائياً (لعرض الخطط)
Auth::requireLoginOrGuest('index.php');

$user = Auth::user();
$planKey = Auth::planKey();
$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

$plansCfg = Plans::all($config);
$billing = $config['billing'] ?? [];
$usage = Plans::getUsage($config, $user['username'] ?? 'guest');

// ============ استبدال كود التفعيل ============
$redeemMessage = null;
$redeemSuccess = false;

$codesFile = dirname($config['users_file']) . '/codes.json';
$readCodes = function () use ($codesFile): array {
    if (!file_exists($codesFile)) return [];
    $d = json_decode((string) file_get_contents($codesFile), true);
    return is_array($d) ? $d : [];
};
$writeCodes = function (array $codes) use ($codesFile): void {
    $dir = dirname($codesFile);
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    @file_put_contents($codesFile, json_encode($codes, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
};

if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'redeem') {
    $code = strtoupper(trim($_POST['code'] ?? ''));
    if ($code === '') {
        $redeemMessage = $isRtl ? 'يرجى إدخال كود التفعيل' : 'Please enter an activation code';
    } elseif ($planKey === 'paid') {
        $redeemMessage = $isRtl ? 'حسابك مدفوع بالفعل' : 'Your account is already paid';
    } else {
        $codes = $readCodes();
        $matched = null;
        foreach ($codes as $i => $c) {
            if (($c['code'] ?? '') === $code) {
                $matched = $i;
                break;
            }
        }
        if ($matched === null) {
            $redeemMessage = $isRtl ? 'كود التفعيل غير صحيح' : 'Invalid activation code';
        } elseif (!empty($codes[$matched]['used_by'])) {
            $redeemMessage = $isRtl ? 'هذا الكود مستخدم من قبل' : 'This code has already been used';
        } else {
            // تفعيل الكود وترقية الحساب
            $codes[$matched]['used_by'] = $user['username'];
            $codes[$matched]['used_at'] = date('Y-m-d H:i:s');
            $writeCodes($codes);
            Auth::setPlan($user['username'], $codes[$matched]['plan'] ?? 'paid');
            $planKey = 'paid';
            $user = Auth::user();
            $redeemSuccess = true;
            $redeemMessage = $isRtl
                ? '🎉 تم تفعيل حسابك المدفوع بنجاح — استمتع بكامل الخدمات!'
                : '🎉 Your paid plan is now active — enjoy all services!';
        }
    }
}

$plans = Plans::get($config, $planKey);
$planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
$isPaid = $planKey === 'paid';
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'ترقية الحساب' : 'Upgrade Plan' ?> - <?= I18n::t('app_name') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <style>
        .upgrade-hero {
            background: linear-gradient(140deg, #0f172a, #1e3a8a 55%, #1a56db);
            color: #fff; padding: 34px 0 90px; text-align: center;
        }
        .upgrade-hero h1 { font-size: clamp(24px, 3.6vw, 34px); font-weight: 900; margin-bottom: 8px; }
        .upgrade-hero p { color: #cbd5e1; font-size: 15px; }
        .usage-wrap { max-width: 980px; margin: -56px auto 0; padding: 0 20px; }
        .usage-card {
            background: var(--surface); border-radius: var(--radius-lg);
            box-shadow: var(--shadow-lg); padding: 24px 28px;
            display: flex; align-items: center; gap: 24px; flex-wrap: wrap;
        }
        .usage-card .u-item { flex: 1; min-width: 130px; text-align: center; }
        .u-num { font-size: 26px; font-weight: 900; color: var(--primary); }
        .u-lbl { font-size: 12.5px; color: var(--text-muted); font-weight: 600; }
        .plan-section { max-width: 1080px; margin: 44px auto 0; padding: 0 20px; }
        .plans-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
        .p-card {
            background: var(--surface); border: 1.5px solid var(--border);
            border-radius: var(--radius-lg); padding: 28px 24px;
            display: flex; flex-direction: column; position: relative;
        }
        .p-card.current { border-color: var(--primary); box-shadow: var(--shadow-lg); }
        .p-card .cur-tag {
            position: absolute; top: -12px; inset-inline-start: 22px;
            background: var(--primary); color: #fff; font-size: 11.5px; font-weight: 800;
            padding: 4px 14px; border-radius: 999px;
        }
        .p-name { font-weight: 800; font-size: 17px; margin-bottom: 2px; }
        .p-price { font-size: 24px; font-weight: 900; color: var(--primary-dark); margin-bottom: 4px; }
        .p-note { font-size: 12px; color: var(--text-muted); margin-bottom: 14px; }
        .p-feats { list-style: none; flex: 1; margin-bottom: 16px; }
        .p-feats li { font-size: 13.5px; color: var(--text-muted); padding: 5px 0; display: flex; gap: 8px; align-items: flex-start; }
        .p-feats li::before { content: '✓'; color: var(--success); font-weight: 800; }
        .p-feats li.dim { opacity: .5; }
        .p-feats li.dim::before { content: '✕'; color: #94a3b8; }
        .pay-card, .redeem-card {
            max-width: 980px; margin: 26px auto 0; padding: 0 20px;
        }
        .pay-box { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 28px; }
        .pay-box h3 { font-size: 18px; font-weight: 800; margin-bottom: 14px; display: flex; align-items: center; gap: 10px; }
        .pay-steps { white-space: pre-line; color: var(--text-muted); font-size: 14.5px; line-height: 2; }
        .pay-contact { margin-top: 16px; padding: 12px 16px; background: var(--primary-light); border-radius: var(--radius-sm); color: var(--primary-dark); font-weight: 700; font-size: 14px; }
        .redeem-row { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 14px; }
        .redeem-row input {
            flex: 1; min-width: 200px; padding: 12px 16px; border: 1.5px solid var(--border);
            border-radius: var(--radius-sm); font-family: inherit; font-size: 15px; letter-spacing: 2px;
            text-transform: uppercase; direction: ltr; text-align: center;
        }
        .redeem-row input:focus { outline: none; border-color: var(--primary); }
        .alert-success-up { background: var(--success-light); color: var(--success); border: 1px solid rgba(22,163,74,.3); padding: 14px 18px; border-radius: var(--radius-sm); font-weight: 700; margin-top: 14px; }
        .alert-error-up { background: var(--danger-light); color: var(--danger); border: 1px solid rgba(220,38,38,.3); padding: 14px 18px; border-radius: var(--radius-sm); font-weight: 700; margin-top: 14px; }
        @media (max-width: 860px) { .plans-grid { grid-template-columns: 1fr; } }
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
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="nav-link"><?= I18n::t('switch_language') ?></a>
                <a href="dashboard.php" class="nav-link"><?= $isRtl ? '← لوحة التحكم' : 'Dashboard →' ?></a>
                <span class="user-badge">
                    <?= htmlspecialchars($user['name']) ?>
                    <span class="plan-tag plan-tag-<?= $planKey ?>"><?= htmlspecialchars($planSummary['badge']) ?></span>
                </span>
                <a href="logout.php" class="nav-link nav-link-danger"><?= I18n::t('logout') ?></a>
            </div>
        </div>
    </header>

    <section class="upgrade-hero">
        <h1><?= $isRtl ? 'اختر الخطة المناسبة لك' : 'Choose the plan that fits you' ?></h1>
        <p><?= $isRtl ? 'ابدأ مجاناً وارقِ وقتما تحتاج — الترقية فورية بعد تفعيل الكود' : 'Start free and upgrade anytime — instant activation with your code' ?></p>
    </section>

    <div class="usage-wrap">
        <div class="usage-card">
            <div class="u-item">
                <div class="u-num"><?= htmlspecialchars($planSummary['label']) ?></div>
                <div class="u-lbl"><?= $isRtl ? 'خطتك الحالية' : 'Current plan' ?></div>
            </div>
            <div class="u-item">
                <div class="u-num"><?= $usage['checks'] ?></div>
                <div class="u-lbl"><?= $isRtl ? 'فحوصات اليوم' : "Today's checks" ?></div>
            </div>
            <div class="u-item">
                <div class="u-num"><?= number_format($usage['words']) ?></div>
                <div class="u-lbl"><?= $isRtl ? 'كلمات اليوم' : "Today's words" ?></div>
            </div>
            <div class="u-item">
                <div class="u-num">
                    <?= $isPaid ? ($isRtl ? '∞' : '∞') : max(0, (int)$plans['daily_checks'] - $usage['checks']) ?>
                </div>
                <div class="u-lbl"><?= $isRtl ? 'فحوصات متبقية اليوم' : 'Checks left today' ?></div>
            </div>
        </div>
    </div>

    <div class="plan-section">
        <div class="plans-grid">
            <?php foreach (['guest', 'free', 'paid'] as $pk):
                $p = $plansCfg[$pk];
                $isCur = ($pk === $planKey);
                $pLabel = $lang === 'ar' ? $p['label_ar'] : $p['label_en'];
            ?>
            <div class="p-card <?= $isCur ? 'current' : '' ?>">
                <?php if ($isCur): ?><span class="cur-tag"><?= $isRtl ? 'خطتك الحالية' : 'YOUR PLAN' ?></span><?php endif; ?>
                <div class="p-name"><?= htmlspecialchars($pLabel) ?></div>
                <div class="p-price">
                    <?php if ($pk === 'paid'): ?>
                        <?= htmlspecialchars($lang === 'ar' ? ($billing['price_ar'] ?? '') : ($billing['price_en'] ?? '')) ?>
                    <?php else: ?>
                        <?= $isRtl ? 'مجاناً' : 'Free' ?>
                    <?php endif; ?>
                </div>
                <div class="p-note">
                    <?php if ($pk === 'guest'): ?>
                        <?= $isRtl ? 'بدون تسجيل — للتجربة فقط' : 'No signup — trial only' ?>
                    <?php elseif ($pk === 'free'): ?>
                        <?= $isRtl ? 'للأبد — بدون بطاقة ائتمان' : 'Forever — no credit card' ?>
                    <?php else: ?>
                        <?= $isRtl ? 'كامل الخدمات بلا حدود' : 'All services, unlimited' ?>
                    <?php endif; ?>
                </div>
                <ul class="p-feats">
                    <?php if ($pk === 'guest'): ?>
                        <li><?= $isRtl ? 'فحص حتى ' . (int)$p['max_words'] . ' كلمة للفحص الواحد' : 'Check up to ' . (int)$p['max_words'] . ' words' ?></li>
                        <li><?= (int)$p['daily_checks'] ?> <?= $isRtl ? 'فحوصات يومياً' : 'daily checks' ?></li>
                        <li><?= $isRtl ? 'مصدران علميان (Crossref + OpenAlex)' : '2 sources (Crossref + OpenAlex)' ?></li>
                        <li class="dim"><?= $isRtl ? 'بدون إعادة صياغة' : 'No paraphrasing' ?></li>
                        <li class="dim"><?= $isRtl ? 'بدون رفع ملفات' : 'No file uploads' ?></li>
                    <?php elseif ($pk === 'free'): ?>
                        <li><?= $isRtl ? 'فحص حتى ' . (int)$p['max_words'] . ' كلمة أو ' . (int)$p['max_chars'] . ' حرف' : 'Check up to ' . (int)$p['max_words'] . ' words or ' . (int)$p['max_chars'] . ' chars' ?></li>
                        <li><?= (int)$p['daily_checks'] ?> <?= $isRtl ? 'فحوصات يومياً' : 'daily checks' ?></li>
                        <li><?= $isRtl ? count($p['sources']) . ' مصادر علمية' : count($p['sources']) . ' scientific sources' ?></li>
                        <li><?= $isRtl ? 'رفع ملفات PDF / Word' : 'PDF / Word uploads' ?></li>
                        <li class="dim"><?= $isRtl ? 'بدون إعادة صياغة' : 'No paraphrasing' ?></li>
                    <?php else: ?>
                        <li><?= $isRtl ? 'فحوصات غير محدودة الكلمات والحروف' : 'Unlimited words & chars' ?></li>
                        <li><?= $isRtl ? 'فحوصات يومية غير محدودة' : 'Unlimited daily checks' ?></li>
                        <li><?= $isRtl ? 'كل المصادر الستة العلمية' : 'All six scientific sources' ?></li>
                        <li><?= $isRtl ? 'إعادة الصياغة الذكية (AI)' : 'Smart AI paraphrasing' ?></li>
                        <li><?= $isRtl ? 'ملفات حتى 20MB + مفتاح API' : 'Files up to 20MB + API key' ?></li>
                    <?php endif; ?>
                </ul>
                <?php if ($isCur): ?>
                    <button class="btn btn-secondary btn-block" disabled><?= $isRtl ? '✓ خطتك الحالية' : '✓ Current plan' ?></button>
                <?php elseif ($pk === 'guest'): ?>
                    <a href="landing.php" class="btn btn-ghost btn-block"><?= $isRtl ? 'تجربة كضيف' : 'Guest trial' ?></a>
                <?php elseif ($pk === 'free'): ?>
                    <a href="register.php" class="btn btn-primary btn-block"><?= $isRtl ? 'إنشاء حساب مجاني' : 'Create free account' ?></a>
                <?php else: ?>
                    <a href="#payment" class="btn btn-accent btn-block"><?= $isRtl ? 'اشترك الآن' : 'Subscribe now' ?></a>
                <?php endif; ?>
            </div>
            <?php endforeach; ?>
        </div>
    </div>

    <?php if (!$isPaid): ?>
    <div class="pay-card" id="payment">
        <div class="pay-box">
            <h3>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--warning)" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
                <?= $isRtl ? 'كيف أرقّى إلى الحساب المدفوع؟' : 'How to upgrade to the paid plan?' ?>
            </h3>
            <div class="pay-steps"><?= nl2br(htmlspecialchars($lang === 'ar' ? ($billing['payment_instructions_ar'] ?? '') : ($billing['payment_instructions_en'] ?? ''))) ?></div>
            <div class="pay-contact">📞 <?= htmlspecialchars($billing['contact'] ?? '') ?></div>

            <h3 style="margin-top:26px;">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>
                <?= $isRtl ? 'لديك كود تفعيل؟' : 'Have an activation code?' ?>
            </h3>
            <form method="POST" class="redeem-row">
                <input type="hidden" name="action" value="redeem">
                <input type="text" name="code" placeholder="<?= $isRtl ? 'أدخل كود التفعيل' : 'Enter activation code' ?>" required>
                <button type="submit" class="btn btn-primary"><?= $isRtl ? 'تفعيل' : 'Redeem' ?></button>
            </form>
            <?php if ($redeemMessage): ?>
                <div class="<?= $redeemSuccess ? 'alert-success-up' : 'alert-error-up' ?>"><?= htmlspecialchars($redeemMessage) ?></div>
            <?php endif; ?>
        </div>
    </div>
    <?php else: ?>
    <div class="pay-card">
        <div class="alert-success-up" style="text-align:center;font-size:16px;">
            🎉 <?= $isRtl ? 'حسابك مدفوع — تستخدم كامل الخدمات بلا حدود' : 'Your paid plan is active — all services unlimited' ?>
        </div>
    </div>
    <?php endif; ?>

    <div style="height:60px;"></div>
</body>
</html>
