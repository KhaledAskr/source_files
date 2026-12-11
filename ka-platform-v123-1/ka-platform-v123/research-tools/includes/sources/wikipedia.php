<?php
/**
 * محول ويكيبيديا — Wikipedia Adapter (متعدد اللغات)
 * ------------------------------------------------
 * قاعدة معرفة عامة ضخمة (60+ مليون مقالة بكل اللغات) — أكثر مصادر
 * «الانتحال الطلابي» شيوعاً بعد الأوراق العلمية: النسخ من ويكيبيديا.
 * مجاني تماماً بلا مفتاح عبر واجهة MediaWiki API القياسية.
 *
 * - يختار نسخة اللغة تلقائياً حسب نص الاستعلام:
 *   استعلام عربي → ar.wikipedia.org · استعلام لاتيني → en.wikipedia.org
 * - إرجاع مقاطع نص المقالة الفعلية حول المطابقة (snippet) كي يقارنها
 *   محرك التشابه مع قطعة المستند.
 * - واجهة معروفة ومستقرة: action=query&list=search&format=json
 */

declare(strict_types=1);

class WikipediaSource extends BaseSource
{
    protected string $name = 'wikipedia';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || !isset($response['query']['search'])) {
            return [];
        }
        return $this->parseSearchResponse(json_encode($response) ?: '', 200, $query, $limit);
    }

    /** نسخة اللغة المناسبة لاستعلامٍ ما (عربي → ar، وإلا en) */
    private function langFor(string $query): string
    {
        if (preg_match('/[\x{0600}-\x{06FF}]/u', $query) === 1) {
            return 'ar';
        }
        return 'en';
    }

    /**
     * دعم المحرك المتوازي العام — طلب GET بسيط
     * (origin=* مطلوب فقط من المتصفح؛ من الخادم لا حاجة)
     */
    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $lang = $this->langFor($query);
        $url = 'https://' . $lang . '.wikipedia.org/w/api.php?action=query&list=search&format=json'
            . '&srsearch=' . rawurlencode(mb_substr(trim($query), 0, 300))
            . '&srlimit=' . max(1, min(10, $limit));
        return ['url' => $url, 'headers' => []];
    }

    /**
     * دعم المحرك المتوازي العام — تحليل استجابة JSON
     */
    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || !isset($data['query']['search'])) {
            return [];
        }
        $lang = $this->langFor($query);
        $results = [];
        foreach ($data['query']['search'] as $entry) {
            $title = trim((string) ($entry['title'] ?? ''));
            if ($title === '') continue;
            // المقتطف يحمل نص المقالة الفعلي حول المطابقة مع وسوم <span class="searchmatch">
            $snippet = trim((string) ($entry['snippet'] ?? ''));
            $snippet = html_entity_decode(strip_tags($snippet), ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $year = '';
            if (!empty($entry['timestamp'])) {
                $year = substr((string) $entry['timestamp'], 0, 4);
            }
            $results[] = [
                'source'   => 'wikipedia',
                'title'    => $title,
                'authors'  => ['محررو ويكيبيديا / Wikipedia editors'],
                'year'     => $year,
                'doi'      => '',
                'journal'  => 'Wikipedia (' . $lang . ')',
                'url'      => 'https://' . $lang . '.wikipedia.org/wiki/' . rawurlencode(str_replace(' ', '_', $title)),
                'abstract' => $snippet,
                'keywords' => [],
            ];
        }
        // ويكيبيديا موسوعة حية التجديد — لا نطبق عليها فلتر التاريخ
        // (مقالة نُشرت 2012 وعُدّلت 2026 تظل مرجع النسخ نفسه)
        return $results;
    }
}
