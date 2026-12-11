<?php
/**
 * arXiv API Adapter
 * - أكبر مستودع برينبرينتات فيزياء/رياضيات/حاسوب/إحصاء (2.4+ مليون)
 * - واجهة XML Atom - مجانية بلا مفتاح
 * - Docs: https://info.arxiv.org/help/api/user-manual.html
 * - ملاحظة: يُرجى احترام حد 1 طلب / 3 ثوانٍ (الاستخدام المهذب)
 */

declare(strict_types=1);

class ArxivSource extends BaseSource
{
    protected string $name = 'arxiv';
    private string $baseUrl = 'https://export.arxiv.org/api/query';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGetRaw($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || ($response['http_code'] ?? 0) !== 200) {
            return [];
        }
        return $this->parseSearchResponse($response['raw'] ?? '', $response['http_code'] ?? 0, $query, $limit);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        // بناء استعلام AND بين الكلمات المفتاحية (arXiv يعتبر المسافة OR افتراضياً)
        $words = preg_split('/\s+/u', trim($query)) ?: [];
        $words = array_values(array_filter(array_slice($words, 0, 6), fn($w) => $w !== ''));
        if (empty($words)) return null;

        $searchQuery = implode('+AND+', array_map(
            fn($w) => 'all:' . rawurlencode($w),
            $words
        ));

        // فلتر تاريخ الإيداع (submittedDate بصيغة YYYYMMDDHHMM)
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? str_replace('-', '', $this->dateFilter['date_from']) : '19910501';
            $to = !empty($this->dateFilter['date_to']) ? str_replace('-', '', $this->dateFilter['date_to']) : date('Ymd');
            $searchQuery = '(' . $searchQuery . ')+AND+submittedDate:[' . $from . '0000+TO+' . $to . '2359]';
        }

        $url = $this->baseUrl . '?search_query=' . $searchQuery .
               '&start=0&max_results=' . $limit . '&sortBy=relevance&sortOrder=descending';
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        if ($httpCode !== 200 || trim($rawBody) === '') return [];

        // التعامل مع أخطاء arXiv (قد ترجع HTML بدل XML عند الحجب)
        if (strpos($rawBody, '<?xml') === false) return [];

        $xml = @simplexml_load_string($rawBody);
        if ($xml === false) return [];

        $results = [];
        foreach ($xml->entry as $entry) {
            $title = $this->cleanText((string) ($entry->title ?? ''));
            if ($title === '') continue;

            $authors = [];
            foreach ($entry->author as $author) {
                $name = trim((string) ($author->name ?? ''));
                if ($name !== '') $authors[] = $name;
            }

            // المعرف: https://arxiv.org/abs/2401.12345v1
            $id = trim((string) ($entry->id ?? ''));
            $year = '';
            $published = trim((string) ($entry->published ?? ''));
            if ($published !== '' && preg_match('/(19|20)\d{2}/', $published, $m)) {
                $year = $m[0];
            }

            // DOI: خاصية arxiv:doi + مرجع المجلة إن وجد
            $doi = '';
            $journal = '';
            foreach ($entry->children('arxiv', true) as $k => $v) {
                if ($k === 'doi') $doi = trim((string) $v);
                if ($k === 'journal_ref') $journal = trim((string) $v);
            }

            $results[] = [
                'source'    => 'arxiv',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $journal,
                'url'       => $id,
                'abstract'  => $this->cleanText((string) ($entry->summary ?? '')),
                'published' => $published,
                'type'      => 'preprint',
            ];
        }
        return $this->applyDateFilter($results);
    }
}
