<?php
/**
 * Springer Nature Meta API Adapter
 * - بيانات وصفية لـ 16+ مليون مستند: SpringerLink و BMC و Apress
 *   والمجلات والكتب وفصولها والرسائل الجامعية (متعدد التخصصات)
 * - يتطلب مفتاحاً مجانياً: https://dev.springernature.com/
 * - التفعيل تلقائي: المصدر يعمل فور إضافة المفتاح (config أو اللوحة أو env)
 * - النسخة المجانية (Open Access Meta) تكفي للفحص؛ نسخة الاشتراك
 *   تفتح بيانات المحتوى المرخّص فقط.
 */

declare(strict_types=1);

class SpringerSource extends BaseSource
{
    protected string $name = 'springer';
    private string $baseUrl = 'https://api.springernature.com/meta/v2/json';

    /** 🔑 مصدر بمفتاح: غير متاح إلا عند وجود المفتاح (تخطٍّ صريح بلا طلب) */
    public function isAvailable(): bool
    {
        return (string) ($this->config['api_keys']['springer'] ?? '') !== '';
    }

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['records'])) {
            return [];
        }
        return $this->parseResults($response['records']);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        // بلا مفتاح: المصدر غير قابل للاستخدام
        $apiKey = (string) ($this->config['api_keys']['springer'] ?? '');
        if ($apiKey === '') {
            return null;
        }

        $q = $query;
        // فلتر التاريخ: دعم صيغة date:from-to في استعلام Springer
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? substr((string) $this->dateFilter['date_from'], 0, 4) : '1900';
            $to = !empty($this->dateFilter['date_to']) ? substr((string) $this->dateFilter['date_to'], 0, 4) : date('Y');
            $q .= ' date:' . $from . '-' . $to;
        }

        $url = $this->baseUrl . '?q=' . urlencode($q) . '&p=' . $limit . '&api_key=' . urlencode($apiKey);
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['records'])) return [];
        return $this->parseResults($data['records']);
    }

    private function parseResults(array $records): array
    {
        $results = [];
        foreach ($records as $item) {
            // العنوان بصيغة مصفوفة: title: [{value: "..."}]
            $title = '';
            if (isset($item['title'][0]['value'])) {
                $title = (string) $item['title'][0]['value'];
            } elseif (isset($item['title']) && is_string($item['title'])) {
                $title = (string) $item['title'];
            }
            $title = $this->cleanText($title);
            if ($title === '') continue;

            // المؤلفون: creators.creator[] (سلاسل أو {creator/creatorName})
            $authors = [];
            $creators = $item['creators']['creator'] ?? [];
            if (!is_array($creators)) $creators = [$creators];
            foreach ($creators as $c) {
                if (is_string($c)) {
                    $name = $c;
                } elseif (is_array($c)) {
                    $name = $c['value'] ?? $c['creator'] ?? $c['creatorName'] ?? '';
                } else {
                    $name = '';
                }
                $name = trim((string) $name);
                if ($name !== '') $authors[] = $name;
            }

            $doi = (string) ($item['doi'] ?? '');
            $doi = preg_replace('~^doi:\s*~i', '', $doi);

            // الرابط: أول مدخل url له value
            $url2 = '';
            foreach ((array) ($item['url'] ?? []) as $u) {
                if (is_array($u) && !empty($u['value'])) {
                    $url2 = (string) $u['value'];
                    break;
                }
                if (is_string($u) && $u !== '') {
                    $url2 = $u;
                    break;
                }
            }
            if ($url2 === '' && $doi !== '') {
                $url2 = 'https://doi.org/' . $doi;
            }

            $year = $this->normalizeYear(
                (string) ($item['publicationDate'] ?? ($item['onlineDate'] ?? ''))
            ) ?? '';

            $results[] = [
                'source'    => 'springer',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($year ?? ''),
                'doi'       => $doi,
                'journal'   => (string) ($item['publicationName'] ?? ''),
                'url'       => $url2,
                'abstract'  => $this->cleanText((string) ($item['abstract'] ?? '')),
                'genre'     => (string) ($item['genre'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
