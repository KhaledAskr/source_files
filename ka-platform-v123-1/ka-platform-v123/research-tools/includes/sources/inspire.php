<?php
/**
 * INSPIRE-HEP API Adapter
 * - قاعدة بيانات فيزياء الطاقة العالية والفيزياء الفلكية (3+ مليون)
 * - كانت CERN فينلاب (invenio) - مجاني بلا مفتاح
 * - Docs: https://github.com/inspirehep/rest-api-doc
 */

declare(strict_types=1);

class InspireHepSource extends BaseSource
{
    protected string $name = 'inspire';
    private string $baseUrl = 'https://inspirehep.net/api/literature';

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
        $url = $this->baseUrl . '?q=' . urlencode($query) .
               '&size=' . $limit . '&page=1' .
               '&fields=titles,authors,dois,abstracts,publication_info,preprint_date,earliest_date,document_type,citation_count,control_number';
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

            $title = trim((string) ($md['titles'][0]['title'] ?? ''));
            if ($title === '') continue;

            $authors = [];
            foreach ($md['authors'] ?? [] as $a) {
                $name = trim((string) ($a['full_name'] ?? ''));
                if ($name !== '') $authors[] = $name;
                if (count($authors) >= 10) break;
            }

            $doi = (string) ($md['dois'][0]['value'] ?? '');

            $year = '';
            $journal = '';
            if (!empty($md['publication_info'][0])) {
                $pi = $md['publication_info'][0];
                $year = (string) ($pi['year'] ?? '');
                $journal = (string) ($pi['journal_title'] ?? '');
            }
            if ($year === '' && !empty($md['preprint_date'])) {
                $year = substr((string) $md['preprint_date'], 0, 4);
            }
            if ($year === '' && !empty($md['earliest_date'])) {
                $year = substr((string) $md['earliest_date'], 0, 4);
            }

            $recid = (string) ($md['control_number'] ?? '');
            $docType = $md['document_type'][0] ?? '';

            $results[] = [
                'source'    => 'inspire',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $journal,
                'url'       => $recid !== '' ? 'https://inspirehep.net/literature/' . $recid : ($doi !== '' ? 'https://doi.org/' . $doi : ''),
                'abstract'  => $this->cleanText((string) ($md['abstracts'][0]['value'] ?? '')),
                'cited_by'  => (int) ($md['citation_count'] ?? 0),
                'type'      => is_array($docType) ? implode(', ', $docType) : (string) $docType,
            ];
        }
        return $this->applyDateFilter($results);
    }
}
