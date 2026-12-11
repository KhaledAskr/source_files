<?php
/**
 * Web Installer - مثبت ويب للاستضافة المجانية
 * - يعمل من المتصفح (لا يحتاج CLI)
 * - ينشئ ملف users.json بكلمات مرور مشفرة
 * - يحمي المجلدات الحساسة
 * - يختبر الصلاحيات والإضافات
 *
 * الاستخدام:
 *   1. ارفع الملفات إلى الاستضافة
 *   2. افتح: https://your-domain.com/install.php
 *   3. اتبع التعليمات
 *   4. بعد النجاح، احذف install.php لأسباب أمنية
 */

declare(strict_types=1);

require_once __DIR__ . '/includes/utility-guard.php';

error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE);
ini_set('display_errors', '1');

// تحميل config
$config = require __DIR__ . '/includes/config-free.php';

$step = $_GET['step'] ?? 'check';
$action = $_POST['action'] ?? '';
$messages = [];
$errors = [];
$successes = [];

// معالجة تثبيت كلمة مرور مخصصة
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $action === 'install') {
    $adminPassword = $_POST['admin_password'] ?? 'admin123';
    $reviewerPassword = $_POST['reviewer_password'] ?? 'reviewer123';

    if (strlen($adminPassword) < 6) {
        $errors[] = 'Admin password must be at least 6 characters';
    } elseif (strlen($reviewerPassword) < 6) {
        $errors[] = 'Reviewer password must be at least 6 characters';
    } else {
        // إنشاء مجلد data لو غير موجود
        $dataDir = __DIR__ . '/data';
        if (!is_dir($dataDir)) {
            if (!@mkdir($dataDir, 0755, true)) {
                $errors[] = 'Cannot create data directory: ' . $dataDir . ' (check permissions)';
            }
        }

        // إنشاء مجلد uploads/cache
        $cacheDir = __DIR__ . '/uploads/cache';
        if (!is_dir($cacheDir)) {
            @mkdir($cacheDir, 0755, true);
        }

        if (empty($errors)) {
            // إنشاء users.json بكلمات مرور مشفرة
            $users = [
                'admin' => [
                    'password' => password_hash($adminPassword, PASSWORD_DEFAULT),
                    'role'     => 'admin',
                    'name'     => 'Administrator',
                    'api_key'  => 'spc_admin_' . bin2hex(random_bytes(8)),
                    'created'  => date('Y-m-d H:i:s'),
                ],
                'reviewer' => [
                    'password' => password_hash($reviewerPassword, PASSWORD_DEFAULT),
                    'role'     => 'reviewer',
                    'name'     => 'Reviewer',
                    'api_key'  => 'spc_reviewer_' . bin2hex(random_bytes(8)),
                    'created'  => date('Y-m-d H:i:s'),
                ],
            ];

            $usersFile = $config['users_file'];
            if (file_put_contents($usersFile, json_encode($users, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE))) {
                $successes[] = '✓ users.json created successfully';
                $successes[] = '✓ Admin username: admin, password: ' . $adminPassword;
                $successes[] = '✓ Reviewer username: reviewer, password: ' . $reviewerPassword;
                $successes[] = '✓ API keys generated (see data/users.json)';

                // إنشاء .htaccess لحماية المجلدات
                $htaccessContent = "Order deny,allow\nDeny from all\n";
                @file_put_contents(__DIR__ . '/data/.htaccess', $htaccessContent);
                @file_put_contents(__DIR__ . '/uploads/.htaccess', $htaccessContent);
                $successes[] = '✓ Sensitive directories protected';

                // نسخ config-free.php إلى config.php
                $configFree = file_get_contents(__DIR__ . '/includes/config-free.php');
                if ($configFree !== false && !file_exists(__DIR__ . '/includes/config.php')) {
                    file_put_contents(__DIR__ . '/includes/config.php', $configFree);
                    $successes[] = '✓ config.php created (optimized for free hosting)';
                }

                $step = 'done';
            } else {
                $errors[] = 'Failed to write users.json - check permissions on data/ folder';
            }
        }
    }
}

// فحص المتطلبات
function checkExt($name) {
    return extension_loaded($name);
}

$phpVersion = PHP_VERSION;
$phpOk = version_compare($phpVersion, '8.1.0', '>=');

$extensions = [
    'curl' => checkExt('curl'),
    'json' => checkExt('json'),
    'mbstring' => checkExt('mbstring'),
    'zip' => checkExt('zip'),
    'zlib' => checkExt('zlib'),
    'fileinfo' => checkExt('fileinfo'),
];

$allExtOk = true;
foreach ($extensions as $ok) {
    if (!$ok) $allExtOk = false;
}

$composerAutoload = __DIR__ . '/vendor/autoload.php';
$composerOk = file_exists($composerAutoload);

$smalotOk = class_exists('\Smalot\PdfParser\Parser');
$phpwordOk = class_exists('\PhpOffice\PhpWord\IOFactory');

// فحص الصلاحيات
$writableDirs = [
    'data' => __DIR__ . '/data',
    'uploads' => __DIR__ . '/uploads',
    'uploads/cache' => __DIR__ . '/uploads/cache',
];
$dirWritable = [];
foreach ($writableDirs as $name => $path) {
    if (!is_dir($path)) {
        @mkdir($path, 0755, true);
    }
    $dirWritable[$name] = is_writable($path);
}
$allWritableOk = true;
foreach ($dirWritable as $ok) {
    if (!$ok) $allWritableOk = false;
}

?>
<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Scientific Plagiarism Checker - Installer</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
            background: linear-gradient(135deg, #1e3a8a 0%, #1a56db 50%, #3b82f6 100%);
            min-height: 100vh; padding: 20px;
        }
        .container { max-width: 800px; margin: 0 auto; }
        .card {
            background: white; border-radius: 12px; padding: 32px; margin-bottom: 20px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.1);
        }
        h1 {
            color: #1a56db; font-size: 24px; margin-bottom: 16px;
        }
        h2 {
            color: #0f172a; font-size: 18px; margin: 20px 0 12px;
            padding-bottom: 8px; border-bottom: 1px solid #e2e8f0;
        }
        table {
            width: 100%; border-collapse: collapse; margin: 12px 0;
        }
        td, th {
            padding: 10px 12px; border-bottom: 1px solid #e2e8f0; text-align: left;
        }
        .ok { color: #16a34a; font-weight: 600; }
        .err { color: #dc2626; font-weight: 600; }
        .warn { color: #d97706; font-weight: 600; }
        .alert {
            padding: 12px 16px; border-radius: 8px; margin: 8px 0;
            font-size: 14px;
        }
        .alert-error {
            background: #fee2e2; color: #dc2626;
            border: 1px solid #dc2626;
        }
        .alert-success {
            background: #dcfce7; color: #16a34a;
            border: 1px solid #16a34a;
        }
        .alert-warn {
            background: #fef3c7; color: #d97706;
            border: 1px solid #d97706;
        }
        input, button {
            font-family: inherit; font-size: 14px;
        }
        input[type="password"] {
            width: 100%; padding: 10px 12px; margin: 6px 0;
            border: 1.5px solid #e2e8f0; border-radius: 6px;
        }
        button, .btn {
            padding: 12px 24px; border: none; border-radius: 6px;
            font-weight: 600; cursor: pointer; text-decoration: none;
            display: inline-block;
        }
        .btn-primary { background: #1a56db; color: white; }
        .btn-primary:hover { background: #0f3dab; }
        .btn-success { background: #16a34a; color: white; }
        .btn-large { padding: 14px 28px; font-size: 16px; }
        .form-group { margin-bottom: 16px; }
        .form-group label { display: block; margin-bottom: 6px; font-weight: 600; color: #0f172a; }
        code {
            background: #f1f5f9; padding: 2px 6px; border-radius: 4px;
            font-family: monospace; font-size: 13px;
        }
        .step-indicator {
            display: flex; gap: 8px; margin-bottom: 24px;
        }
        .step {
            flex: 1; padding: 12px; background: #f1f5f9;
            border-radius: 8px; text-align: center; font-size: 13px;
            color: #64748b; font-weight: 600;
        }
        .step.active { background: #1a56db; color: white; }
        .step.done { background: #16a34a; color: white; }
    </style>
</head>
<body>
    <div class="container">
        <div class="card">
            <h1>🔬 Scientific Plagiarism Checker - Installer</h1>
            <p style="color: #64748b; margin-bottom: 16px;">
                Web-based installer for free hosting (InfinityFree, 000webhost, etc.)
            </p>

            <div class="step-indicator">
                <div class="step <?= $step === 'check' ? 'active' : ($step === 'done' ? 'done' : '') ?>">1. Check</div>
                <div class="step <?= $step === 'install' ? 'active' : ($step === 'done' ? 'done' : '') ?>">2. Configure</div>
                <div class="step <?= $step === 'done' ? 'active' : '' ?>">3. Done</div>
            </div>

            <?php foreach ($errors as $err): ?>
                <div class="alert alert-error"><?= htmlspecialchars($err) ?></div>
            <?php endforeach; ?>

            <?php foreach ($successes as $succ): ?>
                <div class="alert alert-success"><?= htmlspecialchars($succ) ?></div>
            <?php endforeach; ?>

            <?php if ($step === 'check'): ?>
                <h2>System Requirements Check</h2>

                <table>
                    <tr>
                        <th>Component</th>
                        <th>Status</th>
                    </tr>
                    <tr>
                        <td>PHP Version</td>
                        <td>
                            <?php if ($phpOk): ?>
                                <span class="ok">✓ <?= htmlspecialchars($phpVersion) ?></span>
                            <?php else: ?>
                                <span class="err">✗ PHP 8.1+ required (current: <?= htmlspecialchars($phpVersion) ?>)</span>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <?php foreach ($extensions as $ext => $ok): ?>
                        <tr>
                            <td><?= $ext ?> extension</td>
                            <td>
                                <?php if ($ok): ?>
                                    <span class="ok">✓ Loaded</span>
                                <?php else: ?>
                                    <span class="err">✗ Missing</span>
                                <?php endif; ?>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                    <tr>
                        <td>Composer autoloader (vendor/)</td>
                        <td>
                            <?php if ($composerOk): ?>
                                <span class="ok">✓ Found</span>
                            <?php else: ?>
                                <span class="warn">⚠ Not found (PDF/Word extraction limited)</span>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <tr>
                        <td>smalot/pdfparser</td>
                        <td>
                            <?php if ($smalotOk): ?>
                                <span class="ok">✓ Installed</span>
                            <?php else: ?>
                                <span class="warn">⚠ Not installed</span>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <tr>
                        <td>phpoffice/phpword</td>
                        <td>
                            <?php if ($phpwordOk): ?>
                                <span class="ok">✓ Installed</span>
                            <?php else: ?>
                                <span class="warn">⚠ Not installed</span>
                            <?php endif; ?>
                        </td>
                    </tr>
                </table>

                <h2>Directory Permissions</h2>
                <table>
                    <tr>
                        <th>Directory</th>
                        <th>Writable?</th>
                    </tr>
                        <?php foreach ($dirWritable as $name => $ok): ?>
                        <tr>
                            <td><?= $name ?>/</td>
                            <td>
                                <?php if ($ok): ?>
                                    <span class="ok">✓ Yes</span>
                                <?php else: ?>
                                    <span class="err">✗ No - chmod 755 or 777</span>
                                <?php endif; ?>
                            </td>
                        </tr>
                        <?php endforeach; ?>
                </table>

                <?php if ($phpOk && $allExtOk && $allWritableOk): ?>
                    <div class="alert alert-success">
                        ✓ All requirements met. Click "Continue" to set up passwords.
                    </div>
                    <a href="?step=install" class="btn btn-primary btn-large">Continue →</a>
                <?php else: ?>
                    <div class="alert alert-error">
                        Please fix the issues above before continuing.
                        <?php if (!$allWritableOk): ?>
                            <br><br>
                            <strong>To fix directory permissions on cPanel:</strong><br>
                            1. Open cPanel → File Manager<br>
                            2. Right-click on folder → "Change Permissions"<br>
                            3. Set to 755 (or 775 if 755 fails)<br>
                            4. Apply to all subdirectories recursively
                        <?php endif; ?>
                    </div>
                <?php endif; ?>

            <?php elseif ($step === 'install'): ?>
                <h2>Configure Admin Passwords</h2>
                <p style="color: #64748b; margin-bottom: 16px;">
                    Set custom passwords for admin and reviewer accounts. <strong>Choose strong passwords!</strong>
                </p>

                <form method="POST">
                    <input type="hidden" name="action" value="install">

                    <div class="form-group">
                        <label>Admin Password (min 6 chars)</label>
                        <input type="password" name="admin_password" placeholder="Enter admin password" required minlength="6">
                        <small style="color: #94a3b8;">Default: admin123 (change for security!)</small>
                    </div>

                    <div class="form-group">
                        <label>Reviewer Password (min 6 chars)</label>
                        <input type="password" name="reviewer_password" placeholder="Enter reviewer password" required minlength="6">
                        <small style="color: #94a3b8;">Default: reviewer123 (change for security!)</small>
                    </div>

                    <button type="submit" class="btn btn-primary btn-large">Install Now</button>
                </form>

            <?php elseif ($step === 'done'): ?>
                <h2>✅ Installation Complete!</h2>

                <div class="alert alert-success">
                    <strong>Congratulations!</strong> The application is now installed and ready to use.
                </div>

                <h2>Login Credentials</h2>
                <table>
                    <tr>
                        <th>Username</th>
                        <th>Password</th>
                        <th>Role</th>
                    </tr>
                    <tr>
                        <td><code>admin</code></td>
                        <td>The password you entered</td>
                        <td>Administrator</td>
                    </tr>
                    <tr>
                        <td><code>reviewer</code></td>
                        <td>The password you entered</td>
                        <td>Reviewer</td>
                    </tr>
                </table>

                <h2>Next Steps</h2>
                <ol style="margin: 12px 0 12px 24px; line-height: 1.8;">
                    <li><strong>DELETE install.php</strong> from your server (security!)</li>
                    <li>Edit <code>includes/config.php</code> to add your email for polite API pool</li>
                    <li>Visit the application: <a href="index.php">Open Application →</a></li>
                    <li>Check system status: <a href="diagnostics.php">Diagnostics →</a></li>
                </ol>

                <div class="alert alert-warn">
                    <strong>⚠️ Security Warning:</strong>
                    Please delete <code>install.php</code> and <code>setup.php</code> files from your server
                    to prevent unauthorized access. These files can be used to reset your installation.
                </div>

                <a href="index.php" class="btn btn-success btn-large">Open Application →</a>
            <?php endif; ?>
        </div>

        <div class="card" style="font-size: 13px; color: #64748b;">
            <h2 style="font-size: 14px;">📚 Free Hosting Tips (InfinityFree, 000webhost)</h2>
            <ul style="margin: 12px 0 12px 24px; line-height: 1.8;">
                <li>Upload the entire <code>plagiarism-checker</code> folder (including <code>vendor/</code>) to <code>public_html/</code></li>
                <li>If using a subfolder, update <code>app.url</code> in <code>config.php</code></li>
                <li>Free hosting has limits: max 8MB uploads, no shell_exec, no pdftotext</li>
                <li>For better PDF support (CID fonts), consider a paid VPS</li>
                <li>Cache files in <code>uploads/cache/</code> - delete periodically to free space</li>
            </ul>
        </div>
    </div>
</body>
</html>
