<?php
/**
 * OpenReview Adapter - منصة المراجعة المفتوحة وبحوث قيد التحكيم
 * - ملايين الورقات: مؤتمرات الذكاء الاصطناعي/التعلم الآلي (NeurIPS، ICLR، ICML…)
 *   ومجلات مفتوحة — تُعرض "قبل نشرها" أثناء عملية المراجعة نفسها
 * - واجهة بحث Elasticsearch مفتوحة بلا مفتاح (مصدر=forum للأوراق فقط)
 * - حد مجهول: 1000 طلب/5 دقائق لكل IP - Docs: https://docs.openreview.net/reference/api-v2
 */

declare(strict_types=1);

class OpenReviewSource extends BaseSource
{
    protected string $name = 'openreview';
    private string $baseUrl = 'https://api2.openreview.net/notes/search';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['notes'])) {
            return [];
        }
        return $this->parseResults($response['notes']);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $query = trim($query);
        if ($query === '') return null;

        // source=forum = الأوراق نفسها (بدونها تعود تعليقات المراجعين بلا عناوين)
        $url = $this->baseUrl . '?term=' . urlencode($query) .
               '&limit=' . $limit . '&source=forum';
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['notes'])) {
            return [];
        }
        return $this->parseResults($data['notes']);
    }

    private function parseResults(array $notes): array
    {
        $results = [];
        foreach ($notes as $note) {
            $content = $note['content'] ?? [];

            // صيغة API v2: كل حقل {value: ...}
            $title = $this->fieldValue($content['title'] ?? null);
            $title = $this->cleanText((string) $title);
            if ($title === '') continue;

            $abstract = $this->cleanText((string) $this->fieldValue($content['abstract'] ?? null));

            $authors = [];
            $rawAuthors = $this->fieldValue($content['authors'] ?? null);
            if (is_array($rawAuthors)) {
                foreach ($rawAuthors as $a) {
                    // بعض المدخلات تأتي مصفوفات ({fullname: ...} أو {value: ...}) — ندعم الصيغتين
                    if (is_array($a)) {
                        $a = $a['value'] ?? $a['fullname'] ?? $a['name'] ?? $a['full_name'] ?? '';
                    }
                    $a = trim((string) $a);
                    if ($a !== '') $authors[] = $a;
                }
            }

            $doi = (string) $this->fieldValue($content['doi'] ?? null);

            // التاريخ: pdate (النشر) أو cdate (الإنشاء) بصيغة epoch-ms
            $year = '';
            foreach (['pdate', 'cdate', 'mdate'] as $k) {
                $ts = $note[$k] ?? null;
                if (is_numeric($ts) && (int) $ts > 100000) {
                    $year = date('Y', (int) ((int) $ts / 1000));
                    break;
                }
            }

            $forum = (string) ($note['forum'] ?? '');
            $url2 = $forum !== ''
                ? 'https://openreview.net/forum?id=' . $forum
                : ($doi !== '' ? 'https://doi.org/' . $doi : '');

            $venue = (string) $this->fieldValue($content['venue'] ?? null);

            $results[] = [
                'source'    => 'openreview',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $venue,
                'url'       => $url2,
                'abstract'  => $abstract,
                'type'      => 'preprint',
                'openreview_id' => (string) ($note['id'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }

    /**
     * حقول API v2 تأتي بصيغة {value: X} أو قيمة مباشرة — يدعم الصيغتين
     * @return mixed
     */
    private function fieldValue($field)
    {
        if (is_array($field) && array_key_exists('value', $field)) {
            return $field['value'];
        }
        return is_array($field) ? null : $field;
    }
}
