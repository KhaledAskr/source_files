<?php
/**
 * تهيئة النظام لأول مرة — First-Run System Initialization
 * ============================================================
 * هنا يضع المالك اسم المستخدم وكلمة المرور الخاصين به مرة واحدة،
 * فتصبح هوية الدخول الموحدة لكل شاشات النظام:
 *   - بوابة الخدمات البحثية (اللوحة + الإعدادات + كل الأدوات)
 *   - منصة أكاديمية المعرفة التعليمية (كل الشاشات والإعدادات)
 * تظهر هذه الصفحة تلقائياً عند أول فتح للنظام، وتُغلق نهائياً
 * بعد إتمام التهيئة (لا تُفتح إلا بحذف بيانات التهيئة يدوياً).
 * ============================================================
 */

declare(strict_types=1);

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
require_once __DIR__ . '/includes/owner.php';
require_once __DIR__ . '/includes/i18n.php';

if (!isset($config) || !is_array($config)) {
    $config = file_exists($configFile) ? require $configFile : require $configFreeFile;
}

Auth::init();
I18n::init();

// اكتملت التهيئة سابقاً؟ لا عودة لهذه الصفحة
$users = Auth::allUsers();
if (KaOwner::isInitialized($users)) {
    header('Location: ' . (Auth::check() ? 'dashboard.php' : 'index.php'));
    exit;
}

// مسجل دخول كمالك بالفعل (جلسة تهيئة ناجحة قبل إعادة التحميل)؟
if (Auth::check() && Auth::user()['role'] === 'admin') {
    header('Location: dashboard.php');
    exit;
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

$brandName = KaSettings::brandName($config, $lang) ?: I18n::t('app_name');
$errors = [];
$old = ['username' => '', 'email' => '', 'name' => ''];

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $old['username'] = trim($_POST['username'] ?? '');
    $old['email'] = trim($_POST['email'] ?? '');
    $old['name'] = trim($_POST['name'] ?? '');
    $password = (string) ($_POST['password'] ?? '');
    $confirm = (string) ($_POST['confirm'] ?? '');

    if ($password !== $confirm) {
        $errors[] = $isRtl ? 'كلمتا المرور غير متطابقتين' : 'Passwords do not match';
    } else {
        $result = KaOwner::initialize($config, $old['username'], $password, $old['email'], $old['name']);
        if ($result['success']) {
            header('Location: dashboard.php?initialized=1');
            exit;
        }
        $messages = [
            'invalid_username'    => [$isRtl ? 'اسم المستخدم: 3-32 حرفاً إنجليزياً/أرقام/شرطة سفلية أو نقطة فقط' : 'Username: 3-32 Latin letters, digits, dot or underscore only'],
            'weak_password'       => [$isRtl ? 'كلمة المرور يجب أن تكون 8 أحرف على الأقل' : 'Password must be at least 8 characters'],
            'invalid_name'        => [$isRtl ? 'أدخل الاسم الظاهر' : 'Please enter the display name'],
            'invalid_email'       => [$isRtl ? 'صيغة البريد الإلكتروني غير صحيحة' : 'Invalid email address'],
            'username_exists'     => [$isRtl ? 'اسم المستخدم محجوز، اختر غيره' : 'Username is taken, choose another'],
            'already_initialized' => [$isRtl ? 'التهيئة اكتملت سابقاً — سجّل الدخول من الصفحة الرئيسية' : 'Setup already completed — sign in from the home page'],
        ];
        $errors[] = $messages[$result['message']] ?? ($isRtl ? 'تعذر إتمام التهيئة، أعد المحاولة' : 'Initialization failed, please retry');
    }
}
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'تهيئة النظام — ' : 'System Setup — ' ?><?= htmlspecialchars($brandName) ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
    <style>
        .init-wrap { max-width: 620px; margin: 40px auto; padding: 0 16px; }
        .init-hero { text-align: center; margin-bottom: 24px; }
        .init-hero .badge {
            display: inline-flex; align-items: center; gap: 8px;
            background: linear-gradient(135deg, #0C4A6E, #0891b2);
            color: #fff; font-size: 12.5px; font-weight: 700;
            padding: 7px 16px; border-radius: 999px; margin-bottom: 14px;
        }
        .init-hero h1 { font-size: 26px; color: #0f172a; margin: 0 0 8px; }
        .init-hero p { color: #475569; font-size: 14.5px; line-height: 1.9; margin: 0; }
        .init-card {
            background: #fff; border: 1px solid #e2e8f0; border-radius: 16px;
            padding: 28px; box-shadow: 0 10px 30px rgba(2, 44, 84, .08);
        }
        .init-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
        .init-grid .full { grid-column: 1 / -1; }
        .field label { display: block; font-size: 13px; font-weight: 700; color: #334155; margin-bottom: 6px; }
        .field input {
            width: 100%; box-sizing: border-box; padding: 12px 14px; font-size: 14.5px;
            border: 1.5px solid #cbd5e1; border-radius: 10px; background: #f8fafc; color: #0f172a;
        }
        .field input:focus { outline: none; border-color: #0891b2; background: #fff; }
        .field .hint { font-size: 12px; color: #64748b; margin-top: 5px; }
        .init-submit {
            width: 100%; margin-top: 20px; padding: 14px; border: 0; cursor: pointer;
            background: linear-gradient(135deg, #0C4A6E, #0891b2); color: #fff;
            font-size: 16px; font-weight: 800; border-radius: 12px;
            font-family: inherit;
        }
        .init-submit:hover { filter: brightness(1.08); }
        .init-alert { background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; border-radius: 10px; padding: 12px 14px; font-size: 13.5px; margin-bottom: 16px; }
        .init-note {
            display: flex; gap: 10px; align-items: flex-start; background: #f0f9ff;
            border: 1px solid #bae6fd; color: #075985; border-radius: 12px;
            padding: 12px 14px; font-size: 13px; line-height: 1.8; margin-top: 18px;
        }
        @media (max-width: 560px) { .init-grid { grid-template-columns: 1fr; } }
    </style>
</head>
<body class="login-body">
    <div class="init-wrap">
        <div class="init-hero">
            <span class="badge">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 7.7l5.4-.8z"/></svg>
                <?= $isRtl ? 'خطوة واحدة لأول تشغيل' : 'One-time first-run setup' ?>
            </span>
            <h1><?= $isRtl ? 'تهيئة النظام — حساب المالك' : 'System Setup — Owner Account' ?></h1>
            <p><?= $isRtl
                ? 'اختر اسم المستخدم وكلمة المرور الخاصين بك. هذه البيانات ستكون مفتاح الدخول الموحّد لكل شاشات النظام: بوابة الخدمات البحثية بكل أدواتها وإعداداتها، ومنصة أكاديمية المعرفة التعليمية بكل لوحاتها.'
                : 'Choose your own username and password. These credentials become the single master key for the whole system: the research services portal (all tools & settings) and the educational platform (all dashboards).' ?></p>
        </div>

        <div class="init-card">
            <?php foreach ($errors as $e): ?>
                <div class="init-alert"><?= htmlspecialchars($e) ?></div>
            <?php endforeach; ?>

            <form method="post" autocomplete="off">
                <div class="init-grid">
                    <div class="field">
                        <label><?= $isRtl ? 'اسم المستخدم *' : 'Username *' ?></label>
                        <input type="text" name="username" required dir="ltr" value="<?= htmlspecialchars($old['username']) ?>" placeholder="owner">
                        <div class="hint"><?= $isRtl ? 'حروف إنجليزية وأرقام فقط (3-32)' : 'Latin letters & digits (3-32)' ?></div>
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'الاسم الظاهر *' : 'Display name *' ?></label>
                        <input type="text" name="name" required value="<?= htmlspecialchars($old['name']) ?>" placeholder="<?= $isRtl ? 'مالك المنصة' : 'Platform Owner' ?>">
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'كلمة المرور *' : 'Password *' ?></label>
                        <input type="password" name="password" required minlength="8" dir="ltr" placeholder="••••••••">
                        <div class="hint"><?= $isRtl ? '8 أحرف على الأقل' : 'At least 8 characters' ?></div>
                    </div>
                    <div class="field">
                        <label><?= $isRtl ? 'تأكيد كلمة المرور *' : 'Confirm password *' ?></label>
                        <input type="password" name="confirm" required minlength="8" dir="ltr" placeholder="••••••••">
                    </div>
                    <div class="field full">
                        <label><?= $isRtl ? 'البريد الإلكتروني (للاسترجاع)' : 'Email (for recovery)' ?></label>
                        <input type="email" name="email" dir="ltr" value="<?= htmlspecialchars($old['email']) ?>" placeholder="owner@example.com">
                        <div class="hint"><?= $isRtl ? 'يُستخدم في ميزة «نسيت كلمة المرور»' : 'Used by the "Forgot password" feature' ?></div>
                    </div>
                </div>
                <button type="submit" class="init-submit">
                    <?= $isRtl ? 'إنشاء حساب المالك وبدء الاستخدام' : 'Create owner account & start' ?>
                </button>
            </form>

            <div class="init-note">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="flex-shrink:0;margin-top:2px;"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
                <span><?= $isRtl
                    ? 'هذه الصفحة تعمل مرة واحدة فقط. بعد التهيئة، نفس بيانات الدخول تفتح: لوحة الخدمات وإعداداتها الكاملة + زر «المنصة التعليمية» يدخلك للمنصة تلقائياً بدون كتابة البيانات مرة أخرى، كما يمكنك استخدامها مباشرة في شاشة دخول المنصة.'
                    : 'This page runs once. After setup, the same credentials unlock: the services dashboard with full settings, one-click auto-sign-in to the educational platform (SSO button), and direct login on the platform sign-in screen.' ?></span>
            </div>
        </div>
    </div>
</body>
</html>
