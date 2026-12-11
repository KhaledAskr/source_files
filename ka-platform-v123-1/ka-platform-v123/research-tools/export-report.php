<?php
/**
 * تصدير تقرير الأصالة (بنمط Turnitin) — عدة صيغ
 * =====================================================================
 * يستقبل نتيجة الفحص بطريقتين:
 *   1) fetch بجسم JSON (أزرار تصدير HTML / DOC في لوحة التحكم)
 *   2) نموذج POST مخفي بحقل data (زر عرض التقرير الكامل / تصدير PDF)
 *
 * الصيغ (format):
 *   html                 → ملف HTML مستقل (تنزيل) — كما كان سابقاً
 *   html  + view=1       → التقرير الكامل معروضاً في تبويب جديد (inline)
 *   html  + view=1 print=1 → نفس الصفحة + فتح نافذة الطباعة تلقائياً
 *                           (اختر «حفظ بصيغة PDF» للحصول على ملف PDF كامل)
 *   doc                  → ملف Word ‏(.doc) بألوان مضمّنة يفتح في
 *                          Microsoft Word / Google Docs مباشرة
 *
 * - يعيد بناء التقرير من نفس عارض اللوحة (includes/turnitin-report.php)
 *   فتطابق الشاشة والملف المُصدَّر 100% (نفس الأرقام والألوان)
 * - يتطلب جلسة صالحة أو جلسة ضيف (مثل dashboard.php)
 */

declare(strict_types=1);

@set_time_limit(60);
@ini_set('memory_limit', '256M');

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
} else {
    http_response_code(500);
    exit('Configuration not found.');
}
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/turnitin-report.php';

if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}

Auth::init();
// نفس بوابة الدخول الخاصة بلوحة التحكم (الضيف يُنشأ تلقائياً)
Auth::requireLoginOrGuest('index.php');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    header('Allow: POST');
    exit('POST only');
}

// ── قراءة الحمولة: نموذج مخفي (data=...) أو جسم JSON ──
$raw = (isset($_POST['data']) && is_string($_POST['data']))
    ? $_POST['data']                                  // نموذج عرض التقرير الكامل
    : (string)file_get_contents('php://input');       // fetch من أزرار التصدير

$data = json_decode($raw ?: '', true);

if (!is_array($data) || empty($data['success']) || !isset($data['chunks'])) {
    http_response_code(422);
    exit('Invalid report payload.');
}

// حجم دفاعي: رفض الحمولات الضخمة غير المنطقية (النتيجة الحقيقية < 10MB)
if (strlen($raw) > 24 * 1024 * 1024) {
    http_response_code(413);
    exit('Payload too large.');
}

// ── خيارات الصيغة ──
$format = (string)($_POST['format'] ?? $_GET['format'] ?? 'html');
if (!in_array($format, ['html', 'doc'], true)) {
    $format = 'html';
}
$view  = (($_POST['view']  ?? $_GET['view']  ?? '0') === '1'); // عرض في تبويب بدل التنزيل
$print = (($_POST['print'] ?? $_GET['print'] ?? '0') === '1'); // فتح نافذة الطباعة تلقائياً (→ PDF)

$meta = is_array($data['meta'] ?? null) ? $data['meta'] : [];
// ضمان القيم الأساسية لو غابت
$meta += [
    'submission_id' => (string)(100000000 + (int)(crc32((string)microtime(true)) % 899999999)),
    'submitted_at'  => time(),
    'author'        => (string)(Auth::user()['name'] ?? 'Guest'),
    'file_name'     => 'document',
    'file_size'     => 0,
    'dir'           => 'rtl',
    'app_name'      => 'Scientific Plagiarism Checker',
];

$subId    = preg_replace('/[^0-9]/', '', (string)$meta['submission_id']) ?: '0';
$model    = TurnitinReport::build($data);

header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

// ── صيغة Word (.doc) ──
if ($format === 'doc') {
    $html     = TurnitinReport::renderWord($data, $model, $meta);
    $fileName = 'originality-report-' . $subId . '.doc';
    header('Content-Type: application/msword');
    header('Content-Disposition: attachment; filename="' . $fileName . '"');
    echo $html;
    exit;
}

// ── صيغة HTML (تنزيل ملف مستقل أو عرض كامل في تبويب) ──
$html = TurnitinReport::renderStandalone($data, $model, $meta, ['print' => $print]);

if ($view) {
    // عرض التقرير الكامل داخل تبويب جديد (بدون تنزيل) — مع دعم الطباعة/حفظ PDF
    header('Content-Type: text/html; charset=utf-8');
    header('Content-Disposition: inline');
    echo $html;
    exit;
}

$fileName = 'originality-report-' . $subId . '.html';
header('Content-Type: text/html; charset=utf-8');
header('Content-Disposition: attachment; filename="' . $fileName . '"');
echo $html;
