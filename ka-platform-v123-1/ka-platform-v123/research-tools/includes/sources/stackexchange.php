<?php
/**
 * محول Stack Exchange — Stack Exchange / Stack Overflow Adapter
 * ------------------------------------------------------------
 * أكبر مستودع أسئلة وأجوبة تقنية في العالم (Stack Overflow +
 * شبكة Stack Exchange) — مصدر انتحال شائع جداً في الواجبات
 * والبحوث التقنية والحاسوبية: نسخ الأجوبة والأكواد والشرود
 * الحرفية منه.
 *
 * - مجاني بلا مفتاح (حدود معقولة لكل IP: ~300 طلب/يوم)
 * - الواجهة معروفة ومستقرة: /2.3/search/excerpts?site=stackoverflow
 * - يعيد JSON فيه مقتطفات نصية فعلية (excerpts) حول المطابقة
 */

declare(strict_types=1);

class StackExchangeSource extends BaseSource
{
    protected string $name = 'stackexchange';
    private string $baseUrl = 'https://api.stackexchange.com/2.3/search/excerpts';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || !isset($response['items'])) {
            return [];
        }
        return $this->parseSearchResponse(json_encode($response) ?: '', 200, $query, $limit);
    }

    /**
     * دعم المحرك المتوازي العام — طلب GET بسيط
     */
    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        // واجهة Stack Exchange تقبل كلمات مفتاحية قصيرة — أول 200 حرف
        $q = trim(mb_substr(trim($query), 0, 200));
        if ($q === '') return null;
        $url = $this->baseUrl . '?order=desc&sort=relevance&q=' . rawurlencode($q)
            . '&site=stackoverflow&pagesize=' . max(1, min(10, $limit));
        // gzip إجباري في هذه الواجهة — يجب إخبار cURL بفكه
        return ['url' => $url, 'headers' => ['Accept: application/json']];
    }

    /**
     * دعم المحرك المتوازي العام — تحليل استجابة JSON
     */
    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || !isset($data['items'])) {
            return [];
        }
        $results = [];
        foreach ($data['items'] as $item) {
            $title = trim((string) ($item['title'] ?? ''));
            $excerpt = trim((string) ($item['excerpt'] ?? ''));
            if ($title === '' && $excerpt === '') continue;
            $title = html_entity_decode(strip_tags($title), ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $excerpt = html_entity_decode(strip_tags($excerpt), ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $year = '';
            if (!empty($item['creation_date'])) {
                $year = date('Y', (int) $item['creation_date']);
            }
            // رابط العنصر: سؤال أو جواب داخل سؤال
            $qid = (int) ($item['question_id'] ?? 0);
            $url2 = $qid > 0 ? ('https://stackoverflow.com/q/' . $qid) : 'https://stackoverflow.com/search?q=' . rawurlencode($title);
            $results[] = [
                'source'   => 'stackexchange',
                'title'    => $title,
                'authors'  => [],
                'year'     => $year,
                'doi'      => '',
                'journal'  => 'Stack Overflow',
                'url'      => $url2,
                'abstract' => $excerpt,
                'keywords' => [],
            ];
        }
        return $this->applyDateFilter($results);
    }
}
