<?php
/**
 * OpenAlex API Adapter
 * - Free, open scholarly database
 * - Polite pool with email in request
 * - Docs: https://docs.openalex.org/
 */

declare(strict_types=1);

class OpenAlexSource extends BaseSource
{
    protected string $name = 'openalex';
    private string $baseUrl = 'https://api.openalex.org/works';

    public function search(string $query, int $limit = 5): array
    {
        $email = $this->config['api_keys']['openalex_email'] ?? '';
        $url = $this->baseUrl . '?search=' . urlencode($query) .
               '&per-page=' . $limit .
               '&select=id,doi,title,publication_year,authorships,primary_location,abstract_inverted_index,cited_by_count,type';

        // فلتر تاريخ OpenAlex: from_publication_date / to_publication_date
        $url .= $this->buildDateFilterQueryParams('from_publication_date', 'to_publication_date');

        if (!empty($email)) {
            $url .= '&mailto=' . urlencode($email);
        }

        $response = $this->httpGet($url);
        if (isset($response['error']) || !isset($response['results'])) {
            return [];
        }
        $results = $this->parseResults($response);
        return $this->applyDateFilter($results);
    }

    /**
     * فحص متوازي - يرسل عدة استعلامات دفعة واحدة
     */
    public function searchBatch(array $queries, int $limit = 5): array
    {
        $email = $this->config['api_keys']['openalex_email'] ?? '';
        $urls = [];
        foreach ($queries as $query) {
            $url = $this->baseUrl . '?search=' . urlencode($query) .
                   '&per-page=' . $limit .
                   '&select=id,doi,title,publication_year,authorships,primary_location,abstract_inverted_index,cited_by_count,type';
            $url .= $this->buildDateFilterQueryParams('from_publication_date', 'to_publication_date');
            if (!empty($email)) {
                $url .= '&mailto=' . urlencode($email);
            }
            $urls[$query] = $url;
        }

        $batchTimeout = $this->config['http']['batch_timeout'] ?? 20;
        $responses = $this->parallelGet(array_values($urls), [], true, $batchTimeout);
        $allResults = [];
        $urlList = array_values($urls);
        $queryList = array_keys($urls);

        foreach ($urlList as $idx => $url) {
            $query = $queryList[$idx];
            $response = $responses[$url] ?? null;
            if (!$response || isset($response['error']) || !isset($response['results'])) {
                $allResults[$query] = [];
                continue;
            }
            $results = $this->parseResults($response);
            $allResults[$query] = $this->applyDateFilter($results);
        }
        return $allResults;
    }

    private function parseResults(array $response): array
    {
        $results = [];
        foreach ($response['results'] as $item) {
            $title = $item['title'] ?? '';
            if (empty($title)) continue;

            $authors = [];
            foreach ($item['authorships'] ?? [] as $authorship) {
                $name = $authorship['author']['display_name'] ?? '';
                if ($name) $authors[] = $name;
            }

            $abstract = $this->reconstructAbstract($item['abstract_inverted_index'] ?? []);

            $journal = '';
            $url2 = '';
            if (isset($item['primary_location'])) {
                $loc = $item['primary_location'];
                $journal = $loc['source']['display_name'] ?? '';
                $url2 = $loc['landing_page_url'] ?? ($loc['pdf_url'] ?? '');
            }

            $results[] = [
                'source'    => 'openalex',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($item['publication_year'] ?? ''),
                'doi'       => $item['doi'] ?? '',
                'journal'   => $journal,
                'url'       => $url2 ?: ($item['doi'] ? 'https://doi.org/' . $item['doi'] : $item['id'] ?? ''),
                'abstract'  => $abstract,
                'cited_by'  => $item['cited_by_count'] ?? 0,
                'type'      => $item['type'] ?? '',
                'openalex_id' => $item['id'] ?? '',
            ];
        }
        return $results;
    }

    /**
     * إعادة بناء النص من inverted index (تنسيق OpenAlex)
     */
    private function reconstructAbstract(array $inverted): string
    {
        if (empty($inverted)) return '';
        $positions = [];
        foreach ($inverted as $word => $indices) {
            foreach ($indices as $idx) {
                $positions[$idx] = $word;
            }
        }
        ksort($positions);
        return implode(' ', $positions);
    }
}
