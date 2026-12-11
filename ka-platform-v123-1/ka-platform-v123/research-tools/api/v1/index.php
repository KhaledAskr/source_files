<?php
/**
 * REST API v1 - Root endpoint
 * GET /api/v1/index.php
 * Lists all available endpoints
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');

$endpoints = [
    'success'  => true,
    'name'     => 'Scientific Plagiarism Checker API',
    'version'  => '1.0',
    'documentation' => 'README.md',
    'endpoints' => [
        'POST /api/v1/check.php'   => 'Run plagiarism check on text/URL/file. Requires X-API-Key header.',
        'GET  /api/v1/status.php' => 'Check API status and PHP extensions. Requires X-API-Key.',
        'GET  /api/v1/sources.php'=> 'List available scientific databases. Authentication optional.',
    ],
    'authentication' => 'All check/status endpoints require X-API-Key header. Get your key from dashboard.',
    'rate_limits' => [
        'check' => '10 req/min per API key',
    ],
    'examples' => [
        'curl_check_text' => "curl -X POST http://your-host/api/v1/check.php \\\n" .
                             "  -H 'X-API-Key: spc_admin_5f8d7e6c4b3a2918' \\\n" .
                             "  -H 'Content-Type: application/json' \\\n" .
                             "  -d '{\"text\":\"Your text to check\"}'",
        'curl_check_url'  => "curl -X POST http://your-host/api/v1/check.php \\\n" .
                             "  -H 'X-API-Key: spc_admin_5f8d7e6c4b3a2918' \\\n" .
                             "  -H 'Content-Type: application/json' \\\n" .
                             "  -d '{\"url\":\"https://example.com/article\"}'",
    ],
];

echo json_encode($endpoints, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
