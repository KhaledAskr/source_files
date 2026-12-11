<?php
/**
 * نسيت كلمة المرور — Forgot Password
 * يُدخل المستخدم اسم المستخدم أو البريد المسجل فيُرسل رابط إعادة التعيين
 * (وضع local: تُحفظ الرسالة في صندوق البريد المحلي data/mailbox ويعرض
 *  الصفحة زر فتح الرابط مباشرة — وضع mail: بريد فعلي عبر PHP mail())
 */

declare(strict_types=1);

// عند التشغيل من غلاف الجذر (/forgot-password.php) نضيف <base> لتصحيح مسارات الـ CSS والروابط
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

// المستخدم المسجل دخوله لا يحتاج هذه الصفحة
if (Auth::check()) {
    header('Location: dashboard.php');
    exit;
}

if (isset($_GET['lang'])) {
    I18n::setLang($_GET['lang']);
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

$result = null;
$identifier = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $identifier = (string) ($_POST['identifier'] ?? '');
    $result = Auth::requestPasswordReset($identifier);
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
    <?php if (defined('KA_ROOT_WRAPPER')): ?><base href="/research-tools/"><?php endif; ?>
    <title><?= I18n::t('recovery') ?> — <?= I18n::t('app_name') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body class="login-body">
    <div class="login-container">
        <div class="login-card">
            <div class="login-header">
                <div class="logo">
                    <svg viewBox="0 0 24 24" width="52" height="52" fill="none" stroke="currentColor" stroke-width="1.8">
                        <rect x="3" y="11" width="18" height="11" rx="2"/>
                        <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                        <circle cx="12" cy="16" r="1.6" fill="currentColor"/>
                    </svg>
                </div>
                <h1><?= I18n::t('forgot_title') ?></h1>
                <p class="subtitle"><?= I18n::t('forgot_desc') ?></p>
            </div>

            <?php if ($result !== null): ?>
                <div class="alert alert-success"><?= I18n::t('reset_sent') ?></div>
                <?php if (($result['mail_mode'] ?? '') === 'local' && !empty($result['mailbox_file'])): ?>
                    <!-- 🔐 SECURITY FIX (C4): كان هنا زر يفتح رابط الاسترجاع مباشرة
                         على الشاشة — أُزيل لأنه كان يسمح باستعادة حساب أي مستخدم
                         بمجرد معرفة اسمه. رسالة الاسترجاع تُكتب الآن في صندوق
                         البريد المحلي فقط، ولا تُعرض أي روابط في الاستجابة. -->
                    <div class="info-box info-box-local">
                        <?= I18n::t('reset_local_hint') ?>
                    </div>
                <?php else: ?>
                    <div class="info-box">
                        <i>✉️</i> <?= I18n::t('no_email_hint') ?>
                    </div>
                <?php endif; ?>
            <?php else: ?>
                <form method="POST" class="login-form">
                    <div class="form-group">
                        <label for="identifier"><?= I18n::t('identifier') ?></label>
                        <input type="text" id="identifier" name="identifier" required autofocus
                               placeholder="<?= I18n::t('identifier') ?>"
                               value="<?= htmlspecialchars($identifier) ?>"
                               autocomplete="username">
                    </div>
                    <button type="submit" class="btn btn-primary btn-block">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>
                        </svg>
                        <?= I18n::t('send_reset_link') ?>
                    </button>
                </form>
            <?php endif; ?>

            <div class="login-footer">
                <a href="index.php" class="back-home">← <?= $isRtl ? 'العودة لتسجيل الدخول' : 'Back to login' ?></a>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="lang-switch">
                    <?= I18n::t('switch_language') ?>
                </a>
            </div>
        </div>
    </div>
</body>
</html>
