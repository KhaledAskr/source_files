<?php
/**
 * IEEE Xplore Metadata API Adapter
 * - قاعدة بيانات متخصصة للهندسة والكهرباء والحاسوب (6+ مليون مستند)
 * - يتطلب مفتاحاً مجانياً (حد 200 طلب/يوم تقريباً): https://developer.ieee.org/
 *   (المفتاح يُصدر بمراجعة بشرية في ساعات العمل بتوقيت شرق أمريكا)
 * - التفعيل تلقائي: المصدر يعمل فور إضافة المفتاح (config أو اللوحة أو env)
 * - قيود الـ API المراعاة هنا:
 *   · جملة الاستعلام لا تتجاوز 10 كلمات (وثائق IEEE) → قص دفاعي في buildSearchRequest
 *   · حتى 200 نتيجة للاستعلام → count يُحدّد تلقائياً
 *   · حد يومي على الطلبات → حارس حصة يومية في المحرك (api_rate_limits)
 * - بنية الاستجابة مؤكدة: articles[].{title, abstract, publicationTitle,
 *   authors.authors[].full_name, article_number, doi, date}
 */

declare(strict_types=1);

class IeeeSource extends BaseSource
{
    protected string $name = 'ieee';
    private string $baseUrl = 'https://ieeexploreapi.ieee.org/api/v1/search/articles';

    /** 🔑 مصدر بمفتاح: غير متاح إلا عند وجود المفتاح (تخطٍّ صريح بلا طلب) */
    public function isAvailable(): bool
    {
        return (string) ($this->config['api_keys']['ieee'] ?? '') !== '';
    }

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['articles'])) {
            return [];
        }
        return $this->parseResults($response['articles']);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        // بلا مفتاح: المصدر غير قابل للاستخدام
        $apiKey = (string) ($this->config['api_keys']['ieee'] ?? '');
        if ($apiKey === '') {
            return null;
        }

        $url = $this->baseUrl . '?apikey=' . urlencode($apiKey) .
               // قيد IEEE: جملة الاستعلام حتى 10 كلمات — قص دفاعي
               // (استعلامنا أساساً كلمات مفتاحية قصيرة، فهذا حماية إضافية)
               '&querytext=' . urlencode($this->buildQuery($query, 10)) .
               '&max_records=' . min($limit, 200) . '&sort_order=asc&sort_field=article_number';
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['articles'])) return [];
        return $this->parseResults($data['articles']);
    }

    private function parseResults(array $articles): array
    {
        $results = [];
        foreach ($articles as $item) {
            $title = $this->cleanText((string) ($item['title'] ?? ''));
            if ($title === '') continue;

            // authors: {authors: [{full_name: "..."}]}
            $authors = [];
            foreach ((array) ($item['authors']['authors'] ?? []) as $a) {
                $name = trim((string) ($a['full_name'] ?? ($a['name'] ?? '')));
                if ($name !== '') $authors[] = $name;
            }

            $doi = (string) ($item['doi'] ?? '');
            $articleNumber = (string) ($item['article_number'] ?? '');

            $url2 = (string) ($item['abstract_url'] ?? '');
            if ($url2 === '' && $articleNumber !== '') {
                $url2 = 'https://ieeexplore.ieee.org/document/' . $articleNumber;
            }
            if ($url2 === '' && $doi !== '') {
                $url2 = 'https://doi.org/' . $doi;
            }

            // السنة: publicationYear أو أول 4 أرقام من date
            $year = $this->normalizeYear((string) ($item['publicationYear'] ?? '')) ??
                     $this->normalizeYear((string) ($item['date'] ?? '')) ??
                     $this->normalizeYear((string) ($item['publicationDate'] ?? '')) ?? '';

            $results[] = [
                'source'    => 'ieee',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) $year,
                'doi'       => $doi,
                'journal'   => (string) ($item['publicationTitle'] ?? ($item['publication_title'] ?? '')),
                'url'       => $url2,
                'abstract'  => $this->cleanText((string) ($item['abstract'] ?? '')),
                'access_type' => (string) ($item['access_type'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
