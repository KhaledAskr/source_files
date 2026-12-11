<?php
/**
 * صفحة إنشاء حساب مجاني - Free Account Registration
 * الحساب الجديد يبدأ بالخطة المجانية:
 *   - فحص حتى 200 كلمة أو 500 حرف
 *   - 10 فحوصات يومياً
 * يمكن الترقية للحساب المدفوع من صفحة upgrade.php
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

// لو مسجل دخول بالفعل → لوحة التحكم
if (Auth::check()) {
    header('Location: dashboard.php');
    exit;
}

$error = null;
$errorMessages = [
    'invalid_username' => ['اسم المستخدم غير صالح (حروف إنجليزية وأرقام و _ فقط، من 3 إلى 32 حرفاً)', 'Invalid username (English letters, numbers and _ only, 3-32 chars)'],
    'username_exists'  => ['اسم المستخدم مستخدم بالفعل، اختر اسماً آخر', 'Username already taken, choose another one'],
    'weak_password'    => ['كلمة المرور قصيرة جداً (6 أحرف على الأقل)', 'Password too short (at least 6 characters)'],
    'invalid_name'     => ['يرجى إدخال الاسم', 'Please enter your name'],
    'invalid_email'    => ['البريد الإلكتروني غير صالح', 'Invalid email address'],
];

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $username = $_POST['username'] ?? '';
    $password = $_POST['password'] ?? '';
    $confirm  = $_POST['confirm'] ?? '';
    $name     = $_POST['name'] ?? '';
    $email    = $_POST['email'] ?? '';

    if ($password !== $confirm) {
        $error = I18n::getLang() === 'ar' ? 'كلمتا المرور غير متطابقتين' : 'Passwords do not match';
    } else {
        $result = Auth::register($username, $password, $name, $email);
        if ($result['success']) {
            header('Location: dashboard.php');
            exit;
        }
        $msgKey = $result['message'];
        if (isset($errorMessages[$msgKey])) {
            $error = I18n::getLang() === 'ar' ? $errorMessages[$msgKey][0] : $errorMessages[$msgKey][1];
        } else {
            $error = I18n::t('error_generic');
        }
    }
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'إنشاء حساب مجاني' : 'Create Free Account' ?> - <?= I18n::t('app_name') ?></title>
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
                <h1><?= $isRtl ? 'إنشاء حساب مجاني' : 'Create Free Account' ?></h1>
                <p class="subtitle">
                    <?= $isRtl
                        ? 'فحص حتى 200 كلمة أو 500 حرف · 10 فحوصات يومياً · بدون بطاقة ائتمان'
                        : 'Check up to 200 words or 500 characters · 10 daily checks · No credit card needed' ?>
                </p>
            </div>

            <?php if ($error): ?>
                <div class="alert alert-error"><?= htmlspecialchars($error) ?></div>
            <?php endif; ?>

            <form method="POST" class="login-form">
                <div class="form-group">
                    <label for="name"><?= $isRtl ? 'الاسم' : 'Full name' ?> *</label>
                    <input type="text" id="name" name="name" required autofocus
                           placeholder="<?= $isRtl ? 'اسمك الكامل' : 'Your full name' ?>">
                </div>
                <div class="form-group">
                    <label for="username"><?= I18n::t('username') ?> *</label>
                    <input type="text" id="username" name="username" required
                           pattern="[A-Za-z0-9_\.]{3,32}"
                           placeholder="<?= $isRtl ? 'حروف إنجليزية وأرقام فقط' : 'English letters and numbers only' ?>"
                           autocomplete="username">
                </div>
                <div class="form-group">
                    <label for="email"><?= $isRtl ? 'البريد الإلكتروني' : 'Email' ?></label>
                    <input type="email" id="email" name="email"
                           placeholder="<?= $isRtl ? 'اختياري' : 'optional' ?>"
                           autocomplete="email">
                </div>
                <div class="form-group">
                    <label for="password"><?= I18n::t('password') ?> *</label>
                    <input type="password" id="password" name="password" required minlength="6"
                           placeholder="<?= $isRtl ? '6 أحرف على الأقل' : 'At least 6 characters' ?>"
                           autocomplete="new-password">
                </div>
                <div class="form-group">
                    <label for="confirm"><?= $isRtl ? 'تأكيد كلمة المرور' : 'Confirm password' ?> *</label>
                    <input type="password" id="confirm" name="confirm" required minlength="6"
                           autocomplete="new-password">
                </div>
                <button type="submit" class="btn btn-primary btn-block">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
                    </svg>
                    <?= $isRtl ? 'إنشاء الحساب المجاني' : 'Create Free Account' ?>
                </button>
            </form>

            <div class="guest-actions">
                <div class="register-hint">
                    <?= $isRtl ? 'لديك حساب بالفعل؟' : 'Already have an account?' ?>
                    <a href="index.php" class="register-link"><?= $isRtl ? 'تسجيل الدخول' : 'Sign in' ?></a>
                </div>
                <div class="register-hint" style="margin-top:8px;">
                    <?= $isRtl ? 'تريد تجربة سريعة؟' : 'Want a quick try?' ?>
                    <a href="index.php?guest=1" class="register-link"><?= $isRtl ? 'دخول كضيف (100 كلمة)' : 'Guest trial (100 words)' ?></a>
                </div>
            </div>

            <div class="login-footer">
                <a href="landing.php" class="back-home">← <?= $isRtl ? 'العودة لصفحة الخدمات' : 'Back to services page' ?></a>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="lang-switch">
                    <?= I18n::t('switch_language') ?>
                </a>
            </div>
        </div>
    </div>
</body>
</html>
