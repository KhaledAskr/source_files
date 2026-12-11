<?php
/**
 * ERIC (Education Resources Information Center) Adapter
 * - أكبر قاعدة بيانات تربوية (1.5+ مليون سجل) - معهد دراسات التربية الأمريكي
 * - مجاني بلا مفتاح - Docs: https://eric.ed.gov/?api
 */

declare(strict_types=1);

class EricSource extends BaseSource
{
    protected string $name = 'eric';
    private string $baseUrl = 'https://api.ies.ed.gov/eric/';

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
        $url = $this->baseUrl . '?search=' . urlencode($query) .
               '&format=json&rows=' . $limit . '&fields=id,title,author,description,publicationdateyear,source';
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
            $title = trim((string) ($doc['title'] ?? ''));
            if ($title === '') continue;

            $authors = [];
            foreach ((array) ($doc['author'] ?? []) as $a) {
                $name = trim((string) $a);
                if ($name !== '') $authors[] = $name;
            }

            $id = (string) ($doc['id'] ?? '');

            $results[] = [
                'source'    => 'eric',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($doc['publicationdateyear'] ?? ''),
                'doi'       => '',
                'journal'   => (string) ($doc['source'] ?? ''),
                'url'       => $id !== '' ? 'https://eric.ed.gov/?id=' . $id : '',
                'abstract'  => $this->cleanText($doc['description'] ?? ''),
                'eric_id'   => $id,
            ];
        }
        return $this->applyDateFilter($results);
    }
}
