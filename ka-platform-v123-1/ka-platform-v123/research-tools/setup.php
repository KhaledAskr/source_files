<?php
/**
 * setup.php - السكربت التهيئة الأولي
 * يقوم بإنشاء ملف users.json بكلمات مرور مشفرة
 * Run: php setup.php
 */

declare(strict_types=1);

require_once __DIR__ . '/includes/utility-guard.php';

$config = require __DIR__ . '/includes/config.php';
$dataDir = __DIR__ . '/data';
$usersFile = $config['users_file'];

echo "=== Scientific Plagiarism Checker - Setup ===\n";
echo "PHP Version: " . PHP_VERSION . "\n\n";

// التحقق من الإضافات المطلوبة
$requiredExts = ['curl', 'json', 'mbstring', 'zip'];
$missing = [];
foreach ($requiredExts as $ext) {
    if (!extension_loaded($ext)) {
        $missing[] = $ext;
    }
}
if ($missing) {
    echo "⚠️  Missing PHP extensions: " . implode(', ', $missing) . "\n";
    echo "Install them with: apt install php-" . implode(' php-', $missing) . "\n\n";
} else {
    echo "✓ All required PHP extensions loaded.\n";
}

// إنشاء مجلد data
if (!is_dir($dataDir)) {
    mkdir($dataDir, 0755, true);
    echo "✓ Created data directory\n";
}

// إنشاء ملف users.json
if (!file_exists($usersFile)) {
    $users = [];
    // حساب المالك فقط — لا حسابات تجريبية
    // 🔐 SECURITY FIX (C5): لم تعد كلمة مرور المالك مخزنة في config.php.
    // إذا ضُبطت في bootstrap_owner (اختياري للمشغل المتقدم) تُستخدم،
    // وإلا يبقى النظام غير مهيأ ويُنشئ المالك حسابه من صفحة init.php.
    $owner = $config['bootstrap_owner'] ?? null;
    $ownerUsername = is_array($owner) ? (string) ($owner['username'] ?? '') : '';
    if (is_array($owner) && $ownerUsername !== '' && !empty($owner['password'])) {
        $users[$ownerUsername] = [
            'password' => password_hash((string) $owner['password'], PASSWORD_DEFAULT),
            'role'     => 'admin',
            'name'     => (string) ($owner['name'] ?? 'Owner'),
            'email'    => (string) ($owner['email'] ?? ''),
            'plan'     => 'paid',
            'api_key'  => 'spc_owner_' . bin2hex(random_bytes(10)),
            'created'  => date('Y-m-d H:i:s'),
        ];
        echo "✓ Owner account created: {$ownerUsername}\n";
        echo "غيّر كلمة المرور من لوحة الإعدادات ← «حسابي» بعد أول دخول\n";
    } else {
        echo "ℹ لم تُنشأ حسابات — افتح init.php في المتصفح لتهيئة حساب المالك\n";
        echo "  (سيختار اسم المستخدم وكلمة المرور بنفسه بأمان)\n";
    }
    file_put_contents($usersFile, json_encode($users, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));
    echo "✓ Users file created: {$usersFile}\n\n";
} else {
    echo "✓ Users file already exists at: {$usersFile}\n";
}

// إنشاء مجلد uploads
$uploadDir = __DIR__ . '/uploads';
$cacheDir = $uploadDir . '/cache';
if (!is_dir($uploadDir)) mkdir($uploadDir, 0755, true);
if (!is_dir($cacheDir)) mkdir($cacheDir, 0755, true);
echo "✓ Upload directories ready\n";

// إنشاء .htaccess لحماية ملفات البيانات
$htaccessContent = "Order deny,allow\nDeny from all\n";
file_put_contents($dataDir . '/.htaccess', $htaccessContent);
file_put_contents($uploadDir . '/.htaccess', $htaccessContent);
echo "✓ Protected sensitive directories with .htaccess\n\n";

echo "=== Setup complete! ===\n";
echo "Start server: php -S localhost:8000 -t .\n";
echo "Then open: http://localhost:8000/\n";
