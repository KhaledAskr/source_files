<?php
/**
 * Scopus Search API Adapter (Elsevier)
 * - أكبر قاعدة استشهادات وملخصات في العالم (94+ مليون سجل) — مرجع المؤسسات
 * - يتطلب مفتاح API من بوابة Elsevier المطورة + صلاحية مؤسسية غالباً:
 *   https://dev.elsevier.com/ (أنشئ مفتاحاً ثم فعّل IP الخاص بالسيرفر)
 * - التفعيل تلقائي: المصدر يعمل فور إضافة المفتاح (config أو اللوحة أو env)
 * - الصلاحية المؤسسية (اختياري): أضف Institutional Token من مكتبة الجامعة
 *   في api_keys['scopus_insttoken'] ليُرسل مع كل طلب (X-ELS-Insttoken) —
 *   يفتح حقول الملخص الكامل وبيانات المؤلفين المشروط باشتراك المؤسسة.
 * - ملاحظة: عرض STANDARD لا يتضمن الملخصات (يحتاج عرض COMPLETE بصلاحية
 *   كاملة)، لذا تتم المطابقة على العنوان — كافٍ لكشف تطابقات العناوين.
 */

declare(strict_types=1);

class ScopusSource extends BaseSource
{
    protected string $name = 'scopus';
    private string $baseUrl = 'https://api.elsevier.com/content/search/scopus';

    /** 🔑 مصدر بمفتاح: غير متاح إلا عند وجود المفتاح (تخطٍّ صريح بلا طلب) */
    public function isAvailable(): bool
    {
        return (string) ($this->config['api_keys']['scopus'] ?? '') !== '';
    }

    public function search(string $query, int $limit = 5): array
    {
        $req = $this->buildSearchRequest($query, $limit);
        if ($req === null) return [];
        $response = $this->httpGet($req['url'], $req['headers'] ?? []);
        if (isset($response['error']) || empty($response['search-results']['entry'])) {
            return [];
        }
        return $this->parseResults($response['search-results']['entry']);
    }

    public function buildSearchRequest(string $query, int $limit = 5): ?array
    {
        // بلا مفتاح: المصدر غير قابل للاستخدام
        $apiKey = (string) ($this->config['api_keys']['scopus'] ?? '');
        if ($apiKey === '') {
            return null;
        }

        // TITLE-ABS-KEY = بحث في العنوان والملخص والكلمات المفتاحية (نطاق Scopus الافتراضي للنص)
        $q = 'TITLE-ABS-KEY(' . $query . ')';

        // فلتر التاريخ عبر PUBYEAR (سنة النشر في Scopus)
        if ($this->dateFilter && !empty($this->dateFilter['enabled'])) {
            $from = !empty($this->dateFilter['date_from']) ? substr((string) $this->dateFilter['date_from'], 0, 4) : '1900';
            $to = !empty($this->dateFilter['date_to']) ? substr((string) $this->dateFilter['date_to'], 0, 4) : date('Y');
            $q .= ' AND PUBYEAR > ' . ((int) $from - 1) . ' AND PUBYEAR < ' . ((int) $to + 1);
        }

        $url = $this->baseUrl . '?query=' . urlencode($q) . '&count=' . $limit . '&start=0';

        // X-ELS-APIKey إلزامي؛ X-ELS-Insttoken اختياري (صلاحية مؤسسية)
        // يُطلب عادة من مكتبة الجامعة ويرتبط بنطاق IP المؤسسة
        $headers = ['X-ELS-APIKey: ' . $apiKey, 'Accept: application/json'];
        $insttoken = trim((string) ($this->config['api_keys']['scopus_insttoken'] ?? ''));
        if ($insttoken !== '') {
            $headers[] = 'X-ELS-Insttoken: ' . $insttoken;
        }
        return ['url' => $url, 'headers' => $headers];
    }

    public function parseSearchResponse(string $rawBody, int $httpCode, string $query = '', int $limit = 5): array
    {
        $data = json_decode($rawBody, true);
        if (!is_array($data) || empty($data['search-results']['entry'])) return [];
        return $this->parseResults($data['search-results']['entry']);
    }

    private function parseResults(array $entries): array
    {
        $results = [];
        foreach ($entries as $item) {
            $title = $this->cleanText((string) ($item['dc:title'] ?? ''));
            if ($title === '') continue;

            // dc:creator مؤلف واحد (الأساسي)؛ dc:creator بالجمع يحتاج جلب السجل كاملاً
            $authors = [];
            $creator = trim((string) ($item['dc:creator'] ?? ''));
            if ($creator !== '') $authors[] = $creator;

            $doi = strtolower((string) ($item['prism:doi'] ?? ''));

            $url2 = '';
            foreach ((array) ($item['link'] ?? []) as $l) {
                if (is_array($l) && (($l['@ref'] ?? '') === 'scopus')) {
                    $url2 = (string) ($l['@href'] ?? '');
                    break;
                }
            }
            if ($url2 === '' && $doi !== '') {
                $url2 = 'https://doi.org/' . $doi;
            }

            // التاريخ: prism:coverDate أو أي حقل تاريخ آخر (YYYY-MM-DD)
            $year = $this->normalizeYear(
                (string) ($item['prism:coverDate'] ?? ($item['prism:publicationDate'] ?? ($item['pubdate'] ?? '')))
            ) ?? '';

            $results[] = [
                'source'    => 'scopus',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => (string) $year,
                'doi'       => $doi,
                'journal'   => (string) ($item['prism:publicationName'] ?? ''),
                'url'       => $url2,
                'abstract'  => $this->cleanText((string) ($item['dc:description'] ?? '')),
                'cited_by'  => (int) ($item['citedby-count'] ?? 0),
            ];
        }
        return $this->applyDateFilter($results);
    }
}
