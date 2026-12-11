<?php
/**
 * طبقة الإعدادات الديناميكية - Dynamic Settings Layer
 * ------------------------------------------------------
 * فكرة النظام:
 *   - القيم الافتراضية تُعرَّف في config.php / config-free.php
 *   - ما يضبطه المالك من لوحة الإعدادات (admin-settings.php) يُحفظ
 *     في data/settings.json ويُدمج فوق الافتراضي عند كل تحميل
 *   - النتيجة: المالك يتحكم في هوية الموقع والخطط والدفع والمنصة
 *     والبريد من واجهة الويب مباشرة — بدون لمس أي ملف كود
 *
 * الأقسام القابلة للضبط من اللوحة (white-list):
 *   site     → الهوية (الاسم والوصف بالعربية والإنجليزية)
 *   plans    → حدود الخطط (ضيف / مجاني / مدفوع) والمصادر والبارافريزر
 *   billing  → السعر وتعليمات الدفع وبيانات التواصل
 *   platform → المنصة التعليمية (الرابط والاسم والوصف)
 *   mailer   → البريد الصادر ومدة صلاحية رابط الاسترجاع
 */

declare(strict_types=1);

// رفّة حالة البوابة — نسخ احتياطي للملفات في قاعدة البيانات الخارجية
require_once __DIR__ . '/state-sync.php';

class KaSettings
{
    private static ?array $overrides = null;

    /** الأقسام المسموح كتابتها من لوحة الإعدادات */
    public const EDITABLE = ['site', 'plans', 'billing', 'platform', 'mailer'];

    /** مسار ملف الإعدادات المحفوظة */
    public static function file(): string
    {
        return __DIR__ . '/../data/settings.json';
    }

    /** قراءة الـ overrides المحفوظة (مع كاش ضمن الطلب) */
    public static function load(): array
    {
        if (self::$overrides === null) {
            self::$overrides = [];
            $f = self::file();
            if (file_exists($f)) {
                $data = json_decode((string) file_get_contents($f), true);
                if (is_array($data)) {
                    self::$overrides = $data;
                }
            }
        }
        return self::$overrides;
    }

    /**
     * دمج الإعدادات المحفوظة فوق مصفوفة config الافتراضية.
     * تُستدعى من config.php و config-free.php قبل الإرجاع، لذا كل ما
     * يقرأ $config[...] في المشروع يحصل تلقائياً على القيم المضبوطة.
     */
    public static function apply(array $config): array
    {
        foreach (self::load() as $section => $values) {
            if (!in_array($section, self::EDITABLE, true) || !is_array($values)) {
                continue;
            }
            if (!isset($config[$section]) || !is_array($config[$section])) {
                $config[$section] = $values;
                continue;
            }
            $config[$section] = self::merge($config[$section], $values);
        }
        return $config;
    }

    /**
     * دمج عميق: القوائم المفهرسة (مثل sources) تُستبدل كاملة،
     * والمصفوفات الترابطية (مثل guest/free/paid) تُدمج مفتاحاً بمفتاح.
     */
    private static function merge(array $base, array $over): array
    {
        foreach ($over as $k => $v) {
            if (is_array($v)
                && isset($base[$k]) && is_array($base[$k])
                && !array_is_list($v) && !array_is_list($base[$k])) {
                $base[$k] = self::merge($base[$k], $v);
            } else {
                $base[$k] = $v;
            }
        }
        return $base;
    }

    /**
     * حفظ قسم (أو أقسام) كاملة من لوحة الإعدادات.
     * الأقسام غير المسموحة تُتجاهل (حماية من العبث عبر POST مزوّر).
     */
    public static function save(array $sections): bool
    {
        $current = self::load();
        foreach ($sections as $section => $values) {
            if (!in_array($section, self::EDITABLE, true) || !is_array($values)) {
                continue;
            }
            $current[$section] = $values;
        }
        $dir = dirname(self::file());
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        // حماية مجلد data من الوصول عبر الويب
        @file_put_contents($dir . '/.htaccess', "Order deny,allow\nDeny from all\n");
        $ok = @file_put_contents(
            self::file(),
            json_encode($current, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            LOCK_EX
        ) !== false;
        if ($ok) {
            self::$overrides = $current;
            // رفّة الحالة: سجّل الإعدادات الجديدة في قاعدة البيانات الخارجية
            KaStateSync::markDirty(['settings' => self::file()]);
        }
        return $ok;
    }

    /** تصفير الإعدادات المحفوظة (العودة للافتراضي في config.php) */
    public static function resetAll(): bool
    {
        self::$overrides = [];
        $dir = dirname(self::file());
        if (is_dir($dir)) {
            return @unlink(self::file());
        }
        return true;
    }

    /* =========================================================
       العلامة التجارية — Branding helpers
       ========================================================= */

    /** اسم الموقع المضبوط (أو فارغ ليعرض الاسم الافتراضي) */
    public static function brandName(array $config, string $lang): string
    {
        $site = is_array($config['site'] ?? null) ? $config['site'] : [];
        $name = trim((string) ($site[$lang === 'ar' ? 'brand_ar' : 'brand_en'] ?? ''));
        return $name;
    }

    /** وصف الموقع المضبوط (أو فارغ ليعرض الوصف الافتراضي) */
    public static function brandDescription(array $config, string $lang): string
    {
        $site = is_array($config['site'] ?? null) ? $config['site'] : [];
        $desc = trim((string) ($site[$lang === 'ar' ? 'description_ar' : 'description_en'] ?? ''));
        return $desc;
    }

    /* =========================================================
       ضمان وجود حساب المالك — Owner bootstrap
       =========================================================
       الملف data/users.json قد يُحذف (ترقية/نقل/خطأ يدوي) — هنا
       يُعاد إنشاء حساب المالك تلقائياً من قيم bootstrap_owner في
       config، بلا أي حسابات تجريبية. لو يوجد أدمن بالفعل لا يُلمس شيء.
     */
    public static function ensureOwner(array $config, string $usersFile): ?string
    {
        $owner = $config['bootstrap_owner'] ?? null;
        if (!is_array($owner) || empty($owner['username']) || empty($owner['password'])) {
            return null;
        }

        $users = [];
        if (file_exists($usersFile)) {
            $raw = json_decode((string) file_get_contents($usersFile), true);
            if (is_array($raw)) {
                $users = $raw;
            }
        }
        // يوجد أدمن بالفعل؟ لا نلمس شيئاً
        foreach ($users as $u) {
            if (($u['role'] ?? '') === 'admin') {
                return null;
            }
        }

        $username = (string) $owner['username'];
        $users[$username] = [
            'password' => password_hash((string) $owner['password'], PASSWORD_DEFAULT),
            'role'     => 'admin',
            'name'     => (string) ($owner['name'] ?? 'Owner'),
            'email'    => (string) ($owner['email'] ?? ''),
            'plan'     => 'paid',
            'api_key'  => 'spc_owner_' . bin2hex(random_bytes(10)),
            'created'  => date('Y-m-d H:i:s'),
        ];

        $dir = dirname($usersFile);
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        @file_put_contents($dir . '/.htaccess', "Order deny,allow\nDeny from all\n");
        @file_put_contents($usersFile, json_encode($users, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
        // رفّة الحالة: حساب المالك أُعيد إنشاؤه — سجّله
        KaStateSync::markDirty(['users' => $usersFile]);

        return $username;
    }
}
