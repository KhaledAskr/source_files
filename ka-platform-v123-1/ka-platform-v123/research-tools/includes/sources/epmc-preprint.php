<?php
/**
 * Europe PMC Preprint Base - الفئة الأساسية لمحولات مستودعات البرينبرينت
 *
 * لماذا هذه الفئة؟
 * - مستودعات مثل bioRxiv وmedRxiv لا توفر واجهة بحث نصي عامة
 *   (واجهتها api.biorxiv.org تعمل بالتواريخ/DOI فقط)، وواجهات أخرى
 *   مثل ChemRxiv المباشرة محجوبة خلف Cloudflare على الاستضافات السحابية.
 * - الحل الموثق: فهرس البرينبرينت المفتوح في Europe PMC (SRC:PPR)
 *   الذي يفهرس هذه المستودعات مع ملخصات كاملة عبر حقل PUBLISHER،
 *   ويوفر بحثاً نصياً حقيقياً بلا مفتاح (تم التحقق عملياً).
 *   مثال: SRC:PPR AND PUBLISHER:"bioRxiv" AND <استعلام>
 * - كل فئة ابنة تخصص المصدر لخدمة برينبرينت واحدة، وبذلك يحصل كل
 *   مستودع على حصته الكاملة من النتائج (بدل أن تُزاح برينبرينتات
 *   المقالات المنشورة في نتائج europepmc العامة).
 *
 * Docs: https://europepmc.org/RestfulWebService (Preprints: SRC:PPR)
 */

declare(strict_types=1);

abstract class EuropePmcPreprintSource extends BaseSource
{
    protected string $epmcBaseUrl = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

    /** اسم المستودع كما يظهر في حقل PUBLISHER بفهرس Europe PMC للبرينبرينتات */
    abstract protected function epmcPublisher(): string;

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['resultList']['result'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $query = trim($query);
        if ($query === '') return null;

        // قصر البحث على برينبرينتات هذا المستودع فقط (تم التحقق من الصياغة عملياً)
        $q = 'SRC:PPR AND PUBLISHER:"' . $this->epmcPublisher() . '" AND (' . $query . ')';

        // فلتر التاريخ عبر FIRST_PDATE (تاريخ أول نشر/إيداع البرينبرينت)
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? $this->dateFilter['date_from'] : '1990-01-01';
            $to = !empty($this->dateFilter['date_to']) ? $this->dateFilter['date_to'] : date('Y-m-d');
            $q .= ' AND (FIRST_PDATE:[' . $from . ' TO ' . $to . '])';
        }

        // resultType=core يعيد الملخصات كاملة (لازم لحساب التشابه)
        $url = $this->epmcBaseUrl . '?query=' . urlencode($q) .
               '&format=json&pageSize=' . $limit . '&page=1&resultType=core';
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['resultList']['result'])) {
            return [];
        }
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $results = [];
        foreach ($data['resultList']['result'] as $item) {
            $title = $item['title'] ?? '';
            if (empty($title)) continue;

            // authorString بصيغة "Smith J, Doe A." → مصفوفة
            $authors = [];
            if (!empty($item['authorString'])) {
                foreach (explode(',', $item['authorString']) as $a) {
                    $a = trim($a);
                    if ($a !== '') $authors[] = $a;
                }
            }

            $doi = (string) ($item['doi'] ?? '');
            $pprId = (string) ($item['id'] ?? '');

            // رابط صفحة البرينبرينت في Europe PMC أو رابط DOI
            $url2 = $pprId !== ''
                ? 'https://europepmc.org/article/PPR/' . $pprId
                : ($doi !== '' ? 'https://doi.org/' . $doi : '');

            $results[] = [
                'source'    => $this->name,
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($item['pubYear'] ?? ''),
                'doi'       => $doi,
                'journal'   => $item['bookOrReportDetails']['publisher'] ?? $this->epmcPublisher(),
                'url'       => $url2,
                'abstract'  => $this->cleanText($item['abstractText'] ?? ''),
                'type'      => 'preprint',
                'preprint_server' => $this->epmcPublisher(),
                'cited_by'  => (int) ($item['citedByCount'] ?? 0),
                'is_open_access' => ($item['isOpenAccess'] ?? 'N') === 'Y',
            ];
        }
        return $this->applyDateFilter($results);
    }
}
