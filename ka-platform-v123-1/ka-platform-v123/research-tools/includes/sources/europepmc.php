<?php
/**
 * Europe PMC API Adapter
 * - قاعدة بيانات أوروبية شاملة للعلوم الحيوية والطب (34+ مليون سجل)
 * - تغطي PubMed وأكثر: برينبرينتات (bioRxiv/medRxiv)، كتب، تقارير
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/RestfulWebService
 */

declare(strict_types=1);

class EuropePmcSource extends BaseSource
{
    protected string $name = 'europepmc';
    private string $baseUrl = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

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
        // فلتر التاريخ عبر حقل FIRST_PDATE (تاريخ أول نشر)
        $q = $query;
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? $this->dateFilter['date_from'] : '1970-01-01';
            $to = !empty($this->dateFilter['date_to']) ? $this->dateFilter['date_to'] : date('Y-m-d');
            $q .= ' AND (FIRST_PDATE:[' . $from . ' TO ' . $to . '])';
        }

        // resultType=core يعيد الملخصات كاملة
        $url = $this->baseUrl . '?query=' . urlencode($q) .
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

            $doi = $item['doi'] ?? '';
            $pmid = $item['pmid'] ?? '';
            $source = $item['source'] ?? 'MED';

            // رابط أوروبا PMC الرسمي أو DOI
            $url2 = '';
            if ($pmid !== '' && $source === 'MED') {
                $url2 = 'https://europepmc.org/article/MED/' . $pmid;
            } elseif (!empty($item['id'])) {
                $url2 = 'https://europepmc.org/article/' . $source . '/' . $item['id'];
            }
            if ($url2 === '' && $doi !== '') {
                $url2 = 'https://doi.org/' . $doi;
            }

            $results[] = [
                'source'    => 'europepmc',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($item['pubYear'] ?? ''),
                'doi'       => $doi,
                'journal'   => $item['journalTitle'] ?? ($item['journalInfo']['journal']['title'] ?? ''),
                'url'       => $url2,
                'abstract'  => $this->cleanText($item['abstractText'] ?? ''),
                'cited_by'  => (int) ($item['citedByCount'] ?? 0),
                'pmid'      => $pmid,
                'pub_type'  => $item['pubTypeList']['pubType'][0]['$'] ?? '',
                'is_open_access' => ($item['isOpenAccess'] ?? 'N') === 'Y',
            ];
        }
        return $this->applyDateFilter($results);
    }
}
