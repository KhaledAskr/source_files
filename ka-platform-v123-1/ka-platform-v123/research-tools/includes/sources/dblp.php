<?php
/**
 * dblp API Adapter
 * - ببليوغرافيا علوم الحاسب (7+ مليون) - جامعة ترير الألمانية
 * - مجاني بلا مفتاح - Docs: https://dblp.org/faq/How+to+use+the+dblp+search+API.html
 *
 * ملاحظة: dblp.org خلف حاجز Anubis المضاد للروبوتات الذي يعيد
 * صفحة تحدي JavaScript (HTML) بدل JSON لبعض الشبكات/الاستضافات.
 * المحرك (plagiarism-checker.php) يكشف هذه الحالة الآن صراحةً
 * (anti_bot_html_challenge) ويسقط المصدر بعد جولتي إخفاق متتاليتين
 * عبر قاطع الدائرة مع سبب واضح في التقرير — بدل الفشل الصامت
 * أو تكرار الطلب عبثاً لكل قطعة.
 */

declare(strict_types=1);

class DblpSource extends BaseSource
{
    protected string $name = 'dblp';
    private string $baseUrl = 'https://dblp.org/search/publ/api';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['result']['hits']['hit'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $url = $this->baseUrl . '?q=' . urlencode($query) .
               '&format=json&h=' . $limit . '&f=0';
        return ['url' => $url, 'headers' => ['Accept: application/json']];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['result']['hits']['hit'])) return [];
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $results = [];
        foreach ($data['result']['hits']['hit'] as $hit) {
            $info = $hit['info'] ?? [];
            $title = trim((string) ($info['title'] ?? ''));
            if ($title === '') continue;

            // المؤلفون: إما سلسلة مفردة أو قائمة كائنات {text}
            $authors = [];
            $rawAuthors = $info['authors']['author'] ?? [];
            if (isset($rawAuthors['text'])) {
                $rawAuthors = [$rawAuthors];
            }
            foreach ((array) $rawAuthors as $a) {
                $name = is_array($a) ? (string) ($a['text'] ?? '') : (string) $a;
                $name = trim($name);
                if ($name !== '') $authors[] = $name;
            }

            $results[] = [
                'source'    => 'dblp',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($info['year'] ?? ''),
                'doi'       => (string) ($info['doi'] ?? ''),
                'journal'   => (string) ($info['venue'] ?? ''),
                'url'       => (string) ($info['url'] ?? ''),
                'abstract'  => '',
                'type'      => (string) ($info['type'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
