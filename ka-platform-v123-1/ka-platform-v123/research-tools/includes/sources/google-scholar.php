<?php
/**
 * Google Scholar Adapter
 * - Google Scholar لا يوفر API رسمي مجاني
 * - يستخدم SerpApi (مدفوع) إن وجد مفتاح
 * - وإلا يستخدم scraping مبسط مع تأخير عشوائي للحفاظ على الخدمة
 *
 * ملاحظة: scraping قد يخالف شروط استخدام Google Scholar
 * يُنصح باستخدام SerpApi (https://serpapi.com/) للإنتاج
 */

declare(strict_types=1);

class GoogleScholarSource extends BaseSource
{
    protected string $name = 'google_scholar';

    public function search(string $query, int $limit = 5): array
    {
        $serpApiKey = $this->config['api_keys']['serpapi'] ?? '';
        if (!empty($serpApiKey)) {
            return $this->searchWithSerpApi($query, $limit, $serpApiKey);
        }
        // Fallback: scraping مبسط (مع تحذير)
        return $this->searchByScraping($query, $limit);
    }

    /**
     * البحث عبر SerpApi (الطريقة الموصى بها)
     */
    private function searchWithSerpApi(string $query, int $limit, string $apiKey): array
    {
        $url = 'https://serpapi.com/search.json?engine=google_scholar' .
               '&q=' . urlencode($query) .
               '&num=' . $limit .
               '&api_key=' . urlencode($apiKey);

        $response = $this->httpGet($url);
        if (isset($response['error']) || !isset($response['organic_results'])) {
            return [];
        }

        $results = [];
        foreach ($response['organic_results'] as $item) {
            $title = $item['title'] ?? '';
            if (empty($title)) continue;

            $authors = [];
            $publicationInfo = $item['publication_info']['summary'] ?? '';
            // مثال: "J Smith, J Doe - Journal of X, 2020"
            if (preg_match('/^([^-]+)-/', $publicationInfo, $m)) {
                $authorsStr = trim($m[1]);
                foreach (explode(',', $authorsStr) as $a) {
                    $a = trim($a);
                    if ($a && !preg_match('/\d{4}/', $a)) $authors[] = $a;
                }
            }

            $year = '';
            if (preg_match('/\b(19|20)\d{2}\b/', $publicationInfo, $y)) {
                $year = $y[0];
            }

            $results[] = [
                'source'       => 'google_scholar',
                'title'        => $title,
                'authors'      => $authors,
                'year'         => $year,
                'doi'          => '',
                'journal'      => trim(preg_replace('/^[^-]+-\s*/', '', $publicationInfo)),
                'url'          => $item['link'] ?? '',
                'abstract'     => $item['snippet'] ?? '',
                'snippet'      => $item['snippet'] ?? '',
                'cited_by'     => $item['inline_links']['cited_by']['total'] ?? 0,
                'publication_info' => $publicationInfo,
            ];
        }
        return $results;
    }

    /**
     * Scraping مبسط - كحل أخير (يخالف Google ToS)
     * ملاحظة: قد يحجب Google Scholar عنوان IP الخاص بك بعد عدة طلبات
     */
    private function searchByScraping(string $query, int $limit): array
    {
        $url = 'https://scholar.google.com/scholar?q=' . urlencode($query) . '&num=' . $limit;

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_TIMEOUT        => 20,
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_HTTPHEADER     => [
                'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept: text/html,application/xhtml+xml',
                'Accept-Language: en-US,en;q=0.9',
            ],
        ]);
        $html = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($html === false || $httpCode !== 200) {
            return []; // Google Scholar يحجب الـ scrapers غالباً
        }

        // تحليل HTML بسيط - نتائج في <div class="gs_ri">
        $results = [];
        if (preg_match_all('/<div class="gs_ri">(.*?)<\/div>\s*<\/div>/s', (string) $html, $blocks)) {
            foreach ($blocks[1] as $block) {
                $title = '';
                $url2 = '';
                if (preg_match('/<h3[^>]*><a[^>]*href="([^"]+)"[^>]*>(.*?)<\/a><\/h3>/s', $block, $m)) {
                    $url2 = $m[1];
                    $title = trim(strip_tags($m[2]));
                }
                if (empty($title)) continue;

                $authors = [];
                $year = '';
                $journal = '';
                $publicationInfo = '';
                if (preg_match('/<div class="gs_a">(.*?)<\/div>/s', $block, $m)) {
                    $publicationInfo = trim(strip_tags($m[1]));
                    // مثال: "J Smith, J Doe - Journal of X, 2020"
                    if (preg_match('/^([^-]+)-\s*([^,]+),\s*(\d{4})/', $publicationInfo, $p)) {
                        $authorsStr = trim($p[1]);
                        foreach (explode(',', $authorsStr) as $a) {
                            $authors[] = trim($a);
                        }
                        $journal = trim($p[2]);
                        $year = $p[3];
                    }
                }

                $snippet = '';
                if (preg_match('/<div class="gs_rs">(.*?)<\/div>/s', $block, $m)) {
                    $snippet = trim(strip_tags($m[1]));
                }

                $results[] = [
                    'source'           => 'google_scholar',
                    'title'            => $title,
                    'authors'          => $authors,
                    'year'             => $year,
                    'doi'              => '',
                    'journal'          => $journal,
                    'url'              => $url2,
                    'abstract'         => $snippet,
                    'snippet'          => $snippet,
                    'publication_info' => $publicationInfo,
                ];
                if (count($results) >= $limit) break;
            }
        }

        // تأخير عشوائي للحفاظ على الـ IP من الحظر
        usleep(rand(2000000, 4000000)); // 2-4 ثانية

        return $results;
    }
}
