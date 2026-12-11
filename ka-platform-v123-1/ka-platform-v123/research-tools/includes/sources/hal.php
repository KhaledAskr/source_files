<?php
/**
 * HAL (Hyper Articles en Ligne) Adapter
 * - الأرشيف المفتوح الوطني الفرنسي متعدد التخصصات (2+ مليون)
 * - بحوث من CNRS والجامعات الفرنسية - مجاني بلا مفتاح
 * - Docs: https://api.archives-ouvertes.fr/docs/search
 */

declare(strict_types=1);

class HalSource extends BaseSource
{
    protected string $name = 'hal';
    private string $baseUrl = 'https://api.archives-ouvertes.fr/search/';

    /** خريطة رموز أنواع الوثائق في HAL */
    private const DOC_TYPES = [
        'ART'             => 'مقال محكم',
        'COMM'            => 'أعمال مؤتمر',
        'ARTACL'          => 'مقال',
        'OUV'             => 'كتاب',
        'COUV'            => 'فصل كتاب',
        'DOUV'            => 'إدارة توجيه',
        'PATENT'          => 'براءة',
        'REPORT'          => 'تقرير',
        'THESE'           => 'أطروحة',
        'HDR'             => 'تأهيل جامعي',
        'LECTURE'         => 'محاضرة',
        'UNDEFINED'       => 'غير محدد',
        'OTHER'           => 'أخرى',
        'SOFTWARE'        => 'برمجية',
        'PREPRINT'        => 'مسودة',
        'IMG'             => 'صورة',
        'VIDEO'           => 'فيديو',
        'SON'             => 'صوت',
        'MAP'             => 'خريطة',
        'DATA'            => 'بيانات',
        'CREPORT'         => 'تقرير دولي',
    ];

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['response']['docs'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $url = $this->baseUrl . '?q=' . urlencode($query) .
               '&wt=json&rows=' . $limit . '&start=0' .
               '&fl=title_s,authFullName_s,doiId_s,uri_s,producedDateY_i,abstract_s,journalTitle_s,docType_s';

        // فلتر السنة عبر producedDateY_i (سنة إنتاج الوثيقة)
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $fromYear = !empty($this->dateFilter['date_from']) ? substr((string) $this->dateFilter['date_from'], 0, 4) : '1900';
            $toYear = !empty($this->dateFilter['date_to']) ? substr((string) $this->dateFilter['date_to'], 0, 4) : date('Y');
            $url .= '&fq=producedDateY_i:[' . $fromYear . ' TO ' . $toYear . ']';
        }

        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['response']['docs'])) return [];
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $results = [];
        foreach ($data['response']['docs'] as $doc) {
            $titles = $doc['title_s'] ?? [];
            $title = is_array($titles) ? trim((string) ($titles[0] ?? '')) : trim((string) $titles);
            if ($title === '') continue;

            $authors = [];
            foreach ($doc['authFullName_s'] ?? [] as $a) {
                $name = trim((string) $a);
                if ($name !== '') $authors[] = $name;
            }

            $abstract = $doc['abstract_s'][0] ?? '';
            $docType = (string) ($doc['docType_s'] ?? '');

            $results[] = [
                'source'    => 'hal',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($doc['producedDateY_i'] ?? ''),
                'doi'       => (string) ($doc['doiId_s'] ?? ''),
                'journal'   => (string) ($doc['journalTitle_s'] ?? ''),
                'url'       => (string) ($doc['uri_s'] ?? ''),
                'abstract'  => $this->cleanText($abstract),
                'type'      => self::DOC_TYPES[$docType] ?? $docType,
            ];
        }
        return $this->applyDateFilter($results);
    }
}
