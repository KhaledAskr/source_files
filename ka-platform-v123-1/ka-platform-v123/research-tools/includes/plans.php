<?php
/**
 * نظام الخطط والاشتراكات - Plans & Quota System
 * ------------------------------------------------
 * ثلاث خطط:
 *   guest = دخول كضيف (تجربة)     -> لا تتعدي 100 كلمة للفحص الواحد
 *   free  = حساب مجاني            -> محدود بـ 200 كلمة أو 500 حرف
 *   paid  = حساب مدفوع            -> كامل الخدمات بلا حدود
 *
 * - يمكن تعديل حدود كل خطة من config.php أو config-free.php تحت مفتاح 'plans'
 * - الاستهلاك اليومي يُحفظ في data/usage.json (بدون قاعدة بيانات)
 * - كل الأحرف/الكلمات تُحسب بطريقة تدعم العربية (Unicode)
 */

declare(strict_types=1);

class Plans
{
    /** التعريفات الافتراضية للخطط (يمكن تجاوزها من $config['plans']) */
    private const DEFAULT_PLANS = [
        'guest' => [
            'label_ar'       => 'تجربة كضيف',
            'label_en'       => 'Guest Trial',
            'badge_ar'       => 'ضيف',
            'badge_en'       => 'Guest',
            'max_words'      => 100,   // الحد الأقصى لكلمات الفحص الواحد
            'max_chars'      => 600,   // سقف حروف مساعد (≈ 100 كلمة عربية)
            'daily_checks'   => 3,     // عدد الفحوصات اليومية (0 = بلا حد)
            'max_upload_mb'  => 2,
            'sources'        => ['crossref', 'openalex'],
            'paraphraser'    => false,
        ],
        'free' => [
            'label_ar'       => 'حساب مجاني',
            'label_en'       => 'Free Account',
            'badge_ar'       => 'مجاني',
            'badge_en'       => 'Free',
            'max_words'      => 200,   // 200 كلمة
            'max_chars'      => 500,   // أو 500 حرف (الحد الأصغر هو المطبق)
            'daily_checks'   => 10,
            'max_upload_mb'  => 8,
            'sources'        => ['crossref', 'openalex', 'pubmed', 'doaj'],
            'paraphraser'    => false,
        ],
        'paid' => [
            'label_ar'       => 'حساب مدفوع',
            'label_en'       => 'Paid Account',
            'badge_ar'       => 'مدفوع',
            'badge_en'       => 'Pro',
            'max_words'      => 0,     // 0 = بلا حدود
            'max_chars'      => 0,
            'daily_checks'   => 0,
            'max_upload_mb'  => 20,
            'sources'        => '*',   // كل المصادر
            'paraphraser'    => true,
        ],
    ];

    private static ?array $cache = null;

    /* ============================================================
       تعريفات الخطط
       ============================================================ */

    /** دمج الافتراضي مع إعدادات config */
    public static function all(?array $config = null): array
    {
        if (self::$cache !== null && $config === null) {
            return self::$cache;
        }
        $plans = self::DEFAULT_PLANS;
        if ($config && isset($config['plans']) && is_array($config['plans'])) {
            foreach ($config['plans'] as $key => $overrides) {
                if (isset($plans[$key]) && is_array($overrides)) {
                    $plans[$key] = array_merge($plans[$key], $overrides);
                }
            }
        }
        if ($config !== null) {
            self::$cache = $plans;
        }
        return $plans;
    }

    public static function get(?array $config, string $planKey): array
    {
        $plans = self::all($config);
        return $plans[$planKey] ?? $plans['free'];
    }

    /** مفتاح خطة صالح فقط */
    public static function normalize(string $planKey): string
    {
        return isset(self::DEFAULT_PLANS[$planKey]) ? $planKey : 'free';
    }

    /* ============================================================
       عدّ الكلمات والأحرف (دعم كامل للعربية)
       ============================================================ */

    /** عدد الكلمات - يدعم العربية والإنجليزية (Unicode word count) */
    public static function countWords(string $text): int
    {
        $text = trim((string) preg_replace('/\s+/u', ' ', $text));
        if ($text === '') {
            return 0;
        }
        preg_match_all('/[\p{L}\p{N}]+/u', $text, $m);
        return count($m[0]);
    }

    /** عدد الأحرف بدون مسافات */
    public static function countChars(string $text): int
    {
        return mb_strlen((string) preg_replace('/\s+/u', '', $text), 'UTF-8');
    }

    /* ============================================================
       تتبع الاستهلاك اليومي (بدون قاعدة بيانات)
       ============================================================ */

    private static function usageFile(?array $config): string
    {
        if ($config && !empty($config['users_file'])) {
            return dirname($config['users_file']) . '/usage.json';
        }
        return __DIR__ . '/../data/usage.json';
    }

    private static function today(): string
    {
        return date('Y-m-d');
    }

    private static function readUsage(?array $config): array
    {
        $file = self::usageFile($config);
        if (!file_exists($file)) {
            return [];
        }
        $data = json_decode((string) file_get_contents($file), true);
        return is_array($data) ? $data : [];
    }

    private static function writeUsage(?array $config, array $data): void
    {
        $file = self::usageFile($config);
        $dir = dirname($file);
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        // حذف الأيام القديمة (الاحتفاظ بآخر يومين فقط)
        $dates = array_keys($data);
        sort($dates);
        while (count($dates) > 2) {
            $oldest = array_shift($dates);
            unset($data[$oldest]);
        }
        @file_put_contents($file, json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
    }

    /** استهلاك مستخدم معيّن اليوم */
    public static function getUsage(?array $config, string $userId): array
    {
        $data = self::readUsage($config);
        $today = self::today();
        $entry = $data[$today][$userId] ?? null;
        if (!is_array($entry) || ($entry['date'] ?? '') !== $today) {
            return ['date' => $today, 'checks' => 0, 'words' => 0, 'chars' => 0];
        }
        return [
            'date'   => $today,
            'checks' => (int) ($entry['checks'] ?? 0),
            'words'  => (int) ($entry['words'] ?? 0),
            'chars'  => (int) ($entry['chars'] ?? 0),
        ];
    }

    /** تسجيل استهلاك فحص جديد */
    public static function consume(?array $config, string $userId, int $words, int $chars): void
    {
        $data = self::readUsage($config);
        $today = self::today();
        if (!isset($data[$today]) || !is_array($data[$today])) {
            $data[$today] = [];
        }
        $cur = $data[$today][$userId] ?? null;
        if (!is_array($cur) || ($cur['date'] ?? '') !== $today) {
            $cur = ['date' => $today, 'checks' => 0, 'words' => 0, 'chars' => 0];
        }
        $cur['checks'] = (int) ($cur['checks'] ?? 0) + 1;
        $cur['words']  = (int) ($cur['words'] ?? 0) + max(0, $words);
        $cur['chars']  = (int) ($cur['chars'] ?? 0) + max(0, $chars);
        $data[$today][$userId] = $cur;
        self::writeUsage($config, $data);
    }

    /* ============================================================
       فحص الحصص والحدود
       ============================================================ */

    /**
     * التحقق من أن نصاً معيناً مسموح به ضمن الخطة
     * @return array{ok:bool, error:?string, message_ar:string, message_en:string, details:array}
     */
    public static function checkQuota(?array $config, string $planKey, string $userId, int $words, int $chars): array
    {
        $plan    = self::get($config, $planKey);
        $maxW    = (int) ($plan['max_words'] ?? 0);
        $maxC    = (int) ($plan['max_chars'] ?? 0);
        $maxChk  = (int) ($plan['daily_checks'] ?? 0);
        $usage   = self::getUsage($config, $userId);

        $details = [
            'plan'          => $planKey,
            'max_words'     => $maxW,
            'max_chars'     => $maxC,
            'daily_checks'  => $maxChk,
            'words'         => $words,
            'chars'         => $chars,
            'usage'         => $usage,
        ];

        // 1) حد الفحوصات اليومية
        if ($maxChk > 0 && $usage['checks'] >= $maxChk) {
            return [
                'ok'         => false,
                'error'      => 'daily_checks_limit',
                'message_ar' => "انتهت الفحوصات اليومية لخطتك ({$maxChk} فحص يومياً). قم بالترقية للحصول على فحوصات غير محدودة.",
                'message_en' => "Daily check limit reached for your plan ({$maxChk}/day). Upgrade for unlimited checks.",
                'details'    => $details,
            ];
        }

        // 2) حد الكلمات (0 = بلا حد)
        if ($maxW > 0 && $words > $maxW) {
            return [
                'ok'         => false,
                'error'      => 'word_limit_exceeded',
                'message_ar' => "النص يتخطى حد خطتك: {$words} كلمة والحد الأقصى {$maxW} كلمة للفحص الواحد. قم بالترقية للخطة المدفوعة للفحص غير المحدود.",
                'message_en' => "Text exceeds your plan limit: {$words} words (max {$maxW} words per check). Upgrade to the paid plan for unlimited checking.",
                'details'    => $details,
            ];
        }

        // 3) حد الأحرف (0 = بلا حد)
        if ($maxC > 0 && $chars > $maxC) {
            return [
                'ok'         => false,
                'error'      => 'char_limit_exceeded',
                'message_ar' => "النص يتخطى حد خطتك: {$chars} حرف والحد الأقصى {$maxC} حرف للفحص الواحد. قم بالترقية للخطة المدفوعة للفحص غير المحدود.",
                'message_en' => "Text exceeds your plan limit: {$chars} characters (max {$maxC} characters per check). Upgrade to the paid plan for unlimited checking.",
                'details'    => $details,
            ];
        }

        return ['ok' => true, 'error' => null, 'message_ar' => '', 'message_en' => '', 'details' => $details];
    }

    /* ============================================================
       الصلاحيات حسب الخطة
       ============================================================ */

    /** المصادر المسموح بها للخطة (null = الكل) */
    public static function allowedSources(?array $config, string $planKey): ?array
    {
        $plan = self::get($config, $planKey);
        $src  = $plan['sources'] ?? '*';
        if ($src === '*' || (is_array($src) && empty($src))) {
            return is_array($src) ? $src : null;
        }
        return is_array($src) ? $src : null;
    }

    /** هل الخطة تسمح بإعادة الصياغة (البارافريزر)؟ */
    public static function allowsParaphraser(?array $config, string $planKey): bool
    {
        $plan = self::get($config, $planKey);
        return (bool) ($plan['paraphraser'] ?? false);
    }

    /** ملخص الخطة الحالية للعرض في الواجهة */
    public static function summary(?array $config, string $planKey, string $userId, string $lang = 'ar'): array
    {
        $plan    = self::get($config, $planKey);
        $usage   = self::getUsage($config, $userId);
        $maxW    = (int) ($plan['max_words'] ?? 0);
        $maxC    = (int) ($plan['max_chars'] ?? 0);
        $maxChk  = (int) ($plan['daily_checks'] ?? 0);

        return [
            'key'            => $planKey,
            'label'          => $lang === 'ar' ? ($plan['label_ar'] ?? '') : ($plan['label_en'] ?? ''),
            'badge'          => $lang === 'ar' ? ($plan['badge_ar'] ?? '') : ($plan['badge_en'] ?? ''),
            'max_words'      => $maxW,
            'max_chars'      => $maxC,
            'daily_checks'   => $maxChk,
            'usage'          => $usage,
            'checks_left'    => $maxChk > 0 ? max(0, $maxChk - $usage['checks']) : null,
            'is_unlimited'   => ($maxW === 0 && $maxC === 0),
        ];
    }
}
