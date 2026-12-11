<?php
/**
 * router.php - راوتر لسيرفر PHP المدمج (php -S localhost:8000 -t . router.php)
 * يخدم الملفات الثابتة مباشرة وينفذ ملفات PHP
 */

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$file = __DIR__ . $path;

// طلب مجلد → index.php داخله
if ($path === '/' || is_dir($file)) {
    $index = rtrim($file, '/') . '/index.php';
    if (file_exists($index)) {
        chdir(dirname($index));
        require $index;
        return true;
    }
    $indexHtml = rtrim($file, '/') . '/index.html';
    if (file_exists($indexHtml)) {
        header('Content-Type: text/html; charset=utf-8');
        echo file_get_contents($indexHtml);
        return true;
    }
    return false;
}

// ملف PHP → تنفيذه
if (preg_match('/\.php$/i', $file) && file_exists($file)) {
    chdir(dirname($file));
    require $file;
    return true;
}

// ملف ثابت → تقديمه كما هو
if (file_exists($file)) {
    return false;
}

http_response_code(404);
header('Content-Type: text/html; charset=utf-8');
echo '<h1>404 - Page not found</h1>';
