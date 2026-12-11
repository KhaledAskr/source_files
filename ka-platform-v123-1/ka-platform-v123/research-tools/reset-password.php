<?php
/**
 * إعادة تعيين كلمة المرور — Reset Password
 * تُفتح من رابط الرسالة: reset-password.php?token=...
 * التوكن صالح لمدة محددة ويُستخدم مرة واحدة.
 */

declare(strict_types=1);

// عند التشغيل من غلاف الجذر (/reset-password.php) نضيف <base> لتصحيح مسارات الـ CSS والروابط
if (!defined('KA_ROOT_WRAPPER') && isset($GLOBALS['ka_root_wrapper'])) {
    define('KA_ROOT_WRAPPER', true);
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

Auth::init();
I18n::init();

if (isset($_GET['lang'])) {
    I18n::setLang($_GET['lang']);
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

$token = (string) ($_REQUEST['token'] ?? '');
$error = null;
$done = false;

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $token = (string) ($_POST['token'] ?? '');
    $password = (string) ($_POST['password'] ?? '');
    $confirm = (string) ($_POST['confirm'] ?? '');

    if ($password === '' || $confirm === '') {
        $error = I18n::t('missing_fields');
    } elseif ($password !== $confirm) {
        $error = I18n::t('password_mismatch');
    } else {
        $result = Auth::resetPassword($token, $password);
        if ($result['success']) {
            $done = true;
        } else {
            $error = I18n::t($result['message'] ?? 'invalid_reset');
            if ($error === ($result['message'] ?? '')) {
                // رسالة غير موجودة في القاموس → رسالة عامة
                $error = I18n::t('invalid_reset');
            }
        }
    }
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';
$tokenValid = $token !== '';
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <?php if (defined('KA_ROOT_WRAPPER')): ?><base href="/research-tools/"><?php endif; ?>
    <title><?= I18n::t('reset_title') ?> — <?= I18n::t('app_name') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body class="login-body">
    <div class="login-container">
        <div class="login-card">
            <?php if ($done): ?>
                <div class="login-header">
                    <div class="logo" style="color:var(--success);">
                        <svg viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="10"/><path d="M8 12.5l2.5 2.5L16 9.5"/>
                        </svg>
                    </div>
                    <h1><?= I18n::t('reset_title') ?></h1>
                </div>
                <div class="alert alert-success"><?= I18n::t('reset_success') ?></div>
                <a href="index.php" class="btn btn-primary btn-block" style="text-decoration:none;justify-content:center;">
                    <?= I18n::t('reset_login_now') ?>
                </a>
            <?php elseif (!$tokenValid): ?>
                <div class="login-header">
                    <div class="logo" style="color:var(--danger);">
                        <svg viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/>
                            <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>
                        </svg>
                    </div>
                    <h1><?= I18n::t('reset_title') ?></h1>
                </div>
                <div class="alert alert-error"><?= I18n::t('invalid_reset') ?></div>
                <a href="forgot-password.php" class="btn btn-outline btn-block" style="text-decoration:none;justify-content:center;">
                    <?= I18n::t('forgot_password') ?>
                </a>
            <?php else: ?>
                <div class="login-header">
                    <div class="logo">
                        <svg viewBox="0 0 24 24" width="52" height="52" fill="none" stroke="currentColor" stroke-width="1.8">
                            <rect x="3" y="11" width="18" height="11" rx="2"/>
                            <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                            <circle cx="12" cy="16" r="1.6" fill="currentColor"/>
                        </svg>
                    </div>
                    <h1><?= I18n::t('reset_title') ?></h1>
                    <p class="subtitle"><?= I18n::t('reset_desc') ?></p>
                </div>

                <?php if ($error): ?>
                    <div class="alert alert-error"><?= htmlspecialchars($error) ?></div>
                <?php endif; ?>

                <form method="POST" class="login-form">
                    <input type="hidden" name="token" value="<?= htmlspecialchars($token) ?>">
                    <div class="form-group">
                        <label for="password"><?= I18n::t('new_password') ?></label>
                        <input type="password" id="password" name="password" required minlength="6" autofocus
                               placeholder="<?= I18n::t('new_password') ?>"
                               autocomplete="new-password">
                    </div>
                    <div class="form-group">
                        <label for="confirm"><?= I18n::t('confirm_password') ?></label>
                        <input type="password" id="confirm" name="confirm" required minlength="6"
                               placeholder="<?= I18n::t('confirm_password') ?>"
                               autocomplete="new-password">
                    </div>
                    <button type="submit" class="btn btn-primary btn-block">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>
                        </svg>
                        <?= I18n::t('reset_btn') ?>
                    </button>
                </form>
            <?php endif; ?>

            <div class="login-footer">
                <a href="index.php" class="back-home">← <?= $isRtl ? 'العودة لتسجيل الدخول' : 'Back to login' ?></a>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>&token=<?= urlencode($token) ?>" class="lang-switch">
                    <?= I18n::t('switch_language') ?>
                </a>
            </div>
        </div>
    </div>
</body>
</html>
