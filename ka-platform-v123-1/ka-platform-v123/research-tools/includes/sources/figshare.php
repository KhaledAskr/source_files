<?php
/**
 * Figshare API Adapter
 * - مستودع مفتوح متعدد التخصصات (Nature/ Digital Science)
 * - أبحاث وملصقات وبيانات ومخرجات مؤتمرات
 * - بحث POST مجاني بلا مفتاح - Docs: https://docs.figshare.com/
 */

declare(strict_types=1);

class FigshareSource extends BaseSource
{
    protected string $name = 'figshare';
    private string $searchUrl = 'https://api.figshare.com/v2/articles/search';

    /**
     * بحث تسلسلي (واجهة POST) - لا يدعم الوضع المتوازي العام GET
     * وينفذه المحرك المتوازي عبر هذه الدالة مباشرة
     */
    public function search(string $query, int $limit = 5): array
    {
        $payload = [
            'search_for' => $query,
            'page_size'  => $limit,
            'page'       => 1,
            'order'      => 'published_date',
            'order_direction' => 'desc',
        ];

        // فلتر تاريخ النشر
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? $this->dateFilter['date_from'] : '1970-01-01';
            $payload['published_since'] = $from . 'T00:00:00Z';
        }

        $response = $this->httpPost($this->searchUrl, $payload, ['Accept: application/json']);
        if (isset($response['error']) || !is_array($response) || isset($response['raw'])) {
            return [];
        }

        $results = [];
        foreach ($response as $item) {
            $title = $this->cleanText((string) ($item['title'] ?? ''));
            if ($title === '') continue;

            $doi = (string) ($item['doi'] ?? '');
            $url2 = (string) ($item['url_public_html'] ?? ($item['url'] ?? ''));
            if ($url2 === '' && $doi !== '') {
                $url2 = 'https://doi.org/' . $doi;
            }

            $year = '';
            if (!empty($item['published_date'])) {
                $year = substr((string) $item['published_date'], 0, 4);
            }

            $results[] = [
                'source'    => 'figshare',
                'title'     => $title,
                'authors'   => [],          // واجهة البحث لا تعيد المؤلفين
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => (string) ($item['defined_type_name'] ?? ''),
                'url'       => $url2,
                'abstract'  => '',          // واجهة البحث لا تعيد الوصف
                'type'      => (string) ($item['defined_type'] ?? ''),
                'figshare_id' => (string) ($item['id'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
