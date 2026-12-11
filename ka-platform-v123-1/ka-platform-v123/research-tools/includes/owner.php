<?php
/**
 * المالك الموحد للنظام — Unified System Owner
 * ============================================================
 * حساب مالك واحد لكل النظام (بوابة الخدمات + المنصة التعليمية):
 *  - يُنشأ مرة واحدة عند تهيئة النظام أول مرة (init.php) باسم
 *    مستخدم وكلمة مرور يختارهما المالك بنفسه.
 *  - المصدر الرئيسي للحساب: data/users.json (الدور admin).
 *  - ملف المزامنة data/owner-sync.json يُكتب عند كل تغيير
 *    لبيانات المالك، وتقرؤه منصة أكاديمية المعرفة (LMS) عند
 *    الإقلاع وعند كل تسجيل دخول — فتعمل نفس البيانات في النظامين.
 *  - data/bridge-secret.txt سر مشترك لتوقيع روابط الدخول الموحد
 *    (SSO) من البوابة إلى المنصة بلمسة واحدة.
 * ============================================================
 */

declare(strict_types=1);

class KaOwner
{
    /** مجلد بيانات البوابة (يحتاج LMS قراءته أيضاً) */
    public static function dataDir(array $config): string
    {
        return dirname($config['users_file']);
    }

    /** مسار ملف مزامنة المالك */
    public static function syncFile(array $config): string
    {
        return self::dataDir($config) . '/owner-sync.json';
    }

    /** مسار سر الجسر المشترك */
    public static function secretFile(array $config): string
    {
        return self::dataDir($config) . '/bridge-secret.txt';
    }

    /** سر الجسر (يُنشأ تلقائياً أول مرة) */
    public static function bridgeSecret(array $config): string
    {
        $f = self::secretFile($config);
        if (!file_exists($f)) {
            $secret = bin2hex(random_bytes(32));
            @file_put_contents($f, $secret, LOCK_EX);
            @file_put_contents(self::dataDir($config) . '/.htaccess', "Order deny,allow\nDeny from all\n");
        }
        return trim((string) file_get_contents($f));
    }

    /**
     * حساب المالك الرئيسي من users.json (الدور admin)
     * يعيد ['username' => ..., 'record' => ...] أو null
     */
    public static function master(array $users): ?array
    {
        foreach ($users as $username => $u) {
            if (($u['role'] ?? '') === 'admin') {
                return ['username' => (string) $username, 'record' => $u];
            }
        }
        return null;
    }

    /**
     * هل اكتملت تهيئة النظام؟ (المالك وضع بياناته الخاصة)
     * الحسابBootstrap من config غير مُهيأ حتى يضبطه المالك من init.php
     */
    public static function isInitialized(array $users): bool
    {
        $m = self::master($users);
        if ($m === null) {
            return false;
        }
        return !empty($m['record']['initialized']);
    }

    /**
     * كتابة ملف المزامنة للمنصة التعليمية (LMS)
     * يُستدعى عند التهيئة وعند كل تغيير لبيانات المالك
     */
    public static function writeSyncFile(array $config, array $users): bool
    {
        $m = self::master($users);
        if ($m === null) {
            return false;
        }
        $rec = $m['record'];
        $payload = [
            'username'     => $m['username'],
            'passwordHash' => (string) $rec['password'],
            'email'        => (string) ($rec['email'] ?? ''),
            'name'         => (string) ($rec['name'] ?? $m['username']),
            'initialized'  => !empty($rec['initialized']),
            'updated'      => date('c'),
        ];
        $ok = @file_put_contents(
            self::syncFile($config),
            json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE),
            LOCK_EX
        ) !== false;
        // تأكد من وجود سر الجسر أيضاً
        self::bridgeSecret($config);
        return $ok;
    }

    /**
     * تهيئة النظام: المالك يحدد اسم المستخدم وكلمة المرور بنفسه
     * يستبدل حساب bootstrap (إن وجد) ويكتب ملف المزامنة ويسجل الجلسة
     */
    public static function initialize(
        array $config,
        string $username,
        string $password,
        string $email,
        string $name
    ): array {
        Auth::init();
        $username = trim($username);
        $email = trim($email);
        $name = trim($name);

        if (!preg_match('/^[A-Za-z0-9_\.]{3,32}$/', $username)) {
            return ['success' => false, 'message' => 'invalid_username'];
        }
        if (mb_strlen($password) < 8) {
            return ['success' => false, 'message' => 'weak_password'];
        }
        if ($name === '' || mb_strlen($name) > 80) {
            return ['success' => false, 'message' => 'invalid_name'];
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return ['success' => false, 'message' => 'invalid_email'];
        }

        $usersFile = $config['users_file'];
        $users = [];
        if (file_exists($usersFile)) {
            $raw = json_decode((string) file_get_contents($usersFile), true);
            if (is_array($raw)) {
                $users = $raw;
            }
        }
        // لو اكتملت التهيئة سابقاً لا نسمح بالتهيئة مرة أخرى
        if (self::isInitialized($users)) {
            return ['success' => false, 'message' => 'already_initialized'];
        }
        // لو الاسم محجوز لمستخدم آخر (غير حساب bootstrap القديم)
        if (isset($users[$username]) && ($users[$username]['role'] ?? '') === 'admin') {
            unset($users[$username]); // استبدال حساب bootstrap بنفس الاسم
        } elseif (isset($users[$username])) {
            return ['success' => false, 'message' => 'username_exists'];
        }
        // إزالة أي حسابات admin قديمة (bootstrap) — مالك واحد فقط
        foreach ($users as $k => $u) {
            if (($u['role'] ?? '') === 'admin') {
                unset($users[$k]);
            }
        }

        $users[$username] = [
            'password'    => password_hash($password, PASSWORD_DEFAULT),
            'role'        => 'admin',
            'name'        => $name,
            'email'       => $email,
            'plan'        => 'paid',
            'api_key'     => 'spc_owner_' . bin2hex(random_bytes(10)),
            'created'     => date('Y-m-d H:i:s'),
            'initialized' => true,
        ];
        Auth::saveUsersWithData($usersFile, $users);

        // مزامنة فورية للمنصة التعليمية
        self::writeSyncFile($config, $users);

        // تسجيل الجلسة مباشرة
        $_SESSION['user'] = [
            'username' => $username,
            'role'     => 'admin',
            'name'     => $name,
            'email'    => $email,
            'plan'     => 'paid',
            'api_key'  => $users[$username]['api_key'],
            'login_at' => time(),
        ];

        return ['success' => true, 'username' => $username];
    }

    /**
     * رابط الدخول الموحد (SSO) للمنصة التعليمية
     * توكن موقّع HMAC-SHA256 صالح لدقيقة واحدة
     */
    public static function ssoUrl(array $config): ?string
    {
        $m = self::master(Auth::allUsers());
        if ($m === null) {
            return null;
        }
        $platformUrl = trim((string) ($config['platform']['url'] ?? ''));
        if ($platformUrl === '') {
            return null;
        }
        $payload = self::base64url(json_encode([
            'u'   => $m['username'],
            'exp' => time() + 90,
            'n'   => bin2hex(random_bytes(8)),
        ], JSON_UNESCAPED_UNICODE));
        $sig = hash_hmac('sha256', $payload, self::bridgeSecret($config));
        $glue = str_contains($platformUrl, '?') ? '&' : '?';
        return $platformUrl . $glue . 'sso=' . $payload . '.' . $sig;
    }

    /** ترميز base64 آمن للروابط */
    public static function base64url(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }
}
