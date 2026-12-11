<?php
/**
 * Crossref API Adapter
 * - Searches academic works by title/author/query
 * - Free, no API key required (polite pool with mailto)
 * - Docs: https://api.crossref.org/swagger
 */

declare(strict_types=1);

class CrossrefSource extends BaseSource
{
    protected string $name = 'crossref';
    private string $baseUrl = 'https://api.crossref.org/works';

    public function search(string $query, int $limit = 5): array
    {
        $mailto = $this->config['api_keys']['crossref_mailto'] ?? '';
        $url = $this->baseUrl . '?query=' . urlencode($query) .
               '&rows=' . $limit .
               '&select=DOI,title,author,published-print,published-online,container-title,URL,abstract';

        // فلتر تاريخ Crossref: from-pub-date / until-pub-date
        $url .= $this->buildDateFilterQueryParams('from-pub-date', 'until-pub-date');

        if (!empty($mailto)) {
            $url .= '&mailto=' . urlencode($mailto);
        }

        $response = $this->httpGet($url);
        if (isset($response['error']) || !isset($response['message']['items'])) {
            return [];
        }

        // post-filtering للنتائج (احتياط - لأن Crossref قد يرجّع نتائج من خارج النطاق)
        $results = $this->parseResults($response, $limit);
        return $this->applyDateFilter($results);
    }

    /**
     * فحص متوازي - يرسل عدة استعلامات دفعة واحدة
     */
    public function searchBatch(array $queries, int $limit = 5): array
    {
        $mailto = $this->config['api_keys']['crossref_mailto'] ?? '';
        $urls = [];
        foreach ($queries as $query) {
            $url = $this->baseUrl . '?query=' . urlencode($query) .
                   '&rows=' . $limit .
                   '&select=DOI,title,author,published-print,published-online,container-title,URL,abstract';
            $url .= $this->buildDateFilterQueryParams('from-pub-date', 'until-pub-date');
            if (!empty($mailto)) {
                $url .= '&mailto=' . urlencode($mailto);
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
            if (!$response || isset($response['error']) || !isset($response['message']['items'])) {
                $allResults[$query] = [];
                continue;
            }
            $results = $this->parseResults($response, $limit);
            $allResults[$query] = $this->applyDateFilter($results);
        }
        return $allResults;
    }

    private function parseResults(array $response, int $limit): array
    {
        $results = [];
        foreach ($response['message']['items'] as $item) {
            $title = $item['title'][0] ?? ($item['original-title'][0] ?? '');
            if (empty($title)) continue;

            $authors = [];
            foreach ($item['author'] ?? [] as $author) {
                $name = trim(($author['given'] ?? '') . ' ' . ($author['family'] ?? ''));
                if ($name) $authors[] = $name;
            }

            $year = '';
            if (isset($item['published-print']['date-parts'][0][0])) {
                $year = (string) $item['published-print']['date-parts'][0][0];
            } elseif (isset($item['published-online']['date-parts'][0][0])) {
                $year = (string) $item['published-online']['date-parts'][0][0];
            }

            $abstract = $item['abstract'] ?? '';
            $abstract = strip_tags($abstract);
            $abstract = preg_replace('/^Abstract\s*/i', '', $abstract);

            $results[] = [
                'source'    => 'crossref',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $item['DOI'] ?? '',
                'journal'   => $item['container-title'][0] ?? '',
                'url'       => $item['URL'] ?? ('https://doi.org/' . ($item['DOI'] ?? '')),
                'abstract'  => $abstract,
                'publisher' => $item['publisher'] ?? '',
                'type'      => $item['type'] ?? '',
            ];
        }
        return $results;
    }
}
