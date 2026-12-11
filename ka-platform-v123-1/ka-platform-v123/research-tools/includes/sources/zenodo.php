<?php
/**
 * Zenodo API Adapter
 * - مستودع مفتوح متعدد التخصصات (EOSC/CERN): بحوث، بيانات، تقارير، رسائل
 * - 4+ ملايين سجل - مجاني بلا مفتاح
 * - Docs: https://developers.zenodo.org/
 */

declare(strict_types=1);

class ZenodoSource extends BaseSource
{
    protected string $name = 'zenodo';
    private string $baseUrl = 'https://zenodo.org/api/records';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['hits']['hits'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $q = $query;
        // فلتر تاريخ النشر داخل استعلام Zenodo
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? $this->dateFilter['date_from'] : '1970-01-01';
            $to = !empty($this->dateFilter['date_to']) ? $this->dateFilter['date_to'] : date('Y-m-d');
            $q .= ' AND publication_date:[' . $from . ' TO ' . $to . ']';
        }

        $url = $this->baseUrl . '?q=' . urlencode($q) .
               '&size=' . $limit . '&sort=bestmatch&page=1';
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['hits']['hits'])) return [];
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $results = [];
        foreach ($data['hits']['hits'] as $hit) {
            $md = $hit['metadata'] ?? [];
            $title = $md['title'] ?? '';
            if (empty($title)) continue;

            $authors = [];
            foreach ($md['creators'] ?? [] as $c) {
                $name = trim((string) ($c['name'] ?? ''));
                if ($name !== '') $authors[] = $name;
            }

            $year = '';
            if (!empty($md['publication_date'])) {
                $year = substr((string) $md['publication_date'], 0, 4);
            }

            $doi = (string) ($hit['doi'] ?? ($md['doi'] ?? ''));
            $type = $md['resource_type']['type'] ?? '';

            $results[] = [
                'source'    => 'zenodo',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $md['journal']['title'] ?? '',
                'url'       => !empty($hit['links']['self_html'])
                    ? $hit['links']['self_html']
                    : ($doi !== '' ? 'https://doi.org/' . $doi : ''),
                'abstract'  => $this->cleanText($md['description'] ?? ''),
                'type'      => $type,
                'zenodo_id' => (string) ($hit['id'] ?? ''),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
