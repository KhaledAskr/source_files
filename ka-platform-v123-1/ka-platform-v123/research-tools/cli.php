<?php
/**
 * CLI Tool - فحص الانتحال من سطر الأوامر
 * Usage:
 *   php cli.php check "text to check"
 *   php cli.php file /path/to/document.pdf
 *   php cli.php url https://example.com/article
 *   php cli.php status
 */

declare(strict_types=1);

if (php_sapi_name() !== 'cli') {
    fwrite(STDERR, "This script can only be run from CLI\n");
    exit(1);
}

// تحميل Composer autoloader (لو موجود) - ضروري لـ smalot/pdfparser و phpoffice/phpword
$composerAutoload = __DIR__ . '/vendor/autoload.php';
if (file_exists($composerAutoload)) {
    require_once $composerAutoload;
}

require_once __DIR__ . '/includes/mb-polyfill.php';
require_once __DIR__ . '/includes/config.php';
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/i18n.php';
require_once __DIR__ . '/includes/similarity.php';
require_once __DIR__ . '/includes/keyword-extractor.php';
require_once __DIR__ . '/includes/doi-extractor.php';
require_once __DIR__ . '/includes/text-extractor.php';
require_once __DIR__ . '/includes/plagiarism-checker.php';

$config = require __DIR__ . '/includes/config.php';

$cmd = $argv[1] ?? 'help';
$arg = $argv[2] ?? '';

function printResult(array $result): void
{
    if (!$result['success']) {
        echo "❌ Error: " . ($result['error'] ?? 'unknown') . "\n";
        if (!empty($result['message'])) echo "   " . $result['message'] . "\n";
        return;
    }

    echo "\n";
    echo "═══════════════════════════════════════════════════════\n";
    echo "  PLAGIARISM CHECK REPORT\n";
    echo "═══════════════════════════════════════════════════════\n\n";

    $cls = $result['classification'];
    $emoji = $cls === 'no_plagiarism' ? '✅' : ($cls === 'potential_plagiarism' ? '⚠️ ' : '❌');
    echo "Overall similarity: {$result['overall_percent']}%  {$emoji}\n";
    echo "Classification:      {$cls}\n";
    echo "Words analyzed:     {$result['stats']['total_words']}\n";
    echo "Chunks analyzed:    {$result['stats']['total_chunks']}\n";
    echo "Chunks matched:     {$result['stats']['matched_chunks']}\n";
    echo "Sources used:       " . implode(', ', $result['stats']['sources_used']) . "\n";
    echo "Total matches:     {$result['stats']['total_matches']}\n";
    echo "Processing time:    {$result['stats']['processing_time_sec']} sec\n\n";

    if (!empty($result['stats']['sources_distribution'])) {
        echo "─── Matches by source ───\n";
        foreach ($result['stats']['sources_distribution'] as $src => $count) {
            echo "  " . str_pad($src, 20) . " : $count\n";
        }
        echo "\n";
    }

    if (!empty($result['top_matches'])) {
        echo "─── Top matches ───\n\n";
        foreach (array_slice($result['top_matches'], 0, 10) as $i => $m) {
            $n = $i + 1;
            echo "  [$n] ({$m['similarity_percent']}% - {$m['source']})\n";
            echo "      Title:   {$m['title']}\n";
            if (!empty($m['authors'])) echo "      Authors: " . implode(', ', array_slice($m['authors'], 0, 3)) . "\n";
            if (!empty($m['year'])) echo "      Year:    {$m['year']}\n";
            if (!empty($m['journal'])) echo "      Journal: {$m['journal']}\n";
            if (!empty($m['doi'])) echo "      DOI:     {$m['doi']}\n";
            echo "      URL:     {$m['url']}\n\n";
        }
    } else {
        echo "✅ No matches found.\n";
    }

    echo "═══════════════════════════════════════════════════════\n\n";

    // خيار JSON كامل
    global $argv;
    if (in_array('--json', $argv, true)) {
        echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n";
    }
}

switch ($cmd) {
    case 'check':
        if (empty($arg)) {
            fwrite(STDERR, "Usage: php cli.php check \"<text>\"\n");
            exit(1);
        }
        $checker = new PlagiarismChecker($config);
        $result = $checker->check($arg);
        printResult($result);
        break;

    case 'file':
        if (empty($arg) || !file_exists($arg)) {
            fwrite(STDERR, "Usage: php cli.php file <path-to-file>\n");
            exit(1);
        }
        $extractor = new TextExtractor($config);
        $tmpName = tempnam(sys_get_temp_dir(), 'spc_');
        copy($arg, $tmpName);
        $extractResult = $extractor->extract([
            'file' => [
                'name'     => basename($arg),
                'tmp_name' => $tmpName,
                'size'     => filesize($arg),
            ],
        ]);
        @unlink($tmpName);
        if (!$extractResult['success']) {
            printResult($extractResult);
            exit(1);
        }
        $checker = new PlagiarismChecker($config);
        $result = $checker->check($extractResult['text']);
        $result['source'] = $extractResult['source'];
        printResult($result);
        break;

    case 'url':
        if (empty($arg)) {
            fwrite(STDERR, "Usage: php cli.php url <url>\n");
            exit(1);
        }
        $extractor = new TextExtractor($config);
        $extractResult = $extractor->extract(['url' => $arg]);
        if (!$extractResult['success']) {
            printResult($extractResult);
            exit(1);
        }
        $checker = new PlagiarismChecker($config);
        $result = $checker->check($extractResult['text']);
        $result['source'] = $extractResult['source'];
        printResult($result);
        break;

    case 'status':
        echo "=== Scientific Plagiarism Checker - Status ===\n\n";
        echo "PHP Version: " . PHP_VERSION . "\n";
        echo "App Version:  " . $config['app']['version'] . "\n\n";
        echo "Extensions:\n";
        foreach (['curl', 'json', 'mbstring', 'zip'] as $ext) {
            $status = extension_loaded($ext) ? '✓ loaded' : '✗ missing';
            echo "  $ext: $status\n";
        }
        echo "\nEnabled sources:\n";
        foreach ($config['sources'] as $src => $enabled) {
            echo "  $src: " . ($enabled ? '✓ enabled' : '✗ disabled') . "\n";
        }
        break;

    case 'help':
    default:
        echo "Scientific Plagiarism Checker - CLI Tool\n\n";
        echo "Usage:\n";
        echo "  php cli.php check \"<text>\"       Check text directly\n";
        echo "  php cli.php file <path>           Check document (PDF/Word/txt)\n";
        echo "  php cli.php url <url>             Check webpage content\n";
        echo "  php cli.php status                Show system status\n";
        echo "  php cli.php help                   Show this help\n\n";
        echo "Options:\n";
        echo "  --json                            Output full JSON report\n\n";
        echo "Examples:\n";
        echo "  php cli.php check \"The quick brown fox jumps over the lazy dog\"\n";
        echo "  php cli.php file paper.pdf --json\n";
        echo "  php cli.php url https://example.com/article\n";
        break;
}
