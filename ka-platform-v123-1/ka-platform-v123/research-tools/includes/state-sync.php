<?php
/**
 * رفّة حالة البوابة — Portal State Raft (جانب PHP)
 * ============================================================
 * تنسخ هذه الوحدة ملفات بيانات البوابة (users.json / settings.json /
 * resets.json) إلى قاعدة بيانات المنصة التعليمية (خادم Express) بعد كل
 * تغيير، ويستعيدها الخادم عند كل إقلاع بارد — فيبقى النظام كله عاملاً
 * حتى على الاستضافات ذات أنظمة الملفات المؤقتة أو الموزعة.
 *
 * اتجاها المزامنة:
 *   دفع (push): بعد أي كتابة لملفات البيانات → POST موقّع HMAC-SHA256
 *     إلى {PORTAL_API_URL}/api/internal/portal-state
 *   سحب (pull): عند تسجيل الدخول من البوابة → GET موقّع يجلب أحدث
 *     نسخة من القاعدة (مثال: كلمة مرور المالك غُيّرت من لوحة المنصة)
 *     ويُحدّث الملفات المحلية.
 *
 * عنوان خادم المنصة (ترتيب الأولوية):
 *   1) متغير البيئة PORTAL_API_URL (حاوية Docker / Render)
 *   2) ملف data/cloud-sync.json {"api_url": "..."} — يضبطه المالك من
 *      لوحة الإعدادات ← «المزامنة السحابية» (الحل الأنسب لـ InfinityFree
 *      حيث لا تتوفر متغيرات بيئة)
 *   3) http://127.0.0.1:{API_PORT|4000} — المنصة في نفس الحاوية/الجهاز
 *
 * الفشل صامت تماماً: التطوير المحلي بلا خادم منصة يعمل كالعادة.
 * ============================================================
 */

declare(strict_types=1);

class KaStateSync
{
    /** هل تغيّرت الحالة خلال هذا الطلب؟ */
    private static bool $dirty = false;

    /** هل جدول الإرسال عند نهاية الطلب؟ */
    private static bool $flushScheduled = false;

    /** مسارات الملفات المعروفة (تُكتمل المفقودة من مجلد users) */
    private static array $paths = [];

    /** مجلد بيانات البوابة (users.json ورفاقه) */
    private const DATA_DIR = __DIR__ . '/../data/';

    // ================================================================
    // الإعدادات — عنوان خادم المنصة
    // ================================================================

    /** عنوان قاعدة API للمنصة التعليمية (بدون / في النهاية) أو '' للوضع المحلي */
    public static function apiUrl(): string
    {
        // 1) متغير بيئة (الحاويات)
        $env = getenv('PORTAL_API_URL');
        if (is_string($env) && trim($env) !== '') {
            return rtrim(trim($env), '/');
        }
        // 2) ملف إعداد المالك (الاستضافات المشتركة — InfinityFree)
        $status = self::readCloudSyncConfig();
        if (!empty($status['api_url'])) {
            return rtrim((string) $status['api_url'], '/');
        }
        // 3) المنصة في نفس الجهاز/الحاوية
        $port = getenv('API_PORT');
        $port = (is_string($port) && $port !== '') ? $port : '4000';
        return 'http://127.0.0.1:' . $port;
    }

    /** قراءة data/cloud-sync.json (إعداد لوحة التحكم) */
    public static function readCloudSyncConfig(): array
    {
        $f = self::DATA_DIR . 'cloud-sync.json';
        if (!is_file($f)) return [];
        $j = json_decode((string) file_get_contents($f), true);
        return is_array($j) ? $j : [];
    }

    /** حفظ إعداد الرابط من لوحة الإعدادات */
    public static function saveApiUrl(string $url): void
    {
        $url = trim($url);
        $dir = self::DATA_DIR;
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }
        if ($url === '') {
            @unlink($dir . 'cloud-sync.json');
            return;
        }
        @file_put_contents(
            $dir . 'cloud-sync.json',
            json_encode(['api_url' => rtrim($url, '/')], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
        );
    }

    /** قراءة سجل آخر عملية مزامنة (للوحة الإعدادات) */
    public static function readStatus(): array
    {
        $f = self::DATA_DIR . 'state-sync.json';
        if (!is_file($f)) return [];
        $j = json_decode((string) file_get_contents($f), true);
        return is_array($j) ? $j : [];
    }

    private static function saveStatus(array $status): void
    {
        @file_put_contents(
            self::DATA_DIR . 'state-sync.json',
            json_encode($status, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
        );
    }

    // ================================================================
    // الدفع — بعد كل كتابة لملفات البيانات
    // ================================================================

    /** علّم الحالة متغيّرة — يُستدعى بعد كل كتابة لملفات البيانات */
    public static function markDirty(array $paths = []): void
    {
        foreach ($paths as $key => $path) {
            if (is_string($path) && $path !== '') {
                self::$paths[$key] = $path;
            }
        }
        self::$dirty = true;
        if (!self::$flushScheduled) {
            self::$flushScheduled = true;
            register_shutdown_function([self::class, 'flush']);
        }
    }

    /** إرسال الإشعار (مرة واحدة كحد أقصى في الطلب — يُنفَّذ عند النهاية) */
    public static function flush(): void
    {
        if (!self::$dirty) {
            return;
        }
        self::$dirty = false;
        try {
            self::push();
        } catch (\Throwable $e) {
            // الرفّة غير حرجة — لا تعطل أي عملية
        }
    }

    /** بناء الحمولة وإرسالها إلى خادم المنصة */
    private static function push(): void
    {
        if (!function_exists('curl_init')) {
            return;
        }
        $usersFile = self::$paths['users']
            ?? (isset(self::$paths['settings']) ? dirname(self::$paths['settings']) . '/users.json' : null)
            ?? self::DATA_DIR . 'users.json';
        if (!is_file($usersFile)) {
            return; // لا مستخدمين بعد — لا شيء للحفظ
        }
        $dir = dirname($usersFile);

        $usersContent = (string) file_get_contents($usersFile);
        if (trim($usersContent) === '') {
            return;
        }

        $payload = ['users' => $usersContent];

        $settingsFile = self::$paths['settings'] ?? $dir . '/settings.json';
        if (is_file($settingsFile)) {
            $payload['settings'] = (string) file_get_contents($settingsFile);
        }
        $resetsFile = self::$paths['resets'] ?? $dir . '/resets.json';
        if (is_file($resetsFile)) {
            $payload['resets'] = (string) file_get_contents($resetsFile);
        }

        $secretFile = $dir . '/bridge-secret.txt';
        if (!is_file($secretFile)) {
            return; // نظام غير مهيأ — لا سر جسر بعد
        }
        $secret = trim((string) file_get_contents($secretFile));
        if ($secret === '') {
            return;
        }

        $body = json_encode($payload, JSON_UNESCAPED_UNICODE);
        $signature = hash_hmac('sha256', $body, $secret);
        $base = self::apiUrl();
        if ($base === '') {
            return;
        }
        $url = $base . '/api/internal/portal-state';

        $ok = false;
        $err = '';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_HTTPHEADER     => ['Content-Type: application/json', 'X-KA-Signature: ' . $signature],
            CURLOPT_CONNECTTIMEOUT_MS => 500,
            CURLOPT_TIMEOUT_MS     => 1500,
            CURLOPT_RETURNTRANSFER => true,
        ]);
        $resp = curl_exec($ch);
        if ($resp === false) {
            $err = 'curl: ' . curl_error($ch);
        } else {
            $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            if ($code >= 200 && $code < 300) {
                $ok = true;
            } else {
                $err = 'http ' . $code;
            }
        }
        curl_close($ch);

        // سجل الحالة: يعرض في لوحة الإعدادات ← المزامنة السحابية، ويعمل
        // كحارس للسحب (لا نسحب من القاعدة ما دام هناك دفع محلي غير مكتمل)
        $status = self::readStatus();
        $status['last_push'] = time();
        $status['last_push_ok'] = $ok;
        if ($ok) {
            $status['users_hash'] = hash('sha256', $usersContent);
            $status['api_url'] = $base;
            unset($status['last_error']);
        } else {
            $status['last_error'] = $err !== '' ? $err : 'unknown';
        }
        self::saveStatus($status);
    }

    // ================================================================
    // السحب — أحدث نسخة من القاعدة قبل فحص الدخول من البوابة
    // ================================================================

    /**
     * اسحب حالة البوابة من قاعدة المنصة وحدّث الملفات المحلية إن كانت
     * أحدث (مثال: تغيير كلمة مرور المالك من لوحة المنصة التعليمية).
     *
     * حارس الأمان: لا نسحب إلا إذا كان آخر دفع محلي قد اكتمل بنجاح
     * (users_hash في سجل الحالة يطابق users.json الحالي) — وإلا فالمحلي
     * فيه تغييرات لم تصل للقاعدة بعد ولا يجوز أثرها بنسخة أقدم.
     */
    public static function pullIfNeeded(): void
    {
        if (!function_exists('curl_init')) {
            return;
        }
        $base = self::apiUrl();
        if ($base === '') {
            return;
        }
        $usersFile = self::DATA_DIR . 'users.json';
        if (!is_file($usersFile)) {
            return; // نظام غير مهيأ بعد
        }
        $secretFile = self::DATA_DIR . 'bridge-secret.txt';
        if (!is_file($secretFile)) {
            return;
        }
        $secret = trim((string) file_get_contents($secretFile));
        if ($secret === '') {
            return;
        }

        $localUsers = (string) file_get_contents($usersFile);
        $status = self::readStatus();
        $knownHash = (string) ($status['users_hash'] ?? '');
        if ($knownHash === '' || !hash_equals($knownHash, hash('sha256', $localUsers))) {
            return; // دفع محلي غير مكتمل/فاشل — لا تلمس الملفات
        }

        $ts = (string) time();
        $signature = hash_hmac('sha256', $ts, $secret);
        $ch = curl_init($base . '/api/internal/portal-state');
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER     => ['X-KA-Timestamp: ' . $ts, 'X-KA-Signature: ' . $signature],
            CURLOPT_CONNECTTIMEOUT_MS => 800,
            CURLOPT_TIMEOUT_MS     => 2500,
            CURLOPT_RETURNTRANSFER => true,
        ]);
        $resp = curl_exec($ch);
        curl_close($ch);
        if (!is_string($resp) || $resp === '') {
            return;
        }
        $json = json_decode($resp, true);
        if (!is_array($json) || empty($json['ok']) || !isset($json['state']) || !is_array($json['state'])) {
            return;
        }

        // users.json: استبدل فقط بنسخة مهيأة ومختلفة
        $remoteUsers = (string) ($json['state']['users_json'] ?? '');
        if (
            $remoteUsers !== '' && trim($remoteUsers) !== trim($localUsers)
            && self::hasInitializedAdmin($remoteUsers)
        ) {
            @file_put_contents($usersFile, $remoteUsers);
            self::regenerateOwnerSync($remoteUsers);
        }
        // settings.json / resets.json: حدّث عند الاختلاف
        foreach (['settings_json' => 'settings.json', 'resets_json' => 'resets.json'] as $key => $file) {
            $remote = (string) ($json['state'][$key] ?? '');
            $localFile = self::DATA_DIR . $file;
            if ($remote !== '' && (!is_file($localFile) || trim((string) file_get_contents($localFile)) !== trim($remote))) {
                @file_put_contents($localFile, $remote);
            }
        }
    }

    /** هل يحتوي محتوى users.json مالكاً مُهيأً؟ */
    private static function hasInitializedAdmin(string $usersJson): bool
    {
        $users = json_decode($usersJson, true);
        if (!is_array($users)) return false;
        foreach ($users as $u) {
            if (is_array($u) && ($u['role'] ?? '') === 'admin' && !empty($u['initialized'])) {
                return true;
            }
        }
        return false;
    }

    /** إعادة توليد owner-sync.json من محتوى users.json (ملف مشتق) */
    private static function regenerateOwnerSync(string $usersJson): void
    {
        $users = json_decode($usersJson, true);
        if (!is_array($users)) return;
        foreach ($users as $username => $u) {
            if (is_array($u) && ($u['role'] ?? '') === 'admin' && !empty($u['initialized'])) {
                @file_put_contents(
                    self::DATA_DIR . 'owner-sync.json',
                    json_encode(
                        [
                            'username'    => $username,
                            'passwordHash' => $u['password'] ?? '',
                            'email'       => $u['email'] ?? '',
                            'name'        => $u['name'] ?? $username,
                            'initialized' => true,
                            'updated'     => date('Y-m-d\TH:i:s'),
                        ],
                        JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE
                    )
                );
                return;
            }
        }
    }
}
