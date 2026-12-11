<?php
/**
 * 🤖 عميل مزود الذكاء الاصطناعي المشترك — Shared AI provider client (KaAI)
 * ==================================================================
 * يستخدمه paraphrase.php و diagnostics.php بدل أن يكرّر كلٌّ منهما بناء
 * الطلب وتحليل الأخطاء. مسؤوليته:
 *
 *   1) بناء الطلب وإرساله لمزود واحد (Gemini / Groq / OpenAI أو أي نقطة
 *      متوافقة عبر ai_api.base_url) — بنية الطلب نفسها السابقة بالحرف.
 *   2) 🚦 تصنيف الردّ بدقة: خطأ 429 ليس نوعاً واحداً. Google يرفق في جسم
 *      الردّ تفاصيل بنيوية (QuotaFailure + RetryInfo) تُميّز:
 *         rate_minute   حدّ في الدقيقة (طلبات أو رموز) → يُحلّ بالانتظار قليلاً
 *         rate_day      الحصة اليومية استُنفدت      → الانتظار القصير بلا فائدة
 *         billing       حساب/فوترة                  → يُحلّ من لوحة المزود
 *         rate_unknown  429 بلا تفاصيل              → انتظار محدود ثم توقف نظيف
 *      إضافة إلى: auth / location / precondition / model / bad_request /
 *      server / network / timeout / ssl / empty / blocked.
 *   3) ⏳ سياسة إعادة موحّدة: احترام التأخير الذي يحدده المزود (RetryInfo
 *      .retryDelay أو ترويسة Retry-After) ضمن ميزانية انتظار للمعالجة كلها،
 *      وبلا قصف المزود عند الأخطاء التي لا تفيد فيها الإعادة (الحصة
 *      اليومية/الفوترة/المفتاح/الموقع).
 *   4) 🐢 تنظيم سرعة الطلبات: يتعلّم حدّ الدقيقة من ردّ المزود (quotaValue)
 *      أو من ai_api.rpm_limit فيفصل بين الطلبات بدل الاصطدام بالحدّ.
 *
 * ── إعدادات اختيارية (كلها لها افتراضات هنا — لا يلزم تعديل config.php) ──
 * توضع داخل ai_api في includes/config.php:
 *   'rate_retries'         => 4      أقصى «انتظار ثم إعادة» لكل مقطع عند حدّ الدقيقة
 *   'rate_wait_max'        => 60     أقصى انتظار واحد يقبلبه المحرك (ثانية)
 *   'rate_wait_total'      => 240    أقصى مجموع انتظارات الحدّ في المعالجة كلها (ثانية)
 *   'server_retries'       => 3      إعادات لأعطال 5xx (بتراجع 1/2/4 ثوانٍ)
 *   'rpm_limit'            => 0      حدّ طلبات/دقيقة معروف مسبقاً (0 = يُتعلّم من ردّ المزود)
 *   'request_interval'     => 0      فاصل ثابت بين الطلبات بالثواني (0 = بلا فاصل)
 *   'auto_fallback'        => true   تجربة موديل/مزوّد بديل تلقائياً عند نفاد الحصة
 *   'model_fallback_tries' => 3      عدد الموديلات البديلة القصى من قائمة /models
 *   'fallback_models'      => []     أسماء موديلات Gemini بديلة بترتيب مخصّص (تسبق المكتشَفة)
 *
 * المراجع:
 *   https://aistudio.google.com/docs/rate-limits     (RPM/TPM/RPD، التجدد، لكل مشروع)
 *   https://aistudio.google.com/docs/troubleshooting (429/503 عابرة: تراجع أُسّي)
 *   https://aistudio.google.com/docs/api-errors     (rate_limit_exceeded مقابل quota_exceeded)
 *   https://raw.githubusercontent.com/googleapis/googleapis/master/google/rpc/error_details.proto
 */

declare(strict_types=1);

require_once __DIR__ . '/mb-polyfill.php';

final class KaAI
{
    /** الخيارات الافتراضية — تُدمج فوقها مفاتيح ai_api الاختيارية */
    public const DEFAULTS = [
        'rate_retries'         => 4,
        'rate_wait_max'        => 60.0,
        'rate_wait_total'      => 240.0,
        'server_retries'       => 3,
        'rpm_limit'            => 0,
        'request_interval'     => 0.0,
        'auto_fallback'        => true,
        'model_fallback_tries' => 3,
        'fallback_models'      => [],
    ];

    /** نقاط API الافتراضية + الموديل الافتراضي لكل مزود */
    public const ENDPOINTS = [
        'groq'   => ['url' => 'https://api.groq.com/openai/v1/chat/completions', 'default_model' => 'llama-3.3-70b-versatile', 'label' => 'Groq'],
        'openai' => ['url' => 'https://api.openai.com/v1/chat/completions', 'default_model' => 'gpt-4o-mini', 'label' => 'OpenAI'],
        'gemini' => ['url' => 'https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent', 'default_model' => 'gemini-flash-latest', 'label' => 'Gemini'],
    ];

    /** نقطة قائمة موديلات Gemini الافتراضية */
    private const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200';

    /** أخطاء لا تُحلّ بتكرار الطلب على نفس الحساب: المحرك يجرّب بديلاً ثم يتوقف */
    public const STOP_KINDS = ['rate_day', 'billing', 'auth', 'location', 'edge', 'precondition', 'model', 'ssl'];

    /** أنواع الأخطاء التي يُجرَّب لها بديل (موديل آخر أو مزوّد بديل) */
    public const FALLBACK_KINDS = ['rate_day', 'billing', 'rate_minute', 'rate_unknown', 'auth', 'location', 'edge', 'model'];

    /** أعلام استدعاء المرشّح البديل: يُنتظر فقط المدة التي يقترحها المزود صراحةً
     *  (≤ 15 ث) — 429 بلا مدة مقترحة يعني الانتقال للمرشّح التالي فوراً بدل
     *  تراجع أعمى يعلّق تقييم البدائل دقائق */
    public const FALLBACK_FLAGS = ['rate_retries' => 1, 'rate_wait_max' => 15.0, 'server_retries' => 1, 'no_discover' => true, 'no_blind_wait' => true];

    /** رابط وثائق Google لحدود المعدل — يُعرض مع أخطاء الحصة لمزود Gemini */
    public const HELP_RATE_LIMITS = 'https://aistudio.google.com/docs/rate-limits';

    private array $opts;
    private array $tls;
    private float $basePace = 0.0;
    private float $pace = 0.0;
    private float $lastRequestAt = 0.0;
    private float $transientWaited = 0.0;
    private array $modelsMemo = [];

    /** الموعد النهائي للمعالجة (microtime) — لا انتظار يتجاوزه */
    public float $deadline = INF;

    /** مهلة طلب واحد بالثواني */
    public int $timeout = 110;

    /** تُستدعى كل ثانية أثناء الانتظار (المتبقي، الإجمالي، السبب) — إرجاع false يلغي الانتظار */
    public ?Closure $onWait = null;

    /** تُستدعى كل ثانية أثناء تنظيم السرعة (المتبقي، الإجمالي) */
    public ?Closure $onPace = null;

    /** تُستدعى لرسائل حالة عابرة (مثل «تجربة بديل…») */
    public ?Closure $onStatus = null;

    public float $waitedTotal = 0.0;    // مجموع انتظارات حدّ المعدل (ثانية)
    public float $pacedTotal = 0.0;     // مجموع انتظارات تنظيم السرعة (ثانية)
    public int $rateWaitsTotal = 0;     // عدد مرات «انتظار ثم إعادة»
    public int $requests = 0;           // كل الطلبات المرسلة (بما فيها المعادة)
    public int $rpmLearned = 0;         // حدّ الدقة المعلوم من ردّ المزود أو الإعدادات
    public array $log = [];             // ملخّص كل طلب: kind/http/ms/model

    public function __construct(array $opts, array $tls, float $deadline = INF, int $timeout = 110)
    {
        $this->opts = $opts;
        $this->tls = $tls;
        $this->deadline = $deadline;
        $this->timeout = max(5, $timeout);
        $rpm = (int) ($opts['rpm_limit'] ?? 0);
        if ($rpm > 0) {
            $this->rpmLearned = $rpm;
            $this->basePace = min(30.0, 60.0 / $rpm * 1.15 + 0.3);
        }
        $fixed = (float) ($opts['request_interval'] ?? 0);
        if ($fixed > 0) {
            $this->basePace = max($this->basePace, min(60.0, $fixed));
        }
        $this->pace = $this->basePace;
    }

    /* ═══════════════════ الإعدادات والحسابات ═══════════════════ */

    /** دمج ai_api فوق الافتراضات (المفاتيح غير الموجودة تحتفظ بقيمها) */
    public static function options(array $ai): array
    {
        $o = self::DEFAULTS;
        foreach (['rate_retries', 'server_retries', 'rpm_limit', 'model_fallback_tries'] as $k) {
            if (isset($ai[$k]) && is_numeric($ai[$k])) {
                $o[$k] = max(0, (int) $ai[$k]);
            }
        }
        foreach (['rate_wait_max', 'rate_wait_total', 'request_interval'] as $k) {
            if (isset($ai[$k]) && is_numeric($ai[$k])) {
                $o[$k] = max(0.0, (float) $ai[$k]);
            }
        }
        if (isset($ai['auto_fallback'])) {
            $o['auto_fallback'] = self::truthy($ai['auto_fallback']);
        }
        if (!empty($ai['fallback_models']) && is_array($ai['fallback_models'])) {
            $o['fallback_models'] = array_values(array_filter(
                array_map(static fn ($m) => trim((string) $m), $ai['fallback_models']),
                static fn ($m) => $m !== ''
            ));
        }
        return $o;
    }

    private static function truthy($v): bool
    {
        if (is_bool($v)) {
            return $v;
        }
        if (is_string($v)) {
            $v = strtolower(trim($v));
            return !in_array($v, ['', '0', 'false', 'no', 'off', 'لا'], true);
        }
        return (bool) $v;
    }

    /** حساب مزوّد: provider + key + model (+ base_url مخصصة اختيارية) */
    public static function account(string $provider, string $key, string $model, string $baseUrl = ''): array
    {
        return [
            'provider' => strtolower(trim($provider)),
            'key'      => trim($key),
            'model'    => trim($model),
            'base_url' => trim($baseUrl),
            'resolved' => '',
        ];
    }

    /** الحساب الأساسي — أو أول بديل يملك مفتاحاً إن كان المفتاح الأساسي فارغاً */
    public static function primary(array $ai): ?array
    {
        $key = trim((string) ($ai['api_key'] ?? ''));
        $provider = strtolower(trim((string) ($ai['provider'] ?? 'gemini')));
        if ($key !== '' && isset(self::ENDPOINTS[$provider])) {
            return self::account($provider, $key, (string) ($ai['model'] ?? ''), trim((string) ($ai['base_url'] ?? '')));
        }
        foreach (self::alternates($ai) as $alt) {
            return $alt;
        }
        return null;
    }

    /** المزودون البدلاء المضبوطون في ai_api.alternates ممن يملكون مفتاحاً */
    public static function alternates(array $ai): array
    {
        $out = [];
        $list = $ai['alternates'] ?? null;
        if (!is_array($list)) {
            return $out;
        }
        foreach ($list as $name => $alt) {
            if (!is_array($alt)) {
                continue;
            }
            $provider = strtolower(trim((string) (is_string($name) && isset(self::ENDPOINTS[$name]) ? $name : ($alt['provider'] ?? ''))));
            $key = trim((string) ($alt['api_key'] ?? ''));
            if ($key === '' || !isset(self::ENDPOINTS[$provider])) {
                continue;
            }
            $out[] = self::account($provider, $key, (string) ($alt['model'] ?? ''), trim((string) ($alt['base_url'] ?? '')));
        }
        return $out;
    }

    /** الموديل الفعلي (الاسم المضبوط أو الافتراضي للمزود) */
    public static function modelOf(array $acct): string
    {
        $m = trim((string) ($acct['model'] ?? ''));
        if ($m !== '') {
            return $m;
        }
        return (string) (self::ENDPOINTS[$acct['provider']]['default_model'] ?? '');
    }

    /** تسمية واضحة للحساب: «Gemini · gemini-flash-latest» */
    public static function label(array $acct): string
    {
        return (string) (self::ENDPOINTS[$acct['provider']]['label'] ?? ucfirst((string) $acct['provider'])) . ' · ' . self::modelOf($acct);
    }

    /* ═══════════════════ بناء الطلب وإرساله ═══════════════════ */

    /** يبني [url, headers, body] — نفس بنية الطلب السابقة بالحرف */
    private static function build(array $acct, string $system, string $user): array
    {
        $provider = (string) $acct['provider'];
        $model = self::modelOf($acct);
        $base = (string) ($acct['base_url'] ?? '');
        if ($provider === 'gemini') {
            if ($base !== '') {
                // نقطة مخصصة: {MODEL}/{KEY} عناصر نائبة، أو إلحاق ?key= تلقائياً (توافق قديم)
                if (str_contains($base, '{MODEL}')) {
                    $url = str_replace(['{MODEL}', '{KEY}'], [rawurlencode($model), rawurlencode((string) $acct['key'])], $base);
                } else {
                    $url = $base . (str_contains($base, '?') ? '&' : '?') . 'key=' . rawurlencode((string) $acct['key']);
                }
                // المفتاح في الترويسة دائماً: نقطة مخصصة بلا عنصر {KEY} كانت
                // تُرسل بلا مفتاح أصلاً فتُرفض
                $headers = ['Content-Type: application/json', 'x-goog-api-key: ' . $acct['key']];
            } else {
                // 🔑 المفتاح في ترويسة x-goog-api-key (الطريقة الرسمية) بدل سطر URL
                $url = str_replace('{MODEL}', rawurlencode($model), self::ENDPOINTS['gemini']['url']);
                $headers = ['Content-Type: application/json', 'x-goog-api-key: ' . $acct['key']];
            }
            // 💡 بلا temperature: نماذج Gemini 3.x Thinking قد ترفض قيماً
            // مخصصة وترفض الطلب كاملاً (400 لكل مقطع) — الافتراضي آمن دائماً
            $body = json_encode([
                'system_instruction' => ['parts' => [['text' => $system]]],
                'contents' => [['parts' => [['text' => $user]]]],
            ]);
        } else {
            $url = $base !== '' ? $base : (string) self::ENDPOINTS[$provider]['url'];
            $headers = ['Content-Type: application/json', 'Authorization: Bearer ' . $acct['key']];
            $body = json_encode([
                'model' => $model,
                'messages' => [
                    ['role' => 'system', 'content' => $system],
                    ['role' => 'user',   'content' => $user],
                ],
                'temperature' => 0.7,
            ]);
        }
        return [$url, $headers, (string) $body];
    }

    /**
     * محاولة HTTP واحدة (بلا إعادة) — تصنّف الردّ وتُهيّئ النتيجة الموحّدة:
     * success / text / message / http / kind / retry_after / quota / raw / ms
     */
    private function request(array $acct, string $system, string $user): array
    {
        [$url, $headers, $body] = self::build($acct, $system, $user);
        $t0 = microtime(true);
        $this->lastRequestAt = $t0;
        $this->requests++;
        $retryAfter = 0.0;
        $ch = curl_init();
        curl_setopt_array($ch, [
            CURLOPT_URL => $url,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $this->timeout,      // نماذج Thinking بطيئة أحياناً على مقاطع 400 كلمة
            CURLOPT_CONNECTTIMEOUT => 10,
            // 🕐 ترويسة Retry-After: التأخير الذي ينصح به المزود (OpenAI/Groq)
            CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$retryAfter): int {
                if (stripos($line, 'retry-after:') === 0) {
                    $v = trim(substr($line, 12));
                    if (is_numeric($v)) {
                        $retryAfter = max($retryAfter, (float) $v);
                    } elseif (($ts = strtotime($v)) !== false) {
                        $retryAfter = max($retryAfter, (float) ($ts - time()));
                    }
                }
                return strlen($line);
            },
        ]);
        if (!empty($this->tls)) {
            curl_setopt_array($ch, $this->tls); // حزمة CA نفسها (ويندوز بدون php.ini)
        }
        $resp = curl_exec($ch);
        $http = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlErrno = (int) curl_errno($ch);
        $curlErr = (string) curl_error($ch);
        curl_close($ch);
        $ms = (int) round((microtime(true) - $t0) * 1000);
        $res = self::classify($http, is_string($resp) ? $resp : '', $curlErr, $curlErrno, $retryAfter, (string) $acct['provider']);
        $res['ms'] = $ms;
        $res['model'] = self::modelOf($acct);
        $this->log[] = ['kind' => $res['kind'], 'http' => $http, 'ms' => $ms, 'model' => $res['model']];
        return $res;
    }

    /* ═══════════════════ تحليل الردّ وتصنيفه ═══════════════════ */

    /** استخراج نص الردّ من كل الأجزاء — نماذج Gemini 3.x Thinking قد تُعيد
     *  أجزاء متعددة (وأجزاء تفكير thought:true يجب تخطّيها) — أخذ الجزء
     *  الأول فقط كان يُفرغ الردّ أحياناً فيظهر «empty response» كاذب */
    public static function text(array $data, string $provider): string
    {
        if ($provider === 'gemini') {
            $parts = $data['candidates'][0]['content']['parts'] ?? null;
            if (!is_array($parts)) {
                return '';
            }
            $out = '';
            foreach ($parts as $p) {
                if (!is_array($p) || !empty($p['thought'])) {
                    continue; // تخطّي أجزاء سلسلة التفكير
                }
                $out .= (string) ($p['text'] ?? '');
            }
            return $out;
        }
        $content = $data['choices'][0]['message']['content'] ?? '';
        if (is_array($content)) {
            // بعض النقاط المتوافقة تُعيد المحتوى مصفوفة أجزاء
            $out = '';
            foreach ($content as $part) {
                $out .= is_array($part) ? (string) ($part['text'] ?? '') : (string) $part;
            }
            return $out;
        }
        return (string) $content;
    }

    /** نص مطبَّع للتصنيف: حروف وأرقام فقط بصيغة صغيرة، وبلا روابط */
    private static function norm(string $s): string
    {
        return strtolower((string) preg_replace('/[^a-z0-9]/i', '', (string) preg_replace('~https?://\S+~i', ' ', $s)));
    }

    /** تفاصيل خطأ Google: RetryInfo + QuotaFailure + ErrorInfo (متحمّل لغياب أي منها) */
    private static function googleDetails(array $err): array
    {
        $out = ['retry' => 0.0, 'violations' => [], 'reason' => '', 'meta' => ''];
        foreach ((array) ($err['details'] ?? []) as $d) {
            if (!is_array($d)) {
                continue;
            }
            $type = (string) ($d['@type'] ?? '');
            if (str_ends_with($type, 'RetryInfo')) {
                $rd = $d['retryDelay'] ?? null;
                if (is_array($rd)) {
                    // صيغة Duration الكائنية: {"seconds":"13","nanos":0}
                    $sec = (float) ($rd['seconds'] ?? 0) + (float) ($rd['nanos'] ?? 0) / 1000000000;
                } else {
                    $sec = is_numeric($rd) ? (float) $rd : (float) rtrim((string) $rd, 's');
                }
                if ($sec > 0) {
                    $out['retry'] = max($out['retry'], $sec);
                }
            } elseif (str_ends_with($type, 'QuotaFailure')) {
                foreach ((array) ($d['violations'] ?? []) as $v) {
                    if (is_array($v)) {
                        $out['violations'][] = $v;
                    }
                }
            } elseif (str_ends_with($type, 'ErrorInfo')) {
                $out['reason'] = (string) ($d['reason'] ?? '');
                $meta = $d['metadata'] ?? [];
                $out['meta'] = is_array($meta)
                    ? implode(' ', array_map('strval', array_merge(array_keys($meta), array_values($meta))))
                    : (string) $meta;
            }
        }
        return $out;
    }

    /**
     * 🚦 نوع الحصة المنتهية من النصوص المتاحة (quotaId/quotaMetric/description/reason):
     * النص الرسالتي العام لا يُعتمد عليه (رسالة «You exceeded your current quota…
     * check your plan and billing details» تُستَخدم لكل أنواع 429).
     * يعيد null حين لا يخص الردّ بحصة/معدل أصلاً.
     */
    private static function quotaInfo(array $violations, string $extraText): ?array
    {
        $texts = [];
        foreach ($violations as $v) {
            $texts[] = implode(' ', [(string) ($v['quotaId'] ?? ''), (string) ($v['quotaMetric'] ?? ''), (string) ($v['description'] ?? '')]);
        }
        $isDay = static function (string $t): bool {
            $n = self::norm($t);
            return str_contains($n, 'perday') || str_contains($n, 'daily');
        };
        $isMinute = static function (string $t): bool {
            $n = self::norm($t);
            return str_contains($n, 'perminute') || str_contains($n, 'ratelimit');
        };
        $pick = null;
        $per = '';
        // اليومي له الأولوية: إن كان أحد الحدود اليومية منتهياً فانتظار دقيقة لا يجدي
        foreach ($texts as $t) {
            if ($isDay($t)) {
                $pick = $t;
                $per = 'day';
                break;
            }
        }
        if ($per === '') {
            foreach ($texts as $t) {
                if ($isMinute($t)) {
                    $pick = $t;
                    $per = 'minute';
                    break;
                }
            }
        }
        $all = implode(' ', $texts) . ' ' . $extraText;
        if ($per === '') {
            if ($isDay($all)) {
                $per = 'day';
            } elseif ($isMinute($all)) {
                $per = 'minute';
            }
        }
        if ($pick === null && $per === '') {
            return null;
        }
        $q = ['id' => '', 'metric' => '', 'model' => '', 'location' => '', 'value' => 0, 'tokens' => false, 'per' => $per];
        if ($pick !== null) {
            $v = $violations[array_search($pick, $texts, true)];
            $q['id'] = (string) ($v['quotaId'] ?? '');
            $q['metric'] = (string) ($v['quotaMetric'] ?? '');
            $q['model'] = (string) ($v['quotaDimensions']['model'] ?? '');
            $q['location'] = (string) ($v['quotaDimensions']['location'] ?? '');
            $q['value'] = is_numeric($v['quotaValue'] ?? null) ? (int) $v['quotaValue'] : 0;
            $q['tokens'] = str_contains(self::norm($q['id'] . ' ' . $q['metric']), 'token');
        } else {
            // صيغة OpenAI/Groq: «Limit 30, Used 30» و«tokens per min (TPM)»
            $q['tokens'] = str_contains(self::norm($extraText), 'token');
            if (preg_match('/limit[^0-9]{0,8}([0-9]+)/i', $extraText, $m)) {
                $q['value'] = (int) $m[1];
            }
        }
        return $q;
    }

    /** تصنيف ردّ واحد — دالة ثابتة كي يستخدمها التشخيص أيضاً */
    public static function classify(int $http, string $body, string $curlErr = '', int $curlErrno = 0, float $retryAfter = 0.0, string $provider = 'gemini'): array
    {
        $res = [
            'success' => false, 'text' => '', 'message' => '', 'http' => $http, 'kind' => 'http',
            'retry_after' => round(max(0.0, $retryAfter), 2), 'quota' => null, 'status' => '', 'reason' => '',
            'raw' => mb_substr($body, 0, 900), 'curl_error' => $curlErr, 'ms' => 0, 'model' => '', 'model_version' => '',
        ];

        /* 1) فشل على مستوى النقل (cURL) */
        if ($body === '' && $curlErr !== '') {
            $low = strtolower($curlErr);
            if ($curlErrno === 28 || str_contains($low, 'timed out') || str_contains($low, 'timeout')) {
                $res['kind'] = 'timeout';
                $res['message'] = 'Provider did not answer within the time limit: ' . $curlErr;
            } elseif (str_contains($low, 'ssl') || str_contains($low, 'certificate')) {
                $res['kind'] = 'ssl';
                $res['message'] = 'SSL/TLS error: ' . $curlErr;
            } else {
                $res['kind'] = 'network';
                $res['message'] = 'Connection failed: ' . $curlErr;
            }
            return $res;
        }
        if ($body === '') {
            $res['message'] = $curlErr !== '' ? 'Connection failed: ' . $curlErr : 'Empty response body (HTTP ' . $http . ')';
            $res['kind'] = ($http >= 500) ? 'server' : (($http >= 400) ? 'http' : (($http >= 200) ? 'empty' : 'network'));
            return $res;
        }

        $data = json_decode($body, true);

        /* 2) نجاح */
        if ($http >= 200 && $http < 300) {
            $text = is_array($data) ? self::text($data, $provider) : '';
            if (trim($text) !== '') {
                $res['success'] = true;
                $res['kind'] = 'ok';
                $res['text'] = trim($text);
                if ($provider === 'gemini') {
                    $res['model_version'] = (string) ($data['modelVersion'] ?? '');
                }
                return $res;
            }
            $block = '';
            $finish = '';
            if (is_array($data)) {
                $block = (string) ($data['promptFeedback']['blockReason'] ?? '');
                $finish = (string) ($data['candidates'][0]['finishReason'] ?? ($data['choices'][0]['finish_reason'] ?? ''));
            }
            $blockedReasons = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'content_filter'];
            $res['kind'] = ($block !== '' || in_array($finish, $blockedReasons, true)) ? 'blocked' : 'empty';
            $res['message'] = 'Empty response from provider' . ($finish !== '' ? ' (finishReason: ' . $finish . ')' : '') . ($block !== '' ? ' [blockReason: ' . $block . ']' : '');
            return $res;
        }

        /* 3) خطأ HTTP */
        $err = is_array($data) ? ($data['error'] ?? null) : null;
        if (!is_array($err)) {
            $err = [];
        } elseif (is_string($err)) {
            $err = ['message' => $err];
        }
        $trim = trim($body);
        $msg = (string) ($err['message'] ?? '');
        if ($msg === '') {
            $msg = $trim !== '' ? mb_substr($trim, 0, 200) : ('HTTP ' . $http);
        }
        $lowMsg = strtolower($msg);
        $status = strtoupper((string) ($err['status'] ?? ''));

        if ($http === 429) {
            $gd = self::googleDetails($err);
            $res['reason'] = $gd['reason'];
            $codeNorm = self::norm((string) ($err['code'] ?? '') . ' ' . (string) ($err['type'] ?? '') . ' ' . $gd['reason']);
            if (str_contains($codeNorm, 'insufficientquota') || str_contains($codeNorm, 'billing')
                || str_contains($codeNorm, 'delinquent') || str_contains($codeNorm, 'payment')) {
                $res['kind'] = 'billing';
            } else {
                $q = self::quotaInfo($gd['violations'], $gd['reason'] . ' ' . $gd['meta'] . ' ' . (string) ($err['code'] ?? '') . ' ' . (string) ($err['type'] ?? '') . ' ' . $msg);
                $res['quota'] = $q;
                $res['retry_after'] = max($res['retry_after'], $gd['retry']);
                if ($q === null) {
                    $res['kind'] = 'rate_unknown';
                } else {
                    $res['kind'] = ($q['per'] === 'day') ? 'rate_day' : (($q['per'] === 'minute') ? 'rate_minute' : 'rate_unknown');
                }
                // نص OpenAI/Groq: «Please try again in 1.5s»
                if ($res['retry_after'] <= 0 && preg_match('/try again in\s+(?:about\s+)?([0-9]+(?:\.[0-9]+)?)\s*(ms|s|sec|seconds?|m|min|minutes?|h|hours?)/i', $msg, $m)) {
                    $res['retry_after'] = self::toSeconds((float) $m[1], $m[2]);
                }
            }
        } elseif (str_contains($lowMsg, 'location is not supported') || (str_contains($lowMsg, 'location') && str_contains($lowMsg, 'not supported'))) {
            $res['kind'] = 'location';
        } elseif ($status === 'FAILED_PRECONDITION' && str_contains($lowMsg, 'billing')) {
            $res['kind'] = 'billing';
        } elseif (str_contains($lowMsg, 'api key not valid') || str_contains($lowMsg, 'api_key_invalid')
            || str_contains($lowMsg, 'invalid_api_key') || str_contains($lowMsg, 'incorrect api key')
            || str_contains($lowMsg, 'invalid api key') || $http === 401) {
            $res['kind'] = 'auth';
        } elseif ($status === 'FAILED_PRECONDITION' && (str_contains($lowMsg, 'has not been used') || str_contains($lowMsg, 'is disabled'))) {
            $res['kind'] = 'precondition';
        } elseif ($http === 402) {
            $res['kind'] = 'billing';
        } elseif ($http === 403) {
            // 403 ليس دائماً خطأ مفتاح: إن لم يكن الردّ رسالة API مهيكلة فهو صفحة
            // حجب من شبكة التوزيع (Cloudflare/Akamai) — الطلب لم يصل إلى واجهة
            // المزود أصلاً، وتحميله على المفتاح يرسل المستخدم لإصلاح ما ليس مكسوراً
            if (is_array($data) && array_key_exists('error', $data)) {
                $res['kind'] = 'auth';
            } else {
                $res['kind'] = 'edge';
                $lowBody = strtolower($body);
                $hint = str_contains($lowBody, 'cloudflare') ? 'Cloudflare' : (str_contains($lowBody, 'akamai') ? 'Akamai' : '');
                if (str_contains($lowBody, 'access denied') || str_contains($lowBody, 'been blocked')) {
                    $hint = trim($hint . ' access denied');
                }
                $msg = 'request blocked before reaching the provider API' . ($hint !== '' ? ' [' . $hint . ']' : '');
            }
        } elseif ($http === 404) {
            $res['kind'] = 'model';
        } elseif ($http === 408 || $http === 425 || $http >= 500) {
            $res['kind'] = 'server';
        } elseif ($http === 400 || $http === 422) {
            $res['kind'] = 'bad_request';
        }
        $res['status'] = $status;
        $res['message'] = 'HTTP ' . $http . ': ' . $msg;
        return $res;
    }

    /** تحويل «1.5s / 250ms / 2 min / 1h» إلى ثوانٍ */
    private static function toSeconds(float $v, string $unit): float
    {
        $u = strtolower(trim($unit));
        if ($u === 'ms') {
            return $v / 1000;
        }
        if (str_starts_with($u, 'h')) {
            return $v * 3600;
        }
        if ($u === 'm' || str_starts_with($u, 'mi')) {
            return $v * 60;
        }
        return $v;
    }
    /* ═══════════════════ سياسة الإعادة والانتظار ═══════════════════ */

    /**
     * 📞 استدعاء موحّد مع سياسة إعادة واحدة:
     *   • حدّ الدقيقة (rate_minute): انتظار بالمدة التي حددها المزود ثم إعادة —
     *     حتى rate_retries مرة، بشرط ألا يتجاوز انتظار واحد rate_wait_max ولا
     *     مجموع الانتظارات rate_wait_total ولا الموعد النهائي للمعالجة.
     *   • 429 بلا نوع (rate_unknown): انتظار فقط إن اقترح المزود مدة قصيرة،
     *     وإلا تراجع محدود (مرتان) ثم توقف نظيف.
     *   • 5xx: تراجع 1/2/4 ثوانٍ حتى server_retries. · قطع اتصال: إعادة واحدة.
     *   • 404 (Gemini): اكتشاف موديل صالح من /models ثم إعادة واحدة.
     *   • غير ذلك (حصة يومية/فوترة/مفتاح/موقع/SSL/طلب غير صالح): بلا إعادة —
     *     تكرارها قصفٌ للمزود يستهلك الحصة والوقت بلا فائدة.
     *
     * النتيجة: success / text / message / http / kind / retry_after / quota /
     * account (الحساب المستخدم فعلياً) / model_switched / attempts / waited /
     * stopped ('' أو fatal|max_retries|wait_too_long|budget|deadline|cancelled)
     *
     * @param array $flags تجاوزات لحظية: rate_retries / rate_wait_max / server_retries / no_discover
     */
    public function call(array $acct, string $system, string $user, array $flags = []): array
    {
        $maxRate = (int) ($flags['rate_retries'] ?? $this->opts['rate_retries']);
        $maxWait = (float) ($flags['rate_wait_max'] ?? $this->opts['rate_wait_max']);
        $maxServer = (int) ($flags['server_retries'] ?? $this->opts['server_retries']);
        $noDiscover = !empty($flags['no_discover']);
        $noBlindWait = !empty($flags['no_blind_wait']);

        $attempt = 0;
        $rateWaits = 0;
        $serverRetries = 0;
        $netRetries = 0;
        $rediscovered = false;
        $waited = 0.0;
        $stopped = '';
        $afterWait = false;

        while (true) {
            $attempt++;
            if ($afterWait) {
                // الانتظار بعد 429/5xx هو نفسه تباعد كافٍ — لا تنظيم سرعة فوقه
                // (كان يضيف حتى 30 ث فوق كل انتظار فيطول التوقف بلا فائدة)
                $this->lastRequestAt = 0.0;
                $afterWait = false;
            }
            $this->paceWait();
            $res = $this->request($acct, $system, $user);
            $res['attempts'] = $attempt;
            $res['waited'] = $waited;
            $res['stopped'] = '';
            $res['account'] = $acct;
            $res['model_switched'] = $rediscovered;
            if ($res['success']) {
                return $res;
            }
            $kind = (string) $res['kind'];
            $delay = 0.0;
            $why = 'rate';

            // 🧭 موديل متقاعد/غير متاح لهذا المفتاح؟ اسأل نقطة /models عن
            // القائمة الحقيقية وجرّب المكتشَف مرة واحدة (ثم خبّئه 24 ساعة)
            if ($kind === 'model' && $acct['provider'] === 'gemini' && !$noDiscover && !$rediscovered) {
                $found = $this->discoverModel($acct);
                if ($found !== null && strcasecmp($found, self::modelOf($acct)) !== 0) {
                    $acct['model'] = $found;
                    $rediscovered = true;
                    continue;
                }
                break;
            }
            if ($kind === 'rate_minute' || $kind === 'rate_unknown') {
                $this->learnPace($res);
                if ($rateWaits >= $maxRate) {
                    $stopped = 'max_retries';
                    break;
                }
                // المدة التي حددها المزود، وإلا تراجع تصاعدي محدود
                $delay = $res['retry_after'] > 0 ? $res['retry_after'] : self::backoff($rateWaits);
                // للمرشّح البديل: 429 بلا مدة يقترحها المزود = التالي فوراً بلا انتظار أعمى
                if ($delay > $maxWait || ($noBlindWait && $res['retry_after'] <= 0)) {
                    $stopped = 'wait_too_long';
                    break;
                }
                if ($kind === 'rate_unknown' && $res['retry_after'] <= 0 && $rateWaits >= 2) {
                    $stopped = 'max_retries';
                    break;
                }
                $rateWaits++;
            } elseif ($kind === 'server' && $serverRetries < $maxServer) {
                $serverRetries++;
                $delay = $res['retry_after'] > 0 ? $res['retry_after'] : (float) (2 ** ($serverRetries - 1));
                $delay = max(1.0, min(8.0, $delay));
                $why = 'server';
            } elseif ($kind === 'network' && $netRetries < 1) {
                // قطع اتصال/استجابة فارغة من الخادم — إعادة واحدة فقط
                $netRetries++;
                $delay = 2.0;
                $why = 'server';
            } else {
                break;
            }
            $step = (int) ceil($delay);
            $status = $this->wait($step, $why);
            if ($status !== null) {
                $stopped = $status;
                break;
            }
            $waited += $step;
            $afterWait = true;
        }
        $res['attempts'] = $attempt;
        $res['waited'] = $waited;
        $res['stopped'] = $stopped !== '' ? $stopped : 'fatal';
        $res['account'] = $acct;
        $res['model_switched'] = $rediscovered;
        return $res;
    }

    /** تراجع تصاعدي لحدّ معدل بلا مدة مقترحة: 8/15/25/35 ثانية */
    private static function backoff(int $n): float
    {
        $table = [8.0, 15.0, 25.0, 35.0];
        return $table[min($n, count($table) - 1)];
    }

    /**
     * ⏳ انتظار بعدّاد: ثانية بخطوة، مع نداء onWait كل ثانية (عدّاد حيّ في الصفحة).
     * يعيد null عند الاكتمال، أو سبب التوقف: budget/deadline/cancelled.
     */
    public function wait(int $sec, string $why = 'rate'): ?string
    {
        $sec = max(1, $sec);
        if ($why === 'rate') {
            if ($this->waitedTotal + $sec > (float) $this->opts['rate_wait_total']) {
                return 'budget';
            }
        } elseif ($this->transientWaited + $sec > 60) {
            return 'budget';
        }
        for ($i = $sec; $i >= 1; $i--) {
            if (microtime(true) + 1.0 > $this->deadline - 6.0) {
                return 'deadline';
            }
            if ($this->onWait !== null && ($this->onWait)($i, $sec, $why) === false) {
                return 'cancelled';
            }
            sleep(1);
            if (function_exists('connection_aborted') && connection_aborted()) {
                return 'cancelled';
            }
        }
        if ($why === 'rate') {
            $this->waitedTotal += $sec;
            $this->rateWaitsTotal++;
        } else {
            $this->transientWaited += $sec;
        }
        return null;
    }

    /** 🐢 تنظيم السرعة: لا يُرسل طلب قبل مرور الفاصل من الطلب السابق */
    public function paceWait(): void
    {
        if ($this->pace <= 0.0 || $this->lastRequestAt <= 0.0) {
            return;
        }
        $remain = $this->pace - (microtime(true) - $this->lastRequestAt);
        if ($remain < 0.5) {
            return;
        }
        $sec = (int) ceil($remain);
        for ($i = 1; $i <= $sec; $i++) {
            if (microtime(true) + 1.0 > $this->deadline - 6.0) {
                return;
            }
            if ($this->onPace !== null) {
                ($this->onPace)($sec - $i + 1, $sec);
            }
            sleep(1);
            if (function_exists('connection_aborted') && connection_aborted()) {
                return;
            }
        }
        $this->pacedTotal += $sec;
    }

    /**
     * 📉 تعلّم الفاصل من ردّ 429: حدّ طلبات/دقيقة معلوم ⇒ فاصل ≈ 60/الحد × 1.15
     * + 0.3 ث (مع هامش أمان). حدّ رموز/دقيقة أو حدّ مجهول ⇒ توسيع تدريجي.
     * (تقدير استرشادي: المزود لا يكشف طريقة حساب نافذته.)
     */
    private function learnPace(array $res): void
    {
        $q = $res['quota'];
        if (is_array($q) && ($q['per'] ?? '') === 'minute' && empty($q['tokens']) && (int) ($q['value'] ?? 0) > 0) {
            $rpm = (int) $q['value'];
            if ($rpm > $this->rpmLearned) {
                $this->rpmLearned = $rpm;
            }
            $this->pace = max($this->pace, min(30.0, 60.0 / $rpm * 1.15 + 0.3));
        } elseif (is_array($q) && ($q['per'] ?? '') === 'minute') {
            $this->pace = max($this->pace, min(30.0, $this->pace > 0.0 ? $this->pace + 3.0 : 5.0));
        } else {
            $this->pace = max($this->pace, min(30.0, $this->pace > 0.0 ? $this->pace * 1.5 : 4.0));
        }
    }

    /** الفاصل الحالي بين الطلبات (ثانية) */
    public function interval(): float
    {
        return $this->pace;
    }

    /** عند التحويل لحساب بديل: لحسابٍ آخر حدّه، فالفاصل المعلوم لا ينطبق عليه */
    public function resetPace(): void
    {
        $this->pace = $this->basePace;
        $this->lastRequestAt = 0.0;
    }

    /* ═══════════════════ قائمة الموديلات والاكتشاف ═══════════════════ */

    /** أسماء الموديلات النصّية المتاحة للمفتاح (Gemini: /models — أو data[].id للنقاط المتوافقة) */
    public function listModels(array $acct): array
    {
        $provider = (string) $acct['provider'];
        $base = (string) ($acct['base_url'] ?? '');
        if ($provider === 'gemini') {
            if ($base !== '') {
                $pos = strpos($base, '{MODEL}');
                if ($pos === false) {
                    return []; // نقطة بلا عنصر موديل نائب: لا يمكن تبديل الموديل
                }
                $url = rtrim(substr($base, 0, $pos), '/') . '?pageSize=200';
            } else {
                $url = self::GEMINI_MODELS_URL;
            }
            $headers = ['x-goog-api-key: ' . $acct['key'], 'Accept: application/json'];
        } else {
            $url = (string) preg_replace('~/chat/completions/?$~', '/models', $base !== '' ? $base : (string) self::ENDPOINTS[$provider]['url']);
            $headers = ['Authorization: Bearer ' . $acct['key'], 'Accept: application/json'];
        }
        if (isset($this->modelsMemo[$provider . '|' . $url])) {
            return $this->modelsMemo[$provider . '|' . $url];
        }
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPGET => true,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_TIMEOUT => 25,
            CURLOPT_CONNECTTIMEOUT => 10,
        ]);
        if (!empty($this->tls)) {
            curl_setopt_array($ch, $this->tls);
        }
        $resp = curl_exec($ch);
        curl_close($ch);
        $data = is_string($resp) ? json_decode($resp, true) : null;
        $names = [];
        foreach ((is_array($data) ? ($data['models'] ?? []) : []) as $m) {
            if (!is_array($m)) {
                continue;
            }
            $name = preg_replace('~^models/~', '', (string) ($m['name'] ?? ''));
            $sup = (array) ($m['supportedGenerationMethods'] ?? []);
            if ($name === '' || !in_array('generateContent', $sup, true)) {
                continue;
            }
            $names[] = $name;
        }
        if ($names === []) {
            foreach ((is_array($data) ? ($data['data'] ?? []) : []) as $m) {
                $id = is_array($m) ? (string) ($m['id'] ?? '') : (string) $m;
                if ($id !== '') {
                    $names[] = $id;
                }
            }
        }
        // استبعاد النماذج غير النصية
        $names = array_values(array_filter($names, static fn (string $n) => preg_match('~embedding|aqa|imagen|veo|tts|image|audio|whisper|realtime~i', $n) !== 1));
        $this->modelsMemo[$provider . '|' . $url] = $names;
        return $names;
    }

    /** تفضيل قديم ثابت: موديل flash عادي بأحدث إصدار (وليس lite إلا بعد flash) */
    public static function scoreModel(string $n): float
    {
        $s = 0.0;
        if (preg_match('/(\d+(?:\.\d+)*)/', $n, $mm)) {
            $parts = explode('.', $mm[1]);
            $s += ((float) $parts[0]) * 100;
            $s += ((float) ($parts[1] ?? 0));
        }
        if (stripos($n, 'flash') !== false) $s += 50;
        if (stripos($n, '-lite') !== false) $s -= 20;
        if (stripos($n, 'thinking') !== false) $s -= 5;  // أبطأ — آخر خيار
        if (stripos($n, 'preview') !== false) $s += 2;
        return $s;
    }

    /** ترتيب حسب scoreModel تنازلياً (نفس ترتيب الاكتشاف القديم) */
    public static function sortByScore(array $names): array
    {
        $names = array_values(array_unique(array_filter(array_map('trim', array_map('strval', $names)), static fn ($n) => $n !== '')));
        usort($names, static function (string $a, string $b): int {
            return self::scoreModel($b) <=> self::scoreModel($a);
        });
        return $names;
    }

    /**
     * ترتيب البدلاء عند نفاد الحصة: جودة الصياغة أولاً — الموديلات الكاملة
     * (flash ثم pro بإصدار أحدث) ثم lite (أضعف صياغة) ثم thinking (أبطأ).
     * الأسماء المستعارة (‑latest) تُستبعد لأنها قد تحلّ إلى الموديل المنتهي نفسه.
     */
    public static function rankForFallback(array $names): array
    {
        $names = array_values(array_filter(
            array_map('trim', array_map('strval', $names)),
            static fn ($n) => $n !== '' && !preg_match('/-latest(-\d+)?$/i', $n)
        ));
        $tier = static function (string $n): int {
            $low = strtolower($n);
            if (str_contains($low, 'thinking')) {
                return 2;
            }
            return str_contains($low, '-lite') ? 1 : 0;
        };
        usort($names, static function (string $a, string $b) use ($tier): int {
            return [$tier($a), -self::scoreModel($a)] <=> [$tier($b), -self::scoreModel($b)];
        });
        return array_values(array_unique($names));
    }

    /**
     * 🧭 موديل Gemini صالح لهذا المفتاح بعد 404: خبيئة 24 ساعة في data/
     * (ببصمة sha256 للمفتاح — لا يُخزَّن منه أي جزء) وإلا أفضل موديل من /models.
     */
    public function discoverModel(array $acct): ?string
    {
        $cacheFile = __DIR__ . '/../data/ai_model_cache.json';
        $print = substr(hash('sha256', (string) $acct['key']), 0, 16);
        if (is_file($cacheFile)) {
            $c = json_decode((string) @file_get_contents($cacheFile), true);
            if (is_array($c) && ($c['key_tail'] ?? '') === $print && (time() - (int) ($c['ts'] ?? 0)) < 86400 && !empty($c['model'])) {
                return (string) $c['model'];
            }
        }
        $ranked = self::sortByScore($this->listModels($acct));
        if ($ranked === []) {
            return null;
        }
        $picked = $ranked[0];
        if (!is_dir(dirname($cacheFile))) {
            @mkdir(dirname($cacheFile), 0775, true);
        }
        @file_put_contents($cacheFile, json_encode(['model' => $picked, 'ts' => time(), 'key_tail' => $print], JSON_UNESCAPED_UNICODE));
        return $picked;
    }

    /* ═══════════════════ البدلاء ═══════════════════ */

    /** هل يُجرَّب بديل لهذا النوع من الأخطاء؟ */
    public static function fallbackEligible(string $kind): bool
    {
        return in_array($kind, self::FALLBACK_KINDS, true);
    }

    /**
     * 🔄 قائمة البدلاء المرشّحة بعد فشل $acct بسبب $res — بالترتيب:
     *   1) موديلات Gemini أخرى لنفس المفتاح (لأخطاء الحصة فقط: لكل موديل
     *      حدّه الخاص) — المخصّصة في fallback_models أولاً ثم المكتشَفة من
     *      /models، مع استبعاد الموديل المنتهي (المضبوط + المذكور في ردّ
     *      المزود + المحلول فعلياً في ردٍّ سابق).
     *   2) المزودون البدلاء في ai_api.alternates — بلا من يشارك المفتاح
     *      نفسه عند الفوترة/المفتاح، وبلا مزوّد Google نفسه عند حجب الموقع.
     */
    public function fallbacks(array $ai, array $acct, array $res): array
    {
        $kind = (string) ($res['kind'] ?? '');
        $out = [];
        $quotaKind = in_array($kind, ['rate_day', 'rate_minute', 'rate_unknown'], true);
        if (!empty($this->opts['auto_fallback']) && $acct['provider'] === 'gemini' && $quotaKind) {
            $skip = [strtolower(self::modelOf($acct))];
            if (!empty($res['quota']['model'])) {
                $skip[] = strtolower((string) $res['quota']['model']);
            }
            if (!empty($acct['resolved'])) {
                $skip[] = strtolower((string) $acct['resolved']);
            }
            $names = array_merge((array) ($this->opts['fallback_models'] ?? []), self::rankForFallback($this->listModels($acct)));
            $seen = $skip;
            $tries = 0;
            foreach ($names as $m) {
                $m = trim((string) $m);
                $low = strtolower($m);
                if ($m === '' || in_array($low, $seen, true)) {
                    continue;
                }
                $seen[] = $low;
                $cand = $acct;
                $cand['model'] = $m;
                $cand['resolved'] = '';
                $out[] = $cand;
                if (++$tries >= max(1, (int) $this->opts['model_fallback_tries'])) {
                    break;
                }
            }
        }
        foreach (self::alternates($ai) as $alt) {
            $sameKey = $alt['key'] === $acct['key'] && $alt['provider'] === $acct['provider'];
            $sameProvider = $alt['provider'] === $acct['provider'];
            if (in_array($kind, ['location', 'edge'], true) && $sameProvider) {
                continue; // حجب الموقع/الشبكة يخصّ نقطة المزود نفسها
            }
            if (in_array($kind, ['billing', 'auth', 'location', 'model'], true) && $sameKey) {
                continue; // نفس المفتاح = نفس المشكلة
            }
            if ($sameKey && strcasecmp(self::modelOf($alt), self::modelOf($acct)) === 0) {
                continue; // لا جديد فيه
            }
            $out[] = $alt;
        }
        return $out;
    }

    /** سبب مقتضب لعرض حالة كل بديل جرّبه المحرك */
    public static function shortReason(string $kind, bool $isRtl): string
    {
        $map = [
            'rate_day'     => ['الحصة اليومية منتهية', 'daily quota exhausted'],
            'rate_minute'  => ['حدّ الدقيقة', 'per-minute limit'],
            'rate_unknown' => ['حدّ معدل 429', 'rate limit 429'],
            'billing'      => ['مشكلة فوترة', 'billing issue'],
            'auth'         => ['المفتاح مرفوض', 'key rejected'],
            'location'     => ['الموقع الجغرافي مرفوض', 'location rejected'],
            'edge'         => ['حجب على شبكة المزود', 'blocked at provider edge'],
            'model'        => ['الموديل غير متاح', 'model unavailable'],
            'network'      => ['تعذر الاتصال', 'connection failed'],
            'timeout'      => ['مهلة دون ردّ', 'timed out'],
            'ssl'          => ['خطأ SSL', 'SSL error'],
            'server'       => ['عطل مؤقت 5xx', 'temporary 5xx'],
            'empty'        => ['ردّ فارغ', 'empty response'],
        ];
        $row = $map[$kind] ?? ['فشل', 'failed'];
        return $isRtl ? $row[0] : $row[1];
    }

    /** كم خطأً متتالياً من نوع واحد يُعدّ قاتلاً (المهلة أسرع: 2 بدل 4) */
    public static function fatalLimit(string $kind): int
    {
        return $kind === 'timeout' ? 2 : 4;
    }
    /* ═══════════════════ التفسير الموجّه للمستخدم ═══════════════════ */

    /** ⏱ مدة بشرية: «3 س و12 د» / «3h 12m» */
    public static function duration(float $sec, bool $isRtl): string
    {
        $sec = max(0, (int) round($sec));
        $h = intdiv($sec, 3600);
        $m = intdiv($sec % 3600, 60);
        $s = $sec % 60;
        if ($isRtl) {
            $parts = [];
            if ($h > 0) $parts[] = $h . ' س';
            if ($m > 0) $parts[] = $m . ' د';
            if ($s > 0 || $parts === []) $parts[] = $s . ' ث';
            return implode(' و', $parts);
        }
        $parts = [];
        if ($h > 0) $parts[] = $h . 'h';
        if ($m > 0) $parts[] = $m . 'm';
        if ($s > 0 || $parts === []) $parts[] = $s . 's';
        return implode(' ', $parts);
    }

    /** عدد المقاطع بصياغة سليمة: «مقطعين» / «5 مقاطع» / «1 chunk» */
    public static function chunksText(int $n, bool $isRtl): string
    {
        if (!$isRtl) {
            return $n . ' chunk' . ($n === 1 ? '' : 's');
        }
        if ($n === 1) return 'مقطعاً واحداً';
        if ($n === 2) return 'مقطعين';
        return $n . ($n > 10 ? ' مقطعاً' : ' مقاطع');
    }

    /** المنطقة الزمنية المعروضة في الرسائل: إعداد المنصة، ثم منطقة PHP، ثم القاهرة */
    public static function displayTimezone(array $config = []): string
    {
        $tz = trim((string) ($config['app']['timezone'] ?? ''));
        if ($tz === '') {
            $tz = (string) date_default_timezone_get();
        }
        if ($tz === 'UTC' || !self::validTimezone($tz)) {
            $tz = 'Africa/Cairo';
        }
        return $tz;
    }

    private static function validTimezone(string $tz): bool
    {
        try {
            new DateTimeZone($tz);
            return true;
        } catch (Exception $e) {
            return false;
        }
    }

    /**
     * 🕛 موعد تجدد الحصة اليومية: منتصف الليل بتوقيت المحيط الهادي حسب وثائق
     * Google (https://aistudio.google.com/docs/rate-limits) محوَّلاً للمنطقة $tzName.
     * يعيد [ts, in(ثانية), date(Y-m-d H:i), tz].
     */
    public static function dailyReset(string $tzName): array
    {
        $now = time();
        try {
            $pac = new DateTimeZone('America/Los_Angeles');
            $p = new DateTimeImmutable('now', $pac);
            $reset = $p->setTime(0, 0, 0);
            if ($reset->getTimestamp() <= $now) {
                $reset = $reset->modify('+1 day');
            }
            $ts = $reset->getTimestamp();
        } catch (Exception $e) {
            // بدون قاعدة المناطق: منتصف الليل بتوقيت المحيط الهادي = 08:00 UTC (التوقيت الشتوي)
            $ts = gmmktime(8, 0, 0, (int) gmdate('n'), (int) gmdate('j'), (int) gmdate('Y'));
            if ($ts <= $now) {
                $ts += 86400;
            }
        }
        try {
            $zone = new DateTimeZone($tzName);
        } catch (Exception $e) {
            $zone = new DateTimeZone('UTC');
            $tzName = 'UTC';
        }
        $local = (new DateTimeImmutable('@' . $ts))->setTimezone($zone);
        return ['ts' => $ts, 'in' => $ts - $now, 'date' => $local->format('Y-m-d H:i'), 'tz' => $tzName];
    }

    /** نص الحد المنتهي من معلومات الحصة: «100 طلب/يوم»، «250,000 رمز/دقيقة» */
    private static function limitText(?array $q, bool $isRtl): string
    {
        if (!is_array($q) || (int) ($q['value'] ?? 0) <= 0) {
            return $isRtl ? 'لم يذكرها المزود في ردّه' : 'not stated in the provider response';
        }
        $v = number_format((int) $q['value']);
        $unit = !empty($q['tokens']) ? ($isRtl ? 'رمز' : 'tokens') : ($isRtl ? 'طلب' : 'requests');
        $per = ($q['per'] ?? '') === 'day' ? ($isRtl ? 'يوم' : 'day') : (($q['per'] ?? '') === 'minute' ? ($isRtl ? 'دقيقة' : 'minute') : '');
        return $per === '' ? $v . ' ' . $unit : $v . ' ' . $unit . '/' . $per;
    }

    /**
     * 🔍 تفسير نتيجة الاستدعاء للمرء: عنوان دقيق + حقائق + خطوات تالية (عربي/إنجليزي).
     * $x سياق اختياري: label / done / total / tried[[label,ok,kind]] / waits / waited /
     *   streak / stop_reason / timeout / config / provider
     * الخطوات نص عادي، وما بين علامتي ` ` يُعرض بخط الشيفرة.
     */
    public static function explain(array $res, bool $isRtl, array $x = []): array
    {
        $kind = (string) ($res['kind'] ?? 'http');
        $http = (int) ($res['http'] ?? 0);
        $label = (string) ($x['label'] ?? '');
        $done = (int) ($x['done'] ?? 0);
        $total = (int) ($x['total'] ?? 0);
        $left = max(0, $total - $done);
        $isGemini = ($x['provider'] ?? '') === 'gemini';
        $out = ['kind' => $kind, 'level' => 'error', 'title' => '', 'facts' => [], 'steps' => [], 'help' => '', 'help_label' => '', 'raw' => trim((string) ($res['message'] ?? ''))];
        if ($label !== '') {
            $out['facts'][] = [$isRtl ? 'المزود والموديل' : 'Provider / model', $label];
        }
        if ($total > 0) {
            $out['facts'][] = [$isRtl ? 'الإنجاز' : 'Progress', $isRtl
                ? $done . ' من ' . $total . ' — المتبقي ' . self::chunksText($left, true)
                : $done . ' of ' . $total . ' — ' . self::chunksText($left, false) . ' remaining'];
        }
        $tried = (array) ($x['tried'] ?? []);
        if ($tried !== []) {
            $rows = [];
            foreach ($tried as $t) {
                $rows[] = (string) ($t['label'] ?? '') . ' — ' . (!empty($t['ok']) ? ($isRtl ? 'نجح' : 'OK') : self::shortReason((string) ($t['kind'] ?? ''), $isRtl));
            }
            $out['facts'][] = [$isRtl ? 'بدائل جرّبها المحرك تلقائياً' : 'Alternates tried automatically', implode(' · ', $rows)];
        }
        $resumeStep = static function (string $extra = '') use ($isRtl, $left): string {
            $btn = $isRtl ? '«متابعة المقاطع غير المنجزة»' : '“Continue unfinished chunks”';
            return $isRtl
                ? 'اضغط زر ' . $btn . ' أسفل الصفحة: يُرسل المتبقي فقط (' . KaAI::chunksText($left, true) . ') دون إعادة ما أُنجز.' . $extra
                : 'Press ' . $btn . ' at the bottom of the page: only the remaining ' . KaAI::chunksText($left, false) . ' are sent, without redoing finished work.' . $extra;
        };
        $altStep = $isRtl
            ? 'للعمل دون انتظار: أضف مفتاحاً لمزوّد بديل تحت `ai_api → alternates` في `includes/config.php` — يُستخدم تلقائياً عند نفاد حصة المزود الأساسي.'
            : 'To keep working without waiting, add a key for an alternate provider under `ai_api → alternates` in `includes/config.php` — it is used automatically when the primary provider runs out of quota.';
        $projectFact = $isRtl
            ? 'الحصة تُحتسب على مشروع Google كاملاً لا على المفتاح وحده، فمفتاح جديد من المشروع نفسه لن يزيدها. راقب حدودك وطبقة الاستخدام في Google AI Studio، أو استخدم مفتاحاً من مشروع آخر.'
            : 'Quotas apply to the whole Google project, not to the single key, so a new key from the same project will not raise them. Check your limits and usage tier in Google AI Studio, or use a key from a different project.';

        switch ($kind) {
            case 'rate_day':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: الحصة اليومية لموديل الذكاء الاصطناعي استُنفدت'
                    : 'Stopped automatically: the daily quota of the AI model is exhausted';
                $out['facts'][] = [$isRtl ? 'الحد المنتهي' : 'Exceeded limit', self::limitText($res['quota'] ?? null, $isRtl)];
                $tz = self::displayTimezone((array) ($x['config'] ?? []));
                $r = self::dailyReset($tz);
                $out['facts'][] = [$isRtl ? 'تجدد الحصة اليومية' : 'Daily quota resets', $isRtl
                    ? $r['date'] . ' بتوقيت ' . $r['tz'] . ' — بعد ' . self::duration($r['in'], true) . ' (منتصف الليل بتوقيت المحيط الهادي)'
                    : $r['date'] . ' (' . $r['tz'] . ' time) — in ' . self::duration($r['in'], false) . ' (midnight Pacific time)'];
                if ($left > 0) {
                    $out['steps'][] = $isRtl
                        ? 'بعد تجدد الحصة ' . $resumeStep()
                        : 'After the quota resets, ' . lcfirst($resumeStep());
                }
                $out['steps'][] = $altStep;
                if ($isGemini) {
                    $out['steps'][] = $projectFact;
                }
                $out['steps'][] = $isRtl
                    ? 'لتقليص عدد الطلبات إلى النصف تقريباً: ارفع `ai_api → chunk_words` إلى 800 (مقاطع أطول = طلبات أقل).'
                    : 'To roughly halve the number of requests, raise `ai_api → chunk_words` to 800 (longer chunks = fewer requests).';
                $out['help'] = $isGemini ? self::HELP_RATE_LIMITS : '';
                $out['help_label'] = $isRtl ? 'وثائق Google: حدود المعدل' : 'Google docs: rate limits';
                break;

            case 'rate_minute':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: حدّ الطلبات في الدقيقة لدى المزود تجاوز مدة الانتظار المسموحة'
                    : 'Stopped automatically: the provider’s per-minute limit exceeded the allowed waiting time';
                if (is_array($res['quota'] ?? null)) {
                    $out['facts'][] = [$isRtl ? 'الحد وفق ردّ المزود' : 'Limit (per provider)', self::limitText($res['quota'], $isRtl)];
                }
                $waits = (int) ($x['waits'] ?? 0);
                $out['facts'][] = [$isRtl ? 'الانتظار' : 'Waiting', $isRtl
                    ? 'انتظر المحرك ' . $waits . ' مرة (' . self::duration((float) ($x['waited'] ?? 0), true) . ') ثم توقف حفاظاً على وقتك'
                    : 'The engine waited ' . $waits . ' time' . ($waits === 1 ? '' : 's') . ' (' . self::duration((float) ($x['waited'] ?? 0), false) . ') then stopped to save your time'];
                if ($left > 0) {
                    $out['steps'][] = ($isRtl ? 'انتظر نحو دقيقة، ثم ' : 'Wait about a minute, then ') . ($isRtl ? $resumeStep() : lcfirst($resumeStep()));
                }
                $out['steps'][] = $isRtl
                    ? 'الملفات الطويلة مع حدّ منخفض تحتاج صبراً أطول: ارفع `ai_api → rate_wait_total` (الافتراضي 240 ثانية) أو `ai_api → rate_wait_max` (الافتراضي 60 ثانية).'
                    : 'Long files on a low limit need more patience: raise `ai_api → rate_wait_total` (default 240 seconds) or `ai_api → rate_wait_max` (default 60 seconds).';
                $out['steps'][] = $isRtl
                    ? 'أو قلّل عدد الطلبات برفع `ai_api → chunk_words` إلى 800، أو أضف مزوّداً بديلاً في `ai_api → alternates`.'
                    : 'Or send fewer requests by raising `ai_api → chunk_words` to 800, or add an alternate provider in `ai_api → alternates`.';
                $out['help'] = $isGemini ? self::HELP_RATE_LIMITS : '';
                $out['help_label'] = $isRtl ? 'وثائق Google: حدود المعدل' : 'Google docs: rate limits';
                break;

            case 'billing':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: حساب المزود لا يسمح بالطلبات (فوترة/رصيد)'
                    : 'Stopped automatically: the provider account does not allow requests (billing / balance)';
                $out['steps'][] = $isRtl
                    ? 'راجع حالة الفوترة والرصيد في حسابك لدى المزود (Google AI Studio وCloud Billing لمفتاح Gemini، أو لوحة Groq/OpenAI).'
                    : 'Check the billing status and balance of your provider account (Google AI Studio and Cloud Billing for a Gemini key, or the Groq/OpenAI dashboard).';
                $out['steps'][] = $isRtl
                    ? 'أو استخدم مفتاحاً آخر أو مزوّداً بديلاً في `ai_api` (المفتاح الأساسي أو `alternates`).'
                    : 'Or use another key or an alternate provider in `ai_api` (the primary key or `alternates`).';
                $out['steps'][] = $isRtl
                    ? 'هذا الخطأ لا يُحلّ بانتظار دقائق — يعود بالفوترة أو بتغيير المفتاح، ولهذا لم يُعِد المحرك المحاولة.'
                    : 'This error is not fixed by waiting a few minutes — it clears with billing or a different key, so the engine did not retry.';
                break;
            case 'rate_unknown':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود رفض الطلب بحدّ معدل (HTTP 429) دون أن يحدّد نوعه'
                    : 'Stopped automatically: the provider rejected the request with a rate limit (HTTP 429) without specifying its type';
                $ra = (float) ($res['retry_after'] ?? 0);
                $out['facts'][] = [$isRtl ? 'الانتظار الذي اقترحه المزود' : 'Wait suggested by the provider', $ra > 0
                    ? self::duration($ra, $isRtl)
                    : ($isRtl ? 'لم يقترح مدة' : 'none suggested')];
                if ($left > 0) {
                    $out['steps'][] = ($isRtl ? 'انتظر نحو دقيقة، ثم ' : 'Wait about a minute, then ') . ($isRtl ? $resumeStep() : lcfirst($resumeStep()));
                }
                if ($isGemini) {
                    $out['steps'][] = $isRtl
                        ? 'إن تكرر الأمر فالأرجح أن الحصة اليومية للموديل نفدت — راجع حدودك في Google AI Studio.'
                        : 'If this keeps happening, the model’s daily quota has most likely run out — check your limits in Google AI Studio.';
                }
                $out['steps'][] = $altStep;
                $out['help'] = $isGemini ? self::HELP_RATE_LIMITS : '';
                $out['help_label'] = $isRtl ? 'وثائق Google: حدود المعدل' : 'Google docs: rate limits';
                break;

            case 'auth':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: مفتاح الذكاء الاصطناعي مرفوض من المزود'
                    : 'Stopped automatically: the AI API key was rejected by the provider';
                $out['steps'][] = $isRtl
                    ? 'انسخ المفتاح كاملاً من جديد في `includes/config.php` ← `ai_api → api_key` ثم أعد تشغيل الخادم.'
                    : 'Copy the full key again into `includes/config.php` → `ai_api → api_key` and restart the server.';
                if ($isGemini) {
                    $out['steps'][] = $isRtl
                        ? 'أنشئ المفتاح من Google AI Studio، وتأكد أنه غير مقيَّد في Cloud Console بقيود API/IP.'
                        : 'Create the key in Google AI Studio and make sure it is not restricted (API/IP restrictions) in Cloud Console.';
                }
                $out['steps'][] = $isRtl
                    ? 'أو ضع مفتاحاً صالحاً لمزوّد بديل في `ai_api → alternates` فيُستخدم تلقائياً.'
                    : 'Or put a valid key for an alternate provider in `ai_api → alternates` and it is used automatically.';
                break;

            case 'location':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود يرفض الموقع الجغرافي للطلب'
                    : 'Stopped automatically: the provider rejects the request location';
                $out['steps'][] = $isRtl
                    ? 'أوقف الـVPN إن كان مفعلاً (مصر مدعومة رسمياً)، أو وجّه الاتصال عبر بلد مدعوم.'
                    : 'Disable your VPN if it is on (Egypt is officially supported), or route the connection through a supported country.';
                $out['steps'][] = $isRtl
                    ? 'أو أضف مزوّداً بديلاً لا يقيّد الموقع في `ai_api → alternates`.'
                    : 'Or add an alternate provider that does not restrict location in `ai_api → alternates`.';
                break;

            case 'edge':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: الطلب حُجب قبل وصوله إلى واجهة المزود (HTTP 403 من شبكة التوزيع)'
                    : 'Stopped automatically: the request was blocked before reaching the provider API (HTTP 403 from the edge network)';
                $out['steps'][] = $isRtl
                    ? 'هذا ليس خطأ مفتاح ولا نفاد حصة: الشبكة الأمامية للمزود رفضت الطلب القادم من عنوان هذا الجهاز/شبكته (حجب عنوان IP أو نطاق شبكة، أو حماية من الروبوتات).'
                    : 'This is not a key or quota error: the provider’s front network refused the request coming from this machine’s address / network (blocked IP or network range, or bot protection).';
                $out['steps'][] = $isRtl
                    ? 'أعد المحاولة بعد قليل' . ($left > 0 ? ' بزر «متابعة المقاطع غير المنجزة»' : '') . '، وجرّب من شبكة أخرى (مثلاً نقطة اتصال الهاتف) لمعرفة هل الحجب يخصّ شبكتك.'
                    : 'Try again in a little while' . ($left > 0 ? ' with “Continue unfinished chunks”' : '') . ', and test from another network (for example the phone’s hotspot) to see whether the block concerns your network.';
                $out['steps'][] = $isRtl
                    ? 'أو أضف مزوّداً بديلاً في `ai_api → alternates`: نقطة اتصال مختلفة قد لا تكون محجوبة.'
                    : 'Or add an alternate provider in `ai_api → alternates`: a different endpoint may not be blocked.';
                break;

            case 'precondition':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود يشترط تفعيل واجهة Generative Language API في المشروع'
                    : 'Stopped automatically: the provider requires the Generative Language API to be enabled on the project';
                $out['steps'][] = $isRtl
                    ? 'فعّلها من Google Cloud Console ← APIs & Services، أو استخدم مفتاح Google AI Studio مباشرة.'
                    : 'Enable it in Google Cloud Console → APIs & Services, or use a Google AI Studio key directly.';
                break;

            case 'model':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: اسم الموديل المضبوط غير متاح لهذا المفتاح'
                    : 'Stopped automatically: the configured model name is not available for this key';
                $out['steps'][] = $isRtl
                    ? 'حدّث `ai_api → model` في `includes/config.php` (جرّب `gemini-flash-latest`)، أو افتح `diagnostics.php?test=ai` ليقترح موديلاً متاحاً لمفتاحك.'
                    : 'Update `ai_api → model` in `includes/config.php` (try `gemini-flash-latest`), or open `diagnostics.php?test=ai` to get an available model for your key.';
                break;

            case 'ssl':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: فشل التحقق من شهادة SSL أثناء الاتصال بالمزود'
                    : 'Stopped automatically: SSL certificate verification failed while contacting the provider';
                $out['steps'][] = $isRtl
                    ? 'تأكد من وجود `certs/cacert.pem` داخل المشروع (نزّله من curl.se/docs/caextract)، أو عيّن `curl.cainfo` في php.ini على ويندوز، ثم أعد تشغيل الخادم.'
                    : 'Make sure `certs/cacert.pem` exists in the project (download it from curl.se/docs/caextract), or set `curl.cainfo` in php.ini on Windows, then restart the server.';
                break;

            case 'network':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: تعذر الاتصال بمزود الذكاء الاصطناعي'
                    : 'Stopped automatically: could not reach the AI provider';
                $out['steps'][] = $isRtl
                    ? 'تحقق من الإنترنت/الجدار الناري ثم أعد المحاولة' . ($left > 0 ? ' بزر «متابعة المقاطع غير المنجزة»' : '') . '.'
                    : 'Check the internet connection / firewall and try again' . ($left > 0 ? ' with “Continue unfinished chunks”' : '') . '.';
                break;

            case 'timeout':
                $t = (int) ($x['timeout'] ?? 0);
                $streak = (int) ($x['streak'] ?? 0);
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود لم يستجع خلال ' . $t . ' ثانية' . ($streak > 1 ? ' — تكرر ذلك في ' . $streak . ' مقاطع متتالية' : '')
                    : 'Stopped automatically: the provider did not answer within ' . $t . ' seconds' . ($streak > 1 ? ' — repeated on ' . $streak . ' consecutive chunks' : '');
                $out['steps'][] = $isRtl
                    ? 'أعد المحاولة بعد قليل؛ قد يكون المزود مشغولاً الآن.'
                    : 'Try again in a little while; the provider may be busy right now.';
                $out['steps'][] = $isRtl
                    ? 'إن تكرر: قلّل `ai_api → chunk_words` (مقاطع أقصر = ردّ أسرع) أو بدّل الموديل في `ai_api → model`.'
                    : 'If it repeats: lower `ai_api → chunk_words` (shorter chunks = faster answers) or change the model in `ai_api → model`.';
                break;

            case 'server':
                $attempts = (int) ($x['attempts'] ?? ($res['attempts'] ?? 1));
                $out['level'] = 'warn';
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود يعاني عطلاً مؤقتاً (HTTP ' . $http . ') واستمر بعد ' . $attempts . ' محاولات'
                    : 'Stopped automatically: the provider has a temporary failure (HTTP ' . $http . ') that persisted after ' . $attempts . ' attempts';
                $out['steps'][] = $isRtl
                    ? 'أعد المحاولة بعد نحو دقيقة' . ($left > 0 ? ' بزر «متابعة المقاطع غير المنجزة»' : '') . '.'
                    : 'Try again in about a minute' . ($left > 0 ? ' with “Continue unfinished chunks”' : '') . '.';
                break;

            case 'empty':
                $out['level'] = 'warn';
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود أعاد ردّاً فارغاً'
                    : 'Stopped automatically: the provider returned an empty response';
                $out['steps'][] = $isRtl
                    ? 'أعد المحاولة بعد قليل؛ إن تكرر فبدّل الموديل في `ai_api → model`.'
                    : 'Try again in a little while; if it repeats, change the model in `ai_api → model`.';
                break;

            case 'blocked':
                $out['level'] = 'warn';
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود حجب هذا النص بفلتر المحتوى لديه'
                    : 'Stopped automatically: the provider blocked this text with its content filter';
                $out['steps'][] = $isRtl
                    ? 'هذا يخصّ المقطع نفسه: أعد صياغته يدوياً أو جرّب قوة صياغة أخرى.'
                    : 'This concerns the chunk itself: rewrite it by hand or try another paraphrasing strength.';
                break;

            case 'bad_request':
                $out['title'] = $isRtl
                    ? 'توقّف تلقائي: المزود رفض الطلب (HTTP ' . $http . ')'
                    : 'Stopped automatically: the provider rejected the request (HTTP ' . $http . ')';
                $out['steps'][] = $isRtl
                    ? 'راجع رسالة المزود الحرفية أدناه — غالباً اسم موديل أو إعداد غير مدعوم.'
                    : 'Read the verbatim provider message below — usually an unsupported model name or setting.';
                break;

            default:
                $out['title'] = $isRtl
                    ? 'فشل الاتصال بمزود الذكاء الاصطناعي (HTTP ' . ($http > 0 ? $http : '؟') . ')'
                    : 'AI provider call failed (HTTP ' . ($http > 0 ? $http : '?') . ')';
                $out['steps'][] = $isRtl
                    ? 'راجع رسالة المزود الحرفية أدناه، أو افتح `diagnostics.php?test=ai` لاختبار فوري.'
                    : 'Read the verbatim provider message below, or open `diagnostics.php?test=ai` for an instant test.';
                break;
        }
        return $out;
    }

    /**
     * ⏱ إشعار انتهاء الوقت المخصص للمعالجة قبل إكمال كل المقاطع (خطر لا خطأ):
     * المقاطع المتبقية لم تُرسل أصلاً، وزر المتابعة يكملها.
     */
    public static function timeLimitNotice(bool $isRtl, int $left, int $timeLimit): array
    {
        return [
            'kind' => 'time_left',
            'level' => 'warn',
            'title' => $isRtl
                ? 'انتهى الوقت المخصص للمعالجة قبل إكمال كل المقاطع'
                : 'The processing time budget ran out before all chunks were done',
            'facts' => [[
                $isRtl ? 'مقاطع لم تُرسل بعد' : 'Chunks not sent yet',
                $isRtl ? self::chunksText($left, true) : self::chunksText($left, false),
            ]],
            'steps' => $isRtl ? [
                'اضغط «متابعة المقاطع غير المنجزة» لإكمال الباقي — كل ضغطة تعالج ما يستوعبه الوقت.',
                'أو ارفع `ai_api → time_limit` (القيمة الحالية ' . $timeLimit . ' ثانية) في `includes/config.php`.',
            ] : [
                'Press “Continue unfinished chunks” to finish the rest — each press processes what fits in the time budget.',
                'Or raise `ai_api → time_limit` (currently ' . $timeLimit . ' seconds) in `includes/config.php`.',
            ],
            'help' => '',
            'help_label' => '',
            'raw' => '',
        ];
    }
}
