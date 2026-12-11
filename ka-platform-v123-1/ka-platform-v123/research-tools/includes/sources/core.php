<?php
/**
 * CORE API Adapter
 * - أكبر تجميعة وصول مفتوح بالعالم (300+ مليون ورقة من مستودعات المؤسسات)
 * - يتطلب مفتاح API مجاني: https://core.ac.uk/services/api
 * - التفعيل تلقائي: المصدر يعمل فور إضافة المفتاح (config أو اللوحة أو env)
 */

declare(strict_types=1);

class CoreAcademicSource extends BaseSource
{
    protected string $name = 'core';
    private string $baseUrl = 'https://api.core.ac.uk/v3/search/works';

    /** 🔑 مصدر بمفتاح: غير متاح إلا عند وجود المفتاح (تخطٍّ صريح بلا طلب) */
    public function isAvailable(): bool
    {
        return (string) ($this->config['api_keys']['core'] ?? '') !== '';
    }

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['results'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        // بلا مفتاح: المصدر غير قابل للاستخدام
        $apiKey = (string) ($this->config['api_keys']['core'] ?? '');
        if ($apiKey === '') {
            return null;
        }

        $q = $query;
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $fromYear = !empty($this->dateFilter['date_from']) ? substr((string) $this->dateFilter['date_from'], 0, 4) : '1900';
            $toYear = !empty($this->dateFilter['date_to']) ? substr((string) $this->dateFilter['date_to'], 0, 4) : date('Y');
            $q .= ' AND publishedDate:[' . $fromYear . ' TO ' . $toYear . ']';
        }

        $url = $this->baseUrl . '?q=' . urlencode($q) . '&limit=' . $limit;
        return ['url' => $url, 'headers' => ['Authorization: Bearer ' . $apiKey]];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['results'])) return [];
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $results = [];
        foreach ($data['results'] as $item) {
            $title = trim((string) ($item['title'] ?? ''));
            if ($title === '') continue;

            $authors = [];
            foreach ((array) ($item['authors'] ?? []) as $a) {
                $name = is_array($a) ? trim((string) ($a['name'] ?? '')) : trim((string) $a);
                if ($name !== '') $authors[] = $name;
            }

            // التاريخ: قد يكون epoch-ms أو سلسلة
            $year = '';
            if (!empty($item['publishedDate'])) {
                $raw = $item['publishedDate'];
                if (is_numeric($raw) && (int) $raw > 100000) {
                    $year = date('Y', (int) ($raw / 1000));
                } else {
                    $year = substr((string) $raw, 0, 4);
                }
            }

            // الملخص: قد يكون سلسلة أو قائمة
            $abstract = '';
            if (isset($item['abstracts'])) {
                if (is_array($item['abstracts'])) {
                    $abstract = (string) ($item['abstracts'][0] ?? '');
                } else {
                    $abstract = (string) $item['abstracts'];
                }
            }

            $doi = (string) ($item['doi'] ?? '');
            $url2 = (string) ($item['downloadUrl'] ?? '');
            if ($url2 === '' && $doi !== '') {
                $url2 = 'https://doi.org/' . $doi;
            }

            $results[] = [
                'source'    => 'core',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $this->firstJournal($item['journals'] ?? null),
                'url'       => $url2,
                'abstract'  => $this->cleanText($abstract),
                'core_id'   => (string) ($item['id'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }

    private function firstJournal($journals): string
    {
        if (is_array($journals) && isset($journals[0])) {
            return (string) ($journals[0]['title'] ?? ($journals[0] ?? ''));
        }
        return is_string($journals) ? $journals : '';
    }
}
