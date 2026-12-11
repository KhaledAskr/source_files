<?php
/**
 * OpenAIRE API Adapter
 * - بنية تحتية أوروبية للبحث العلمي المفتوح (100+ مليون مخرجات بحثية)
 * - تجمّع من مستودعات المؤسسات ومشاريع الاتحاد الأوروبي (Horizon)
 * - مجاني بلا مفتاح - Docs: https://develop.openaire.eu/
 */

declare(strict_types=1);

class OpenAireSource extends BaseSource
{
    protected string $name = 'openaire';
    private string $baseUrl = 'https://api.openaire.eu/search/publications';

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error'])) {
            return [];
        }
        return $this->parseResults($response);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        $url = $this->baseUrl . '?keywords=' . urlencode($query) .
               '&format=json&size=' . $limit . '&page=1';

        // فلتر تاريخ القبول في OpenAIRE
        $url .= $this->buildDateFilterQueryParams('fromDateAccepted', 'toDateAccepted');

        return ['url' => $url, 'headers' => []];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data)) return [];
        return $this->parseResults($data);
    }

    private function parseResults(array $data): array
    {
        $entries = $data['response']['results']['result'] ?? null;
        if (!is_array($entries)) return [];

        $results = [];
        foreach ($entries as $entry) {
            $res = $entry['metadata']['oaf:entity']['oaf:result'] ?? null;
            if (!is_array($res)) continue;

            // العنوان الرئيسي: title[] مع classid = "main title" وإلا الأول
            $title = '';
            foreach ($res['title'] ?? [] as $t) {
                if (($t['@classid'] ?? '') === 'main title' && !empty($t['$'])) {
                    $title = (string) $t['$'];
                    break;
                }
            }
            if ($title === '') {
                $title = (string) ($res['title'][0]['$'] ?? '');
            }
            if ($title === '') continue;

            $authors = [];
            foreach ($res['creator'] ?? [] as $c) {
                $name = trim((string) ($c['$'] ?? ''));
                if ($name !== '') $authors[] = $name;
            }

            // DOI من قائمة pid
            $doi = '';
            foreach ($res['pid'] ?? [] as $p) {
                if (($p['@classid'] ?? '') === 'doi' && !empty($p['$'])) {
                    $doi = (string) $p['$'];
                    break;
                }
            }

            // الوصف (الملخص) قد يكون قائمة سلاسل أو غائباً
            $abstract = '';
            if (isset($res['description'])) {
                $descs = $res['description'];
                if (is_array($descs)) {
                    $abstract = (string) ($descs[0]['$'] ?? ($descs[0] ?? ''));
                } else {
                    $abstract = (string) $descs;
                }
            }

            $year = '';
            if (isset($res['dateofacceptance']['$'])) {
                $year = (string) $res['dateofacceptance']['$'];
            }

            // الرابط: DOI أولاً، وإلا أول webresource من النسخ المتاحة (children.instance)
            $url2 = $doi !== '' ? 'https://doi.org/' . $doi : '';
            if ($url2 === '') {
                $inst = $res['children']['instance'] ?? [];
                if (is_array($inst)) {
                    foreach ($inst as $childInst) {
                        $wr = $childInst['webresource']['url']['$'] ?? null;
                        if (is_string($wr) && $wr !== '') {
                            $url2 = $wr;
                            break;
                        }
                    }
                }
            }

            $results[] = [
                'source'    => 'openaire',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => '',
                'url'       => $url2,
                'abstract'  => $this->cleanText($abstract),
                'openaire_id' => $entry['header']['dri:objIdentifier']['$'] ?? '',
                'access_right' => $res['bestaccessright']['@classname'] ?? '',
            ];
        }
        return $this->applyDateFilter($results);
    }
}
