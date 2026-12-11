<?php
/**
 * لوحة إدارة المستخدمين - Admin Users Panel (للأدمن فقط)
 * - عرض كل المستخدمين مع خططهم
 * - تغيير خطة أي مستخدم (مجاني ↔ مدفوع)
 * - توليد أكواد تفعيل للحساب المدفوع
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
    header('Location: admin-users.php');
    exit;
}

Auth::requireLogin('index.php');

// للأدمن فقط
if (Auth::user()['role'] !== 'admin') {
    http_response_code(403);
    die('Forbidden - Admin only / للأدمن فقط');
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';
$currentUser = Auth::user();

$codesFile = dirname($config['users_file']) . '/codes.json';

$readCodes = function () use ($codesFile): array {
    if (!file_exists($codesFile)) return [];
    $d = json_decode((string) file_get_contents($codesFile), true);
    return is_array($d) ? $d : [];
};
$writeCodes = function (array $codes) use ($codesFile): void {
    $dirC = dirname($codesFile);
    if (!is_dir($dirC)) @mkdir($dirC, 0755, true);
    @file_put_contents($codesFile, json_encode($codes, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
};

$notice = null;
$noticeType = 'success';

// ============ المعالجات ============
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $action = $_POST['action'] ?? '';

    if ($action === 'set_plan') {
        $username = trim($_POST['username'] ?? '');
        $plan = trim($_POST['plan'] ?? '');
        if (Auth::setPlan($username, $plan)) {
            $notice = $isRtl ? "تم تغيير خطة {$username} إلى {$plan}" : "Plan of {$username} changed to {$plan}";
        } else {
            $notice = $isRtl ? 'فشل تغيير الخطة' : 'Failed to change plan';
            $noticeType = 'error';
        }
    } elseif ($action === 'gen_code') {
        $code = 'KA-' . strtoupper(bin2hex(random_bytes(4)));
        $codes = $readCodes();
        $codes[] = [
            'code'      => $code,
            'plan'      => 'paid',
            'created'   => date('Y-m-d H:i:s'),
            'created_by'=> $currentUser['username'],
            'used_by'   => null,
            'used_at'   => null,
        ];
        $writeCodes($codes);
        $notice = $isRtl ? "تم توليد كود تفعيل جديد: {$code}" : "New activation code generated: {$code}";
    } elseif ($action === 'delete_code') {
        $code = trim($_POST['code'] ?? '');
        $codes = $readCodes();
        $codes = array_values(array_filter($codes, fn($c) => ($c['code'] ?? '') !== $code));
        $writeCodes($codes);
        $notice = $isRtl ? 'تم حذف الكود' : 'Code deleted';
    }
}

$users = Auth::allUsers();
$codes = $readCodes();
$usageData = [];
$usageFile = dirname($config['users_file']) . '/usage.json';
if (file_exists($usageFile)) {
    $u = json_decode((string) file_get_contents($usageFile), true);
    $usageData = is_array($u) ? ($u[date('Y-m-d')] ?? []) : [];
}
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'إدارة المستخدمين' : 'Users Management' ?> - <?= I18n::t('app_name') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <style>
        .admin-wrap { max-width: 1100px; margin: 26px auto 60px; padding: 0 20px; }
        .admin-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 26px; margin-bottom: 24px; }
        .admin-card h2 { font-size: 18px; font-weight: 800; margin-bottom: 18px; display: flex; align-items: center; gap: 10px; }
        table.users-table { width: 100%; border-collapse: collapse; font-size: 14px; }
        .users-table th { text-align: start; padding: 10px 12px; background: var(--surface-2); color: var(--text-muted); font-size: 12.5px; font-weight: 700; }
        .users-table th:first-child { border-start-start-radius: 8px; }
        .users-table th:last-child { border-start-end-radius: 8px; }
        .users-table td { padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
        .users-table tr:hover td { background: #fafcff; }
        .plan-select {
            padding: 7px 10px; border: 1.5px solid var(--border); border-radius: 8px;
            font-family: inherit; font-size: 13px; background: var(--surface);
        }
        .mini-btn {
            padding: 7px 14px; border: none; border-radius: 8px; cursor: pointer;
            font-family: inherit; font-size: 12.5px; font-weight: 700; transition: opacity .2s;
        }
        .mini-btn-primary { background: var(--primary); color: #fff; }
        .mini-btn-danger { background: var(--danger-light); color: var(--danger); }
        .mini-btn:hover { opacity: .85; }
        .code-pill {
            display: inline-flex; align-items: center; gap: 10px;
            background: var(--surface-2); border: 1px dashed var(--border);
            padding: 8px 14px; border-radius: 8px; font-family: monospace;
            font-size: 14px; font-weight: 700; letter-spacing: 1px; direction: ltr;
        }
        .code-pill.used { opacity: .5; text-decoration: line-through; }
        .code-actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
        .notice { padding: 13px 18px; border-radius: var(--radius-sm); font-weight: 700; font-size: 14px; margin-bottom: 20px; }
        .notice-success { background: var(--success-light); color: var(--success); }
        .notice-error { background: var(--danger-light); color: var(--danger); }
        .usage-mini { font-size: 11.5px; color: var(--text-muted); }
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
                <a href="admin-settings.php" class="nav-link" style="color:var(--primary);font-weight:700;"><?= $isRtl ? '⚙ الإعدادات' : '⚙ Settings' ?></a>
                <a href="dashboard.php" class="nav-link"><?= $isRtl ? '← لوحة التحكم' : 'Dashboard →' ?></a>
                <span class="user-badge"><?= htmlspecialchars($currentUser['name']) ?> <span class="role-tag">admin</span></span>
                <a href="logout.php" class="nav-link nav-link-danger"><?= I18n::t('logout') ?></a>
            </div>
        </div>
    </header>

    <div class="admin-wrap">
        <?php if ($notice): ?>
            <div class="notice notice-<?= $noticeType ?>"><?= htmlspecialchars($notice) ?></div>
        <?php endif; ?>

        <!-- ============ المستخدمون ============ -->
        <div class="admin-card">
            <h2>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                <?= $isRtl ? 'المستخدمون المسجلون' : 'Registered users' ?>
                <span style="font-size:13px;color:var(--text-muted);font-weight:600;">(<?= count($users) ?>)</span>
            </h2>
            <div style="overflow-x:auto;">
            <table class="users-table">
                <thead>
                    <tr>
                        <th><?= $isRtl ? 'اسم المستخدم' : 'Username' ?></th>
                        <th><?= $isRtl ? 'الاسم' : 'Name' ?></th>
                        <th><?= $isRtl ? 'البريد' : 'Email' ?></th>
                        <th><?= $isRtl ? 'الدور' : 'Role' ?></th>
                        <th><?= $isRtl ? 'الخطة' : 'Plan' ?></th>
                        <th><?= $isRtl ? 'استهلاك اليوم' : "Today's usage" ?></th>
                        <th><?= $isRtl ? 'تغيير الخطة' : 'Change plan' ?></th>
                    </tr>
                </thead>
                <tbody>
                    <?php foreach ($users as $username => $u):
                        $uPlan = $u['plan'] ?? (in_array($u['role'] ?? '', ['admin','reviewer']) ? 'paid' : 'free');
                        $uUsage = $usageData[$username] ?? null;
                    ?>
                    <tr>
                        <td><strong><?= htmlspecialchars($username) ?></strong></td>
                        <td><?= htmlspecialchars($u['name'] ?? '') ?></td>
                        <td><?= htmlspecialchars($u['email'] ?? '—') ?></td>
                        <td><span class="role-tag"><?= htmlspecialchars($u['role'] ?? 'user') ?></span></td>
                        <td><span class="plan-tag plan-tag-<?= $uPlan ?>"><?= $isRtl ? ($uPlan === 'paid' ? 'مدفوع' : ($uPlan === 'guest' ? 'ضيف' : 'مجاني')) : ucfirst($uPlan) ?></span></td>
                        <td class="usage-mini">
                            <?= $uUsage ? (($uUsage['checks'] ?? 0) . ' ' . ($isRtl ? 'فحص' : 'checks') . ' · ' . number_format((int)($uUsage['words'] ?? 0)) . ' ' . ($isRtl ? 'كلمة' : 'words')) : '—' ?>
                        </td>
                        <td>
                            <?php if (!in_array($u['role'] ?? '', ['admin', 'reviewer'])): ?>
                            <form method="POST" style="display:flex;gap:6px;align-items:center;">
                                <input type="hidden" name="action" value="set_plan">
                                <input type="hidden" name="username" value="<?= htmlspecialchars($username) ?>">
                                <select name="plan" class="plan-select">
                                    <option value="free" <?= $uPlan === 'free' ? 'selected' : '' ?>><?= $isRtl ? 'مجاني' : 'Free' ?></option>
                                    <option value="paid" <?= $uPlan === 'paid' ? 'selected' : '' ?>><?= $isRtl ? 'مدفوع' : 'Paid' ?></option>
                                </select>
                                <button type="submit" class="mini-btn mini-btn-primary"><?= $isRtl ? 'حفظ' : 'Save' ?></button>
                            </form>
                            <?php else: ?>
                                <span class="usage-mini"><?= $isRtl ? 'إداري' : 'Staff' ?></span>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <?php endforeach; ?>
                </tbody>
            </table>
            </div>
        </div>

        <!-- ============ أكواد التفعيل ============ -->
        <div class="admin-card">
            <h2>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                <?= $isRtl ? 'أكواد تفعيل الحساب المدفوع' : 'Paid plan activation codes' ?>
            </h2>
            <p style="font-size:13.5px;color:var(--text-muted);margin-bottom:16px;">
                <?= $isRtl
                    ? 'ولّد كوداً وأرسله للمشترك بعد تأكيد الدفع — يستخدمه في صفحة «الترقية» لتفعيل حسابه فوراً.'
                    : 'Generate a code and send it to the subscriber after payment confirmation — they redeem it on the Upgrade page to activate instantly.' ?>
            </p>
            <form method="POST">
                <input type="hidden" name="action" value="gen_code">
                <button type="submit" class="mini-btn mini-btn-primary" style="padding:10px 20px;font-size:14px;">
                    + <?= $isRtl ? 'توليد كود تفعيل جديد' : 'Generate new code' ?>
                </button>
            </form>

            <?php if (empty($codes)): ?>
                <p style="margin-top:18px;color:var(--text-muted);font-size:14px;"><?= $isRtl ? 'لا توجد أكواد بعد.' : 'No codes yet.' ?></p>
            <?php else: ?>
                <div class="code-actions">
                    <?php foreach ($codes as $c): ?>
                        <span class="code-pill <?= !empty($c['used_by']) ? 'used' : '' ?>">
                            <?= htmlspecialchars($c['code']) ?>
                            <?php if (!empty($c['used_by'])): ?>
                                <small style="font-family:inherit;">→ <?= htmlspecialchars($c['used_by']) ?></small>
                            <?php else: ?>
                                <form method="POST" style="display:inline;">
                                    <input type="hidden" name="action" value="delete_code">
                                    <input type="hidden" name="code" value="<?= htmlspecialchars($c['code']) ?>">
                                    <button type="submit" class="mini-btn mini-btn-danger" title="<?= $isRtl ? 'حذف' : 'Delete' ?>">✕</button>
                                </form>
                            <?php endif; ?>
                        </span>
                    <?php endforeach; ?>
                </div>
            <?php endif; ?>
        </div>
    </div>
</body>
</html>
