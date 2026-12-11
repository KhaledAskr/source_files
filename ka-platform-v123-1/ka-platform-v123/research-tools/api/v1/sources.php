<?php
/**
 * REST API v1 - Sources info endpoint
 * GET /api/v1/sources.php
 *
 * Returns list of available scientific databases with their capabilities
 */

declare(strict_types=1);

require_once __DIR__ . '/../../includes/config.php';
require_once __DIR__ . '/../../includes/auth.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');

$config = require __DIR__ . '/../../includes/config.php';
Auth::init();

// المصادقة اختيارية لهذا الـ endpoint
$apiKey = $_SERVER['HTTP_X_API_KEY'] ?? ($_GET['api_key'] ?? '');

$sources = [
    'crossref' => [
        'name'       => 'Crossref',
        'enabled'    => $config['sources']['crossref'] ?? false,
        'api_key_required' => false,
        'description' => 'Crossref is an official DOI registration agency. Free API (polite pool recommended).',
        'docs'       => 'https://api.crossref.org/swagger',
        'base_url'   => 'https://api.crossref.org/works',
        'rate_limit' => '50 requests/sec (polite pool)',
    ],
    'openalex' => [
        'name'       => 'OpenAlex',
        'enabled'    => $config['sources']['openalex'] ?? false,
        'api_key_required' => false,
        'description' => 'Open catalog of scholarly works, citations, and authors. Free and open.',
        'docs'       => 'https://docs.openalex.org/',
        'base_url'   => 'https://api.openalex.org/works',
        'rate_limit' => '100,000 requests/day',
    ],
    'semantic_scholar' => [
        'name'       => 'Semantic Scholar',
        'enabled'    => $config['sources']['semantic_scholar'] ?? false,
        'api_key_required' => false,
        'description' => 'AI2 academic search. Free API, optional key for higher rate limit.',
        'docs'       => 'https://api.semanticscholar.org/api-docs/',
        'base_url'   => 'https://api.semanticscholar.org/graph/v1/paper/search',
        'rate_limit' => '100 req/5 min (free), 5000 req/min (with key)',
    ],
    'pubmed' => [
        'name'       => 'PubMed',
        'enabled'    => $config['sources']['pubmed'] ?? false,
        'api_key_required' => false,
        'description' => 'NCBI PubMed E-utilities. Free, email required in polite pool.',
        'docs'       => 'https://www.ncbi.nlm.nih.gov/books/NBK25501/',
        'base_url'   => 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/',
        'rate_limit' => '3 req/sec (no key), 10 req/sec (with key)',
    ],
    'doaj' => [
        'name'       => 'DOAJ',
        'enabled'    => $config['sources']['doaj'] ?? false,
        'api_key_required' => false,
        'description' => 'Directory of Open Access Journals. Free and open.',
        'docs'       => 'https://doaj.org/api/',
        'base_url'   => 'https://www.doaj.org/api/search/articles',
        'rate_limit' => 'No official limit',
    ],
    'google_scholar' => [
        'name'       => 'Google Scholar',
        'enabled'    => $config['sources']['google_scholar'] ?? false,
        'api_key_required' => 'SerpApi recommended',
        'description' => 'Google Scholar search. No official API. Uses SerpApi or scraping (ToS may apply).',
        'docs'       => 'https://serpapi.com/google-scholar-api',
        'base_url'   => 'https://scholar.google.com/scholar',
        'rate_limit' => 'Limited (scraping not recommended)',
    ],
];

echo json_encode([
    'success' => true,
    'count'   => count($sources),
    'sources' => $sources,
    'auth'    => $apiKey ? 'authenticated' : 'anonymous',
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
