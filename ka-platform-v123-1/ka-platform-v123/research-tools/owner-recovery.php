<?php
/**
 * أداة استعادة وتعديل حساب المالك — Owner Account Recovery & Management
 * ============================================================
 * سكريبت سطر أوامر (CLI فقط — يرفض العمل عبر المتصفح) لإدارة
 * حساب المالك في بوابة الخدمات البحثية دون الحاجة لتسجيل دخول:
 *
 *   - backup       : تصدير حساب المالك إلى ملف نسخة احتياطية في مجلد
 *                    خارجي بعيد عن مجلد المنصة (يفحص ذلك آلياً)
 *   - restore      : استعادة حساب المالك من ملف النسخة الاحتياطية
 *                    (سيناريو: فُقد data/users.json أو أُعيد نشر المنصة)
 *   - set-password : تغيير كلمة مرور المالك مباشرة دون تسجيل دخول
 *                    (سيناريو: نسيان كلمة المرور)
 *   - edit         : تعديل اسم المستخدم / الاسم الظاهر / البريد
 *   - status       : عرض حالة الحساب والملفات المرتبطة به
 *
 * الاستخدام:
 *   php owner-recovery.php status
 *   php owner-recovery.php backup  "D:\my-safe-place"          (ويندوز)
 *   php owner-recovery.php backup  /mnt/usb/backups             (لينكس)
 *   php owner-recovery.php restore "/mnt/usb/backups/owner-account.backup.json"
 *   php owner-recovery.php set-password "NewStrongPass123"
 *   php owner-recovery.php set-password                        (يسأل بشكل مخفي)
 *   php owner-recovery.php edit --name="الاسم الجديد" --email="me@site.com"
 *   php owner-recovery.php edit --username=newname
 *
 * ملاحظات أمنية:
 *   - ملف النسخة يحتوي «بصمة» كلمة المرور (hash) وليس كلمة المرور
 *     نفسها، مع سر جسر المنصة التعليمية — احتفظ به في مكان خاص بك.
 *   - كل تعديل يُزامَن تلقائياً مع المنصة التعليمية (owner-sync.json)
 *     كما يفعل النظام من الواجهة.
 * ============================================================
 */

declare(strict_types=1);

// 🔐 حارس أمني: هذا السكريبت يعمل من سطر الأوامر فقط —
// أي محاولة فتحه عبر المتصفح تُرفض بـ 403 ولا تنفذ أي شيء.
if (php_sapi_name() !== 'cli') {
    http_response_code(403);
    exit('Forbidden');
}

// ─── تحميل نواة النظام (نفس مسارات cli.php) ───
require_once __DIR__ . '/includes/mb-polyfill.php';
require_once __DIR__ . '/includes/state-sync.php';
require_once __DIR__ . '/includes/owner.php';

$config = require __DIR__ . '/includes/config.php';

const BACKUP_SCHEMA = 'spc-owner-backup/1';
const BACKUP_FILENAME = 'owner-account.backup.json';

// ════════════════════════════════════════════════════════════
// أدوات مساعدة صغيرة
// ════════════════════════════════════════════════════════════

/** سطر عنوان ملوّن رمزياً في الطرفية */
function line(string $s = ''): void
{
    echo $s . "\n";
}

function ok(string $s): void
{
    line('[OK] ' . $s);
}

function warn(string $s): void
{
    line('[!!] ' . $s);
}

function fail(string $s): void
{
    line('[XX] ' . $s);
    exit(1);
}

/** قراءة المستخدمين من users.json (قائمة فارغة لو الملف مفقود) */
function loadUsers(array $config): array
{
    $f = $config['users_file'];
    if (!is_file($f)) {
        return [];
    }
    $raw = json_decode((string) @file_get_contents($f), true);
    return is_array($raw) ? $raw : [];
}

/** حفظ المستخدمين بنفس أسلوب النظام (قفل كتابة + تسجيل رفّة الحالة) */
function saveUsers(array $config, array $users): void
{
    $f = $config['users_file'];
    if (!is_dir(dirname($f))) {
        @mkdir(dirname($f), 0755, true);
    }
    $json = json_encode($users, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
    if ($json === false || @file_put_contents($f, $json, LOCK_EX) === false) {
        fail('تعذر الكتابة في: ' . $f . ' — تحقق من صلاحيات المجلد');
    }
    // إبلاغ طبقة مزامنة الحالة (كما يفعل Auth::saveUsers) —
    // تُرفع النسخة لقاعدة البيانات الخارجية عند إغلاق السكريبت
    KaStateSync::markDirty(['users' => $f]);
}

/** حساب المالك الحالي (أول حساب دوره admin) — أو null */
function findOwner(array $users): ?array
{
    foreach ($users as $username => $u) {
        if (($u['role'] ?? '') === 'admin') {
            return ['username' => (string) $username, 'record' => $u];
        }
    }
    return null;
}

/** مزامنة بيانات المالك مع المنصة التعليمية (نفس منطق النظام) */
function syncOwnerBridge(array $config, array $users): void
{
    try {
        KaOwner::writeSyncFile($config, $users);
    } catch (\Throwable $e) {
        warn('تعذرت كتابة ملف مزامنة المنصة التعليمية (owner-sync.json) — ليس حرجياً');
    }
}

/** إدخال مخفي لكلمة المرور (على لينكس/ماك؛ على ويندوز يظهر الإدخال) */
function promptHidden(string $prompt): string
{
    echo $prompt;
    $hidden = false;
    if (DIRECTORY_SEPARATOR !== '\\' && function_exists('shell_exec')) {
        @shell_exec('stty -echo 2>/dev/null');
        $hidden = true;
    }
    $line = trim((string) fgets(STDIN));
    if ($hidden) {
        @shell_exec('stty echo 2>/dev/null');
        echo "\n";
    }
    return $line;
}

/** هل المسار داخل مجلد المنصة؟ (يُرفض وضع النسخة الاحتياطية هنا) */
function isInsidePlatform(string $dir): bool
{
    $root = realpath(__DIR__);
    $target = realpath($dir);
    if ($root === false || $target === false) {
        return false;
    }
    return str_starts_with($target . DIRECTORY_SEPARATOR, $root . DIRECTORY_SEPARATOR)
        || $target === $root;
}

// ════════════════════════════════════════════════════════════
// تحليل المعاملات: مواضعية + أعلام --key=value / --flag
// ════════════════════════════════════════════════════════════

$command = $argv[1] ?? 'help';
$positional = [];
$flags = [];
for ($i = 2, $n = count($argv); $i < $n; $i++) {
    $a = $argv[$i];
    if (str_starts_with($a, '--')) {
        $body = substr($a, 2);
        if (str_contains($body, '=')) {
            [$k, $v] = explode('=', $body, 2);
            $flags[$k] = $v;
        } else {
            $flags[$body] = true;
        }
    } else {
        $positional[] = $a;
    }
}

// ════════════════════════════════════════════════════════════
// الأوامر
// ════════════════════════════════════════════════════════════

switch ($command) {

    // ───────────────────────────────────────────────
    // status : عرض حالة الحساب
    // ───────────────────────────────────────────────
    case 'status':
    case 'حالة': {
        line();
        line('== حالة حساب المالك ==');
        line('ملف المستخدمين : ' . $config['users_file']);
        $users = loadUsers($config);
        $owner = findOwner($users);
        line();

        if ($owner === null) {
            warn('لا يوجد حساب مالك بعد (النظام غير مهيأ)');
            line();
            line('خطوتان متاحتان:');
            line('  1) افتح المنصة بالمتصفح وستُحوَّل لصفحة التهيئة (init.php)');
            line('     واختر اسم المستخدم وكلمة المرور بنفسك، ثم نفّذ:');
            line('     php owner-recovery.php backup <مجلد-خارجي>');
            line('  2) أو عندك نسخة احتياطية سابقة؟ استعدها مباشرة:');
            line('     php owner-recovery.php restore <ملف-النسخة>');
            line();
            break;
        }

        $u = $owner['record'];
        ok('حساب المالك موجود');
        line('  اسم المستخدم : ' . $owner['username']);
        line('  الاسم الظاهر  : ' . ($u['name'] ?? '-'));
        line('  البريد        : ' . ($u['email'] ?: '(غير مسجل)'));
        line('  الخطة         : ' . ($u['plan'] ?? 'paid'));
        line('  مفتاح API     : ' . ($u['api_key'] ?? '-'));
        line('  تاريخ الإنشاء : ' . ($u['created'] ?? '-'));
        line('  مُهيأ؟        : ' . (!empty($u['initialized']) ? 'نعم (init.php مكتمل)' : 'لا (بانتظار التهيئة)'));
        line('  عدد الحسابات الأخرى (غير المالك): ' . (count($users) - 1));

        $syncFile = KaOwner::syncFile($config);
        line('  مزامنة المنصة التعليمية : ' . (is_file($syncFile)
            ? 'موجودة (آخر تحديث: ' . date('Y-m-d H:i', (int) filemtime($syncFile)) . ')'
            : 'غير موجودة'));
        $secretFile = KaOwner::secretFile($config);
        line('  سر الجسر (SSO) : ' . (is_file($secretFile) ? 'موجود' : 'غير موجود'));

        line();
        line('احتفظ دائماً بنسخة احتياطية خارج مجلد المنصة:');
        line('  php owner-recovery.php backup <مجلد-خارجي>');
        line();
        break;
    }

    // ───────────────────────────────────────────────
    // backup <dir> : تصدير الحساب إلى مجلد خارجي
    // ───────────────────────────────────────────────
    case 'backup':
    case 'نسخة': {
        $dir = $positional[0] ?? '';
        if ($dir === '') {
            fail('الاستخدام: php owner-recovery.php backup <مسار-مجلد-خارجي> [--force]');
        }

        $users = loadUsers($config);
        $owner = findOwner($users);
        if ($owner === null) {
            fail('لا يوجد حساب مالك بعد — لا شيء لنسخه. هوّل النظام أولاً من init.php أو استخدم restore');
        }

        // إنشاء المجلد لو غير موجود
        if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
            fail('تعذر إنشاء المجلد: ' . $dir . ' — تحقق من المسار والصلاحيات');
        }
        $dir = rtrim($dir, '/\\');

        // 🔐 الشرط الأساسي: النسخة بعيداً عن مجلد المنصة
        if (isInsidePlatform($dir) && empty($flags['force'])) {
            line();
            fail('رفض التنفيذ: المجلد المحدد داخل مجلد المنصة نفسه (' . realpath($dir) . ')'
                . "\n     الغرض من النسخة الاحتياطية أن تبقى عندك في مكان منفصل ينجو لو فُقد المشروع كله."
                . "\n     اختر مساراً خارج مجلد research-tools (فلاش USB / قرص خارجي / مجلد شخصي)"
                . "\n     — أو أضف --force لو كنت تعرف ما تفعل (للاختبار فقط).");
        }

        $secretFile = KaOwner::secretFile($config);
        $backup = [
            'schema'        => BACKUP_SCHEMA,
            'saved_at'      => date('c'),
            'platform_path' => __DIR__,
            'owner'         => [
                'username' => $owner['username'],
                'record'   => $owner['record'],
            ],
            // سر الجسر يُحفظ ليبقى الدخول الموحد (SSO) للمنصة التعليمية
            // صالحاً بعد الاستعادة — يُستخدم فقط عند فقد data/ بالكامل
            'bridge_secret' => is_file($secretFile) ? trim((string) file_get_contents($secretFile)) : null,
        ];

        $target = $dir . DIRECTORY_SEPARATOR . BACKUP_FILENAME;
        $json = json_encode($backup, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false || @file_put_contents($target, $json, LOCK_EX) === false) {
            fail('تعذر كتابة ملف النسخة: ' . $target);
        }
        @chmod($target, 0600); // قراءة/كتابة لصاحب الملف فقط (لينكس/ماك)

        line();
        ok('تم حفظ نسخة حساب المالك في:');
        line('     ' . realpath($target));
        line();
        line('  المحتوى : اسم المستخدم، بصمة كلمة المرور (hash)، البيانات،');
        line('            مفتاح API، وسر جسر المنصة التعليمية');
        line('  صلاحية الملف: 0600 (صاحب الملف فقط)');
        line();
        warn('تنبيهات:');
        line('  - الملف لا يحتوي كلمة المرور نصاً — احتفظ بها أنت في مكان آمن؛');
        line('    ولو نسيتها مستقبلاً استخدم أمر set-password بعد الاستعادة');
        line('  - لا ترفع هذا الملف للإنترنت ولا تشاركه مع أحد');
        line('  - أعد تنفيذ الأمر بعد كل تعديل مهم في الحساب لتحديث النسخة');
        line();
        break;
    }

    // ───────────────────────────────────────────────
    // restore <file> : استعادة الحساب من نسخة احتياطية
    // ───────────────────────────────────────────────
    case 'restore':
    case 'استعادة': {
        $file = $positional[0] ?? '';
        if ($file === '') {
            fail('الاستخدام: php owner-recovery.php restore <مسار-ملف-النسخة> [--force]');
        }
        if (!is_file($file)) {
            fail('الملف غير موجود: ' . $file);
        }

        $backup = json_decode((string) file_get_contents($file), true);
        if (!is_array($backup) || ($backup['schema'] ?? '') !== BACKUP_SCHEMA) {
            fail('هذا الملف ليس نسخة احتياطية صالحة لهذه الأداة (schema غير مطابق)');
        }
        $bUsername = (string) ($backup['owner']['username'] ?? '');
        $bRecord = $backup['owner']['record'] ?? [];
        if (!preg_match('/^[A-Za-z0-9_\.]{3,32}$/', $bUsername)
            || !is_array($bRecord)
            || ($bRecord['role'] ?? '') !== 'admin'
            || !str_starts_with((string) ($bRecord['password'] ?? ''), '$')) {
            fail('بيانات الحساب داخل النسخة الاحتياطية تالفة أو غير مكتملة');
        }

        $users = loadUsers($config);
        $current = findOwner($users);

        // لو يوجد مالك حالي مكتمل التهيئة → نطلب --force احتياطاً
        // (استبدال حساب قائم قرار جسيم: المالك القديم سيُحذف)
        if ($current !== null && !empty($current['record']['initialized']) && empty($flags['force'])) {
            fail('يوجد حساب مالك مهيأ بالفعل (' . $current['username'] . ') — الاستعادة ستستبدله.'
                . "\n     أعد التنفيذ مع --force للتأكيد");
        }

        // مالك واحد فقط: أزل أي حسابات admin قديمة واحتفظ ببقية المستخدمين
        foreach ($users as $k => $u) {
            if (($u['role'] ?? '') === 'admin') {
                unset($users[$k]);
            }
        }
        $users[$bUsername] = $bRecord;
        saveUsers($config, $users);

        // استعادة سر الجسر فقط لو مفقود (لو موجود حالياً نتركه كما هو)
        $secretFile = KaOwner::secretFile($config);
        if (!is_file($secretFile) && !empty($backup['bridge_secret'])) {
            @file_put_contents($secretFile, (string) $backup['bridge_secret'], LOCK_EX);
            @chmod($secretFile, 0600);
        }
        // bridgeSecret يتكفل بملف .htaccess الحامي إن كان مفقوداً
        KaOwner::bridgeSecret($config);

        // مزامنة فورية مع المنصة التعليمية
        syncOwnerBridge($config, $users);

        line();
        ok('تمت استعادة حساب المالك بنجاح');
        line('  اسم المستخدم : ' . $bUsername);
        line('  الاسم الظاهر  : ' . ($bRecord['name'] ?? '-'));
        line('  البريد        : ' . ($bRecord['email'] ?: '(غير مسجل)'));
        line('  مفتاح API     : ' . ($bRecord['api_key'] ?? '-'));
        line('  تاريخ إنشاء الحساب الأصلي: ' . ($bRecord['created'] ?? '-'));
        line('  سر الجسر (SSO): ' . (!empty($backup['bridge_secret']) ? 'مُستعاد من النسخة' : 'لم يكن محفوظاً في النسخة'));
        line('  بقية الحسابات غير الإدارية: ' . (count($users) - 1) . ' (لم تُمس)');
        line();
        warn('كلمة المرور الآن هي نفسها التي كانت وقت أخذ النسخة الاحتياطية —'
            . "\n     لو كنت غيّرتها بعدها ثم نسيتها، نفّذ: php owner-recovery.php set-password");
        line();
        break;
    }

    // ───────────────────────────────────────────────
    // set-password [password] : تغيير كلمة المرور دون دخول
    // ───────────────────────────────────────────────
    case 'set-password':
    case 'كلمة-المرور': {
        $users = loadUsers($config);
        $owner = findOwner($users);
        if ($owner === null) {
            fail('لا يوجد حساب مالك — هيّئ النظام أولاً (init.php) أو استعد نسخة احتياطية');
        }

        // من المعامل أو بسؤال مخفي (أفضل لتجنب بقاء كلمة المرور في تاريخ الطرفية)
        $newPass = (string) ($positional[0] ?? '');
        if ($newPass === '') {
            line();
            line('تغيير كلمة مرور المالك (' . $owner['username'] . ') — الإدخال مخفي:');
            $p1 = promptHidden('  كلمة المرور الجديدة (8 أحرف على الأقل): ');
            $p2 = promptHidden('  أعد كتابتها للتأكيد: ');
            if ($p1 === '' || $p1 !== $p2) {
                fail('كلمتا المرور غير متطابقتين أو فارغتان');
            }
            $newPass = $p1;
        } else {
            warn('تمرير كلمة المرور كمعامل يترك أثراً في تاريخ الطرفية —'
                . "\n     الأفضل تشغيل الأمر بدون معامل ليسألك بشكل مخفي");
        }

        if (mb_strlen($newPass) < 8) {
            fail('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
        }

        $users[$owner['username']]['password'] = password_hash($newPass, PASSWORD_DEFAULT);
        saveUsers($config, $users);
        syncOwnerBridge($config, $users);

        line();
        ok('تم تغيير كلمة مرور المالك (' . $owner['username'] . ') وتحديث بصمتها');
        line('  يمكنك الآن تسجيل الدخول من صفحة البوابة بالكلمة الجديدة');
        line('  تم تحديث مزامنة المنصة التعليمية أيضاً (نفس الكلمة للنظامين)');
        line();
        warn('لو لديك نسخة احتياطية قديمة فكلمة المرور فيها أصبحت مختلفة —'
            . "\n     أعد أخذ النسخة: php owner-recovery.php backup <مجلد-خارجي>"
            . "\n     (أو تجاهل ذلك: تستطيع دائماً إعادة التعيين بهذا الأمر)");
        line();
        break;
    }

    // ───────────────────────────────────────────────
    // edit : تعديل بيانات الحساب
    // ───────────────────────────────────────────────
    case 'edit':
    case 'تعديل': {
        $users = loadUsers($config);
        $owner = findOwner($users);
        if ($owner === null) {
            fail('لا يوجد حساب مالك — هيّئ النظام أولاً (init.php) أو استعد نسخة احتياطية');
        }

        $hasChange = false;
        $newUsername = isset($flags['username']) ? trim((string) $flags['username']) : null;
        $newName = isset($flags['name']) ? trim((string) $flags['name']) : null;
        $newEmail = isset($flags['email']) ? trim((string) $flags['email']) : null;

        if ($newUsername === null && $newName === null && $newEmail === null) {
            fail('الاستخدام: php owner-recovery.php edit [--username=..] [--name=..] [--email=..]'
                . "\n     مثال: php owner-recovery.php edit --name=\"محمد أحمد\" --email=\"me@site.com\"");
        }

        $username = $owner['username'];
        $record = $owner['record'];

        // 1) اسم المستخدم (إعادة تسمية المفتاح مع الحفاظ على السجل)
        if ($newUsername !== null && $newUsername !== '' && $newUsername !== $username) {
            if (!preg_match('/^[A-Za-z0-9_\.]{3,32}$/', $newUsername)) {
                fail('اسم المستخدم غير صالح: 3-32 حرفاً إنجليزياً/أرقام/شرطة سفلية أو نقطة فقط');
            }
            if (isset($users[$newUsername]) && ($users[$newUsername]['role'] ?? '') !== 'admin') {
                fail('اسم المستخدم محجوز لحساب آخر (' . $newUsername . ')');
            }
            unset($users[$username]);
            $username = $newUsername;
            $hasChange = true;
        }

        // 2) الاسم الظاهر
        if ($newName !== null) {
            if ($newName === '' || mb_strlen($newName) > 80) {
                fail('الاسم الظاهر غير صالح (مطلوب، 80 حرفاً كحد أقصى)');
            }
            $record['name'] = $newName;
            $hasChange = true;
        }

        // 3) البريد الإلكتروني (قيمة فارغة = إزالة البريد)
        if ($newEmail !== null) {
            if ($newEmail !== '' && !filter_var($newEmail, FILTER_VALIDATE_EMAIL)) {
                fail('صيغة البريد الإلكتروني غير صالحة: ' . $newEmail);
            }
            $record['email'] = $newEmail;
            $hasChange = true;
        }

        if (!$hasChange) {
            warn('لم يُطلب أي تغيير فعلي — لم يُلمس شيء');
            break;
        }

        $users[$username] = $record;
        saveUsers($config, $users);
        syncOwnerBridge($config, $users);

        line();
        ok('تم تحديث بيانات المالك');
        line('  اسم المستخدم : ' . $username);
        line('  الاسم الظاهر  : ' . ($record['name'] ?? '-'));
        line('  البريد        : ' . ($record['email'] ?: '(غير مسجل)'));
        line('  كلمة المرور   : لم تتغير');
        line('  تم تحديث مزامنة المنصة التعليمية أيضاً');
        line();
        warn('لو لديك نسخة احتياطية فحدّثها بعد هذا التعديل:'
            . "\n     php owner-recovery.php backup <مجلد-خارجي>");
        line();
        break;
    }

    // ───────────────────────────────────────────────
    // help : التعليمات
    // ───────────────────────────────────────────────
    default: {
        line();
        line('== أداة استعادة وتعديل حساب المالك — بوابة الخدمات البحثية ==');
        line();
        line('الأوامر (تقبل أيضاً المرادف العربي المذكور):');
        line('  status                          عرض حالة الحساب [حالة]');
        line('  backup <مجلد>                   حفظ نسخة احتياطية خارج المنصة [نسخة]');
        line('  restore <ملف> [--force]         استعادة الحساب من النسخة [استعادة]');
        line('  set-password [كلمة]             تغيير كلمة المرور دون دخول [كلمة-المرور]');
        line('  edit --username=.. --name=..    تعديل بيانات الحساب [تعديل]');
        line('       --email=..');
        line();
        line('أمثلة:');
        line('  php owner-recovery.php status');
        line('  php owner-recovery.php backup "D:\\my-safe-place"');
        line('  php owner-recovery.php backup /mnt/usb/backups');
        line('  php owner-recovery.php restore /mnt/usb/backups/owner-account.backup.json');
        line('  php owner-recovery.php set-password');
        line('  php owner-recovery.php edit --name=\"الاسم الجديد\" --email=\"me@site.com\"');
        line();
        line('ملاحظات:');
        line('  - على ويندوز نفّذ chcp 65001 أولاً لو ظهرت الحروف العربية مشوهة');
        line('  - السكريبت يعمل من سطر الأوامر فقط (محمي من الويب)');
        line('  - ملف النسخة الاحتياطية يُرفض وضعه داخل مجلد المنصة');
        line();
        break;
    }
}
