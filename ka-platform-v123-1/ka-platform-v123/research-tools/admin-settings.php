<?php
/**
 * لوحة إعدادات المالك - Owner Settings Panel (للأدمن فقط)
 * =========================================================
 * من هنا يتحكم المالك في كل إعدادات البوابة بدون لمس الكود:
 *   - الهوية: اسم الموقع ووصفه (عربي/إنجليزي)
 *   - الخطط: حدود ضيف/مجاني/مدفوع + المصادر + البارافريزر
 *   - الدفع: السعر وتعليمات التحويل وبيانات التواصل
 *   - المنصة التعليمية: الرابط والاسم والوصف
 *   - البريد: وضع الإرسال ومدة صلاحية رابط الاسترجاع
 *   - حسابي: بيانات حساب المالك (الاسم/البريد/كلمة المرور)
 *
 * ما تضبطه هنا يُحفظ في data/settings.json ويُدمج فوق القيم
 * الافتراضية في config.php ويظهر فوراً في كل صفحات الموقع.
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
    // أبقِ المستخدم في نفس التبويب بعد التبديل
    header('Location: admin-settings.php?tab=' . urlencode((string) ($_GET['tab'] ?? 'site')));
    exit;
}

Auth::requireLogin('index.php');

// للمالك (أدمن) فقط
if (Auth::user()['role'] !== 'admin') {
    http_response_code(403);
    die('Forbidden - Owner only / للمالك فقط');
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';
$currentUser = Auth::user();

$tabs = [
    'site'     => $isRtl ? 'الهوية' : 'Branding',
    'plans'    => $isRtl ? 'الخطط والحدود' : 'Plans & limits',
    'billing'  => $isRtl ? 'الدفع والترقية' : 'Billing',
    'platform' => $isRtl ? 'المنصة التعليمية' : 'E-Learning Platform',
    'cloud'    => $isRtl ? 'المزامنة السحابية' : 'Cloud sync',
    'mailer'   => $isRtl ? 'البريد والاسترجاع' : 'Mail & recovery',
    'account'  => $isRtl ? 'حسابي' : 'My account',
];
$tab = $_GET['tab'] ?? 'site';
if (!isset($tabs[$tab])) {
    $tab = 'site';
}

// حماية CSRF
if (empty($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(16));
}
$csrf = $_SESSION['csrf'];

$ALL_SOURCES = ['crossref', 'openalex', 'semantic_scholar', 'pubmed', 'doaj', 'google_scholar'];

$errorMsg = null;
$successMsg = null;

// ============ معالجات الحفظ ============
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $postCsrf = $_POST['csrf'] ?? '';
    $action = $_POST['action'] ?? '';

    if (!hash_equals($csrf, (string) $postCsrf)) {
        $errorMsg = $isRtl ? 'جلسة غير صالحة — أعد المحاولة.' : 'Invalid session — please retry.';
    } elseif ($action === 'save_settings') {
        $section = $_POST['section'] ?? '';
        $values = [];

        if ($section === 'site') {
            $values = [
                'brand_ar'       => trim((string) ($_POST['brand_ar'] ?? '')),
                'brand_en'       => trim((string) ($_POST['brand_en'] ?? '')),
                'description_ar' => trim((string) ($_POST['description_ar'] ?? '')),
                'description_en' => trim((string) ($_POST['description_en'] ?? '')),
            ];
        } elseif ($section === 'plans') {
            $values = ['guest' => [], 'free' => [], 'paid' => []];
            foreach ($values as $planKey => $_) {
                $values[$planKey] = [
                    'max_words'     => max(0, (int) ($_POST["{$planKey}_max_words"] ?? 0)),
                    'max_chars'     => max(0, (int) ($_POST["{$planKey}_max_chars"] ?? 0)),
                    'daily_checks'  => max(0, (int) ($_POST["{$planKey}_daily_checks"] ?? 0)),
                    'max_upload_mb' => max(1, (int) ($_POST["{$planKey}_max_upload_mb"] ?? 2)),
                    'sources'       => array_values(array_intersect(
                        $ALL_SOURCES,
                        (array) ($_POST["{$planKey}_sources"] ?? [])
                    )),
                    'paraphraser'   => !empty($_POST["{$planKey}_paraphraser"]),
                ];
            }
            // الخطة المدفوعة: بدون حد يومي أو حد كلمات لو صفر
        } elseif ($section === 'billing') {
            $values = [
                'price_ar'                => trim((string) ($_POST['price_ar'] ?? '')),
                'price_en'                => trim((string) ($_POST['price_en'] ?? '')),
                'payment_instructions_ar' => trim((string) ($_POST['payment_instructions_ar'] ?? '')),
                'payment_instructions_en' => trim((string) ($_POST['payment_instructions_en'] ?? '')),
                'contact'                 => trim((string) ($_POST['contact'] ?? '')),
            ];
        } elseif ($section === 'platform') {
            $url = trim((string) ($_POST['platform_url'] ?? ''));
            if ($url !== '' && !filter_var($url, FILTER_VALIDATE_URL)) {
                $errorMsg = $isRtl ? 'رابط المنصة التعليمية غير صالح' : 'Invalid platform URL';
            } else {
                $values = [
                    'url'        => $url,
                    'name_ar'    => trim((string) ($_POST['platform_name_ar'] ?? '')),
                    'name_en'    => trim((string) ($_POST['platform_name_en'] ?? '')),
                    'tagline_ar' => trim((string) ($_POST['platform_tagline_ar'] ?? '')),
                    'tagline_en' => trim((string) ($_POST['platform_tagline_en'] ?? '')),
                ];
            }
        } elseif ($section === 'mailer') {
            $mode = ($_POST['mail_mode'] ?? 'local') === 'mail' ? 'mail' : 'local';
            $fromEmail = trim((string) ($_POST['from_email'] ?? ''));
            $ttl = (int) ($_POST['reset_ttl_minutes'] ?? 60);
            if ($fromEmail !== '' && !filter_var($fromEmail, FILTER_VALIDATE_EMAIL)) {
                $errorMsg = $isRtl ? 'بريد المرسِل غير صالح' : 'Invalid sender email';
            } elseif ($ttl < 5 || $ttl > 1440) {
                $errorMsg = $isRtl ? 'مدة صلاحية الرابط يجب أن تكون بين 5 و1440 دقيقة' : 'Link TTL must be 5..1440 minutes';
            } else {
                $values = [
                    'mode'              => $mode,
                    'from_email'        => $fromEmail,
                    'from_name'         => trim((string) ($_POST['from_name'] ?? '')),
                    'reset_ttl_minutes' => $ttl,
                ];
            }
        } elseif ($section === 'cloud') {
            $url = trim((string) ($_POST['cloud_api_url'] ?? ''));
            if ($url !== '' && !filter_var($url, FILTER_VALIDATE_URL)) {
                $errorMsg = $isRtl ? 'رابط مزامنة غير صالح (يجب أن يبدأ https://)' : 'Invalid sync URL (must start with https://)';
            } else {
                KaStateSync::saveApiUrl($url);
                $successMsg = $isRtl
                    ? 'تم حفظ رابط المزامنة السحابية.'
                    : 'Cloud sync URL saved.';
            }
        }

        if ($errorMsg === null && $values !== []) {
            if (KaSettings::save([$section => $values])) {
                $successMsg = $isRtl
                    ? 'تم حفظ الإعدادات — انعكست فوراً على الموقع.'
                    : 'Settings saved — applied to the site instantly.';
            } else {
                $errorMsg = $isRtl ? 'تعذّر الكتابة إلى data/settings.json — تحقق من صلاحيات الملفات.' : 'Could not write data/settings.json — check file permissions.';
            }
        }
    } elseif ($action === 'save_account') {
        $newUsername = trim((string) ($_POST['acct_username'] ?? ''));
        $name = trim((string) ($_POST['acct_name'] ?? ''));
        $email = trim((string) ($_POST['acct_email'] ?? ''));
        $pass1 = (string) ($_POST['acct_password'] ?? '');
        $pass2 = (string) ($_POST['acct_password2'] ?? '');

        if ($pass1 !== '' && $pass1 !== $pass2) {
            $errorMsg = $isRtl ? 'كلمتا المرور غير متطابقتين' : 'Passwords do not match';
        } else {
            $fields = ['username' => $newUsername, 'name' => $name, 'email' => $email];
            if ($pass1 !== '') {
                $fields['password'] = $pass1;
            }
            $result = Auth::updateUserFields($currentUser['username'], $fields);
            if ($result['success']) {
                $successMsg = $isRtl
                    ? 'تم تحديث بيانات حسابك بنجاح.'
                    : 'Your account details were updated.';
                $currentUser = Auth::user();
            } else {
                $messages = [
                    'not_found'       => 'الحساب غير موجود',
                    'invalid_username'=> 'اسم المستخدم غير صالح (3-32 حرفاً إنجليزياً/أرقام/_/.)',
                    'username_exists' => 'اسم المستخدم مستخدم بالفعل',
                    'invalid_name'    => 'الاسم غير صالح',
                    'invalid_email'   => 'البريد الإلكتروني غير صالح',
                    'weak_password'   => 'كلمة المرور يجب ألا تقل عن 6 أحرف',
                ];
                $errorMsg = $isRtl
                    ? ($messages[$result['message']] ?? 'فشل التحديث')
                    : ucfirst(str_replace('_', ' ', (string) $result['message']));
            }
        }
    }

    // نمط PRG: لا إعادة إرسال عند التحديث
    if ($successMsg !== null) {
        header('Location: admin-settings.php?tab=' . urlencode($tab) . '&saved=1');
        exit;
    }
}

if (isset($_GET['saved'])) {
    $successMsg = $isRtl ? 'تم حفظ الإعدادات بنجاح.' : 'Settings saved successfully.';
}

$site = is_array($config['site'] ?? null) ? $config['site'] : [];
$billing = is_array($config['billing'] ?? null) ? $config['billing'] : [];
$platform = is_array($config['platform'] ?? null) ? $config['platform'] : [];
$mailer = is_array($config['mailer'] ?? null) ? $config['mailer'] : [];
$plansCfg = is_array($config['plans'] ?? null) ? $config['plans'] : [];
$plansDefaults = Plans::all($config);

// أحدث بيانات المالك من الملف (ليس الجلسة القديمة)
$ownerData = [];
foreach (Auth::allUsers() as $u => $data) {
    if (($data['role'] ?? '') === 'admin') {
        $ownerData = ['username' => $u] + $data;
        break;
    }
}
$ownerData = $ownerData ?: ['username' => $currentUser['username'], 'name' => $currentUser['name'], 'email' => $currentUser['email'] ?? ''];
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'إعدادات البوابة' : 'Portal Settings' ?> - <?= htmlspecialchars(KaSettings::brandName($config, $lang) ?: I18n::t('app_name')) ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <style>
        .admin-wrap { max-width: 1000px; margin: 26px auto 60px; padding: 0 20px; }
        .admin-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 26px; margin-bottom: 24px; }
        .admin-card h2 { font-size: 18px; font-weight: 800; margin-bottom: 6px; display: flex; align-items: center; gap: 10px; }
        .admin-card .card-desc { font-size: 13.5px; color: var(--text-muted); margin-bottom: 20px; line-height: 1.8; }

        .settings-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 22px; }
        .settings-tab {
            padding: 9px 18px; border-radius: 999px; font-size: 13.5px; font-weight: 700;
            color: var(--text-muted); background: var(--surface-2); border: 1.5px solid transparent;
            text-decoration: none; transition: all .18s;
        }
        .settings-tab:hover { color: var(--primary); border-color: var(--primary); }
        .settings-tab.active { background: var(--primary); color: #fff; border-color: var(--primary); }

        .form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
        .form-grid .full { grid-column: 1 / -1; }
        .field label { display: block; font-size: 12.5px; font-weight: 700; color: var(--text-muted); margin-bottom: 6px; }
        .field input[type=text], .field input[type=email], .field input[type=password],
        .field input[type=number], .field input[type=url], .field textarea, .field select {
            width: 100%; padding: 10px 13px; border: 1.5px solid var(--border); border-radius: 9px;
            font-family: inherit; font-size: 14px; background: var(--surface); color: var(--text);
            box-sizing: border-box; transition: border-color .15s;
        }
        .field input:focus, .field textarea:focus, .field select:focus { outline: none; border-color: var(--primary); }
        .field textarea { resize: vertical; min-height: 110px; line-height: 1.8; }
        .field .hint { font-size: 11.5px; color: #94a3b8; margin-top: 5px; line-height: 1.7; }

        .checks { display: flex; gap: 14px; flex-wrap: wrap; }
        .check-item { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 600; cursor: pointer; }
        .check-item input { accent-color: var(--primary); width: 16px; height: 16px; cursor: pointer; }

        .save-bar { margin-top: 22px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
        .btn-save {
            background: linear-gradient(135deg, var(--primary), #0891b2); color: #fff; border: none;
            padding: 12px 30px; border-radius: 10px; font-family: inherit; font-size: 14.5px;
            font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 9px;
            transition: opacity .2s;
        }
        .btn-save:hover { opacity: .9; }
        .btn-ghost-link { font-size: 13.5px; color: var(--primary); text-decoration: none; font-weight: 700; }
        .btn-ghost-link:hover { text-decoration: underline; }

        .notice { padding: 13px 18px; border-radius: var(--radius-sm); font-weight: 700; font-size: 14px; margin-bottom: 20px; }
        .notice-success { background: var(--success-light); color: var(--success); }
        .notice-error { background: var(--danger-light); color: var(--danger); }
        .notice-info { background: #eff6ff; color: #1d4ed8; }

        .plan-block { border: 1.5px solid var(--border); border-radius: 12px; padding: 18px; margin-bottom: 16px; background: #fafcff; }
        .plan-block-head { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
        .plan-pill { padding: 4px 12px; border-radius: 999px; font-size: 12px; font-weight: 800; color: #fff; }
        .plan-guest { background: #f59e0b; } .plan-free { background: #10b981; } .plan-paid { background: #6366f1; }
        .plan-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 12px; }

        .account-summary { display: flex; gap: 18px; flex-wrap: wrap; padding: 14px 18px; background: var(--surface-2); border-radius: 10px; margin-bottom: 18px; font-size: 13.5px; }
        .account-summary b { color: var(--text); }
        @media (max-width: 760px) {
            .form-grid, .plan-grid { grid-template-columns: 1fr; }
        }
    </style>
</head>
<body class="dashboard-body">
    <header class="navbar">
        <div class="navbar-inner">
            <a href="landing.php" class="brand" style="color:inherit;text-decoration:none;">
                <svg viewBox="0 0 64 64" width="32" height="32" fill="none" stroke="currentColor" stroke-width="3">
                    <path d="M12 12 L12 52 L20 52 L20 24 L32 36 L44 24 L44 52 L52 52 L52 12 L32 32 Z"/>
                </svg>
                <span><?= htmlspecialchars(KaSettings::brandName($config, $lang) ?: I18n::t('app_name')) ?></span>
            </a>
            <div class="navbar-actions">
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="nav-link"><?= I18n::t('switch_language') ?></a>
                <a href="dashboard.php" class="nav-link"><?= $isRtl ? '← لوحة التحكم' : 'Dashboard →' ?></a>
                <span class="user-badge"><?= htmlspecialchars((string) $currentUser['name']) ?> <span class="role-tag"><?= $isRtl ? 'مالك' : 'owner' ?></span></span>
                <a href="logout.php" class="nav-link nav-link-danger"><?= I18n::t('logout') ?></a>
            </div>
        </div>
    </header>

    <div class="admin-wrap">
        <h1 style="font-size:21px;font-weight:800;margin-bottom:6px;display:flex;align-items:center;gap:10px;">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2">
                <circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
            </svg>
            <?= $isRtl ? 'إعدادات البوابة' : 'Portal Settings' ?>
        </h1>
        <p style="font-size:13.5px;color:var(--text-muted);margin-bottom:20px;line-height:1.8;">
            <?= $isRtl
                ? 'كل ما تضبطه هنا يُحفظ ويظهر فوراً على الموقع (الهبوط، الدخول، الترقية، الفحص) — بدون تعديل أي كود. القيم الفارغة تعود للافتراضي.'
                : 'Everything you set here is saved and applied instantly across the site (landing, login, upgrade, checking) — no code changes needed. Empty values fall back to defaults.' ?>
        </p>

        <?php if ($successMsg): ?><div class="notice notice-success"><?= htmlspecialchars($successMsg) ?></div><?php endif; ?>
        <?php if ($errorMsg): ?><div class="notice notice-error"><?= htmlspecialchars($errorMsg) ?></div><?php endif; ?>

        <div class="settings-tabs">
            <?php foreach ($tabs as $key => $label): ?>
                <a href="?tab=<?= $key ?>" class="settings-tab <?= $tab === $key ? 'active' : '' ?>"><?= htmlspecialchars($label) ?></a>
            <?php endforeach; ?>
        </div>

        <?php if ($tab === 'site'): ?>
        <!-- ============ الهوية ============ -->
        <div class="admin-card">
            <h2><?= $isRtl ? '🏷️ الهوية' : '🏷️ Branding' ?></h2>
            <p class="card-desc"><?= $isRtl ? 'اسم البوابة ووصفها كما يظهران في صفحة الهبوط وصفحات الدخول والقوائم. اتركه فارغاً لاستخدام الاسم الافتراضي.' : 'Portal name & description shown on the landing page, login and headers. Leave empty to use defaults.' ?></p>
            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_settings">
                <input type="hidden" name="section" value="site">
                <div class="form-grid">
                    <div class="field">
                        <label><?= $isRtl ? 'اسم الموقع (عربي)' : 'Site name (Arabic)' ?></label>
                        <input type="text" name="brand_ar" value="<?= htmlspecialchars((string) ($site['brand_ar'] ?? '')) ?>" placeholder="بوابة الأكاديمية">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'اسم الموقع (إنجليزي)' : 'Site name (English)' ?></label>
                        <input type="text" name="brand_en" value="<?= htmlspecialchars((string) ($site['brand_en'] ?? '')) ?>" placeholder="Academy Portal">
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'وصف قصير (عربي) — يظهر تحت الاسم' : 'Short description (Arabic)' ?></label>
                        <input type="text" name="description_ar" value="<?= htmlspecialchars((string) ($site['description_ar'] ?? '')) ?>" placeholder="<?= $isRtl ? 'بوابة خدمات بحثية متكاملة' : '' ?>">
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'وصف قصير (إنجليزي)' : 'Short description (English)' ?></label>
                        <input type="text" name="description_en" value="<?= htmlspecialchars((string) ($site['description_en'] ?? '')) ?>" placeholder="A complete research services portal">
                    </div>
                </div>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'حفظ الهوية' : 'Save branding' ?></button>
                    <a href="landing.php" target="_blank" class="btn-ghost-link"><?= $isRtl ? 'معاينة صفحة الهبوط ↗' : 'Preview landing ↗' ?></a>
                </div>
            </form>
        </div>

        <?php elseif ($tab === 'plans'): ?>
        <!-- ============ الخطط ============ -->
        <div class="admin-card">
            <h2><?= $isRtl ? '🎯 حدود الخطط' : '🎯 Plan limits' ?></h2>
            <p class="card-desc"><?= $isRtl
                ? '0 = بلا حد في الكلمات أو الحروف أو الفحوصات اليومية. الحد الأصغر بين الكلمات والحروف هو المطبق فعلياً. التغييرات تنعكس فوراً على الهبوط والفحص والـ API.'
                : '0 = unlimited for words/chars/daily checks. The smaller of words/chars applies. Changes reflect instantly on the landing page, checking and API.' ?></p>
            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_settings">
                <input type="hidden" name="section" value="plans">
                <?php
                $planLabels = [
                    'guest' => [$isRtl ? 'ضيف' : 'Guest', 'plan-guest', $isRtl ? 'تجربة سريعة بدون حساب' : 'Quick trial, no account'],
                    'free'  => [$isRtl ? 'مجاني' : 'Free', 'plan-free', $isRtl ? 'حساب مجاني دائم' : 'Free registered account'],
                    'paid'  => [$isRtl ? 'مدفوع' : 'Paid', 'plan-paid', $isRtl ? 'كامل الخدمات' : 'Full services'],
                ];
                foreach ($planLabels as $planKey => [$plabel, $pclass, $pdesc]):
                    $p = is_array($plansCfg[$planKey] ?? null) ? $plansCfg[$planKey] : [];
                    $pSources = is_array($p['sources'] ?? null) ? $p['sources'] : (($p['sources'] ?? '') === '*' ? $ALL_SOURCES : []);
                ?>
                <div class="plan-block">
                    <div class="plan-block-head">
                        <span class="plan-pill <?= $pclass ?>"><?= htmlspecialchars($plabel) ?></span>
                        <span style="font-size:12.5px;color:var(--text-muted);"><?= htmlspecialchars($pdesc) ?></span>
                    </div>
                    <div class="plan-grid">
                        <div class="field">
                            <label><?= $isRtl ? 'أقصى كلمات للفحص' : 'Max words/check' ?></label>
                            <input type="number" name="<?= $planKey ?>_max_words" min="0" value="<?= (int) ($p['max_words'] ?? 0) ?>">
                        </div>
                        <div class="field">
                            <label><?= $isRtl ? 'أقصى حروف للفحص' : 'Max chars/check' ?></label>
                            <input type="number" name="<?= $planKey ?>_max_chars" min="0" value="<?= (int) ($p['max_chars'] ?? 0) ?>">
                        </div>
                        <div class="field">
                            <label><?= $isRtl ? 'فحوصات يومياً' : 'Daily checks' ?></label>
                            <input type="number" name="<?= $planKey ?>_daily_checks" min="0" value="<?= (int) ($p['daily_checks'] ?? 0) ?>">
                        </div>
                        <div class="field">
                            <label><?= $isRtl ? 'أقصى حجم رفع (MB)' : 'Max upload (MB)' ?></label>
                            <input type="number" name="<?= $planKey ?>_max_upload_mb" min="1" value="<?= (int) ($p['max_upload_mb'] ?? 2) ?>">
                        </div>
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'المصادر العلمية المتاحة' : 'Available sources' ?></label>
                        <div class="checks">
                            <?php foreach ($ALL_SOURCES as $src): ?>
                                <label class="check-item">
                                    <input type="checkbox" name="<?= $planKey ?>_sources[]" value="<?= $src ?>" <?= in_array($src, $pSources, true) ? 'checked' : '' ?>>
                                    <?= htmlspecialchars(I18n::t('source_' . $src)) ?>
                                </label>
                            <?php endforeach; ?>
                        </div>
                    </div>
                    <div class="field" style="margin-top:12px;">
                        <label class="check-item" style="font-size:13.5px;">
                            <input type="checkbox" name="<?= $planKey ?>_paraphraser" value="1" <?= !empty($p['paraphraser']) ? 'checked' : '' ?>>
                            <?= $isRtl ? 'تفعيل خدمة إعادة الصياغة (البارافريزر)' : 'Enable AI paraphraser' ?>
                        </label>
                    </div>
                </div>
                <?php endforeach; ?>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'حفظ حدود الخطط' : 'Save plan limits' ?></button>
                    <a href="landing.php#pricing" target="_blank" class="btn-ghost-link"><?= $isRtl ? 'معاينة الأسعار في الهبوط ↗' : 'Preview pricing ↗' ?></a>
                </div>
            </form>
        </div>

        <?php elseif ($tab === 'billing'): ?>
        <!-- ============ الدفع ============ -->
        <div class="admin-card">
            <h2><?= $isRtl ? '💳 الدفع والترقية' : '💳 Billing' ?></h2>
            <p class="card-desc"><?= $isRtl ? 'السعر وتعليمات الدفع تظهر في صفحة «الترقية» وفي بطاقة الخطة المدفوعة بصفحة الهبوط.' : 'Price & payment instructions appear on the Upgrade page and the paid-plan card on the landing page.' ?></p>
            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_settings">
                <input type="hidden" name="section" value="billing">
                <div class="form-grid">
                    <div class="field">
                        <label><?= $isRtl ? 'السعر (عربي)' : 'Price (Arabic)' ?></label>
                        <input type="text" name="price_ar" value="<?= htmlspecialchars((string) ($billing['price_ar'] ?? '')) ?>" placeholder="199 ج.م / شهرياً">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'السعر (إنجليزي)' : 'Price (English)' ?></label>
                        <input type="text" name="price_en" value="<?= htmlspecialchars((string) ($billing['price_en'] ?? '')) ?>" placeholder="199 EGP / month">
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'تعليمات الدفع (عربي)' : 'Payment instructions (Arabic)' ?></label>
                        <textarea name="payment_instructions_ar"><?= htmlspecialchars((string) ($billing['payment_instructions_ar'] ?? '')) ?></textarea>
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'تعليمات الدفع (إنجليزي)' : 'Payment instructions (English)' ?></label>
                        <textarea name="payment_instructions_en"><?= htmlspecialchars((string) ($billing['payment_instructions_en'] ?? '')) ?></textarea>
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'بيانات التواصل (واتساب / بريد الفوترة)' : 'Contact (WhatsApp / billing email)' ?></label>
                        <input type="text" name="contact" value="<?= htmlspecialchars((string) ($billing['contact'] ?? '')) ?>" placeholder="<?= $isRtl ? 'واتساب: +20xxxxxxxxxx · البريد: billing@example.com' : 'WhatsApp: +20xxxxxxxxxx · Email: billing@example.com' ?>">
                    </div>
                </div>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'حفظ بيانات الدفع' : 'Save billing' ?></button>
                    <a href="upgrade.php" target="_blank" class="btn-ghost-link"><?= $isRtl ? 'معاينة صفحة الترقية ↗' : 'Preview upgrade page ↗' ?></a>
                </div>
            </form>
        </div>

        <?php elseif ($tab === 'platform'): ?>
        <!-- ============ المنصة التعليمية ============ -->
        <div class="admin-card">
            <h2><?= $isRtl ? '🎓 المنصة التعليمية' : '🎓 E-Learning Platform' ?></h2>
            <p class="card-desc"><?= $isRtl ? 'الرابط والاسم والوصف اللذان يظهران في الصفحة الرئيسية (اللوحة الخضراء وزر الدخول). لو نشرت المنصة على سيرفر عدّل الرابط هنا.' : 'The URL, name & description shown on the homepage (green hero + login button). If the platform is deployed elsewhere, change the URL here.' ?></p>
            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_settings">
                <input type="hidden" name="section" value="platform">
                <div class="form-grid">
                    <div class="field full">
                        <label><?= $isRtl ? 'رابط المنصة' : 'Platform URL' ?></label>
                        <input type="url" name="platform_url" dir="ltr" value="<?= htmlspecialchars((string) ($platform['url'] ?? '')) ?>" placeholder="http://localhost:5173">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'الاسم (عربي)' : 'Name (Arabic)' ?></label>
                        <input type="text" name="platform_name_ar" value="<?= htmlspecialchars((string) ($platform['name_ar'] ?? '')) ?>" placeholder="منصة أكاديمية المعرفة">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'الاسم (إنجليزي)' : 'Name (English)' ?></label>
                        <input type="text" name="platform_name_en" value="<?= htmlspecialchars((string) ($platform['name_en'] ?? '')) ?>" placeholder="Knowledge Academy Platform">
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'الوصف (عربي)' : 'Tagline (Arabic)' ?></label>
                        <textarea name="platform_tagline_ar" style="min-height:80px;"><?= htmlspecialchars((string) ($platform['tagline_ar'] ?? '')) ?></textarea>
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'الوصف (إنجليزي)' : 'Tagline (English)' ?></label>
                        <textarea name="platform_tagline_en" style="min-height:80px;"><?= htmlspecialchars((string) ($platform['tagline_en'] ?? '')) ?></textarea>
                    </div>
                </div>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'حفظ بيانات المنصة' : 'Save platform' ?></button>
                </div>
            </form>
        </div>

        <?php elseif ($tab === 'cloud'): ?>
        <!-- ============ المزامنة السحابية (رفّة حالة البوابة) ============ -->
        <?php
        $cloudSaved = KaStateSync::readCloudSyncConfig();
        $cloudStatus = KaStateSync::readStatus();
        $secretFile = __DIR__ . '/data/bridge-secret.txt';
        $bridgeSecret = is_file($secretFile) ? trim((string) file_get_contents($secretFile)) : '';
        ?>
        <div class="admin-card">
            <h2><?= $isRtl ? '☁️ المزامنة السحابية' : '☁️ Cloud sync' ?></h2>
            <p class="card-desc"><?= $isRtl
                ? 'تربط هذه الصفحة بوابة الخدمات بقاعدة بيانات المنصة التعليمية (Vercel + Supabase): كل تغيير هنا (حسابات، خطط، إعدادات، استرجاع) يُنسخ تلقائياً إلى القاعدة، وتستعيده المنصة عند إقلاعها البارد — وبهذا يعمل النظامان كوحدة واحدة على استضافات مجانية مختلفة.'
                : 'This connects the portal to the e-learning platform database (Vercel + Supabase): every change here (accounts, plans, settings, resets) is copied to the database, and restored by the platform on cold boot — both systems act as one across different free hosts.' ?></p>

            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_settings">
                <input type="hidden" name="section" value="cloud">
                <div class="form-grid">
                    <div class="field full">
                        <label><?= $isRtl ? 'رابط خادم المنصة (Vercel)' : 'Platform API URL (Vercel)' ?></label>
                        <input type="url" name="cloud_api_url" dir="ltr" value="<?= htmlspecialchars((string) ($cloudSaved['api_url'] ?? '')) ?>" placeholder="https://knowledge-academy.vercel.app">
                        <div class="hint"><?= $isRtl
                            ? 'اتركه فارغاً في التطوير المحلي (تُستخدم 127.0.0.1:4000 تلقائياً). في الحاوية الموحدة يُقرأ من متغير البيئة PORTAL_API_URL.'
                            : 'Leave empty for local dev (127.0.0.1:4000 is used). In the unified container it is read from PORTAL_API_URL env.' ?></div>
                    </div>
                </div>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'حفظ رابط المزامنة' : 'Save sync URL' ?></button>
                </div>
            </form>

            <div class="field full" style="margin-top:18px;">
                <label><?= $isRtl ? 'سر الجسر المشترك (انسخه إلى متغير BRIDGE_SECRET في Vercel)' : 'Shared bridge secret (paste into BRIDGE_SECRET env on Vercel)' ?></label>
                <?php if ($bridgeSecret !== ''): ?>
                    <input type="text" dir="ltr" readonly value="<?= htmlspecialchars($bridgeSecret) ?>" onfocus="this.select()">
                    <div class="hint"><?= $isRtl
                        ? 'هذا السر يوقّع رسائل المزامنة بين النظامين — لا تشاركه مع أحد. لو أعدت تهيئة النظام يتغيّر: حدّث متغير BRIDGE_SECRET في Vercel وأعد النشر.'
                        : 'This secret signs sync messages between both systems — keep it private. Re-initializing the system rotates it: update BRIDGE_SECRET on Vercel and redeploy.' ?></div>
                <?php else: ?>
                    <div class="hint"><?= $isRtl ? 'لا يوجد بعد — يُنشأ تلقائياً عند «تهيئة النظام» من الصفحة الرئيسية.' : 'Not generated yet — created automatically when you complete first-run setup from the homepage.' ?></div>
                <?php endif; ?>
            </div>

            <div class="account-summary" style="margin-top:14px;">
                <?php $lp = $cloudStatus['last_push'] ?? null; ?>
                <span><?= $isRtl ? 'آخر دفع:' : 'Last push:' ?>
                    <b><?= $lp ? htmlspecialchars(date('Y-m-d H:i:s', (int) $lp)) : ($isRtl ? 'لا يوجد' : 'never') ?></b>
                </span>
                <?php if ($lp !== null): ?>
                    <span><?= $isRtl ? 'النتيجة:' : 'Result:' ?>
                        <b><?= !empty($cloudStatus['last_push_ok'])
                            ? ($isRtl ? '✓ نجح' : '✓ OK')
                            : ($isRtl ? '✗ فشل' : '✗ failed') ?></b>
                    </span>
                <?php endif; ?>
                <?php if (!empty($cloudStatus['last_error'])): ?>
                    <span dir="ltr" style="font-size:12px;color:#b91c1c;"><?= htmlspecialchars((string) $cloudStatus['last_error']) ?></span>
                <?php endif; ?>
            </div>
        </div>

        <?php elseif ($tab === 'mailer'): ?>
        <!-- ============ البريد والاسترجاع ============ -->
        <div class="admin-card">
            <h2><?= $isRtl ? '📧 البريد والاسترجاع' : '📧 Mail & recovery' ?></h2>
            <p class="card-desc"><?= $isRtl
                ? 'وضع local (افتراضي): رسائل «نسيت كلمة المرور» تُحفظ في صندوق محلي data/mailbox وتفتح مباشرة من صفحة الاسترجاع — يعمل بدون أي ضبط. وضع mail: إرسال فعلي بدالة PHP mail() على الاستضافات الداعمة.'
                : 'local mode (default): password-reset emails are saved to the local data/mailbox and openable directly from the recovery page — zero setup. mail mode: real sending via PHP mail() on supporting hosts.' ?></p>
            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_settings">
                <input type="hidden" name="section" value="mailer">
                <div class="form-grid">
                    <div class="field">
                        <label><?= $isRtl ? 'وضع الإرسال' : 'Send mode' ?></label>
                        <select name="mail_mode">
                            <option value="local" <?= ($mailer['mode'] ?? 'local') === 'local' ? 'selected' : '' ?>><?= $isRtl ? 'صندوق محلي (بلا ضبط)' : 'Local mailbox (no setup)' ?></option>
                            <option value="mail" <?= ($mailer['mode'] ?? '') === 'mail' ? 'selected' : '' ?>><?= $isRtl ? 'إرسال فعلي (PHP mail)' : 'Real sending (PHP mail)' ?></option>
                        </select>
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'صلاحية رابط الاسترجاع (دقائق)' : 'Reset link TTL (minutes)' ?></label>
                        <input type="number" name="reset_ttl_minutes" min="5" max="1440" value="<?= (int) ($mailer['reset_ttl_minutes'] ?? 60) ?>">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'بريد المرسِل (From)' : 'Sender email (From)' ?></label>
                        <input type="email" name="from_email" dir="ltr" value="<?= htmlspecialchars((string) ($mailer['from_email'] ?? '')) ?>" placeholder="no-reply@your-domain.com">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'اسم المرسِل' : 'Sender name' ?></label>
                        <input type="text" name="from_name" value="<?= htmlspecialchars((string) ($mailer['from_name'] ?? '')) ?>" placeholder="<?= $isRtl ? 'بوابة الخدمات البحثية' : 'Research Portal' ?>">
                    </div>
                </div>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'حفظ إعدادات البريد' : 'Save mail settings' ?></button>
                    <a href="forgot-password.php" class="btn-ghost-link"><?= $isRtl ? 'تجربة صفحة الاسترجاع ↗' : 'Try recovery page ↗' ?></a>
                </div>
            </form>
        </div>

        <?php else: ?>
        <!-- ============ حسابي (المالك) ============ -->
        <div class="admin-card">
            <h2><?= $isRtl ? '👤 حساب المالك' : '👤 Owner account' ?></h2>
            <p class="card-desc"><?= $isRtl
                ? 'بيانات الدخول الخاصة بك. البريد مهم لاسترجاع كلمة المرور عند نسيانها — تأكد من ضبط بريد صحيح. غيّر كلمة المرور الأولية إلى كلمة قوية تعرفها وحدك.'
                : 'Your login details. The email is used for password recovery — make sure it is valid. Change the initial password to a strong one only you know.' ?></p>

            <div class="account-summary">
                <span><?= $isRtl ? 'الدور:' : 'Role:' ?> <b><?= $isRtl ? 'مالك (أدمن كامل)' : 'Owner (full admin)' ?></b></span>
                <span><?= $isRtl ? 'الخطة:' : 'Plan:' ?> <b><?= $isRtl ? 'مدفوع — بلا حدود' : 'Paid — unlimited' ?></b></span>
                <span><?= $isRtl ? 'مفتاح API:' : 'API key:' ?> <b dir="ltr" style="font-size:12px;"><?= htmlspecialchars((string) ($ownerData['api_key'] ?? '')) ?></b></span>
            </div>

            <form method="POST">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars($csrf) ?>">
                <input type="hidden" name="action" value="save_account">
                <div class="form-grid">
                    <div class="field">
                        <label><?= $isRtl ? 'اسم المستخدم (للدخول)' : 'Username (for login)' ?></label>
                        <input type="text" name="acct_username" dir="ltr" value="<?= htmlspecialchars((string) $ownerData['username']) ?>">
                        <div class="hint"><?= $isRtl ? 'أحرف إنجليزية/أرقام فقط. لو غيّرته سجّل الدخول بالاسم الجديد لاحقاً.' : 'Latin letters/digits only. If changed, sign in with the new name next time.' ?></div>
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'الاسم المعروض' : 'Display name' ?></label>
                        <input type="text" name="acct_name" value="<?= htmlspecialchars((string) ($ownerData['name'] ?? '')) ?>">
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'بريد الاسترجاع' : 'Recovery email' ?></label>
                        <input type="email" name="acct_email" dir="ltr" value="<?= htmlspecialchars((string) ($ownerData['email'] ?? '')) ?>" placeholder="you@example.com">
                        <div class="hint"><?= $isRtl ? 'عليه تُرسل روابط «نسيت كلمة المرور». في وضع local تُحفظ الرسالة في صندوق data/mailbox.' : 'Password-reset links are sent here. In local mode the message is saved to data/mailbox.' ?></div>
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'كلمة مرور جديدة (اختياري)' : 'New password (optional)' ?></label>
                        <input type="password" name="acct_password" autocomplete="new-password">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'تأكيد كلمة المرور' : 'Confirm password' ?></label>
                        <input type="password" name="acct_password2" autocomplete="new-password">
                    </div>
                </div>
                <div class="save-bar">
                    <button type="submit" class="btn-save"><?= $isRtl ? 'تحديث بيانات الحساب' : 'Update account' ?></button>
                </div>
            </form>
        </div>
        <?php endif; ?>
    </div>
</body>
</html>
