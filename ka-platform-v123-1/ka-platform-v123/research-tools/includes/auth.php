<?php
/**
 * نظام المصادقة - Authentication System
 * - Login/Logout using PHP sessions
 * - Guest login (دخول كضيف بتجربة محدودة)
 * - Self-registration (حساب مجاني)
 * - Plans (guest / free / paid)
 * - API Key authentication for REST API
 * - User management without database (JSON file)
 */

declare(strict_types=1);

// رفّة حالة البوابة — نسخ احتياطي للملفات في قاعدة البيانات الخارجية
require_once __DIR__ . '/state-sync.php';

class Auth
{
    private static ?array $config = null;
    private static ?array $users = null;

    public static function init(): void
    {
        if (self::$config === null) {
            self::$config = require __DIR__ . '/config.php';
        }

        // بدء الجلسة إن لم تكن بدأت
        if (session_status() === PHP_SESSION_NONE) {
            session_name(defined('SESSION_NAME') ? SESSION_NAME : 'SPC_SESSID');
            session_set_cookie_params([
                'lifetime' => defined('SESSION_LIFETIME') ? SESSION_LIFETIME : 3600,
                'path'     => '/',
                'secure'   => false,
                'httponly' => true,
                'samesite' => 'Lax',
            ]);
            session_start();
        }

        // تحميل المستخدمين
        self::loadUsers();
    }

    private static function loadUsers(): void
    {
        $usersFile = self::$config['users_file'];

        $needCreate = !file_exists($usersFile);
        if (!$needCreate) {
            $raw = json_decode((string) file_get_contents($usersFile), true);
            if (!is_array($raw) || count($raw) === 0) {
                $needCreate = true;
            }
        }

        if ($needCreate) {
            // إنشاء حساب المالك تلقائياً من bootstrap_owner في config
            // 🔐 SECURITY FIX (C5): مع كلمة مرور فارغة في الإعداد لا يُنشأ
            // أي حساب تلقائي — يبقى النظام غير مهيأ حتى يفتح المالك
            // صفحة تهيئة النظام (init.php) ويختار بياناته بنفسه.
            if (class_exists('KaSettings')) {
                KaSettings::ensureOwner(self::$config, $usersFile);
            }
        }

        // قراءة آمنة: ملف مفقود/غير قابل للقراءة → قائمة فارغة دون تحذيرات
        // PHP قد تكسر الترويسات أو تكشف مسارات الخادم.
        $raw = is_file($usersFile) ? @file_get_contents($usersFile) : false;
        self::$users = is_string($raw) ? (json_decode($raw, true) ?: []) : [];
    }

    /**
     * تسجيل الدخول باسم المستخدم وكلمة المرور
     */
    public static function login(string $username, string $password): array
    {
        self::init();
        // سحب أحدث حالة من قاعدة المنصة قبل فحص البيانات — قد تكون كلمة
        // مرور المالك تغيّرت من لوحة المنصة التعليمية منذ آخر دفع محلي
        KaStateSync::pullIfNeeded();
        // إعادة قراءة الملفات بعد السحب المحتمل
        self::$users = json_decode((string) @file_get_contents(self::$config['users_file']), true) ?: [];
        $username = trim($username);

        if (!isset(self::$users[$username])) {
            return ['success' => false, 'message' => 'invalid_credentials'];
        }

        $user = self::$users[$username];
        if (!password_verify($password, $user['password'])) {
            return ['success' => false, 'message' => 'invalid_credentials'];
        }

        $_SESSION['user'] = [
            'username' => $username,
            'role'     => $user['role'],
            'name'     => $user['name'],
            'email'    => $user['email'] ?? '',
            'plan'     => self::resolvePlan($user),
            'api_key'  => $user['api_key'] ?? '',
            'login_at' => time(),
        ];

        // دخول المالك → تأكد أن ملف مزامنة المنصة التعليمية محدّث
        if ($user['role'] === 'admin') {
            self::syncOwnerBridge();
        }

        return ['success' => true, 'user' => $_SESSION['user']];
    }

    /**
     * تسجيل حساب مجاني جديد (خطة free)
     */
    public static function register(string $username, string $password, string $name, string $email = ''): array
    {
        self::init();
        $username = trim($username);
        $name = trim($name);
        $email = trim($email);

        // تحقق من صحة البيانات
        if (!preg_match('/^[A-Za-z0-9_\.]{3,32}$/', $username)) {
            return ['success' => false, 'message' => 'invalid_username'];
        }
        if (isset(self::$users[$username])) {
            return ['success' => false, 'message' => 'username_exists'];
        }
        if (mb_strlen($password) < 6) {
            return ['success' => false, 'message' => 'weak_password'];
        }
        if ($name === '' || mb_strlen($name) > 80) {
            return ['success' => false, 'message' => 'invalid_name'];
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return ['success' => false, 'message' => 'invalid_email'];
        }

        self::$users[$username] = [
            'password' => password_hash($password, PASSWORD_DEFAULT),
            'role'     => 'user',
            'name'     => $name,
            'email'    => $email,
            'plan'     => 'free',
            'api_key'  => 'spc_user_' . bin2hex(random_bytes(10)),
            'created'  => date('Y-m-d H:i:s'),
        ];
        self::saveUsers();

        $_SESSION['user'] = [
            'username' => $username,
            'role'     => 'user',
            'name'     => $name,
            'email'    => $email,
            'plan'     => 'free',
            'api_key'  => self::$users[$username]['api_key'],
            'login_at' => time(),
        ];

        return ['success' => true, 'user' => $_SESSION['user']];
    }

    /**
     * دخول كضيف - جلسة تجريبية محدودة (100 كلمة)
     */
    public static function loginGuest(): array
    {
        self::init();
        $guestId = 'guest_' . substr(bin2hex(random_bytes(5)), 0, 8);

        $_SESSION['user'] = [
            'username' => $guestId,
            'role'     => 'guest',
            'name'     => 'ضيف',
            'email'    => '',
            'plan'     => 'guest',
            'api_key'  => '',
            'login_at' => time(),
            'is_guest' => true,
        ];

        return ['success' => true, 'user' => $_SESSION['user']];
    }

    /**
     * تحديد خطة المستخدم (للحسابات القديمة: الأدوار الإدارية = مدفوع)
     */
    private static function resolvePlan(array $user): string
    {
        if (!empty($user['plan']) && in_array($user['plan'], ['guest', 'free', 'paid'], true)) {
            return $user['plan'];
        }
        return in_array($user['role'] ?? '', ['admin', 'reviewer'], true) ? 'paid' : 'free';
    }

    /**
     * حفظ المستخدمين في ملف JSON
     */
    public static function saveUsers(): void
    {
        $usersFile = self::$config['users_file'];
        if (!is_dir(dirname($usersFile))) {
            @mkdir(dirname($usersFile), 0755, true);
        }
        @file_put_contents($usersFile, json_encode(self::$users, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
        // رفّة الحالة: سجّل النسخة الجديدة في قاعدة البيانات الخارجية
        KaStateSync::markDirty([
            'users'  => $usersFile,
            'resets' => self::$config['resets_file'] ?? null,
        ]);
    }

    /**
     * حفظ مصفوفة مستخدمين كاملة في ملف محدد (تستخدمها التهيئة الموحدة)
     */
    public static function saveUsersWithData(string $usersFile, array $users): void
    {
        if (!is_dir(dirname($usersFile))) {
            @mkdir(dirname($usersFile), 0755, true);
        }
        @file_put_contents($usersFile, json_encode($users, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
        // تحديث الكاش الداخلي إن كان نفس الملف
        if ($usersFile === self::$config['users_file']) {
            self::$users = $users;
            KaStateSync::markDirty(['users' => $usersFile]);
        }
    }

    /**
     * مزامنة بيانات المالك الموحد إلى المنصة التعليمية (إن وُجدت الطبقة)
     */
    public static function syncOwnerBridge(): void
    {
        if (!class_exists('KaOwner')) {
            return;
        }
        try {
            KaOwner::writeSyncFile(self::$config, self::$users);
        } catch (\Throwable $e) {
            // المزامنة غير حرجة — لا تعطل تسجيل الدخول
        }
    }

    /**
     * تغيير خطة مستخدم (من لوحة الأدمن)
     */
    public static function setPlan(string $username, string $plan): bool
    {
        self::init();
        if (!isset(self::$users[$username])) {
            return false;
        }
        if (!in_array($plan, ['free', 'paid'], true)) {
            return false;
        }
        self::$users[$username]['plan'] = $plan;
        self::saveUsers();

        // تحديث الجلسة الحالية لو نفس المستخدم
        if (isset($_SESSION['user']['username']) && $_SESSION['user']['username'] === $username) {
            $_SESSION['user']['plan'] = $plan;
        }
        return true;
    }

    /**
     * قائمة المستخدمين (للوحة الأدمن)
     */
    public static function allUsers(): array
    {
        self::init();
        return self::$users;
    }

    /**
     * تحديث حقول مستخدم (من لوحة الإعدادات ← حسابي)
     * الحقول المسموحة: name / email / password (تُشفَّر) / username (إعادة تسمية)
     */
    public static function updateUserFields(string $username, array $fields): array
    {
        self::init();
        if (!isset(self::$users[$username])) {
            return ['success' => false, 'message' => 'not_found'];
        }
        $originalUsername = $username;

        // إعادة تسمية اسم المستخدم (مع كل الحمايات)
        if (isset($fields['username']) && $fields['username'] !== $username) {
            $new = trim((string) $fields['username']);
            if (!preg_match('/^[A-Za-z0-9_\.]{3,32}$/', $new)) {
                return ['success' => false, 'message' => 'invalid_username'];
            }
            if (isset(self::$users[$new])) {
                return ['success' => false, 'message' => 'username_exists'];
            }
            $oldData = self::$users[$username];
            unset(self::$users[$username]);
            self::$users[$new] = $oldData;
            $username = $new;
        }

        if (array_key_exists('name', $fields)) {
            $name = trim((string) $fields['name']);
            if ($name === '' || mb_strlen($name) > 80) {
                return ['success' => false, 'message' => 'invalid_name'];
            }
            self::$users[$username]['name'] = $name;
        }

        if (array_key_exists('email', $fields)) {
            $email = trim((string) $fields['email']);
            if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                return ['success' => false, 'message' => 'invalid_email'];
            }
            self::$users[$username]['email'] = $email;
        }

        if (!empty($fields['password'])) {
            if (mb_strlen((string) $fields['password']) < 6) {
                return ['success' => false, 'message' => 'weak_password'];
            }
            self::$users[$username]['password'] = password_hash((string) $fields['password'], PASSWORD_DEFAULT);
        }

        self::saveUsers();

        // تحديث الجلسة لو المعدَّل هو المستخدم الحالي (قبل أو بعد إعادة التسمية)
        if (isset($_SESSION['user'])) {
            $current = (string) ($_SESSION['user']['username'] ?? '');
            if ($current === $originalUsername || $current === $username) {
                $_SESSION['user']['username'] = $username;
                $_SESSION['user']['name'] = self::$users[$username]['name'];
                $_SESSION['user']['email'] = self::$users[$username]['email'] ?? '';
            }
        }

        // تعديل بيانات المالك → زامن المنصة التعليمية فوراً
        if ((self::$users[$username]['role'] ?? '') === 'admin') {
            self::syncOwnerBridge();
        }

        return ['success' => true, 'username' => $username];
    }

    /**
     * هل المستخدم الحالي ضيف؟
     */
    public static function isGuest(): bool
    {
        $u = self::user();
        return $u ? ($u['is_guest'] ?? false) : false;
    }

    /**
     * خطة المستخدم الحالي (أو 'guest' لو غير مسجل)
     * تُقرأ من users.json مباشرة حتى تنعكس تغييرات الأدمن فوراً على الجلسات النشطة
     */
    public static function planKey(): string
    {
        $u = self::user();
        if (!$u) {
            return 'guest';
        }
        if (!empty($u['is_guest'])) {
            return 'guest';
        }
        // مصدر الحقيقة = ملف المستخدمين (تعكس تعديلات الأدمن فوراً)
        $username = $u['username'] ?? '';
        if ($username !== '' && isset(self::$users[$username])) {
            return self::resolvePlan(self::$users[$username]);
        }
        if (!empty($u['plan'])) {
            return $u['plan'];
        }
        return in_array($u['role'] ?? '', ['admin', 'reviewer'], true) ? 'paid' : 'free';
    }

    /**
     * تسجيل الخروج
     */
    public static function logout(): void
    {
        self::init();
        unset($_SESSION['user']);
        session_destroy();
        session_start();
        session_regenerate_id(true);
    }

    /**
     * التحقق هل المستخدم مسجل دخول
     */
    public static function check(): bool
    {
        self::init();
        return isset($_SESSION['user']);
    }

    /**
     * الحصول على المستخدم الحالي
     */
    public static function user(): ?array
    {
        self::init();
        return $_SESSION['user'] ?? null;
    }

    /**
     * التحقق من API Key للـ REST API
     */
    public static function checkApiKey(?string $key): array
    {
        self::init();
        if (empty($key)) {
            return ['success' => false, 'message' => 'missing_api_key'];
        }

        foreach (self::$users as $username => $user) {
            if (($user['api_key'] ?? '') === $key) {
                return [
                    'success' => true,
                    'user'    => [
                        'username' => $username,
                        'role'     => $user['role'],
                        'name'     => $user['name'],
                        'plan'     => self::resolvePlan($user),
                    ],
                ];
            }
        }
        return ['success' => false, 'message' => 'invalid_api_key'];
    }

    /**
     * يتطلب تسجيل الدخول - يُستخدم في بداية الصفحات
     */
    public static function requireLogin(string $redirect = 'index.php'): void
    {
        if (!self::check()) {
            header("Location: {$redirect}");
            exit;
        }
    }

    /**
     * يتطلب تسجيل الدخول أو يفتح جلسة ضيف تلقائياً — يُستخدم في صفحات الخدمات
     * الزائر الجديد يدخل كضيف فوراً بإعدادات خطة الضيف (100 كلمة) دون صفحة دخول،
     * بينما تبقى الصفحات الإدارية محمية بـ requireLogin كما هي.
     */
    public static function requireLoginOrGuest(string $redirect = 'index.php'): void
    {
        if (!self::check()) {
            self::loginGuest();
        }
    }

    /**
     * يتطلب دور معين
     */
    public static function requireRole(string $role): void
    {
        if (!self::check() || self::user()['role'] !== $role) {
            http_response_code(403);
            die('Forbidden - Insufficient permissions');
        }
    }

    /* =========================================================
     * استرجاع كلمة المرور — Password Recovery (نسيت كلمة المرور)
     * تدفق آمن: توكن عشوائي 256-بت يُخزَّن hashed (SHA-256) لمدة
     * محددة، يُستخدم مرة واحدة، ويُرسل رابطه عبر البريد المسجل.
     * بدون بريد SMTP: تُحفظ الرسالة في صندوق بريد محلي (data/mailbox)
     * ========================================================= */

    private static function resetsFile(): string
    {
        $cfg = self::$config['resets_file'] ?? (dirname(self::$config['users_file']) . '/resets.json');
        return $cfg;
    }

    private static function loadResets(): array
    {
        $f = self::resetsFile();
        if (!file_exists($f)) return [];
        return json_decode((string) file_get_contents($f), true) ?: [];
    }

    private static function saveResets(array $resets): void
    {
        $f = self::resetsFile();
        if (!is_dir(dirname($f))) @mkdir(dirname($f), 0755, true);
        @file_put_contents($f, json_encode($resets, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), LOCK_EX);
        @file_put_contents(dirname($f) . '/.htaccess', "Order deny,allow\nDeny from all\n");
        KaStateSync::markDirty(['resets' => $f]);
    }

    private static function purgeExpiredResets(array $resets): array
    {
        $now = time();
        foreach ($resets as $h => $r) {
            if (($r['expires'] ?? 0) < $now) unset($resets[$h]);
        }
        return $resets;
    }

    /**
     * العنوان الأساسي لبناء روابط الاسترجاع (يعمل من الجذر ومن /research-tools/)
     */
    private static function resetBaseUrl(): string
    {
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        $host = $_SERVER['HTTP_HOST'] ?? 'localhost:8000';
        $script = str_replace('\\', '/', $_SERVER['SCRIPT_NAME'] ?? '/research-tools/forgot-password.php');
        $dir = rtrim(dirname($script), '/');
        return $scheme . '://' . $host . $dir;
    }

    /**
     * طلب استرجاع كلمة المرور (بالبريد أو اسم المستخدم)
     * يعيد دائماً success=true بدون كشف وجود الحساب أو عدمه (حماية من التعداد)
     */
    public static function requestPasswordReset(string $identifier): array
    {
        self::init();
        $identifier = trim($identifier);
        if ($identifier === '') {
            return ['success' => true, 'sent' => false];
        }

        // البحث بالبريد أولاً ثم باسم المستخدم
        $found = null;
        $foundUsername = '';
        foreach (self::$users as $username => $u) {
            if (!empty($u['email']) && strcasecmp((string) $u['email'], $identifier) === 0) {
                $found = $u;
                $foundUsername = $username;
                break;
            }
        }
        if ($found === null && isset(self::$users[$identifier])) {
            $found = self::$users[$identifier];
            $foundUsername = $identifier;
        }

        // لا نكشف وجود الحساب — نفس الرد العام
        if ($found === null) {
            return ['success' => true, 'sent' => false];
        }
        // حساب بلا بريد مسجل → لا يمكن الإرسال
        if (empty($found['email'])) {
            return ['success' => true, 'sent' => false, 'no_email' => true];
        }

        // توليد التوكن وتخزين الـ hash فقط (توكن واحد نشط لكل مستخدم)
        $token = bin2hex(random_bytes(32));
        $ttl = (int) (self::$config['mailer']['reset_ttl_minutes'] ?? 60);
        $resets = self::loadResets();
        foreach ($resets as $h => $r) {
            if (($r['username'] ?? '') === $foundUsername) unset($resets[$h]);
        }
        $resets = self::purgeExpiredResets($resets);
        $resets[hash('sha256', $token)] = [
            'username' => $foundUsername,
            'expires'  => time() + $ttl * 60,
            'created'  => time(),
        ];
        self::saveResets($resets);

        $resetUrl = self::resetBaseUrl() . '/reset-password.php?token=' . $token;
        $mailResult = self::sendResetMail($found, $foundUsername, $resetUrl, $ttl);

        // 🔐 SECURITY FIX (C4): كان هذا الرد يعيد reset_url فتعرضه صفحة
        // forgot-password لمن طلب الاسترجاع — أي أن أي شخص يستطيع استعادة
        // حساب أي مستخدم بمجرد معرفة اسمه/بريده (وضع local). الآن الرابط
        // يُكتب في صندوق البريد المحلي فقط (محمي بـ .htaccess) ولا يعود
        // في استجابة HTTP إطلاقاً.
        return [
            'success'      => true,
            'sent'         => true,
            'mail_mode'    => $mailResult['mode'] ?? 'local',
            'mailbox_file' => $mailResult['file'] ?? null,
        ];
    }

    /**
     * إرسال رسالة الاسترجاع:
     *   mode=mail  → دالة PHP mail() (على الاستضافات التي تدعم البريد)
     *   mode=local → حفظ الرسالة كملف HTML في صندوق البريد المحلي
     */
    private static function sendResetMail(array $user, string $username, string $resetUrl, int $ttl): array
    {
        $cfg = self::$config['mailer'] ?? [];
        $mode = $cfg['mode'] ?? 'local';
        $fromEmail = $cfg['from_email'] ?? 'no-reply@localhost';
        $fromName = $cfg['from_name'] ?? 'KA Portal';
        $to = (string) ($user['email'] ?? '');
        $name = (string) ($user['name'] ?? $username);

        $html = self::buildResetEmailHtml($name, $resetUrl, $ttl);
        $subject = '=?UTF-8?B?' . base64_encode('استعادة كلمة المرور | Password Reset') . '?=';

        if ($mode === 'mail') {
            $headers = [
                'MIME-Version: 1.0',
                'Content-Type: text/html; charset=UTF-8',
                'From: =?UTF-8?B?' . base64_encode($fromName) . "?= <{$fromEmail}>",
            ];
            $ok = @mail($to, $subject, $html, implode("\r\n", $headers));
            if ($ok) {
                return ['mode' => 'mail'];
            }
            // فشل mail() → احتياطاً نحفظ محلياً
        }

        // الوضع المحلي: صندوق بريد على القرص
        $dir = self::$config['mailbox_dir'] ?? (dirname(self::$config['users_file']) . '/mailbox/');
        if (!is_dir($dir)) @mkdir($dir, 0755, true);
        @file_put_contents($dir . '/.htaccess', "Order deny,allow\nDeny from all\n");
        $stamp = date('Y-m-d_His') . '-' . substr(bin2hex(random_bytes(3)), 0, 6); // لاحقة عشوائية تمنع تصادم الأسماء
        $safeTo = preg_replace('/[^a-zA-Z0-9._@-]+/', '_', $to);
        $file = $dir . $stamp . '-reset-' . preg_replace('/[^A-Za-z0-9_-]+/', '_', $username) . '-' . $safeTo . '.html';
        $wrapped = '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>رسالة استرجاع</title></head>'
            . '<body style="margin:0;padding:24px;background:#f1f5f9;font-family:Tahoma,Arial,sans-serif;">'
            . '<div style="max-width:640px;margin:0 auto;background:#fff;border-radius:12px;padding:16px;box-shadow:0 2px 8px rgba(0,0,0,.08);">'
            . '<div style="font-size:12px;color:#64748b;border-bottom:1px solid #e2e8f0;padding-bottom:8px;margin-bottom:16px;">'
            . '📄 رسالة محفوظة في صندوق البريد المحلي (وضع local) — لم يُضبط بريد صادر<br>To: ' . htmlspecialchars($to)
            . ' · ' . date('Y-m-d H:i') . '</div>' . $html . '</div></body></html>';
        @file_put_contents($file, $wrapped);
        return ['mode' => 'local', 'file' => $file];
    }

    /**
     * جسم رسالة الاسترجاع (عربي + إنجليزي)
     */
    private static function buildResetEmailHtml(string $name, string $resetUrl, int $ttl): string
    {
        $safeName = htmlspecialchars($name, ENT_QUOTES, 'UTF-8');
        $safeUrl = htmlspecialchars($resetUrl, ENT_QUOTES, 'UTF-8');
        return <<<HTML
<div style="direction:rtl;text-align:center;background:linear-gradient(135deg,#1a56db,#0891b2);border-radius:12px 12px 0 0;padding:24px;">
<h1 style="color:#fff;font-size:20px;margin:0;">استعادة كلمة المرور</h1>
</div>
<div style="direction:rtl;text-align:right;padding:24px;border:1px solid #e2e8f0;border-top:0;">
<p style="font-size:15px;color:#0f172a;">مرحباً <b>{$safeName}</b>،</p>
<p style="font-size:14px;color:#334155;line-height:1.9;">تلقينا طلباً لإعادة تعيين كلمة المرور الخاصة بحسابك في بوابة الخدمات البحثية.<br>اضغط الزر التالي لاختيار كلمة مرور جديدة — الرابط صالح لمدة <b>{$ttl} دقيقة</b> ويُستخدم مرة واحدة:</p>
<p style="text-align:center;margin:26px 0;"><a href="{$safeUrl}" style="background:linear-gradient(135deg,#1a56db,#0891b2);color:#fff;text-decoration:none;padding:13px 30px;border-radius:10px;font-weight:bold;display:inline-block;">إعادة تعيين كلمة المرور</a></p>
<p style="font-size:12px;color:#64748b;line-height:1.8;">لو لم يعمل الزر، انسخ الرابط التالي والصقه في المتصفح:<br><span style="direction:ltr;unicode-bidi:embed;word-break:break-all;color:#1a56db;">{$safeUrl}</span></p>
<hr style="border:0;border-top:1px solid #e2e8f0;margin:18px 0;">
<p style="font-size:12px;color:#94a3b8;">لم تطلب هذا؟ تجاهل الرسالة بأمان — كلمة مرورك لن تتغير إلا عبر الرابط أعلاه.</p>
</div>
<div style="direction:ltr;text-align:left;padding:20px 24px;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 12px 12px;background:#f8fafc;">
<p style="font-size:13px;color:#334155;">Hi <b>{$safeName}</b>,</p>
<p style="font-size:13px;color:#475569;line-height:1.7;">We received a request to reset your portal account password. Click below to choose a new one — the link is valid for <b>{$ttl} minutes</b> and works once:</p>
<p style="text-align:center;margin:20px 0;"><a href="{$safeUrl}" style="background:#1a56db;color:#fff;text-decoration:none;padding:12px 26px;border-radius:10px;font-weight:bold;display:inline-block;">Reset Password</a></p>
<p style="font-size:11px;color:#94a3b8;">Didn't request this? You can safely ignore this email.</p>
</div>
HTML;
    }

    /**
     * تنفيذ إعادة التعيين بالتوكن (توكن صالح مرة واحدة)
     */
    public static function resetPassword(string $token, string $newPassword): array
    {
        self::init();
        $token = trim($token);
        if ($token === '') {
            return ['success' => false, 'message' => 'invalid_reset'];
        }
        if (mb_strlen($newPassword) < 6) {
            return ['success' => false, 'message' => 'weak_password'];
        }

        $resets = self::purgeExpiredResets(self::loadResets());
        $hash = hash('sha256', $token);
        if (!isset($resets[$hash])) {
            self::saveResets($resets);
            return ['success' => false, 'message' => 'invalid_reset'];
        }
        $username = (string) $resets[$hash]['username'];
        if (!isset(self::$users[$username])) {
            unset($resets[$hash]);
            self::saveResets($resets);
            return ['success' => false, 'message' => 'invalid_reset'];
        }

        self::$users[$username]['password'] = password_hash($newPassword, PASSWORD_DEFAULT);
        self::saveUsers();
        // المالك غيّر كلمة مروره عبر الاسترجاع → زامن المنصة التعليمية
        if ((self::$users[$username]['role'] ?? '') === 'admin') {
            self::syncOwnerBridge();
        }
        unset($resets[$hash]);
        self::saveResets($resets);
        return ['success' => true];
    }
}
