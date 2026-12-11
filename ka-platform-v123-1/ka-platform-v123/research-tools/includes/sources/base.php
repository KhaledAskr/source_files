<?php
/**
 * Base Source Adapter - الفئة الأساسية لجميع محولات المصادر العلمية
 */

declare(strict_types=1);

abstract class BaseSource
{
    protected array $config;
    protected string $name = 'unknown';
    protected ?array $dateFilter = null;

    public function __construct(array $config)
    {
        $this->config = $config;
        $this->dateFilter = $config['date_filter'] ?? null;
    }

    /**
     * البحث عن نص في المصدر
     * يعيد array من النتائج [
     *   ['title', 'authors' => [], 'year', 'doi', 'journal', 'url', 'abstract']
     * ]
     */
    abstract public function search(string $query, int $limit = 5): array;

    public function getName(): string
    {
        return $this->name;
    }

    /**
     * تطبيع السنة - يستخرج آخر 4 أرقام من تاريخ
     * مثال: "2020-05-15" → 2020، "2020" → 2020
     */
    protected function normalizeYear(string $year): ?int
    {
        $year = trim($year);
        if (empty($year)) return null;
        // لو كانت تاريخ كامل، نأخذ أول 4 أرقام
        if (preg_match('/(19|20)\d{2}/', $year, $m)) {
            return (int) $m[0];
        }
        // محاولة parse كرقم
        $int = (int) $year;
        if ($int >= 1900 && $int <= 2100) return $int;
        return null;
    }

    /**
     * التحقق من أن السنة ضمن الفلتر الزمني
     * يدعم تاريخ كامل (YYYY-MM-DD) في الفلتر
     */
    protected function isWithinDateRange(?int $year): bool
    {
        // لو ما فيش فلتر → نسمح بكل شيء
        if (!$this->dateFilter || empty($this->dateFilter['enabled'])) {
            return true;
        }
        // لو السنة غير معروفة:
        // - في inclusive=true: نسمح بها (لأنها قد تكون قبل/بعد التاريخ المحدد)
        // - في inclusive=false: نرفضها
        if ($year === null) {
            return (bool) ($this->dateFilter['inclusive'] ?? true);
        }
        $fromYear = null;
        $toYear = null;
        // استخراج السنة من date_from/date_to
        if (!empty($this->dateFilter['date_from'])) {
            $fromYear = $this->normalizeYear($this->dateFilter['date_from']);
        }
        if (!empty($this->dateFilter['date_to'])) {
            $toYear = $this->normalizeYear($this->dateFilter['date_to']);
        }
        // لو date_to فارغة = "حتى تاريخ الفحص" = الآن
        if ($toYear === null) {
            $toYear = (int) date('Y');
        }
        if ($fromYear !== null && $year < $fromYear) return false;
        if ($year > $toYear) return false;
        return true;
    }

    /**
     * يطبّق الفلتر الزمني على قائمة نتائج
     */
    protected function applyDateFilter(array $results): array
    {
        if (!$this->dateFilter || empty($this->dateFilter['enabled'])) {
            return $results;
        }
        $filtered = [];
        foreach ($results as $r) {
            $year = $this->normalizeYear($r['year'] ?? '');
            if ($this->isWithinDateRange($year)) {
                $filtered[] = $r;
            }
        }
        return $filtered;
    }

    /**
     * يبني معلمات الـ query للفلتر الزمني - يعيد سلسلة URL
     * مثال: "&from-pub-date=2020-01-01&until-pub-date=2021-08-31"
     * لو date_to فارغة = "حتى تاريخ الفحص" = التاريخ الحالي
     */
    protected function buildDateFilterQueryParams(string $fromParam, string $toParam): string
    {
        if (!$this->dateFilter || empty($this->dateFilter['enabled'])) return '';
        $params = '';
        $from = $this->dateFilter['date_from'] ?? null;
        $to = $this->dateFilter['date_to'] ?? null;
        // لو date_to فارغة = تاريخ اليوم
        if (empty($to)) {
            $to = date('Y-m-d');
        }
        if (!empty($from)) {
            $params .= '&' . $fromParam . '=' . urlencode((string) $from);
        }
        if (!empty($to)) {
            $params .= '&' . $toParam . '=' . urlencode((string) $to);
        }
        return $params;
    }

    /**
     * HTTP GET مع تخزين مؤقت
     */
    protected function httpGet(string $url, array $headers = [], bool $useCache = true): array
    {
        $cacheKey = md5($url . serialize($headers));
        $cacheFile = $this->config['http']['cache_dir'] . $cacheKey . '.json';

        // التأكد من وجود مجلد الكاش
        if (!is_dir($this->config['http']['cache_dir'])) {
            @mkdir($this->config['http']['cache_dir'], 0755, true);
        }

        if ($useCache && $this->config['http']['cache_enabled'] && file_exists($cacheFile)) {
            $age = time() - filemtime($cacheFile);
            if ($age < $this->config['http']['cache_ttl']) {
                $cached = json_decode((string) file_get_contents($cacheFile), true);
                return $cached ?: [];
            }
        }

        $ch = curl_init($url);
        if ($ch === false) {
            return ['error' => 'curl_init_failed'];
        }
        $defaultHeaders = [
            'User-Agent: ' . $this->config['http']['user_agent'],
            'Accept: application/json',
        ];
        $timeout = $this->config['http']['timeout'] ?? 6;
        $connectTimeout = $this->config['http']['connect_timeout'] ?? 4;
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS      => 3,
            CURLOPT_TIMEOUT        => $timeout,
            CURLOPT_CONNECTTIMEOUT => $connectTimeout,
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_SSL_VERIFYHOST => false,
            CURLOPT_HTTPHEADER     => array_merge($defaultHeaders, $headers),
            CURLOPT_NOSIGNAL       => 1,
            CURLOPT_DNS_CACHE_TIMEOUT => 60,
        ]);
        $response = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        $errno = curl_errno($ch);
        curl_close($ch);

        // التعامل مع انقطاع الشبكة / انتهاء المهلة - يعيد مصفوفة خطأ بدلاً من تعطل النظام
        if ($response === false) {
            return ['error' => $error, 'errno' => $errno, 'http_code' => 0];
        }

        $data = json_decode((string) $response, true);
        if (json_last_error() !== JSON_ERROR_NONE) {
            return ['error' => 'invalid_json: ' . json_last_error_msg(), 'http_code' => $httpCode, 'raw' => $response];
        }

        if ($useCache && $this->config['http']['cache_enabled'] && $httpCode === 200) {
            @file_put_contents($cacheFile, json_encode($data, JSON_PRETTY_PRINT));
        }
        return $data ?: [];
    }

    /**
     * HTTP POST
     */
    protected function httpPost(string $url, $data, array $headers = []): array
    {
        $ch = curl_init($url);
        $defaultHeaders = [
            'User-Agent: ' . $this->config['http']['user_agent'],
            'Accept: application/json',
            'Content-Type: application/json',
        ];
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_TIMEOUT        => $this->config['http']['timeout'],
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => is_string($data) ? $data : json_encode($data),
            CURLOPT_HTTPHEADER     => array_merge($defaultHeaders, $headers),
        ]);
        $response = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($response === false) return ['error' => 'curl_error'];
        return json_decode((string) $response, true) ?: ['raw' => $response, 'http_code' => $httpCode];
    }

    /**
     * استخراج أول N كلمات من النص كاستعلام
     */
    protected function buildQuery(string $text, int $words = 12): string
    {
        $text = preg_replace('/\s+/', ' ', trim($text));
        $tokens = explode(' ', $text);
        $tokens = array_slice($tokens, 0, $words);
        return implode(' ', $tokens);
    }

    /**
     * بحث متوازي - يرسل عدة طلبات دفعة واحدة (cURL multi)
     * مع حد زمني صارم لكل الدفعة (default 30s)
     *
     * @param array $urls        قائمة URLs للجلب المتوازي
     * @param array $headers     headers مشتركة
     * @param bool $useCache     استخدام الكاش
     * @param int $batchTimeout الحد الزمني الكلي بالثواني
     * @return array             [url => response_data]
     */
    protected function parallelGet(array $urls, array $headers = [], bool $useCache = true, int $batchTimeout = 30): array
    {
        if (empty($urls)) return [];

        $results = [];
        $pendingUrls = [];
        $chHandles = [];

        // التأكد من وجود مجلد الكاش
        if (!is_dir($this->config['http']['cache_dir'])) {
            @mkdir($this->config['http']['cache_dir'], 0755, true);
        }

        // 1) التحقق من الكاش أولاً
        foreach ($urls as $idx => $url) {
            $cacheKey = md5($url . serialize($headers));
            $cacheFile = $this->config['http']['cache_dir'] . $cacheKey . '.json';

            if ($useCache && $this->config['http']['cache_enabled'] && file_exists($cacheFile)) {
                $age = time() - filemtime($cacheFile);
                if ($age < $this->config['http']['cache_ttl']) {
                    $cached = json_decode((string) file_get_contents($cacheFile), true);
                    if ($cached !== null) {
                        $results[$url] = $cached;
                        continue;
                    }
                }
            }
            $pendingUrls[$url] = true;
        }

        if (empty($pendingUrls)) {
            return $results;
        }

        // 2) تنفيذ cURL multi للطلبات المتبقية
        $mh = curl_multi_init();
        $defaultHeaders = [
            'User-Agent: ' . $this->config['http']['user_agent'],
            'Accept: application/json',
        ];
        $allHeaders = array_merge($defaultHeaders, $headers);

        foreach (array_keys($pendingUrls) as $url) {
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => true,
                CURLOPT_MAXREDIRS      => 3,
                CURLOPT_TIMEOUT        => min($this->config['http']['timeout'], $batchTimeout),
                CURLOPT_CONNECTTIMEOUT => $this->config['http']['connect_timeout'],
                CURLOPT_SSL_VERIFYPEER => false,
                CURLOPT_SSL_VERIFYHOST => false,
                CURLOPT_HTTPHEADER     => $allHeaders,
                CURLOPT_NOSIGNAL       => 1,
            ]);
            curl_multi_add_handle($mh, $ch);
            $chHandles[(int) $ch] = ['url' => $url, 'handle' => $ch];
        }

        // 3) تنفيذ الطلبات مع حد زمني صارم
        $startTime = microtime(true);
        $maxTime = (float) $batchTimeout;
        $active = null;
        do {
            $status = curl_multi_exec($mh, $active);
            if ($status !== CURLM_OK) break;
            // التحقق من المهلة الكلية
            $elapsed = microtime(true) - $startTime;
            if ($elapsed >= $maxTime) {
                // تجاوزنا المهلة - ألغِ الطلبات المتبقية
                break;
            }
            if (curl_multi_select($mh, 0.5) === -1) usleep(1000);
        } while ($active > 0);

        // 4) جمع النتائج
        foreach ($chHandles as $info) {
            $ch = $info['handle'];
            $url = $info['url'];
            $response = curl_multi_getcontent($ch);
            $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $error = curl_error($ch);
            $errno = curl_errno($ch);

            if ($response === false || $httpCode === 0) {
                $results[$url] = ['error' => $error ?: 'timeout', 'errno' => $errno, 'http_code' => 0];
            } else {
                $data = json_decode((string) $response, true);
                if (json_last_error() !== JSON_ERROR_NONE) {
                    $results[$url] = ['error' => 'invalid_json', 'http_code' => $httpCode, 'raw' => $response];
                } else {
                    $results[$url] = $data ?: [];

                    // حفظ في الكاش
                    if ($this->config['http']['cache_enabled'] && $httpCode === 200) {
                        $cacheKey = md5($url . serialize($headers));
                        $cacheFile = $this->config['http']['cache_dir'] . $cacheKey . '.json';
                        @file_put_contents($cacheFile, json_encode($data, JSON_PRETTY_PRINT));
                    }
                }
            }
            curl_multi_remove_handle($mh, $ch);
            curl_close($ch);
        }

        curl_multi_close($mh);
        return $results;
    }
}
