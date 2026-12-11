<?php
/**
 * Configuration for FREE HOSTING (InfinityFree, 000webhost, etc.)
 * - حدود ذاكرة منخفضة (256MB)
 * - لا shell_exec → لا pdftotext
 * - حد رفع 8MB
 * - عدد طلبات مخفّض
 */

if (!defined('DEV_MODE')) define('DEV_MODE', false);
if (DEV_MODE) {
    error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE);
    ini_set('display_errors', '1');
}

// إعدادات الرفع المنخفضة للنسخة المجانية
define('MAX_UPLOAD_SIZE', 8 * 1024 * 1024); // 8 MB فقط
define('ALLOWED_FILE_TYPES', ['pdf', 'docx', 'txt']);
define('UPLOAD_DIR', __DIR__ . '/../uploads/');

// طبقة الإعدادات الديناميكية: ما يضبطه المالك من لوحة الإعدادات
// (data/settings.json) يُدمج فوق القيم الافتراضية أدناه تلقائياً.
require_once __DIR__ . '/settings.php';

return KaSettings::apply([
    // ============================================================
    // الخطط والاشتراكات - Plans & Limits
    //   guest = دخول كضيف: تجربة لا تتعدي 100 كلمة + 3 فحوصات يومياً
    //   free  = حساب مجاني: 200 كلمة أو 500 حرف للفحص الواحد + 10 فحوصات يومياً
    //   paid  = حساب مدفوع: كامل الخدمات بلا حدود
    // ملاحظة: الحد الأصغر (كلمات/حروف) هو المطبق فعلياً، و 0 تعني بلا حد
    // ============================================================
    'plans' => [
        'guest' => [
            'max_words'     => 100,
            'max_chars'     => 600,
            'daily_checks'  => 3,
            'max_upload_mb' => 2,
            'sources'       => ['crossref', 'openalex'],
            'paraphraser'   => false,
        ],
        'free' => [
            'max_words'     => 200,
            'max_chars'     => 500,
            'daily_checks'  => 10,
            'max_upload_mb' => 8,
            'sources'       => ['crossref', 'openalex', 'pubmed', 'doaj'],
            'paraphraser'   => false,
        ],
        'paid' => [
            'max_words'     => 0,   // 0 = بلا حدود
            'max_chars'     => 0,
            'daily_checks'  => 0,
            'max_upload_mb' => 8,
            'sources'       => ['crossref', 'openalex', 'pubmed', 'doaj'], // الاستضافة المجانية: بدون semantic scholar
            'paraphraser'   => true,
        ],
    ],

    // بيانات الفوترة والترقية (تظهر في صفحة upgrade.php)
    'billing' => [
        'price_ar'                => '99 ج.م / شهرياً',
        'price_en'                => '99 EGP / month',
        'payment_instructions_ar' => "للترقية إلى الحساب المدفوع:\n1) حوّل مبلغ الاشتراك عبر Vodafone Cash أو InstaPay\n2) أرسل إيصال التحويل على الواتساب مع اسم المستخدم الخاص بك\n3) سيتم تفعيل حسابك أو إرسال كود تفعيل لك خلال 24 ساعة",
        'payment_instructions_en' => "To upgrade to the paid plan:\n1) Transfer the subscription amount via Vodafone Cash or InstaPay\n2) Send the receipt via WhatsApp along with your username\n3) Your account will be activated (or you receive an activation code) within 24 hours",
        'contact'                 => 'واتساب: +20000000000 · البريد: billing@example.com',
    ],

    // المنصة التعليمية (أكاديمية المعرفة) - تظهر في الصفحة الرئيسية
    // (قابلة للتعديل من لوحة الإعدادات ← تبويب «المنصة التعليمية»)
    'platform' => [
        // الرابط الافتراضي قابل للتجاوز بمتغير البيئة LMS_PUBLIC_URL
        // (نشر Render/الحاوية الواحدة يقدّم المنصة من نفس النطاق تحت /app)
        // وإعدادات المالك من لوحة التحكم (settings.json) تتقدم على الافتراضي دائماً
        'url'      => (getenv('LMS_PUBLIC_URL') ?: 'http://localhost:5173'),
        'name_ar'  => 'منصة أكاديمية المعرفة',
        'name_en'  => 'Knowledge Academy Platform',
        'tagline_ar' => 'منصة تعليمية متكاملة: كورسات ودروس تفاعلية، اختبارات وامتحانات إلكترونية، شهادات إتمام موثقة، وبث مباشر للحصص — بلوحات مخصصة للطالب والمعلم والإدارة.',
        'tagline_en' => 'A complete learning platform: interactive courses & lessons, online tests & exams, verifiable completion certificates, and live classes — with dedicated dashboards for students, teachers and admins.',
    ],

    // إعدادات البريد — ميزة "نسيت كلمة المرور" (استرجاع الحساب)
    // mode:
    //   local = (افتراضي) حفظ رسائل الاسترجاع في صندوق بريد محلي data/mailbox — يعمل بدون أي ضبط
    //   mail  = إرسال فعلي بدالة PHP mail() — يعمل على الاستضافات التي تدعم البريد
    'mailer' => [
        'mode'               => 'local',
        'from_email'         => 'no-reply@ka-portal.local',
        'from_name'          => 'بوابة الخدمات البحثية',
        'reset_ttl_minutes'  => 60,   // صلاحية رابط الاسترجاع بالدقائق (يُستخدم مرة واحدة)
    ],
    'resets_file' => __DIR__ . '/../data/resets.json',
    'mailbox_dir' => __DIR__ . '/../data/mailbox/',

    // إعدادات خدمة إعادة الصياغة (البارافريزر) - متاحة للخطة المدفوعة
    'ai_api' => [
        'provider' => 'groq',      // groq | openai | gemini
        'api_key'  => '',          // ضع المفتاح هنا
        'model'    => 'llama-3.3-70b-versatile',
    ],

    'app' => [
        'name' => 'Scientific Plagiarism Checker',
        'version' => '1.0-free',
        'url' => 'https://your-domain.infinityfreeapp.com',
        'env' => 'free_hosting',
        'default_lang' => 'ar',
    ],

    'api_keys' => [
        'crossref_mailto'    => 'your-email@example.com', // مهم للـ polite pool
        'openalex_email'     => 'your-email@example.com',
        'semantic_scholar'   => '',
        'pubmed_email'       => 'your-email@example.com',
        'doaj'               => '',
        'google_scholar'     => '',
        'serpapi'            => '',
    ],

    // إعدادات مخفّضة للاستضافة المجانية
    'plagiarism' => [
        'chunk_size'                => 6,
        'min_chunk_length'          => 50,
        'similarity_threshold'      => 0.20,  // 20% (أعلى قليلاً = نتائج أقل إيجابية كاذبة)
        'high_similarity_threshold' => 0.50,
        'moderate_similarity_threshold' => 0.35,
        // ⬇️ مخفّض للاستضافة المجانية (10 بدل 15)
        'max_chunks_per_doc'        => 10,
        'results_per_source'        => 4,    // 4 بدل 5
        'ngram_size'                => 3,
        'highlight_color'           => '#ffeb3b',
        'chunk_words' => 6,

        'exclude_references' => [
            'enabled' => false,
            'reference_section_patterns' => [
                '/^(references|bibliography|works cited|cited works|literature cited)\s*$/im',
                '/^(المراجع|قائمة المراجع|المصادر|قائمة المصادر|المراجع المستخدمة)\s*$/imu',
                '/^(references\s*\[|المراجع\s*\[)/imu',
            ],
            'doi_match_max_contribution' => 0.05,
            'doi_match_weight' => 0.01,
        ],

        'weights' => [
            'bm25'    => 0.35,
            'jaccard' => 0.25,
            'cosine'  => 0.20,
            'simtext' => 0.15,
            'phrase'  => 0.05,
        ],

        'bm25' => ['k1' => 1.5, 'b' => 0.75],

        'confidence' => [
            'multi_source_bonus' => 0.15,
            'high_score_bonus'   => 0.20,
            'title_match_bonus'  => 0.25,
        ],

        'keyword_extraction' => [
            'enabled'       => true,
            'top_k'         => 5,
            'min_tf'        => 1,
            'use_tfidf'     => true,
        ],

        'doi_extraction' => [
            'enabled'     => true,
            'verify_crossref' => true,
        ],

        'phrase_matching' => [
            'enabled'    => false,
            'min_phrase_length' => 4,
            'max_phrases_per_chunk' => 2,
        ],
    ],

    // ⬇️ إعدادات HTTP مخفّضة
    'http' => [
        'timeout'           => 5,      // 5 ثوان (بدل 6) - أسرع في الفشل
        'connect_timeout'   => 3,      // 3 ثوان (بدل 4)
        'user_agent'        => 'ScientificPlagiarismChecker/1.0 (PHP ' . PHP_VERSION . ')',
        'cache_enabled'     => true,
        'cache_dir'         => __DIR__ . '/../uploads/cache/',
        'cache_ttl'         => 86400,
        'batch_timeout'     => 15,    // ⬇️ 15 ثانية (بدل 20) - أسهل للاستضافة المجانية
    ],

    // ⚠️ استبعاد المصادر البطيئة
    'sources' => [
        'crossref'         => true,
        'openalex'         => true,
        'semantic_scholar' => false,  // ⚠️ معطّل - بطيء على الاستضافات المجانية
        'pubmed'           => true,
        'doaj'             => true,
        'google_scholar'   => false,  // معطّل (يحتاج SerpApi)
    ],

    // القيم الافتراضية للفترة الزمنية
    'date_filter' => [
        'enabled'   => false,
        'date_from' => null,
        'date_to'   => null,
        'inclusive' => true,
    ],

    'users_file' => __DIR__ . '/../data/users.json',
    // حساب المالك — 🔐 SECURITY FIX (C5): كلمة المرور فارغة ولا يُنشأ حساب
    // تلقائي ببيانات معروفة؛ التهيئة تتم من صفحة init.php عند أول تشغيل.
    'bootstrap_owner' => [
        'username' => 'owner',
        'password' => '',   // فارغة = لا تزويد تلقائي — التهيئة من init.php فقط
        'name'     => 'مالك البوابة',
        'email'    => '',
    ],

    'languages' => [
        'ar' => 'العربية',
        'en' => 'English',
    ],
]);
