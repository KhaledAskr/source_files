<?php
/**
 * PubMed (NCBI E-utilities) API Adapter
 * - Free, requires email for polite usage
 * - Docs: https://www.ncbi.nlm.nih.gov/books/NBK25501/
 */

declare(strict_types=1);

class PubMedSource extends BaseSource
{
    protected string $name = 'pubmed';
    private string $esearch = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
    private string $esummary = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi';
    private string $efetch = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi';

    public function search(string $query, int $limit = 5): array
    {
        $email = $this->config['api_keys']['pubmed_email'] ?? '';

        // 1) البحث للحصول على PMIDs - مع فلتر تاريخ "mindate/maxdate"
        $searchQuery = $query;
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = $this->dateFilter['date_from'] ?? null;
            $to = $this->dateFilter['date_to'] ?? null;
            // لو date_to فارغة = تاريخ اليوم
            $to = !empty($to) ? $to : date('Y/m/d');
            // تحويل صيغة YYYY-MM-DD إلى YYYY/MM/DD (المطلوبة في PubMed)
            $from = !empty($from) ? str_replace('-', '/', $from) : '1900/01/01';
            $to = str_replace('-', '/', $to);

            $searchQuery .= ' AND ("' . $from . '"[Date - Publication] : "' . $to . '"[Date - Publication])';
        }

        $searchUrl = $this->esearch . '?db=pubmed&term=' . urlencode($searchQuery) .
                     '&retmax=' . $limit . '&retmode=json';
        if (!empty($email)) $searchUrl .= '&email=' . urlencode($email) . '&tool=SPC';

        $searchRes = $this->httpGet($searchUrl);
        if (isset($searchRes['error']) || !isset($searchRes['esearchresult']['idlist'])) {
            return [];
        }
        $pmids = $searchRes['esearchresult']['idlist'];
        if (empty($pmids)) return [];

        // 2) جلب ملخصات المقالات
        $sumUrl = $this->esummary . '?db=pubmed&id=' . implode(',', $pmids) . '&retmode=json';
        if (!empty($email)) $sumUrl .= '&email=' . urlencode($email) . '&tool=SPC';

        $sumRes = $this->httpGet($sumUrl);
        if (isset($sumRes['error']) || !isset($sumRes['result'])) {
            return [];
        }

        $results = [];
        foreach ($sumRes['result'] as $pmid => $item) {
            if ($pmid === 'uids') continue;
            $title = $item['title'] ?? '';
            if (empty($title)) continue;

            $authors = [];
            foreach ($item['authors'] ?? [] as $a) {
                $name = $a['name'] ?? '';
                if ($name) $authors[] = $name;
            }

            $doi = '';
            foreach ($item['articleids'] ?? [] as $idItem) {
                if (($idItem['idtype'] ?? '') === 'doi') {
                    $doi = $idItem['value'] ?? '';
                    break;
                }
            }

            $results[] = [
                'source'    => 'pubmed',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) ($item['pubdate'] ?? ''),
                'doi'       => $doi,
                'journal'   => $item['fulljournalname'] ?? ($item['source'] ?? ''),
                'url'       => 'https://pubmed.ncbi.nlm.nih.gov/' . $pmid . '/',
                'abstract'  => '',
                'pmid'      => $pmid,
                'pubtype'   => $item['pubtype'] ?? [],
            ];
        }

        // post-filtering احتياط
        return $this->applyDateFilter($results);
    }
}
