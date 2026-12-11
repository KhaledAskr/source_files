<?php
/**
 * DOAJ (Directory of Open Access Journals) Adapter
 * - Free, no API key required
 * - Docs: https://doaj.org/api/
 */

declare(strict_types=1);

class DoajSource extends BaseSource
{
    protected string $name = 'doaj';
    private string $baseUrl = 'https://www.doaj.org/api/search/articles';

    public function search(string $query, int $limit = 5): array
    {
        // DOAJ يدعم فلتر السنة في الـ query نفسه - نأخذ السنة من تاريخ كامل
        $searchQuery = $query;
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = $this->dateFilter['date_from'] ?? null;
            $to = $this->dateFilter['date_to'] ?? null;
            // استخراج السنوات من التواريخ الكاملة
            $fromYear = !empty($from) ? substr((string) $from, 0, 4) : null;
            $toYear = !empty($to) ? substr((string) $to, 0, 4) : date('Y');
            // DOAJ syntax: title:"machine learning" AND year:[2018 TO 2021]
            if (!empty($fromYear) && !empty($toYear)) {
                $searchQuery .= ' AND year:[' . $fromYear . ' TO ' . $toYear . ']';
            } elseif (!empty($fromYear)) {
                $searchQuery .= ' AND year:[' . $fromYear . ' TO 9999]';
            } elseif (!empty($toYear)) {
                $searchQuery .= ' AND year:[1900 TO ' . $toYear . ']';
            }
        }

        $url = $this->baseUrl . '/' . urlencode($searchQuery) . '?page=1&pageSize=' . $limit;
        $response = $this->httpGet($url);

        if (isset($response['error']) || !isset($response['results'])) {
            return [];
        }

        $results = [];
        foreach ($response['results'] as $entry) {
            $bib = $entry['bibjson'] ?? [];
            $title = $bib['title'] ?? '';
            if (empty($title)) continue;

            $authors = [];
            foreach ($bib['author'] ?? [] as $a) {
                $name = trim(($a['name'] ?? ''));
                if ($name) $authors[] = $name;
            }

            $year = '';
            if (isset($bib['year'])) $year = (string) $bib['year'];
            elseif (isset($bib['publication_date'])) $year = substr($bib['publication_date'], 0, 4);

            $journal = $bib['journal']['title'] ?? '';
            $doi = '';
            foreach ($bib['identifier'] ?? [] as $idItem) {
                if (($idItem['type'] ?? '') === 'doi') {
                    $doi = $idItem['id'] ?? '';
                    break;
                }
            }

            $url2 = '';
            foreach ($bib['link'] ?? [] as $link) {
                if (($link['type'] ?? '') === 'fulltext') {
                    $url2 = $link['url'] ?? '';
                    break;
                }
            }
            if (empty($url2)) {
                $url2 = $entry['id'] ?? '';
            }

            $results[] = [
                'source'    => 'doaj',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $journal,
                'url'       => $url2,
                'abstract'  => $bib['abstract'] ?? '',
                'keywords'  => $bib['keywords'] ?? [],
                'publisher' => $bib['journal']['publisher'] ?? '',
            ];
        }

        // post-filtering احتياط
        return $this->applyDateFilter($results);
    }
}
