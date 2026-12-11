<?php
/**
 * مستخرج DOI - DOI Extractor
 * - يبحث عن أنماط DOI في النص (10.xxxx/xxxx)
 * - يتحقق منها عبر Crossref API مباشرة
 * - يكشف "citation plagiarism" - الاستشهاد بمصدر غير موجود
 */

declare(strict_types=1);

class DoiExtractor
{
    private array $config;
    private $crossrefSource = null;

    // نمط DOI الرسمي من Crossref
    // https://www.crossref.org/blog/dois-and-matching-regular-expressions/
    private const DOI_PATTERN = '/\b10\.\d{4,9}\/[-._;()\/:a-z0-9]+\b/iu';

    public function __construct(array $config)
    {
        $this->config = $config;
    }

    /**
     * استخراج جميع DOIs من نص
     * يعيد: array of unique DOIs
     */
    public function extract(string $text): array
    {
        preg_match_all(self::DOI_PATTERN, $text, $matches);
        if (empty($matches[0])) return [];

        // تنظيف: إزالة العلامات النهائية الشائعة
        $dois = array_map(function($doi) {
            $doi = trim($doi, ".,;:)");
            return $doi;
        }, $matches[0]);

        return array_values(array_unique($dois));
    }

    /**
     * التحقق من DOIs عبر Crossref
     * يعيد: array of ['doi', 'valid', 'metadata' => [...]]
     */
    public function verifyBatch(array $dois): array
    {
        if (!$this->config['plagiarism']['doi_extraction']['verify_crossref'] ?? true) {
            return array_map(fn($d) => ['doi' => $d, 'valid' => null], $dois);
        }

        // تحميل Crossref source إن لم يكن محمّلاً
        if ($this->crossrefSource === null) {
            require_once __DIR__ . '/sources/crossref.php';
            $this->crossrefSource = new CrossrefSource($this->config);
        }

        $results = [];
        foreach ($dois as $doi) {
            $verified = $this->verifySingle($doi);
            $results[] = [
                'doi'      => $doi,
                'valid'    => $verified['valid'],
                'metadata' => $verified['metadata'],
            ];
        }
        return $results;
    }

    /**
     * التحقق من DOI واحد عبر Crossref
     */
    private function verifySingle(string $doi): array
    {
        $url = "https://api.crossref.org/works/" . urlencode($doi);
        $mailto = $this->config['api_keys']['crossref_mailto'] ?? '';
        if (!empty($mailto)) {
            $url .= '?mailto=' . urlencode($mailto);
        }

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_TIMEOUT        => 8,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_HTTPHEADER     => [
                'User-Agent: ' . $this->config['http']['user_agent'],
                'Accept: application/json',
            ],
        ]);
        $response = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($response === false || $httpCode !== 200) {
            return ['valid' => false, 'metadata' => null];
        }

        $data = json_decode((string) $response, true);
        if (!isset($data['message'])) {
            return ['valid' => false, 'metadata' => null];
        }

        $item = $data['message'];
        $title = $item['title'][0] ?? '';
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

        return [
            'valid' => true,
            'metadata' => [
                'source'    => 'crossref_doi',
                'title'     => $title,
                'authors'   => $authors,
                'year'      => $year,
                'doi'       => $doi,
                'journal'   => $item['container-title'][0] ?? '',
                'url'       => 'https://doi.org/' . $doi,
                'abstract'  => isset($item['abstract']) ? strip_tags($item['abstract']) : '',
                'publisher' => $item['publisher'] ?? '',
                'type'      => $item['type'] ?? '',
            ],
        ];
    }
}
