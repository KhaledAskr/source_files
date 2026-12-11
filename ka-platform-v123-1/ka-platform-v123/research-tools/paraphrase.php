<?php
/**
 * إعادة الصياغة الذكية - Smart Paraphraser (للخطة المدفوعة)
 * يعيد صياغة النص عبر نماذج ذكاء اصطناعي (Groq / OpenAI / Gemini)
 * - يتطلب مفتاح API في الإعدادات (config.php → ai_api)
 * - متاح لحساب مدفوع فقط (يمكن تعديله من plans.paraphraser)
 */

declare(strict_types=1);

@set_time_limit(60);
@ini_set('memory_limit', '256M');

$composerAutoload = __DIR__ . '/vendor/autoload.php';
if (file_exists($composerAutoload)) {
    require_once $composerAutoload;
}

require_once __DIR__ . '/includes/mb-polyfill.php';

$configFile = __DIR__ . '/includes/config.php';
$configFreeFile = __DIR__ . '/includes/config-free.php';
if (file_exists($configFile)) {
    require_once $configFile;
} elseif (file_exists($configFreeFile)) {
    require_once $configFreeFile;
}
require_once __DIR__ . '/includes/auth.php';
require_once __DIR__ . '/includes/i18n.php';
require_once __DIR__ . '/includes/plans.php';

if (!isset($config) || !is_array($config)) {
    if (file_exists($configFile)) {
        $config = require $configFile;
    } elseif (file_exists($configFreeFile)) {
        $config = require $configFreeFile;
    }
}
Auth::init();
// الضيف يدخل مباشرة بخطة الضيف (100 كلمة) بدل التحويل لصفحة الدخول
Auth::requireLoginOrGuest('index.php');
I18n::init();

$user = Auth::user();
$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

$planKey = Auth::planKey();
$plan = Plans::get($config, $planKey);
$planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
$planMaxWords = (int) ($plan['max_words'] ?? 0);
$planMaxChars = (int) ($plan['max_chars'] ?? 0);

$aiConfig = $config['ai_api'] ?? [];
$aiKey = trim($aiConfig['api_key'] ?? '');
$aiProvider = strtolower($aiConfig['provider'] ?? 'groq');
$aiModel = $aiConfig['model'] ?? '';
$aiConfigured = ($aiKey !== '');

$paraphraseAllowed = Plans::allowsParaphraser($config, $planKey);

$paraphraseResult = null;
$paraphraseError = null;

// ============ استدعاء مزود الذكاء الاصطناعي ============
function kaCallAI(string $provider, string $key, string $model, string $systemPrompt, string $userPrompt): array
{
    $endpoints = [
        'groq'   => ['url' => 'https://api.groq.com/openai/v1/chat/completions', 'default_model' => 'llama-3.3-70b-versatile', 'style' => 'bearer'],
        'openai' => ['url' => 'https://api.openai.com/v1/chat/completions',      'default_model' => 'gpt-4o-mini',             'style' => 'bearer'],
        'gemini' => ['url' => 'https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent?key={KEY}', 'default_model' => 'gemini-2.0-flash', 'style' => 'url'],
    ];
    if (!isset($endpoints[$provider])) {
        return ['success' => false, 'message' => 'Unsupported provider: ' . $provider];
    }
    $ep = $endpoints[$provider];
    $model = $model !== '' ? $model : $ep['default_model'];

    $ch = curl_init();
    if ($provider === 'gemini') {
        $url = str_replace(['{MODEL}', '{KEY}'], [$model, $key], $ep['url']);
        $payload = json_encode([
            'system_instruction' => ['parts' => [['text' => $systemPrompt]]],
            'contents' => [['parts' => [['text' => $userPrompt]]]],
            'generationConfig' => ['temperature' => 0.7],
        ]);
        curl_setopt_array($ch, [
            CURLOPT_URL => $url,
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        ]);
    } else {
        $payload = json_encode([
            'model' => $model,
            'messages' => [
                ['role' => 'system', 'content' => $systemPrompt],
                ['role' => 'user',   'content' => $userPrompt],
            ],
            'temperature' => 0.7,
        ]);
        curl_setopt_array($ch, [
            CURLOPT_URL => $ep['url'],
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer ' . $key],
        ]);
    }
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $payload,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 45,
        CURLOPT_CONNECTTIMEOUT => 10,
    ]);
    $resp = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlErr = curl_error($ch);
    curl_close($ch);

    if ($resp === false) {
        return ['success' => false, 'message' => 'Connection failed: ' . $curlErr];
    }
    $data = json_decode((string) $resp, true);
    if ($httpCode !== 200) {
        $errMsg = $data['error']['message'] ?? ('HTTP ' . $httpCode);
        return ['success' => false, 'message' => $errMsg];
    }
    $text = $provider === 'gemini'
        ? ($data['candidates'][0]['content']['parts'][0]['text'] ?? '')
        : ($data['choices'][0]['message']['content'] ?? '');
    if (trim((string) $text) === '') {
        return ['success' => false, 'message' => 'Empty response from provider'];
    }
    return ['success' => true, 'text' => trim((string) $text)];
}

// ============ معالجة إعادة الصياغة ============
$modes = [
    'academic' => [
        'label_ar' => 'أسلوب أكاديمي',
        'label_en' => 'Academic style',
        'prompt'   => 'Rewrite the following text in a formal academic style while preserving the exact meaning, terminology and citations. Keep the same language as the input (Arabic stays Arabic, English stays English). Return ONLY the rewritten text with no explanations.',
    ],
    'simple' => [
        'label_ar' => 'تبسيط وميوعة',
        'label_en' => 'Simplified fluent',
        'prompt'   => 'Rewrite the following text in clear, simple and fluent language while preserving the exact meaning. Keep the same language as the input. Return ONLY the rewritten text with no explanations.',
    ],
    'proofread' => [
        'label_ar' => 'تدقيق وتحسين',
        'label_en' => 'Proofread & polish',
        'prompt'   => 'Proofread and improve the following text: fix grammar, spelling and flow while keeping the author\'s style and meaning intact. Keep the same language as the input. Return ONLY the corrected text with no explanations.',
    ],
];
$strengths = [
    'light' => ['label_ar' => 'خفيفة', 'label_en' => 'Light', 'inst' => 'Make moderate changes to wording and sentence structure.'],
    'medium'=> ['label_ar' => 'متوسطة', 'label_en' => 'Medium', 'inst' => 'Substantially rephrase sentences while keeping all key points.'],
    'heavy' => ['label_ar' => 'عميقة', 'label_en' => 'Deep', 'inst' => 'Fully rewrite the text from scratch with different structure and phrasing, keeping only the core meaning.'],
];

if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'paraphrase') {
    if (!$paraphraseAllowed) {
        $paraphraseError = $isRtl
            ? 'إعادة الصياغة متاحة لحساب مدفوع فقط. رقِّ حسابك للوصول لهذه الخدمة.'
            : 'Paraphrasing is available for paid accounts only. Upgrade to access this service.';
    } elseif (!$aiConfigured) {
        $paraphraseError = $isRtl
            ? 'الخدمة غير مفعلة بعد — يحتاج مالك المنصة إلى إضافة مفتاح AI في الإعدادات (config.php ← ai_api).'
            : 'Service not configured yet — the platform owner needs to add an AI API key in the settings (config.php → ai_api).';
    } else {
        $text = trim($_POST['text'] ?? '');
        $mode = isset($modes[$_POST['mode'] ?? '']) ? $_POST['mode'] : 'academic';
        $strength = isset($strengths[$_POST['strength'] ?? '']) ? $_POST['strength'] : 'medium';

        if ($text === '') {
            $paraphraseError = $isRtl ? 'يرجى لصق نص لإعادة صياغته' : 'Please paste a text to paraphrase';
        } else {
            $words = Plans::countWords($text);
            $chars = Plans::countChars($text);
            $quota = Plans::checkQuota($config, $planKey, $user['username'] ?? 'guest', $words, $chars);

            if (!$quota['ok']) {
                $paraphraseError = $isRtl ? $quota['message_ar'] : $quota['message_en'];
            } else {
                $systemPrompt = $modes[$mode]['prompt'] . ' ' . $strengths[$strength]['inst'];
                $call = kaCallAI($aiProvider, $aiKey, $aiModel, $systemPrompt, $text);
                if ($call['success']) {
                    $paraphraseResult = [
                        'text'  => $call['text'],
                        'words' => $words,
                        'chars' => $chars,
                        'mode'  => $mode,
                    ];
                    Plans::consume($config, $user['username'] ?? 'guest', $words, $chars);
                    $planSummary = Plans::summary($config, $planKey, $user['username'] ?? 'guest', $lang);
                } else {
                    $paraphraseError = ($isRtl ? 'فشل الاتصال بمزود الذكاء الاصطناعي: ' : 'AI provider error: ') . $call['message'];
                }
            }
        }
    }
}
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= $isRtl ? 'إعادة الصياغة الذكية' : 'Smart Paraphraser' ?> - <?= I18n::t('app_name') ?></title>
    <link rel="stylesheet" href="assets/css/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <style>
        .para-hero {
            background: linear-gradient(140deg, #064e3b, #059669 65%, #34d399);
            color: #fff; padding: 30px 0 60px; text-align: center;
        }
        .para-hero h1 { font-size: clamp(22px, 3.2vw, 30px); font-weight: 900; }
        .para-hero p { color: #a7f3d0; font-size: 14.5px; max-width: 620px; margin: 6px auto 0; }
        .para-wrap { max-width: 960px; margin: -34px auto 60px; padding: 0 20px; }
        .para-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
        .para-col textarea {
            width: 100%; min-height: 260px; padding: 14px 16px; border: 1.5px solid var(--border);
            border-radius: var(--radius); font-family: inherit; font-size: 14.5px; line-height: 1.8; resize: vertical;
        }
        .para-col textarea:focus { outline: none; border-color: var(--primary); }
        .para-col .col-title { font-size: 13.5px; font-weight: 800; color: var(--text-muted); margin-bottom: 8px; display: flex; align-items: center; gap: 8px; }
        .para-output { background: var(--surface-2); border: 1.5px solid var(--border); }
        .para-output:focus { border-color: var(--success); }
        .mode-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 16px; }
        .mode-row select {
            padding: 10px 14px; border: 1.5px solid var(--border); border-radius: var(--radius-sm);
            font-family: inherit; font-size: 14px; background: var(--surface);
        }
        .copy-btn {
            margin-top: 8px; padding: 8px 16px; border: 1.5px solid var(--border); background: var(--surface);
            border-radius: 8px; font-family: inherit; font-size: 13px; font-weight: 700; cursor: pointer;
        }
        .copy-btn:hover { border-color: var(--success); color: var(--success); }
        .locked-overlay {
            background: var(--surface); border: 1.5px dashed var(--warning); border-radius: var(--radius-lg);
            padding: 40px 30px; text-align: center;
        }
        .locked-overlay h3 { font-size: 19px; font-weight: 800; margin-bottom: 10px; }
        .locked-overlay p { color: var(--text-muted); font-size: 14.5px; margin-bottom: 20px; }
        @media (max-width: 760px) { .para-grid { grid-template-columns: 1fr; } }
    </style>
</head>
<body class="dashboard-body">
    <header class="navbar">
        <div class="navbar-inner">
            <a href="landing.php" class="brand" style="color:inherit;text-decoration:none;">
                <svg viewBox="0 0 64 64" width="32" height="32" fill="none" stroke="currentColor" stroke-width="3">
                    <path d="M12 12 L12 52 L20 52 L20 24 L32 36 L44 24 L44 52 L52 52 L52 12 L32 32 Z"/>
                </svg>
                <span><?= I18n::t('app_name') ?></span>
            </a>
            <div class="navbar-actions">
                <a href="dashboard.php" class="nav-link"><?= $isRtl ? 'كاشف الانتحال' : 'Plagiarism' ?></a>
                <a href="analyze.php" class="nav-link"><?= $isRtl ? 'كاشف AI' : 'AI Detector' ?></a>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="nav-link"><?= I18n::t('switch_language') ?></a>
                <span class="user-badge">
                    <?= htmlspecialchars($user['name']) ?>
                    <span class="plan-tag plan-tag-<?= $planKey ?>"><?= htmlspecialchars($planSummary['badge']) ?></span>
                </span>
                <?php if ($planKey !== 'paid'): ?><a href="upgrade.php" class="upgrade-link"><?= $isRtl ? 'ترقية' : 'Upgrade' ?></a><?php endif; ?>
                <a href="logout.php" class="nav-link nav-link-danger"><?= I18n::t('logout') ?></a>
            </div>
        </div>
    </header>

    <section class="para-hero">
        <h1>✍️ <?= $isRtl ? 'إعادة الصياغة الذكية' : 'Smart Paraphraser' ?></h1>
        <p><?= $isRtl
            ? 'أعد صياغة نصوصك بأسلوب أكاديمي أو مبسّط مع الحفاظ على المعنى — مدعوم بنماذج ذكاء اصطناعي حديثة.'
            : 'Rewrite your texts in an academic or simplified style while preserving meaning — powered by modern AI models.' ?></p>
    </section>

    <main class="para-wrap">
        <?php if (!$paraphraseAllowed): ?>
            <!-- ============ مقفلة للخطة ============ -->
            <div class="locked-overlay">
                <h3>🔒 <?= $isRtl ? 'هذه الخدمة متاحة لحساب مدفوع فقط' : 'This service is available for paid accounts only' ?></h3>
                <p><?= $isRtl
                    ? 'رقِّ حسابك للحصول على إعادة الصياغة الذكية + فحوصات غير محدودة + كل المصادر العلمية الستة.'
                    : 'Upgrade to get smart paraphrasing + unlimited checks + all six scientific sources.' ?></p>
                <a href="upgrade.php" class="btn btn-accent btn-large"><?= $isRtl ? '⬆ ترقية الحساب' : '⬆ Upgrade plan' ?></a>
            </div>
        <?php else: ?>
            <?php if ($paraphraseError): ?>
                <div class="alert alert-error" style="margin-bottom:16px;">
                    <strong><?= htmlspecialchars($paraphraseError) ?></strong>
                    <?php if (strpos($paraphraseError, 'مفتاح AI') !== false || strpos($paraphraseError, 'AI API key') !== false): ?>
                        <div style="margin-top:8px;font-size:13px;font-family:monospace;direction:ltr;text-align:start;">
                            config.php → 'ai_api' → ['provider' => 'groq|openai|gemini', 'api_key' => 'YOUR_KEY', 'model' => '...']
                        </div>
                    <?php endif; ?>
                </div>
            <?php endif; ?>

            <div class="check-form-card">
                <form method="POST">
                    <input type="hidden" name="action" value="paraphrase">
                    <div class="mode-row">
                        <select name="mode">
                            <?php foreach ($modes as $mKey => $m): ?>
                                <option value="<?= $mKey ?>"><?= $isRtl ? $m['label_ar'] : $m['label_en'] ?></option>
                            <?php endforeach; ?>
                        </select>
                        <select name="strength">
                            <?php foreach ($strengths as $sKey => $s): ?>
                                <option value="<?= $sKey ?>" <?= $sKey === 'medium' ? 'selected' : '' ?>><?= $isRtl ? 'قوة الصياغة: ' . $s['label_ar'] : 'Strength: ' . $s['label_en'] ?></option>
                            <?php endforeach; ?>
                        </select>
                        <span style="font-size:12.5px;color:var(--text-muted);">
                            <?= $planMaxWords > 0
                                ? ($isRtl ? 'حد خطتك: ' . $planMaxWords . ' كلمة' : 'Limit: ' . $planMaxWords . ' words')
                                : ($isRtl ? 'خطتك: بلا حدود' : 'Unlimited') ?>
                        </span>
                    </div>
                    <div class="para-grid">
                        <div class="para-col">
                            <div class="col-title">📥 <?= $isRtl ? 'النص الأصلي' : 'Original text' ?></div>
                            <textarea name="text" placeholder="<?= $isRtl ? 'الصق النص هنا...' : 'Paste your text here...' ?>"><?= htmlspecialchars($_POST['text'] ?? '') ?></textarea>
                        </div>
                        <div class="para-col">
                            <div class="col-title">✨ <?= $isRtl ? 'النص المعاد صياغته' : 'Paraphrased text' ?></div>
                            <textarea class="para-output" readonly placeholder="<?= $isRtl ? 'ستظهر النتيجة هنا...' : 'Result will appear here...' ?>"><?= htmlspecialchars($paraphraseResult['text'] ?? '') ?></textarea>
                            <?php if ($paraphraseResult): ?>
                                <button type="button" class="copy-btn" onclick="navigator.clipboard.writeText(this.closest('.para-col').querySelector('textarea').value); this.textContent='<?= $isRtl ? '✓ تم النسخ' : '✓ Copied' ?>';">
                                    <?= $isRtl ? '📋 نسخ النتيجة' : '📋 Copy result' ?>
                                </button>
                            <?php endif; ?>
                        </div>
                    </div>
                    <div class="form-actions">
                        <button type="submit" class="btn btn-primary btn-large">
                            ✨ <?= $isRtl ? 'أعد الصياغة' : 'Paraphrase' ?>
                        </button>
                    </div>
                </form>
            </div>
        <?php endif; ?>
    </main>
</body>
</html>
