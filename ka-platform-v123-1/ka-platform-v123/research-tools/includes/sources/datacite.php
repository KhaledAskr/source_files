<?php
/**
 * DataCite API Adapter
 * - سجل DOIs للبيانات البحثية والمخرجات (50+ مليون DOI)
 * - يغطي المستودعات المؤسسية والبيانات والتقارير والرسائل
 * - مجاني بلا مفتاح - Docs: https://support.datacite.org/docs/api
 */

declare(strict_types=1);

class DataCiteSource extends BaseSource
{
    protected string $name = 'datacite';
    private string $baseUrl = 'https://api.datacite.org/dois';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['data'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $url = $this->baseUrl . '?query=' . urlencode($query) .
               '&page[size]=' . $limit . '&page[number]=1';
        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['data'])) return [];
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $results = [];
        foreach ($data['data'] as $item) {
            $a = $item['attributes'] ?? [];

            // العنوان: أول عنوان من نوع Title أو أول عنصر
            $title = '';
            foreach ($a['titles'] ?? [] as $t) {
                if (!empty($t['title'])) {
                    $title = (string) $t['title'];
                    if (($t['titleType'] ?? '') === '' || ($t['titleType'] ?? '') === 'TranslatedTitle') {
                        break;
                    }
                }
            }
            if (trim($title) === '') continue;

            $authors = [];
            foreach ($a['creators'] ?? [] as $c) {
                $name = trim((string) ($c['name'] ?? ''));
                if ($name !== '') $authors[] = $name;
            }

            // الملخص: أول وصف من نوع Abstract
            $abstract = '';
            foreach ($a['descriptions'] ?? [] as $d) {
                if (($d['descriptionType'] ?? '') === 'Abstract' && !empty($d['description'])) {
                    $abstract = (string) $d['description'];
                    break;
                }
            }

            $doi = (string) ($a['doi'] ?? '');
            $type = $a['types']['resourceTypeGeneral'] ?? '';

            $results[] = [
                'source'    => 'datacite',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($a['publicationYear'] ?? ''),
                'doi'       => $doi,
                'journal'   => (string) ($a['publisher'] ?? ''),
                'url'       => (string) ($a['url'] ?? ($doi !== '' ? 'https://doi.org/' . $doi : '')),
                'abstract'  => $this->cleanText($abstract),
                'type'      => is_array($type) ? '' : $type,
                'cited_by'  => (int) ($a['citationCount'] ?? 0),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
