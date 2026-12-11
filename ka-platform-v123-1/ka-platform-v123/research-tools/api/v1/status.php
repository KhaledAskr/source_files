<?php
/**
 * REST API v1 - Status endpoint
 * GET /api/v1/status.php
 *
 * Headers:
 *   X-API-Key: <your-api-key>
 */

declare(strict_types=1);

require_once __DIR__ . '/../../includes/config.php';
require_once __DIR__ . '/../../includes/auth.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');

$config = require __DIR__ . '/../../includes/config.php';
Auth::init();

// التحقق من API Key
$apiKey = $_SERVER['HTTP_X_API_KEY'] ?? ($_GET['api_key'] ?? '');
$authResult = Auth::checkApiKey($apiKey);
if (!$authResult['success']) {
    http_response_code(401);
    echo json_encode(['success' => false, 'error' => $authResult['message']]);
    exit;
}

// التحقق من الإضافات
$extensions = [];
foreach (['curl', 'json', 'mbstring', 'zip'] as $ext) {
    $extensions[$ext] = extension_loaded($ext);
}

echo json_encode([
    'success'  => true,
    'status'   => 'ok',
    'version'  => $config['app']['version'],
    'php_version' => PHP_VERSION,
    'auth_user' => $authResult['user']['username'],
    'available_sources' => array_keys(array_filter($config['sources'])),
    'extensions' => $extensions,
    'time'     => date('c'),
    'server_time' => microtime(true),
], JSON_PRETTY_PRINT);
