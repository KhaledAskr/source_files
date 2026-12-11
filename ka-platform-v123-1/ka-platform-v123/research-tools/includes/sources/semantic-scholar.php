<?php
/**
 * Semantic Scholar API Adapter
 * - Free API, no key required (rate limit 100/5min)
 * - Docs: https://api.semanticscholar.org/api-docs/
 */

declare(strict_types=1);

class SemanticScholarSource extends BaseSource
{
    protected string $name = 'semantic_scholar';
    private string $baseUrl = 'https://api.semanticscholar.org/graph/v1/paper/search';

    public function search(string $query, int $limit = 5): array
    {
        $fields = 'title,authors,year,externalIds,journal,abstract,url,citationCount,openAccessPdf,venue,publicationDate';
        $url = $this->baseUrl . '?query=' . urlencode($query) .
               '&limit=' . $limit .
               '&fields=' . $fields;

        // Semantic Scholar يدعم year=YYYY-YYYY للنطاق
        // لو date_to فارغة = "حتى تاريخ الفحص" = الآن
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = $this->dateFilter['date_from'] ?? null;
            $to = $this->dateFilter['date_to'] ?? null;
            // استخراج السنوات من التواريخ الكاملة
            $fromYear = !empty($from) ? substr((string) $from, 0, 4) : null;
            $toYear = !empty($to) ? substr((string) $to, 0, 4) : date('Y');
            if (!empty($fromYear) && !empty($toYear)) {
                $url .= '&year=' . urlencode($fromYear . '-' . $toYear);
            } elseif (!empty($fromYear)) {
                $url .= '&year=' . urlencode($fromYear . '-');
            } elseif (!empty($toYear)) {
                $url .= '&year=' . urlencode('-' . $toYear);
            }
        }

        $headers = [];
        $apiKey = $this->config['api_keys']['semantic_scholar'] ?? '';
        if (!empty($apiKey)) {
            $headers[] = 'x-api-key: ' . $apiKey;
        }

        $response = $this->httpGet($url, $headers);
        if (isset($response['error']) || !isset($response['data'])) {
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
        $fields = 'title,authors,year,externalIds,journal,abstract,url,citationCount,openAccessPdf,venue,publicationDate';
        $headers = [];
        $apiKey = $this->config['api_keys']['semantic_scholar'] ?? '';
        if (!empty($apiKey)) {
            $headers[] = 'x-api-key: ' . $apiKey;
        }

        $urls = [];
        foreach ($queries as $query) {
            $url = $this->baseUrl . '?query=' . urlencode($query) .
                   '&limit=' . $limit .
                   '&fields=' . $fields;
            if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
                $from = $this->dateFilter['date_from'] ?? null;
                $to = $this->dateFilter['date_to'] ?? null;
                $fromYear = !empty($from) ? substr((string) $from, 0, 4) : null;
                $toYear = !empty($to) ? substr((string) $to, 0, 4) : date('Y');
                if (!empty($fromYear) && !empty($toYear)) {
                    $url .= '&year=' . urlencode($fromYear . '-' . $toYear);
                } elseif (!empty($fromYear)) {
                    $url .= '&year=' . urlencode($fromYear . '-');
                } elseif (!empty($toYear)) {
                    $url .= '&year=' . urlencode('-' . $toYear);
                }
            }
            $urls[$query] = $url;
        }

        $batchTimeout = $this->config['http']['batch_timeout'] ?? 20;
        $responses = $this->parallelGet(array_values($urls), $headers, true, $batchTimeout);
        $allResults = [];
        $urlList = array_values($urls);
        $queryList = array_keys($urls);

        foreach ($urlList as $idx => $url) {
            $query = $queryList[$idx];
            $response = $responses[$url] ?? null;
            if (!$response || isset($response['error']) || !isset($response['data'])) {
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
        foreach ($response['data'] as $item) {
            $title = $item['title'] ?? '';
            if (empty($title)) continue;

            $authors = [];
            foreach ($item['authors'] ?? [] as $author) {
                $name = $author['name'] ?? '';
                if ($name) $authors[] = $name;
            }

            $doi = $item['externalIds']['DOI'] ?? '';
            $url2 = $item['url'] ?? ($doi ? 'https://doi.org/' . $doi : '');
            $pdfUrl = $item['openAccessPdf']['url'] ?? '';

            $results[] = [
                'source'    => 'semantic_scholar',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($item['year'] ?? ''),
                'doi'       => $doi,
                'journal'   => $item['venue'] ?? ($item['journal'] ?? ''),
                'url'       => $url2,
                'pdf_url'   => $pdfUrl,
                'abstract'  => $item['abstract'] ?? '',
                'cited_by'  => $item['citationCount'] ?? 0,
                'paper_id'  => $item['paperId'] ?? '',
            ];
        }
        return $results;
    }
}
