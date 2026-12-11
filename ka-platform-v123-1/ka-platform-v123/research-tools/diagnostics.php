<?php
/**
 * Diagnostics Page - صفحة تشخيص حالة النظام
 * - تعرض حالة كل الإضافات والمكتبات والأدوات المثبتة
 * - تساعد على فهم لماذا قد يفشل استخراج PDF
 * - توصيات ذكية بناءً على حالة النظام
 */

declare(strict_types=1);

require_once __DIR__ . '/includes/utility-guard.php';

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
    $config = require $configFile;
} elseif (file_exists($configFreeFile)) {
    require_once $configFreeFile;
    $config = require $configFreeFile;
}
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/i18n.php';

Auth::init();
I18n::init();

// صفحة تشخيص - متاحة بدون تسجيل دخول (لا تعرض بيانات حساسة)

// جمع المعلومات
$phpVersion = PHP_VERSION;
$extensions = [];
foreach (['curl', 'json', 'mbstring', 'zip', 'zlib', 'fileinfo', 'iconv', 'xml'] as $ext) {
    $extensions[$ext] = extension_loaded($ext);
}

$composerAutoload = __DIR__ . '/vendor/autoload.php';
$composerExists = file_exists($composerAutoload);

$libraries = [];
$libraries['smalot/pdfparser'] = class_exists('\Smalot\PdfParser\Parser');
$libraries['phpoffice/phpword'] = class_exists('\PhpOffice\PhpWord\IOFactory');

// فحص pdftotext (في الـ PATH)
$pdftotextAvailable = false;
$pdftotextVersion = '';
$output = [];
$returnCode = 0;
@exec("pdftotext -v 2>&1", $output, $returnCode);
$outputStr = implode("\n", $output);
if ($returnCode === 0 || $returnCode === 99 ||
    preg_match('/pdftotext\s+version\s+([\d.]+)/i', $outputStr, $vMatch)) {
    if (stripos($outputStr, 'not recognized') === false &&
        stripos($outputStr, 'command not found') === false) {
        $pdftotextAvailable = true;
        if (isset($vMatch[1])) $pdftotextVersion = $vMatch[1];
    }
}

// فحص tesseract (للـ OCR)
$tesseractAvailable = false;
@exec("tesseract --version 2>&1", $output, $returnCode);
if ($returnCode === 0 || !empty($output)) {
    $outputStr = implode(' ', $output);
    if (stripos($outputStr, 'not recognized') === false &&
        stripos($outputStr, 'command not found') === false) {
        $tesseractAvailable = true;
    }
}

// حالة المصادر
$sourcesStatus = [];
foreach ($config['sources'] as $name => $enabled) {
    $sourcesStatus[$name] = $enabled;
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
    <title><?= $isRtl ? 'تشخيص النظام' : 'System Diagnostics' ?> - SPC</title>
    <link rel="stylesheet" href="assets/css/style.css">
</head>
<body class="dashboard-body">
    <header class="navbar">
        <div class="navbar-inner">
            <div class="brand">
                <svg viewBox="0 0 64 64" width="32" height="32" fill="none" stroke="currentColor" stroke-width="3">
                    <path d="M12 12 L12 52 L20 52 L20 24 L32 36 L44 24 L44 52 L52 52 L52 12 L32 32 Z"/>
                </svg>
                <span><?= I18n::t('app_name') ?></span>
            </div>
            <div class="navbar-actions">
                <a href="index.php" class="nav-link">→ <?= $isRtl ? 'تسجيل الدخول' : 'Login' ?></a>
            </div>
        </div>
    </header>

    <main class="container">
        <section class="check-form-card">
            <h2 class="section-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M9 3v18M3 9h18M3 15h18"/>
                </svg>
                <?= $isRtl ? 'تشخيص النظام' : 'System Diagnostics' ?>
            </h2>

            <p style="color: var(--text-muted); margin-bottom: 24px;">
                <?= $isRtl
                    ? 'هذه الصفحة تعرض حالة كل مكونات النظام. لو استخراج PDF يفشل، راجع هذه الصفحة لمعرفة السبب.'
                    : 'This page shows the status of all system components. If PDF extraction fails, check this page to find out why.' ?>
            </p>

            <!-- PHP Info -->
            <div class="settings-group">
                <h3>PHP Environment</h3>
                <table class="diag-table">
                    <tr><td>PHP Version</td><td><span class="status-ok">✓</span> <?= htmlspecialchars($phpVersion) ?></td></tr>
                    <tr><td>Operating System</td><td><?= PHP_OS_FAMILY ?> (<?= PHP_OS ?>)</td></tr>
                    <tr><td>Server API</td><td><?= php_sapi_name() ?></td></tr>
                    <tr><td>Memory Limit</td><td><?= ini_get('memory_limit') ?></td></tr>
                    <tr><td>Max Execution Time</td><td><?= ini_get('max_execution_time') ?>s</td></tr>
                    <tr><td>Upload Max Filesize</td><td><?= ini_get('upload_max_filesize') ?></td></tr>
                </table>
            </div>

            <!-- PHP Extensions -->
            <div class="settings-group">
                <h3>PHP Extensions</h3>
                <table class="diag-table">
                    <?php foreach ($extensions as $ext => $loaded): ?>
                        <tr>
                            <td><?= $ext ?></td>
                            <td>
                                <?php if ($loaded): ?>
                                    <span class="status-ok">✓ <?= $isRtl ? 'مثبت' : 'Loaded' ?></span>
                                <?php else: ?>
                                    <span class="status-error">✗ <?= $isRtl ? 'غير مثبت' : 'Missing' ?></span>
                                <?php endif; ?>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                </table>
            </div>

            <!-- Composer & Libraries -->
            <div class="settings-group">
                <h3>Composer & Libraries</h3>
                <table class="diag-table">
                    <tr>
                        <td>Composer autoloader</td>
                        <td>
                            <?php if ($composerExists): ?>
                                <span class="status-ok">✓ <?= $isRtl ? 'موجود' : 'Exists' ?></span>
                            <?php else: ?>
                                <span class="status-error">✗ <?= $isRtl ? 'غير موجود - شغل composer install' : 'Missing - run composer install' ?></span>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <?php foreach ($libraries as $lib => $installed): ?>
                        <tr>
                            <td><?= $lib ?></td>
                            <td>
                                <?php if ($installed): ?>
                                    <span class="status-ok">✓ <?= $isRtl ? 'مثبت' : 'Installed' ?></span>
                                <?php else: ?>
                                    <span class="status-error">✗ <?= $isRtl ? 'غير مثبت' : 'Not installed' ?></span>
                                <?php endif; ?>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                </table>
            </div>

            <!-- System Tools -->
            <div class="settings-group">
                <h3>System Tools (PDF Extraction)</h3>
                <table class="diag-table">
                    <tr>
                        <td>pdftotext (poppler-utils)</td>
                        <td>
                            <?php if ($pdftotextAvailable): ?>
                                <span class="status-ok">✓ <?= $isRtl ? 'مثبت' : 'Available' ?></span>
                                <?php if ($pdftotextVersion): ?> <small>v<?= htmlspecialchars($pdftotextVersion) ?></small><?php endif; ?>
                            <?php else: ?>
                                <span class="status-error">✗ <?= $isRtl ? 'غير مثبت - موصى به بشدة' : 'Missing - HIGHLY RECOMMENDED' ?></span>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <tr>
                        <td>tesseract (OCR)</td>
                        <td>
                            <?php if ($tesseractAvailable): ?>
                                <span class="status-ok">✓ <?= $isRtl ? 'مثبت - مفيد للـ PDFs الممسوحة' : 'Available - good for scanned PDFs' ?></span>
                            <?php else: ?>
                                <span class="status-warn">⚠ <?= $isRtl ? 'غير مثبت - مفيد فقط لـ PDFs الممسوحة ضوئياً' : 'Missing - only needed for scanned PDFs' ?></span>
                            <?php endif; ?>
                        </td>
                    </tr>
                </table>
            </div>

            <!-- Sources Status -->
            <div class="settings-group">
                <h3>Scientific Sources</h3>
                <table class="diag-table">
                    <?php foreach ($sourcesStatus as $name => $enabled): ?>
                        <tr>
                            <td><?= I18n::t('source_' . $name) ?></td>
                            <td>
                                <?php if ($enabled): ?>
                                    <span class="status-ok">✓ <?= $isRtl ? 'مفعّل' : 'Enabled' ?></span>
                                <?php else: ?>
                                    <span class="status-warn">⚠ <?= $isRtl ? 'معطّل' : 'Disabled' ?></span>
                                <?php endif; ?>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                </table>
            </div>

            <!-- Recommendations -->
            <div class="settings-group">
                <h3><?= $isRtl ? 'توصيات' : 'Recommendations' ?></h3>
                <div class="recommendations">
                    <?php if (!$extensions['zip']): ?>
                        <div class="rec-item rec-error">
                            <strong>⚠ zip extension</strong>: <?= $isRtl
                                ? 'ضروري لاستخراج DOCX. فعّله في php.ini'
                                : 'Required for DOCX extraction. Enable in php.ini' ?>
                        </div>
                    <?php endif; ?>

                    <?php if (!$extensions['mbstring']): ?>
                        <div class="rec-item rec-error">
                            <strong>⚠ mbstring extension</strong>: <?= $isRtl
                                ? 'ضروري لدعم العربية واليابانية. فعّله في php.ini'
                                : 'Required for Arabic/CJK support. Enable in php.ini' ?>
                        </div>
                    <?php endif; ?>

                    <?php if (!$extensions['zlib']): ?>
                        <div class="rec-item rec-error">
                            <strong>⚠ zlib extension</strong>: <?= $isRtl
                                ? 'ضروري لفك ضغط PDFs. فعّله في php.ini'
                                : 'Required for PDF decompression. Enable in php.ini' ?>
                        </div>
                    <?php endif; ?>

                    <?php if (!$composerExists): ?>
                        <div class="rec-item rec-error">
                            <strong>⚠ Composer</strong>: <?= $isRtl
                                ? 'غير مثبت. ثبّته من getcomposer.org ثم شغّل: composer require smalot/pdfparser'
                                : 'Not installed. Install from getcomposer.org, then run: composer require smalot/pdfparser' ?>
                        </div>
                    <?php endif; ?>

                    <?php if (!$libraries['smalot/pdfparser']): ?>
                        <div class="rec-item rec-error">
                            <strong>⚠ smalot/pdfparser</strong>: <?= $isRtl
                                ? 'مكتبة PHP قوية لاستخراج PDF. ثبّتها: composer require smalot/pdfparser'
                                : 'Powerful PHP library for PDF extraction. Install: composer require smalot/pdfparser' ?>
                        </div>
                    <?php endif; ?>

                    <?php if (!$pdftotextAvailable): ?>
                        <div class="rec-item rec-warn">
                            <strong>⚠ pdftotext</strong>: <?= $isRtl
                                ? 'أداة نظامية لاستخراج PDF (تتعامل مع CID fonts أفضل من smalot).'
                                : 'System tool for PDF extraction (handles CID fonts better than smalot).' ?>
                            <br>
                            <?php if (PHP_OS_FAMILY === 'Windows'): ?>
                                <small>
                                    Windows: download from <a href="https://github.com/oschwartz10612/poppler-windows" target="_blank">poppler-windows</a>,
                                    extract to C:\poppler, add C:\poppler\Library\bin to PATH
                                </small>
                            <?php elseif (PHP_OS_FAMILY === 'Linux'): ?>
                                <small>Linux: <code>sudo apt install poppler-utils</code> (Ubuntu/Debian) أو <code>sudo yum install poppler-utils</code> (CentOS/RHEL)</small>
                            <?php elseif (PHP_OS_FAMILY === 'Darwin'): ?>
                                <small>macOS: <code>brew install poppler</code></small>
                            <?php endif; ?>
                        </div>
                    <?php endif; ?>

                    <?php if ($pdftotextAvailable && $libraries['smalot/pdfparser']): ?>
                        <div class="rec-item rec-ok">
                            <strong>✓ <?= $isRtl ? 'كل المكونات الأساسية مثبتة!' : 'All core components are installed!' ?></strong>
                            <?= $isRtl
                                ? 'لو PDF يفشل بعد ذلك، السبب غالباً أن الملف ممسوح ضوئياً أو محمي.'
                                : 'If PDF still fails, the file is likely scanned or protected.' ?>
                        </div>
                    <?php endif; ?>
                </div>
            </div>

            <!-- Server vs Local Comparison -->
            <div class="settings-group">
                <h3><?= $isRtl ? 'مقارنة: محلياً مقابل سيرفر' : 'Local vs Server Comparison' ?></h3>
                <table class="diag-table">
                    <tr>
                        <th><?= $isRtl ? 'الميزة' : 'Feature' ?></th>
                        <th><?= $isRtl ? 'محلي (Windows)' : 'Local (Windows)' ?></th>
                        <th><?= $isRtl ? 'سيرفر Linux' : 'Linux Server' ?></th>
                    </tr>
                    <tr>
                        <td>pdftotext</td>
                        <td><span class="status-warn">⚠ <?= $isRtl ? 'صعب التثبيت' : 'Hard to install' ?></span></td>
                        <td><span class="status-ok">✓ <?= $isRtl ? 'سهل: apt install poppler-utils' : 'Easy: apt install poppler-utils' ?></span></td>
                    </tr>
                    <tr>
                        <td>tesseract OCR</td>
                        <td><span class="status-warn">⚠ <?= $isRtl ? 'صعب' : 'Hard' ?></span></td>
                        <td><span class="status-ok">✓ <?= $isRtl ? 'سهل' : 'Easy' ?></span></td>
                    </tr>
                    <tr>
                        <td><?= $isRtl ? 'استخراج CID Fonts' : 'CID Fonts extraction' ?></td>
                        <td><span class="status-error">✗ <?= $isRtl ? 'محدود' : 'Limited' ?></span></td>
                        <td><span class="status-ok">✓ <?= $isRtl ? 'ممتاز - مع poppler' : 'Excellent - with poppler' ?></span></td>
                    </tr>
                    <tr>
                        <td><?= $isRtl ? 'أداء الفحص' : 'Performance' ?></td>
                        <td><span class="status-warn">⚠ <?= $isRtl ? 'محدود بحاسوبك' : 'Limited by your PC' ?></span></td>
                        <td><span class="status-ok">✓ <?= $isRtl ? 'أسرع بكثير' : 'Much faster' ?></span></td>
                    </tr>
                    <tr>
                        <td><?= $isRtl ? 'إتاحة 24/7' : '24/7 availability' ?></td>
                        <td><span class="status-error">✗ <?= $isRtl ? 'فقط عند تشغيلك للخادم' : 'Only when you run server' ?></span></td>
                        <td><span class="status-ok">✓ <?= $isRtl ? 'متاح دائماً' : 'Always available' ?></span></td>
                    </tr>
                </table>
            </div>

            <!-- Conclusion -->
            <div class="alert alert-success" style="margin-top: 24px;">
                <h3 style="margin-bottom: 12px;"><?= $isRtl ? 'الخلاصة' : 'Conclusion' ?>:</h3>
                <p>
                    <?= $isRtl
                        ? '<strong>نعم</strong> - نشر التطبيق على سيرفر Linux سيحل مشكلة استخراج PDF في معظم الحالات. على Linux، pdftotext سهل التثبيت ويتعامل مع CID fonts (مثل Corbel من Microsoft) بشكل ممتاز.'
                        : '<strong>Yes</strong> - Deploying on a Linux server will solve PDF extraction in most cases. On Linux, pdftotext is easy to install and handles CID fonts (like Microsoft\'s Corbel) excellently.' ?>
                </p>
                <p style="margin-top: 12px;">
                    <?= $isRtl
                        ? 'الخطوات الموصى بها للنشر:'
                        : 'Recommended deployment steps:' ?>
                </p>
                <ol style="margin-top: 8px; padding-inline-start: 24px;">
                    <li><?= $isRtl ? 'استأجر سيرفر Linux (Ubuntu 22.04+ موصى به)' : 'Rent a Linux server (Ubuntu 22.04+ recommended)' ?></li>
                    <li><?= $isRtl ? 'ثبّت PHP 8.1+ والإضافات: apt install php php-curl php-mbstring php-zip php-xml' : 'Install PHP 8.1+ and extensions: apt install php php-curl php-mbstring php-zip php-xml' ?></li>
                    <li><?= $isRtl ? 'ثبّت poppler-utils: apt install poppler-utils' : 'Install poppler-utils: apt install poppler-utils' ?></li>
                    <li><?= $isRtl ? 'ثبّت Composer ثم: composer require smalot/pdfparser' : 'Install Composer, then: composer require smalot/pdfparser' ?></li>
                    <li><?= $isRtl ? 'ارفع ملفات المشروع' : 'Upload project files' ?></li>
                    <li><?= $isRtl ? 'شغّل: php setup.php ثم ابدأ الخادم' : 'Run: php setup.php, then start server' ?></li>
                </ol>
            </div>

            <!-- Test File Upload -->
            <div class="settings-group" style="margin-top: 24px;">
                <h3><?= $isRtl ? 'اختبار استخراج PDF' : 'Test PDF Extraction' ?></h3>
                <p style="color: var(--text-muted); margin-bottom: 12px;">
                    <?= $isRtl
                        ? 'ارفع ملف PDF لاختبار ما إذا كان يمكن استخراج النص منه:'
                        : 'Upload a PDF file to test if text can be extracted:' ?>
                </p>
                <form method="POST" enctype="multipart/form-data" action="test-extract.php">
                    <label class="file-upload-area">
                        <input type="file" name="test_pdf" accept=".pdf" required>
                        <div class="file-upload-content">
                            <div class="upload-text">
                                <strong><?= $isRtl ? 'اختر ملف PDF للاختبار' : 'Choose PDF to test' ?></strong>
                                <span class="upload-hint">PDF فقط</span>
                            </div>
                        </div>
                    </label>
                    <button type="submit" class="btn btn-primary" style="margin-top: 16px;">
                        <?= $isRtl ? 'اختبر الاستخراج' : 'Test Extraction' ?>
                    </button>
                </form>
            </div>
        </section>
    </main>

    <style>
    .diag-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 8px;
    }
    .diag-table td, .diag-table th {
        padding: 10px 12px;
        border-bottom: 1px solid var(--border);
        text-align: start;
    }
    .diag-table th {
        background: var(--surface-2);
        font-weight: 600;
        font-size: 13px;
    }
    .status-ok {
        color: var(--success);
        font-weight: 600;
    }
    .status-error {
        color: var(--danger);
        font-weight: 600;
    }
    .status-warn {
        color: var(--warning);
        font-weight: 600;
    }
    .rec-item {
        padding: 10px 12px;
        margin-bottom: 8px;
        border-radius: var(--radius-sm);
        font-size: 13px;
    }
    .rec-error {
        background: var(--danger-light);
        border-inline-start: 3px solid var(--danger);
    }
    .rec-warn {
        background: var(--warning-light);
        border-inline-start: 3px solid var(--warning);
    }
    .rec-ok {
        background: var(--success-light);
        border-inline-start: 3px solid var(--success);
    }
    .recommendations small {
        color: var(--text-muted);
        font-style: italic;
    }
    .recommendations code {
        background: var(--surface-2);
        padding: 2px 6px;
        border-radius: 4px;
        font-family: monospace;
        font-size: 12px;
    }
    </style>
</body>
</html>
