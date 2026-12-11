<?php
/**
 * Test PDF Extraction - صفحة اختبار استخراج PDF
 * - تتيح للمستخدم رفع PDF ورؤية النص المستخرج
 * - تساعد في تشخيص مشاكل استخراج PDF
 */

declare(strict_types=1);

require_once __DIR__ . '/includes/utility-guard.php';

require_once __DIR__ . '/includes/mb-polyfill.php';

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
require_once __DIR__ . '/includes/i18n.php';

I18n::init();

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

$result = null;
$filename = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_FILES['test_pdf'])) {
    if ($_FILES['test_pdf']['error'] === UPLOAD_ERR_OK) {
        $filename = $_FILES['test_pdf']['name'];
        $tmpFile = $_FILES['test_pdf']['tmp_name'];

        // نستخدم نفس TextExtractor الموجود
        require_once __DIR__ . '/includes/text-extractor.php';
        $extractor = new TextExtractor($config);

        $text = '';
        $errors = [];
        $methods = [];

        // محاولة 1: smalot/pdfparser
        if (class_exists('\Smalot\PdfParser\Parser')) {
            $methods[] = 'smalot/pdfparser';
            try {
                $parser = new \Smalot\PdfParser\Parser();
                $pdf = $parser->parseFile($tmpFile);
                $text1 = $pdf->getText();
                if (!empty($text1)) {
                    $methods[] = "smalot getText: " . strlen($text1) . " chars";

                    // فحص قابلية القراءة
                    $readable = $extractor->isReadableTextPublic($text1);
                    $methods[] = "smalot readable: " . ($readable ? 'YES' : 'NO');

                    if ($readable) {
                        $text = $text1;
                    } else {
                        // محاولة getPages
                        $pages = $pdf->getPages();
                        $pageText = '';
                        foreach ($pages as $page) {
                            try {
                                $pageText .= $page->getText() . "\n";
                            } catch (Throwable $e) {}
                        }
                        if ($extractor->isReadableTextPublic($pageText)) {
                            $text = $pageText;
                            $methods[] = "smalot getPages: succeeded";
                        }
                    }
                }
            } catch (Throwable $e) {
                $errors[] = "smalot: " . $e->getMessage();
            }
        } else {
            $methods[] = 'smalot/pdfparser: NOT INSTALLED';
        }

        // محاولة 2: pdftotext
        if (empty($text)) {
            $output = [];
            $returnCode = 0;
            @exec("pdftotext -enc UTF-8 " . escapeshellarg($tmpFile) . " - 2>&1", $output, $returnCode);
            if ($returnCode === 0 && !empty($output)) {
                $text = implode("\n", $output);
                $methods[] = "pdftotext: " . strlen($text) . " chars";
            } else {
                $errors[] = "pdftotext: rc=$returnCode, output=" . substr(implode(' ', $output), 0, 100);
            }
        }

        // محاولة 3: استخراج streams
        if (empty($text) || strlen($text) < 30) {
            $content = @file_get_contents($tmpFile);
            if ($content !== false) {
                // محاولة بسيطة لاستخراج streams
                $streamText = '';
                if (preg_match_all('/stream\s*\r?\n(.*?)\r?\nendstream/s', $content, $streams)) {
                    foreach ($streams[1] as $stream) {
                        $decoded = @gzuncompress($stream);
                        if ($decoded === false) $decoded = @gzinflate($stream);
                        if ($decoded === false) $decoded = $stream;
                        if (preg_match_all('/\(([^()]+)\)\s*Tj/u', $decoded, $m)) {
                            $streamText .= implode(' ', $m[1]) . ' ';
                        }
                        if (preg_match_all('/<([0-9A-Fa-f]{4,})>\s*Tj/u', $decoded, $m)) {
                            foreach ($m[1] as $hex) {
                                $bin = @hex2bin($hex);
                                if ($bin !== false && mb_check_encoding($bin, 'UTF-16BE')) {
                                    $streamText .= mb_convert_encoding($bin, 'UTF-8', 'UTF-16BE');
                                }
                            }
                        }
                    }
                }
                if (!empty($streamText)) {
                    $methods[] = "streams: " . strlen($streamText) . " chars";
                    if (empty($text)) $text = $streamText;
                    else $text .= "\n\n[STREAMS]\n" . $streamText;
                }
            }
        }

        $result = [
            'success' => !empty($text) && strlen($text) > 30,
            'text' => $text,
            'text_length' => strlen($text),
            'methods_tried' => $methods,
            'errors' => $errors,
            'first_500_chars' => substr($text, 0, 500),
            'last_500_chars' => substr($text, -500),
        ];
    }
}
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Test PDF Extraction</title>
    <link rel="stylesheet" href="assets/css/style.css">
</head>
<body class="dashboard-body">
    <header class="navbar">
        <div class="navbar-inner">
            <div class="brand">
                <span><?= I18n::t('app_name') ?> - Test Extract</span>
            </div>
            <div class="navbar-actions">
                <a href="diagnostics.php" class="nav-link">← <?= $isRtl ? 'تشخيص النظام' : 'Back to Diagnostics' ?></a>
            </div>
        </div>
    </header>

    <main class="container">
        <section class="check-form-card">
            <h2 class="section-title">PDF Extraction Test</h2>

            <?php if ($result): ?>
                <div class="alert <?= $result['success'] ? 'alert-success' : 'alert-error' ?>" style="margin-bottom: 24px;">
                    <strong><?= $result['success'] ? '✓ نجح الاستخراج' : '✗ فشل الاستخراج' ?></strong><br>
                    File: <?= htmlspecialchars($filename) ?><br>
                    Extracted length: <?= $result['text_length'] ?> chars
                </div>

                <div class="settings-group">
                    <h3>Methods Tried</h3>
                    <ul>
                        <?php foreach ($result['methods_tried'] as $m): ?>
                            <li><?= htmlspecialchars($m) ?></li>
                        <?php endforeach; ?>
                    </ul>
                </div>

                <?php if (!empty($result['errors'])): ?>
                    <div class="settings-group">
                        <h3>Errors</h3>
                        <ul style="color: var(--danger);">
                            <?php foreach ($result['errors'] as $err): ?>
                                <li><?= htmlspecialchars($err) ?></li>
                            <?php endforeach; ?>
                        </ul>
                    </div>
                <?php endif; ?>

                <?php if ($result['success']): ?>
                    <div class="settings-group">
                        <h3>First 500 characters of extracted text</h3>
                        <pre style="background: var(--surface-2); padding: 12px; border-radius: 8px; overflow-x: auto; max-height: 200px; white-space: pre-wrap;"><?= htmlspecialchars($result['first_500_chars']) ?></pre>
                    </div>

                    <div class="settings-group">
                        <h3>Last 500 characters</h3>
                        <pre style="background: var(--surface-2); padding: 12px; border-radius: 8px; overflow-x: auto; max-height: 200px; white-space: pre-wrap;"><?= htmlspecialchars($result['last_500_chars']) ?></pre>
                    </div>

                    <div class="settings-group">
                        <h3>Full text (<?= $result['text_length'] ?> chars)</h3>
                        <details>
                            <summary>Show full text</summary>
                            <pre style="background: var(--surface-2); padding: 12px; border-radius: 8px; overflow-x: auto; max-height: 500px; white-space: pre-wrap; margin-top: 8px;"><?= htmlspecialchars($result['text']) ?></pre>
                        </details>
                    </div>
                <?php endif; ?>

                <a href="diagnostics.php" class="btn btn-primary" style="margin-top: 16px;">
                    ← <?= $isRtl ? 'رجوع للتشخيص' : 'Back to Diagnostics' ?>
                </a>

            <?php else: ?>
                <p style="color: var(--text-muted);">No file uploaded or upload failed.</p>
                <a href="diagnostics.php" class="btn btn-primary">← Back</a>
            <?php endif; ?>
        </section>
    </main>
</body>
</html>
