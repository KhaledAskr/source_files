<?php
/**
 * Configuration globale du système de détection de plagiat
 * إعدادات نظام كشف الانتحال
 */

// دعم عرض الأخطاء في بيئة التطوير
if (!defined('DEV_MODE')) {
    define('DEV_MODE', true);
    if (DEV_MODE) {
        error_reporting(E_ALL);
        ini_set('display_errors', '1');
        ini_set('display_startup_errors', '1');
    }
}

// إعدادات التطبيق
if (!defined('APP_NAME')) define('APP_NAME', 'Scientific Plagiarism Checker');
if (!defined('APP_VERSION')) define('APP_VERSION', '1.0.0');

// إعدادات الجلسات
if (!defined('SESSION_LIFETIME')) define('SESSION_LIFETIME', 3600); // ساعة واحدة
if (!defined('SESSION_NAME')) define('SESSION_NAME', 'SPC_SESSID');

// إعدادات الرفع
if (!defined('MAX_UPLOAD_SIZE')) define('MAX_UPLOAD_SIZE', 20 * 1024 * 1024); // 20 MB
if (!defined('ALLOWED_FILE_TYPES')) define('ALLOWED_FILE_TYPES', ['pdf', 'docx', 'txt']);
if (!defined('UPLOAD_DIR')) define('UPLOAD_DIR', __DIR__ . '/../uploads/');

// طبقة الإعدادات الديناميكية: ما يضبطه المالك من لوحة الإعدادات
// (data/settings.json) يُدمج فوق القيم الافتراضية أدناه تلقائياً —
// لذا التعديل من لوحة الإعدادات يكفي ولا حاجة لتعديل هذا الملف.
require_once __DIR__ . '/settings.php';

return KaSettings::apply([
    // ============================================================
    // الخطط والاشتراكات - Plans & Limits
    // (قابلة للتعديل بحرية - الحدود الافتراضية أدناه)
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
            'max_upload_mb' => 20,
            'sources'       => '*',
            'paraphraser'   => true,
        ],
    ],

    // بيانات الفوترة والترقية (تظهر في صفحة upgrade.php)
    'billing' => [
        'price_ar'                => '199 ج.م / شهرياً',
        'price_en'                => '199 EGP / month',
        'payment_instructions_ar' => "للترقية إلى الحساب المدفوع:\n1) حوّل مبلغ الاشتراك عبر Vodafone Cash أو InstaPay\n2) أرسل إيصال التحويل على الواتساب مع اسم المستخدم الخاص بك\n3) سيتم تفعيل حسابك أو إرسال كود تفعيل لك خلال 24 ساعة",
        'payment_instructions_en' => "To upgrade to the paid plan:\n1) Transfer the subscription amount via Vodafone Cash or InstaPay\n2) Send the receipt via WhatsApp along with your username\n3) Your account will be activated (or you receive an activation code) within 24 hours",
        'contact'                 => 'واتساب: +20000000000 · البريد: billing@example.com',
    ],

    // الهوية - اسم الموقع ووصفه (يظهر في الهبوط وصفحات الدخول)
    // قابل للتعديل من لوحة الإعدادات ← تبويب «الهوية» (اتركه فارغاً للقيمة الافتراضية)
    'site' => [
        'brand_ar'        => 'بوابة الأكاديمية',
        'brand_en'        => 'Academy Portal',
        'description_ar'  => '',
        'description_en'  => '',
    ],

    // المنصة التعليمية (أكاديمية المعرفة) - تظهر في الصفحة الرئيسية
    // غيّر الرابط هنا لو نشرت المنصة على سيرفر أو بورت مختلف
    // (أو أسهل: من لوحة الإعدادات ← تبويب «المنصة التعليمية»)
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
    // فعّلها بإضافة مفتاح API من أي مزود مدعوم: groq أو openai أو gemini
    'ai_api' => [
        'provider' => 'groq',      // groq | openai | gemini
        'api_key'  => '',          // ضع المفتاح هنا
        'model'    => 'llama-3.3-70b-versatile',
    ],

    'app' => [
        'name' => APP_NAME,
        'version' => APP_VERSION,
        'url' => 'http://localhost:8000',
        'env' => 'development',
        'default_lang' => 'ar',
    ],

    // مفاتيح API لكل مصدر علمي
    'api_keys' => [
        'crossref'           => '', // مجاني، يفضل تسجيل mailto لـ polite pool
        'crossref_mailto'    => 'your-email@example.com',
        'openalex'           => '', // مجاني، يفضل إضافة email لـ polite pool
        'openalex_email'     => 'your-email@example.com',
        'semantic_scholar'   => '', // مجاني، حد 100 طلب/5 دقائق بدون مفتاح
        'pubmed'             => '', // مجاني، يفضل إضافة email
        'pubmed_email'       => 'your-email@example.com',
        'doaj'               => '', // مجاني
        'google_scholar'     => '', // يحتاج SerpApi key (اختياري)
        'serpapi'            => '', // https://serpapi.com/
    ],

    // إعدادات كشف الانتحال
    'plagiarism' => [
        'chunk_size'                => 6,    // جمل أقل = قطع أصغر = دقة أعلى
        'min_chunk_length'          => 50,   // أقل طول للقطعة
        'similarity_threshold'      => 0.18, // عتبة منخفضة (18%) لاكتشاف أكثر
        'high_similarity_threshold' => 0.50,// عتبة التشابه العالي
        'moderate_similarity_threshold' => 0.35,
        'max_chunks_per_doc'        => 15,   // 15 قطعة × 5 مصادر = 75 طلب فقط
        'results_per_source'        => 5,    // 5 نتائج لكل مصدر (متوازن)
        'ngram_size'                => 3,
        'highlight_color'           => '#ffeb3b',

        // عدد الكلمات في كل جملة/قطعة للفحص (شريط تمرير 3-8)
        // - 3: دقة عالية جداً + بطء + طلبات أكثر
        // - 6: متوازن (موصى به)
        // - 8: فحص أسرع + أقل دقة
        'chunk_words' => 6,

        // استبعاد المراجع من حساب نسبة الانتحال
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

        // خوارزميات التشابه - الأوزان
        'weights' => [
            'bm25'      => 0.35,  // BM25 (الأقوى للاسترجاع المعلوماتي)
            'jaccard'   => 0.25,  // Jaccard N-gram
            'cosine'    => 0.20,  // Cosine TF
            'simtext'   => 0.15,  // similar_text
            'phrase'    => 0.05,  // تطابق العبارات المقطعية
        ],

        // خوارزمية BM25
        'bm25' => [
            'k1' => 1.5,
            'b'  => 0.75,
        ],

        // Confidence scoring - يعتمد على عدد المصادر المطابقة
        'confidence' => [
            'multi_source_bonus' => 0.15,   // bonus لو نفس النص ظهر في مصدرين
            'high_score_bonus'   => 0.20,   // bonus لو similarity > 50%
            'title_match_bonus'  => 0.25,   // bonus لو العنوان نفسه متطابق
        ],

        // استخراج الكلمات المفتاحية
        'keyword_extraction' => [
            'enabled'       => true,
            'top_k'         => 6,          // عدد الكلمات المفتاحية لكل قطعة
            'min_tf'        => 1,           // أقل تكرار
            'use_tfidf'     => true,
        ],

        // DOI extraction
        'doi_extraction' => [
            'enabled'     => true,
            'verify_crossref' => true,   // التحقق من كل DOI عبر Crossref
        ],

        // Phrase matching - معطّل افتراضياً للأداء (يستهلك طلبات إضافية)
        'phrase_matching' => [
            'enabled'    => false,       // معطّل - يضاعف الطلبات
            'min_phrase_length' => 4,
            'max_phrases_per_chunk' => 2,
        ],
    ],

    // إعدادات HTTP
    'http' => [
        'timeout'           => 6,      // مهلة كل طلب (6 ثوان - أسرع في الفشل)
        'connect_timeout'   => 4,      // مهلة الاتصال (4 ثوان)
        'user_agent'        => 'ScientificPlagiarismChecker/1.0 (PHP ' . PHP_VERSION . ')',
        'cache_enabled'     => true,
        'cache_dir'         => __DIR__ . '/../uploads/cache/',
        'cache_ttl'         => 86400, // 24 ساعة
        'batch_timeout'     => 20,    // الحد الزمني الكلي لكل دفعة متوازية (20 ثانية)
    ],

    // القيم الافتراضية للفترة الزمنية (يمكن تعديلها من الواجهة)
    // إذا كانت فارغة = يفحص كل البحوث بدون قيد زمني
    // التاريخ بصيغة YYYY-MM-DD (مثلا: 2021-01-15)
    // date_to فارغة = "حتى تاريخ الفحص"
    'date_filter' => [
        'enabled'   => false,
        'date_from' => null,    // مثلا: '2020-01-01' (تاريخ كامل YYYY-MM-DD)
        'date_to'   => null,    // مثلا: '2021-08-31' - لو null تعني "حتى تاريخ الفحص"
        'inclusive' => true,    // يشمل الحدود (>= date_from AND <= date_to)
    ],

    // المصادر المفعلة - Google Scholar معطّل افتراضياً لأن scraping بطيء جداً
    'sources' => [
        'crossref'         => true,
        'openalex'         => true,
        'semantic_scholar' => true,
        'pubmed'           => true,
        'doaj'             => true,
        'google_scholar'   => false,  // فعّله فقط لو عندك SerpApi key
    ],

    // حساب المالك (أدمن كامل الصلاحيات) — بلا حسابات تجريبية
    // 🔐 SECURITY FIX (C5): كانت كلمة المرور مكتوبة هنا صريحة ('Ka@Owner2026')
    // ويعيد النظام إنشاء حساب المالك بها تلقائياً عند فقد users.json — أي أن
    // أي شخص يقرأ الكود يستطيع الدخول كمالك. الآن كلمة المرور فارغة:
    //   - لا يُنشأ أي حساب تلقائياً بكلمة مرور معروفة.
    //   - عند أول تشغيل تفتح صفحة «تهيئة النظام» (init.php) ويختار المالك
    //     اسم المستخدم وكلمة المرور بنفسه.
    'users_file' => __DIR__ . '/../data/users.json',
    'bootstrap_owner' => [
        'username' => 'owner',
        'password' => '',   // فارغة = لا تزويد تلقائي — التهيئة من init.php فقط
        'name'     => 'مالك البوابة',
        'email'    => '',
    ],

    // اللغات المدعومة
    'languages' => [
        'ar' => 'العربية',
        'en' => 'English',
    ],
]);
