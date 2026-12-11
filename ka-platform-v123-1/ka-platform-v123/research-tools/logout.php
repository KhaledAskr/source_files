<?php
/**
 * تسجيل الخروج - Logout handler
 */

declare(strict_types=1);

require_once __DIR__ . '/includes/mb-polyfill.php';

// تحميل config: يفضل config.php، وإلا config-free.php
// ملاحظة: config.php يعيد مصفوفة — يجب التقاطها بـ require (وليس require_once فقط)
$configFile = __DIR__ . '/includes/config.php';
$configFreeFile = __DIR__ . '/includes/config-free.php';
if (file_exists($configFile)) {
    $config = require $configFile;
} elseif (file_exists($configFreeFile)) {
    $config = require $configFreeFile;
}

require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/i18n.php';

// الحصول على $config لو لم يتم تحميله
if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}
Auth::init();
Auth::logout();
header('Location: landing.php');
exit;
