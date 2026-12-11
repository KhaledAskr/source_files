<?php
/**
 * صفحة تسجيل الدخول - Login Page
 */

declare(strict_types=1);

// تحميل Composer autoloader
$composerAutoload = __DIR__ . '/vendor/autoload.php';
if (file_exists($composerAutoload)) {
    require_once $composerAutoload;
}

require_once __DIR__ . '/includes/mb-polyfill.php';

// تحميل config: يفضل config.php، وإلا config-free.php
$configFile = __DIR__ . '/includes/config.php';
$configFreeFile = __DIR__ . '/includes/config-free.php';
if (file_exists($configFile)) {
    require_once $configFile;
} elseif (file_exists($configFreeFile)) {
    require_once $configFreeFile;
}
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/owner.php';
require_once __DIR__ . '/includes/i18n.php';
require_once __DIR__ . '/includes/plans.php';

// الحصول على $config لو لم يتم تحميله
if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}
Auth::init();
I18n::init();

// النظام غير مهيأ؟ أول تشغيل يمر إجبارياً من صفحة تهيئة المالك
if (!KaOwner::isInitialized(Auth::allUsers())) {
    header('Location: init.php');
    exit;
}

// إعادة التوجيه لو كان مسجل دخول (إلا عند طلب دخول الضيف)
if (Auth::check() && !isset($_GET['guest'])) {
    header('Location: dashboard.php');
    exit;
}

// دخول كضيف - جلسة تجريبية محدودة (100 كلمة)
if (isset($_GET['guest'])) {
    Auth::loginGuest();
    header('Location: dashboard.php');
    exit;
}

// تبديل اللغة
if (isset($_GET['lang'])) {
    I18n::setLang($_GET['lang']);
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

// معالجة تسجيل الدخول
$error = null;
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $username = $_POST['username'] ?? '';
    $password = $_POST['password'] ?? '';
    $result = Auth::login($username, $password);
    if ($result['success']) {
        header('Location: dashboard.php');
        exit;
    }
    $error = I18n::t('login_failed');
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

// الاسم والوصف المضبوطان من لوحة المالك (admin-settings.php ← الهوية)
$brandName = KaSettings::brandName($config, $lang) ?: I18n::t('app_name');
$brandDesc = KaSettings::brandDescription($config, $lang) ?: I18n::t('app_description');
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= htmlspecialchars($brandName) ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body class="login-body">
    <div class="login-container">
        <div class="login-card">
            <div class="login-header">
                <div class="logo">
                    <svg viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="currentColor" stroke-width="2.5">
                        <path d="M12 12 L12 52 L20 52 L20 24 L32 36 L44 24 L44 52 L52 52 L52 12 L32 32 Z"/>
                        <circle cx="32" cy="42" r="2" fill="currentColor"/>
                    </svg>
                </div>
                <h1><?= htmlspecialchars($brandName) ?></h1>
                <p class="subtitle"><?= htmlspecialchars($brandDesc) ?></p>
            </div>

            <?php if ($error): ?>
                <div class="alert alert-error"><?= htmlspecialchars($error) ?></div>
            <?php endif; ?>

            <form method="POST" class="login-form">
                <div class="form-group">
                    <label for="username"><?= I18n::t('username') ?></label>
                    <input type="text" id="username" name="username" required autofocus
                           placeholder="<?= I18n::t('username') ?>"
                           autocomplete="username">
                </div>
                <div class="form-group">
                    <label for="password"><?= I18n::t('password') ?></label>
                    <input type="password" id="password" name="password" required
                           placeholder="<?= I18n::t('password') ?>"
                           autocomplete="current-password">
                    <div class="forgot-row">
                        <a href="forgot-password.php" class="forgot-link">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;">
                                <rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                            </svg>
                            <?= I18n::t('forgot_password') ?>
                        </a>
                    </div>
                </div>
                <button type="submit" class="btn btn-primary btn-block">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M15 3H19a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>
                    </svg>
                    <?= I18n::t('sign_in') ?>
                </button>
            </form>

            <!-- دخول كضيف + إنشاء حساب -->
            <div class="guest-actions">
                <a href="?guest=1" class="btn btn-outline btn-block">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>
                    </svg>
                    <?= $isRtl ? 'دخول كضيف (تجربة 100 كلمة)' : 'Continue as Guest (100-word trial)' ?>
                </a>
                <div class="register-hint">
                    <?= $isRtl ? 'ليس لديك حساب؟' : 'Don\'t have an account?' ?>
                    <a href="register.php" class="register-link"><?= $isRtl ? 'أنشئ حساباً مجانياً' : 'Create a free account' ?></a>
                </div>
            </div>

            <div class="login-footer">
                <a href="landing.php" class="back-home">← <?= $isRtl ? 'العودة للصفحة الرئيسية' : 'Back to homepage' ?></a>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="lang-switch">
                    <?= I18n::t('switch_language') ?>
                </a>
            </div>
        </div>
    </div>
</body>
</html>
