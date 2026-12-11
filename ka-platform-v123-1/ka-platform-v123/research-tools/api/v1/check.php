<?php
/**
 * REST API v1 - Check endpoint
 * POST /api/v1/check.php
 *
 * Headers:
 *   X-API-Key: <your-api-key>
 *   Content-Type: application/json
 *
 * Body:
 * {
 *   "text": "..." OR "url": "https://..." OR base64 file
 *   "options": {
 *     "sources": ["crossref", "openalex"],  // optional
 *     "threshold": 0.3                     // optional
 *   }
 * }
 *
 * Response:
 * {
 *   "success": true,
 *   "overall_score": 0.45,
 *   "overall_percent": 45.0,
 *   "classification": "potential_plagiarism",
 *   "stats": {...},
 *   "top_matches": [...]
 * }
 */

declare(strict_types=1);

// إعادة ضبط مهلة التنفيذ - 60 ثانية (متوافق مع الاستضافة المجانية)
@set_time_limit(60);
@ini_set('max_execution_time', '60');
@ini_set('memory_limit', '256M');

// تحميل Composer autoloader (لو موجود) - ضروري لـ smalot/pdfparser و phpoffice/phpword
$composerAutoload = __DIR__ . '/../../vendor/autoload.php';
if (file_exists($composerAutoload)) {
    require_once $composerAutoload;
}

require_once __DIR__ . '/../../includes/mb-polyfill.php';

// تحميل config: يفضل config.php، وإلا config-free.php
$configFile = __DIR__ . '/../../includes/config.php';
$configFreeFile = __DIR__ . '/../../includes/config-free.php';
if (file_exists($configFile)) {
    require_once $configFile;
} elseif (file_exists($configFreeFile)) {
    require_once $configFreeFile;
}
require_once __DIR__ . '/../../includes/auth.php';
require_once __DIR__ . '/../../includes/i18n.php';
require_once __DIR__ . '/../../includes/plans.php';
require_once __DIR__ . '/../../includes/similarity.php';
require_once __DIR__ . '/../../includes/keyword-extractor.php';
require_once __DIR__ . '/../../includes/doi-extractor.php';
require_once __DIR__ . '/../../includes/text-extractor.php';
require_once __DIR__ . '/../../includes/plagiarism-checker.php';

// إعداد headers
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, X-API-Key');

// Handle CORS preflight
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'error' => 'method_not_allowed', 'message' => 'Only POST allowed']);
    exit;
}

// الحصول على $config (لو لم يتم تحميله بعد)
if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}
Auth::init();

// التحقق من API Key
$apiKey = $_SERVER['HTTP_X_API_KEY'] ?? ($_GET['api_key'] ?? '');
$authResult = Auth::checkApiKey($apiKey);
if (!$authResult['success']) {
    http_response_code(401);
    echo json_encode(['success' => false, 'error' => $authResult['message']]);
    exit;
}

// قراءة body
$rawBody = file_get_contents('php://input');
$contentType = $_SERVER['CONTENT_TYPE'] ?? '';

$text = '';
$url = '';
$fileData = null;
$options = [];

if (stripos($contentType, 'application/json') !== false) {
    $data = json_decode($rawBody, true);
    if (json_last_error() !== JSON_ERROR_NONE) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'invalid_json', 'message' => json_last_error_msg()]);
        exit;
    }
    $text = $data['text'] ?? '';
    $url = $data['url'] ?? '';
    $options = $data['options'] ?? [];
    // دعم ملف base64
    if (!empty($data['file_base64'])) {
        $fileData = base64_decode($data['file_base64']);
        $fileName = $data['file_name'] ?? 'uploaded.pdf';
    }
} elseif (stripos($contentType, 'multipart/form-data') !== false || stripos($contentType, 'application/x-www-form-urlencoded') !== false) {
    $text = $_POST['text'] ?? '';
    $url = $_POST['url'] ?? '';
    if (isset($_FILES['document']) && $_FILES['document']['error'] === UPLOAD_ERR_OK) {
        $fileData = file_get_contents($_FILES['document']['tmp_name']);
        $fileName = $_FILES['document']['name'];
    }
} else {
    // افتراض نص خام
    $text = $rawBody;
}

// تطبيق خيارات المصادر
if (!empty($options['sources']) && is_array($options['sources'])) {
    foreach ($config['sources'] as $src => $enabled) {
        $config['sources'][$src] = in_array($src, $options['sources'], true);
    }
}
if (isset($options['threshold']) && is_numeric($options['threshold'])) {
    $config['plagiarism']['similarity_threshold'] = (float) $options['threshold'];
}

// تطبيق الفلتر الزمني - يدعم تاريخ كامل (YYYY-MM-DD)
if (!empty($options['date_filter']) && is_array($options['date_filter'])) {
    // ترقية من year_from/year_to القديمة إلى date_from/date_to الجديدة
    if (isset($options['date_filter']['year_from']) && !isset($options['date_filter']['date_from'])) {
        $options['date_filter']['date_from'] = $options['date_filter']['year_from'] . '-01-01';
    }
    if (isset($options['date_filter']['year_to']) && !isset($options['date_filter']['date_to'])) {
        $options['date_filter']['date_to'] = $options['date_filter']['year_to'] . '-12-31';
    }
    $config['date_filter'] = array_merge(
        $config['date_filter'] ?? [],
        $options['date_filter']
    );
}

// تطبيق خيار استبعاد المراجع
if (isset($options['exclude_references'])) {
    if (!isset($config['plagiarism']['exclude_references'])) {
        $config['plagiarism']['exclude_references'] = ['enabled' => false];
    }
    $config['plagiarism']['exclude_references']['enabled'] = (bool) $options['exclude_references'];
}

// تطبيق عدد الكلمات في الجملة (3-8)
if (isset($options['chunk_words'])) {
    $cw = (int) $options['chunk_words'];
    $config['plagiarism']['chunk_words'] = max(3, min(8, $cw));
}

// استخراج النص
$extractor = new TextExtractor($config);
$input = [
    'text' => $text,
    'url'  => $url,
];

// معالجة ملف base64 أو multipart: حفظ مؤقت
if ($fileData !== null) {
    $tmpPath = tempnam(sys_get_temp_dir(), 'spc_');
    file_put_contents($tmpPath, $fileData);
    $input['file'] = [
        'name'     => $fileName ?? 'uploaded.txt',
        'tmp_name' => $tmpPath,
        'size'     => strlen($fileData),
    ];
}

$extractResult = $extractor->extract($input);

// تنظيف الملف المؤقت
if (!empty($tmpPath) && file_exists($tmpPath)) {
    @unlink($tmpPath);
}

if (!$extractResult['success']) {
    http_response_code(400);
    echo json_encode([
        'success' => false,
        'error'   => $extractResult['error'],
        'message' => $extractResult['message'] ?? '',
    ]);
    exit;
}

// ============ فرض حدود خطة المستخدم على الـ API ============
$apiUser = $authResult['user'];
$apiPlanKey = $apiUser['plan'] ?? 'free';
$apiWords = Plans::countWords($extractResult['text']);
$apiChars = Plans::countChars($extractResult['text']);
$apiQuota = Plans::checkQuota($config, $apiPlanKey, $apiUser['username'], $apiWords, $apiChars);

if (!$apiQuota['ok']) {
    http_response_code(402);
    echo json_encode([
        'success'       => false,
        'error'         => $apiQuota['error'],
        'message'       => $apiQuota['message_en'],
        'message_ar'    => $apiQuota['message_ar'],
        'plan'          => $apiPlanKey,
        'limits'        => [
            'max_words'    => (int) $apiQuota['details']['max_words'],
            'max_chars'    => (int) $apiQuota['details']['max_chars'],
            'daily_checks' => (int) $apiQuota['details']['daily_checks'],
        ],
        'submitted'     => ['words' => $apiWords, 'chars' => $apiChars],
        'usage'         => $apiQuota['details']['usage'],
        'upgrade_url'   => 'upgrade.php',
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
    exit;
}

// فحص الانتحال
$checker = new PlagiarismChecker($config);
$result = $checker->check($extractResult['text']);
$result['source'] = $extractResult['source'];
$result['extracted_word_count'] = $extractResult['word_count'];
$result['authenticated_as'] = $authResult['user']['username'];
$result['plan'] = $apiPlanKey;

// ============ تسجيل الاستهلاك ============
Plans::consume($config, $apiUser['username'], $apiWords, $apiChars);

// إزالة النص الكامل للقطع للحفاظ على حجم الاستجابة
if (isset($result['chunks'])) {
    foreach ($result['chunks'] as &$c) {
        unset($c['chunk_text'], $c['sentences']);
    }
}

echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
