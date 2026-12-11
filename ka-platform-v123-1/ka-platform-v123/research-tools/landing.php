<?php
/**
 * صفحة هبوط الخدمات - Services Landing Page
 * تعرض الخدمات الثلاث + الخطط (ضيف / مجاني / مدفوع) + الأسئلة الشائعة
 * ثنائية اللغة (عربي RTL / إنجليزي LTR)
 */

declare(strict_types=1);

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
require_once __DIR__ . '/includes/owner.php';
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
I18n::init();

// اكتشاف مكان العرض: هل الصفحة هي الرئيسية (من الجذر /) أم من داخل research-tools؟
// يسمح بتقديم نفس الصفحة كصفحة رئيسية للموقع دون كسر الروابط النسبية
$__script = $_SERVER['SCRIPT_NAME'] ?? '/research-tools/landing.php';
$AT_ROOT = strpos($__script, '/research-tools/') === false;
$RT   = $AT_ROOT ? 'research-tools/' : '';   // بادئة روابط أدوات البحث
$SELF = $AT_ROOT ? './' : 'landing.php';      // رابط هذه الصفحة نفسها

// تبديل اللغة
if (isset($_GET['lang'])) {
    I18n::setLang($_GET['lang']);
    header('Location: ' . $SELF);
    exit;
}

$lang = I18n::getLang();
$dir = I18n::getDir();
$isRtl = $dir === 'rtl';

// قراءة حدود الخطط من الإعدادات (لتتطابق صفحة الهبوط مع النظام الفعلي)
$plansCfg = Plans::all($config);
$guestPlan = $plansCfg['guest'];
$freePlan  = $plansCfg['free'];
$paidPlan  = $plansCfg['paid'];
$billing   = $config['billing'] ?? [];
$paidPrice = $lang === 'ar' ? ($billing['price_ar'] ?? '') : ($billing['price_en'] ?? '');

// بيانات المنصة التعليمية من الإعدادات
$platformCfg = array_merge([
    'url'        => 'http://localhost:5173',
    'name_ar'    => 'منصة أكاديمية المعرفة',
    'name_en'    => 'Knowledge Academy Platform',
    'tagline_ar' => 'منصة تعليمية متكاملة',
    'tagline_en' => 'A complete learning platform',
], $config['platform'] ?? []);
$platformName    = $isRtl ? $platformCfg['name_ar'] : $platformCfg['name_en'];
$platformTagline = $isRtl ? $platformCfg['tagline_ar'] : $platformCfg['tagline_en'];
$platformUrl     = $platformCfg['url'];
$isLoggedIn = Auth::check();
$isGuest = $isLoggedIn && Auth::isGuest();

// التهيئة الموحدة: حساب مالك واحد لكل النظام (البوابة + المنصة)
$ownerReady = KaOwner::isInitialized(Auth::allUsers());
$isAdmin = $isLoggedIn && !$isGuest && (Auth::user()['role'] ?? '') === 'admin';
$ssoUrl = $isAdmin ? KaOwner::ssoUrl($config) : null;

// هل خدمة إعادة الصياغة مفعلة (مفتاح AI موجود)؟
$aiConfigured = !empty($config['ai_api']['api_key'] ?? '');

// ============ القاموس ثنائي اللغة ============
$T = [
'ar' => [
    'brand'        => 'بوابة الأكاديمية',
    'nav_services' => 'الخدمات',
    'nav_how'      => 'كيف يعمل',
    'nav_pricing'  => 'الأسعار',
    'nav_faq'      => 'الأسئلة',
    'nav_login'    => 'دخول',
    'nav_register' => 'حساب مجاني',
    'nav_guest'    => 'تجربة كضيف',
    'hero_badge'   => 'مدعوم بقواعد البيانات العلمية العالمية',
    'hero_title'   => 'افحص بحثك علمياً واكتشف الانتحال والذكاء الاصطناعي في ثوانٍ',
    'hero_sub'     => 'منصة خدمات بحثية متكاملة: كاشف انتحال علمي يقارن نصك بأكثر من 250 مليون ورقة علمية، كاشف محتوى AI، وإعادة صياغة ذكية — كل ذلك بواجهة عربية كاملة.',
    'hero_cta_register' => 'ابدأ مجاناً',
    'hero_cta_guest'    => 'تجربة فورية كضيف (100 كلمة)',
    'hero_trust1'  => 'بدون تسجيل للتجربة',
    'hero_trust2'  => 'نتائج فورية',
    'hero_trust3'  => 'دعم كامل للعربية',
    'hero2_badge'   => 'منصة أكاديمية المعرفة التعليمية',
    'hero2_title'   => 'تعلّم وعلّم وابدع',
    'hero2_title_hl'=> 'في مكان واحد',
    'hero2_sub'     => 'منصة تعليمية متكاملة: كورسات ودروس تفاعلية، اختبارات وامتحانات إلكترونية، شهادات إتمام موثقة، وبث مباشر للحصص — بلوحات مخصصة للطالب والمعلم والإدارة.',
    'hero2_cta_enter' => 'الدخول إلى المنصة التعليمية',
    'hero2_cta_more'  => 'اكتشف مزايا المنصة',
    'hero2_trust1'  => 'كورسات واختبارات تفاعلية',
    'hero2_trust2'  => 'شهادات إتمام موثقة',
    'hero2_trust3'  => 'بث مباشر للحصص',
    'stats_sources' => 'قواعد بيانات علمية',
    'stats_papers'  => 'بحث وورقة علمية',
    'stats_algos'   => 'خوارزميات كشف',
    'stats_langs'   => 'عربي / إنجليزي',
    'services_title' => 'خدماتنا',
    'services_sub'   => 'ثلاث أدوات ذكية تحت غرفة واحدة — ابدأ بأي خدمة فوراً',
    'svc1_badge'   => 'متاح الآن',
    'svc1_title'   => 'كاشف الانتحال العلمي',
    'svc1_desc'    => 'يقطّع نصك ويبحثه في Crossref و OpenAlex و PubMed و DOAJ و Semantic Scholar بخمس خوارزميات (BM25، Jaccard، Cosine…)، مع تقرير تفصيلي بنسبة التشابه لكل مصدر وإبراز القطع المشتبه فيها.',
    'svc1_f1'      => 'رفع PDF / Word أو لصق نص أو رابط',
    'svc1_f2'      => 'فلترة زمنية للمصادر واستبعاد المراجع',
    'svc1_f3'      => 'تصدير التقرير HTML / JSON',
    'svc1_cta'     => 'ابدأ الفحص',
    'svc2_badge'   => 'متاح الآن',
    'svc2_title'   => 'كاشف المحتوى المولّد بالذكاء الاصطناعي',
    'svc2_desc'    => 'يحلل إيقاع جملك وأسلوب كتابتك إحصائياً (Perplexity و Burstiness والتكرار) ليقدّر احتمال أن النص مولّد بالذكاء الاصطناعي — مع شرح واضح لكل إشارة اكتشفها.',
    'svc2_f1'      => 'تحليل محلي فوري دون إرسال لنماذج خارجية',
    'svc2_f2'      => 'مؤشر احتمالية + تفصيل الإشارات',
    'svc2_f3'      => 'مثالي لمراجعة الواجبات والأبحاث',
    'svc2_cta'     => 'افحص نصاً',
    'svc3_badge'   => 'للخطة المدفوعة',
    'svc3_title'   => 'إعادة الصياغة الذكية',
    'svc3_desc'    => 'أعد صياغة نصوصك بأسلوب أكاديمي أو مبسّط مع الحفاظ على المعنى — مدعوم بنماذج ذكاء اصطناعي حديثة عبر واجهة عربية سهلة.',
    'svc3_f1'      => 'أنماط صياغة: أكاديمي / مبسّط / تدقيق',
    'svc3_f2'      => 'حفظ على المعنى والمصطلحات',
    'svc3_f3'      => 'متاح ضمن الخطة المدفوعة',
    'svc3_cta'     => 'جرّب إعادة الصياغة',
    'how_title'    => 'كيف يعمل؟',
    'how_sub'      => 'ثلاث خطوات فقط من النص الخام إلى التقرير النهائي',
    'how1_t'       => 'أدخل نصك',
    'how1_d'       => 'الصق النص مباشرة، أو ارفع ملف PDF / Word، أو ضع رابط المقال — الأداة تستخرج النص وتحسب كلماته تلقائياً.',
    'how2_t'       => 'نبحث عن التطابقات',
    'how2_d'       => 'يُقسَّم النص إلى قطع صغيرة ويُبحث عن كل قطعة في القواعد العلمية العالمية بخوارزميات تشابه متعددة تعمل بالتوازي.',
    'how3_t'       => 'احصل على التقرير',
    'how3_d'       => 'نسبة تشابه إجمالية، أهم المصادر المطابقة، تفصيل قطعة بقطعة، وتصدير التقرير بصيغة HTML أو JSON بضغطة واحدة.',
    'pricing_title'  => 'خطط بسيطة وأسعار عادلة',
    'pricing_sub'    => 'ابدأ كضيف أو سجّل مجاناً — ورقِّ وقتما تحتاج المزيد',
    'plan_guest_badge'  => 'للتجربة',
    'plan_guest_price'  => 'مجاناً',
    'plan_guest_note'   => 'بدون تسجيل',
    'plan_free_price'   => 'مجاناً',
    'plan_free_note'    => 'للأبد — بدون بطاقة',
    'plan_paid_badge'   => 'الأكثر اكتمالاً',
    'plan_paid_note'    => 'تُفعَّل بعد تأكيد الدفع',
    'per_check'         => 'لكل فحص',
    'daily_checks'      => 'فحوصات يومية',
    'unlimited'         => 'غير محدود',
    'words_limit'       => 'كلمة',
    'chars_limit'       => 'حرف',
    'sources_count'     => 'مصادر علمية',
    'f_guest1' => 'فحص حتى 100 كلمة',
    'f_guest2' => 'مصادر Crossref + OpenAlex',
    'f_guest3' => 'كاشف الانتحال + كاشف AI',
    'f_guest4' => 'بدون الحاجة لحساب',
    'f_free1'  => 'فحص حتى 200 كلمة أو 500 حرف',
    'f_free2'  => '4 مصادر علمية (+ PubMed و DOAJ)',
    'f_free3'  => 'رفع ملفات PDF / Word',
    'f_free4'  => 'تقارير وتصدير كامل',
    'f_paid1'  => 'فحوصات غير محدودة الكلمات',
    'f_paid2'  => 'كل المصادر الستة العلمية',
    'f_paid3'  => 'إعادة الصياغة الذكية (AI)',
    'f_paid4'  => 'ملفات حتى 20MB + مفتاح API',
    'cta_guest'      => 'دخول كضيف',
    'cta_free'       => 'إنشاء حساب مجاني',
    'cta_paid'       => 'كيف أشترك؟',
    'cta_logged_free' => 'حسابك الحالي: مجاني — رقِّ الآن',
    'faq_title' => 'الأسئلة الشائعة',
    'faq1_q' => 'هل أحتاج إلى تسجيل للتجربة؟',
    'faq1_a' => 'لا. اضغط "تجربة فورية كضيف" وستحصل على جلسة تجريبية تتيح فحصاً حتى 100 كلمة للنص الواحد مع 3 فحوصات يومياً — دون أي بيانات شخصية.',
    'faq2_q' => 'ما الفرق بين الحساب المجاني والمدفوع؟',
    'faq2_a' => 'المجاني: فحص حتى 200 كلمة أو 500 حرف مع 10 فحوصات يومية و4 مصادر علمية. المدفوع: فحوصات غير محدودة، كل المصادر الستة، خدمة إعادة الصياغة الذكية، رفع ملفات حتى 20MB، ومفتاح API للتكامل البرمجي.',
    'faq3_q' => 'هل نصوصي آمنة؟',
    'faq3_a' => 'نعم. تتم مقارنة القطع النصية عبر الواجهات الرسمية للقواعد العلمية (Crossref و OpenAlex وغيرها) للحصول على بيانات المقالات فقط، ولا يتم تخزين نصك في أي قاعدة بيانات خارجية.',
    'faq4_q' => 'هل الخدمة تدعم اللغة العربية؟',
    'faq4_a' => 'نعم بالكامل — الواجهة عربية أولاً مع إمكانية التبديل للإنجليزية، وعدّاد الكلمات والأحرف يفهم النصوص العربية بدقة.',
    'faq5_q' => 'كيف أرقّى إلى الحساب المدفوع؟',
    'faq5_a' => 'أنشئ حساباً مجانياً أولاً، ثم من صفحة "الترقية" ستجد تعليمات الدفع وأمكانية إدخال كود التفعيل الذي يصلك بعد تأكيد الدفع.',
    'final_title' => 'جاهز تفحص بحثك؟',
    'final_sub'   => 'ابدأ بتجربة مجانية الآن — بدون تسجيل، أو أنشئ حسابك المجاني الدائم.',
    'footer_services' => 'الخدمات',
    'footer_plans'    => 'الخطط والأسعار',
    'footer_portal'   => 'البوابة الرئيسية',
    'footer_note'     => 'بوابة خدمات بحثية متكاملة — كشف الانتحال العلمي وتحليل المحتوى',
    'nav_platform'      => 'المنصة التعليمية',
    'platform_kicker'   => 'منصتنا التعليمية',
    'platform_f1' => 'كورسات ودروس تفاعلية منظمة',
    'platform_f2' => 'اختبارات وامتحانات إلكترونية',
    'platform_f3' => 'شهادات إتمام موثقة قابلة للتحقق',
    'platform_f4' => 'بث مباشر للحصص والأقسام',
    'platform_f5' => 'متابعة تقدم الطلاب خطوة بخطوة',
    'platform_f6' => 'لوحات مخصصة: طالب / معلم / إدارة',
    'platform_cta'      => 'الدخول إلى المنصة التعليمية',
    'platform_hint'     => 'تُفتح في نافذة جديدة — لو مش شغّالة، شغّل المنصة التعليمية من start-portal.bat',
    'faq6_q' => 'إيه العلاقة بين أدوات البحث والمنصة التعليمية؟',
    'faq6_a' => 'المنصة التعليمية (أكاديمية المعرفة) قسم مستقل ومكمل: هناك تدير الكورسات والاختبارات والشهادات والبث المباشر، وهنا تفحص الأبحاث علمياً. تدخل عليها في أي وقت من زر "المنصة التعليمية" في الأعلى أو من القسم المخصص في الصفحة.',
    'footer_platform'   => 'المنصة التعليمية',
],
'en' => [
    'brand'        => 'Academy Portal',
    'nav_services' => 'Services',
    'nav_how'      => 'How it works',
    'nav_pricing'  => 'Pricing',
    'nav_faq'      => 'FAQ',
    'nav_login'    => 'Sign in',
    'nav_register' => 'Free account',
    'nav_guest'    => 'Guest trial',
    'hero_badge'   => 'Powered by global scientific databases',
    'hero_title'   => 'Check your research for plagiarism & AI content in seconds',
    'hero_sub'     => 'A complete research services suite: a plagiarism checker that compares your text against 250M+ scientific papers, an AI-content detector, and smart paraphrasing — with a fully bilingual interface.',
    'hero_cta_register' => 'Start free',
    'hero_cta_guest'    => 'Instant guest trial (100 words)',
    'hero_trust1'  => 'No signup to try',
    'hero_trust2'  => 'Instant results',
    'hero_trust3'  => 'Arabic & English',
    'hero2_badge'   => 'Knowledge Academy Learning Platform',
    'hero2_title'   => 'Learn, Teach & Create',
    'hero2_title_hl'=> 'all in one place',
    'hero2_sub'     => 'A complete learning platform: interactive courses & lessons, online tests & exams, verifiable completion certificates, and live classes — with dedicated dashboards for students, teachers and admins.',
    'hero2_cta_enter' => 'Enter the Learning Platform',
    'hero2_cta_more'  => 'Explore platform features',
    'hero2_trust1'  => 'Interactive courses & tests',
    'hero2_trust2'  => 'Verifiable certificates',
    'hero2_trust3'  => 'Live classes',
    'stats_sources' => 'Scientific databases',
    'stats_papers'  => 'Papers indexed',
    'stats_algos'   => 'Detection algorithms',
    'stats_langs'   => 'Arabic / English',
    'services_title' => 'Our services',
    'services_sub'   => 'Three smart tools under one roof — start with any of them instantly',
    'svc1_badge'   => 'Available now',
    'svc1_title'   => 'Scientific Plagiarism Checker',
    'svc1_desc'    => 'Chunks your text and searches it across Crossref, OpenAlex, PubMed, DOAJ and Semantic Scholar using five algorithms (BM25, Jaccard, Cosine…), with a detailed per-source similarity report and suspicious-chunk highlighting.',
    'svc1_f1'      => 'Upload PDF / Word, paste text, or use a URL',
    'svc1_f2'      => 'Date filtering & references exclusion',
    'svc1_f3'      => 'HTML / JSON report export',
    'svc1_cta'     => 'Start checking',
    'svc2_badge'   => 'Available now',
    'svc2_title'   => 'AI Content Detector',
    'svc2_desc'    => 'Statistically analyzes your sentence rhythm and writing style (Perplexity, Burstiness, repetition) to estimate the probability the text was AI-generated — with a clear explanation of every detected signal.',
    'svc2_f1'      => 'Instant local analysis — nothing sent to external models',
    'svc2_f2'      => 'Probability score + full signal breakdown',
    'svc2_f3'      => 'Perfect for reviewing assignments & papers',
    'svc2_cta'     => 'Analyze text',
    'svc3_badge'   => 'Paid plan',
    'svc3_title'   => 'Smart Paraphraser',
    'svc3_desc'    => 'Rewrite your texts in an academic or simplified style while preserving meaning — powered by modern AI models behind an easy bilingual interface.',
    'svc3_f1'      => 'Modes: academic / simplified / proofread',
    'svc3_f2'      => 'Meaning & terminology preserved',
    'svc3_f3'      => 'Included with the paid plan',
    'svc3_cta'     => 'Try paraphrasing',
    'how_title'    => 'How it works',
    'how_sub'      => 'Three steps from raw text to the final report',
    'how1_t'       => 'Enter your text',
    'how1_d'       => 'Paste directly, upload a PDF / Word file, or drop an article URL — the tool extracts the text and counts its words automatically.',
    'how2_t'       => 'We search for matches',
    'how2_d'       => 'The text is split into small chunks and each chunk is queried against global scientific databases using multiple parallel similarity algorithms.',
    'how3_t'       => 'Get your report',
    'how3_d'       => 'Overall similarity score, top matching sources, chunk-by-chunk detail, and one-click report export as HTML or JSON.',
    'pricing_title'  => 'Simple plans, fair pricing',
    'pricing_sub'    => 'Start as a guest or register for free — upgrade when you need more',
    'plan_guest_badge'  => 'For trying',
    'plan_guest_price'  => 'Free',
    'plan_guest_note'   => 'No signup',
    'plan_free_price'   => 'Free',
    'plan_free_note'    => 'Forever — no card',
    'plan_paid_badge'   => 'Most complete',
    'plan_paid_note'    => 'Activated after payment',
    'per_check'         => 'per check',
    'daily_checks'      => 'daily checks',
    'unlimited'         => 'Unlimited',
    'words_limit'       => 'words',
    'chars_limit'       => 'chars',
    'sources_count'     => 'scientific sources',
    'f_guest1' => 'Check up to 100 words',
    'f_guest2' => 'Crossref + OpenAlex sources',
    'f_guest3' => 'Plagiarism + AI detectors',
    'f_guest4' => 'No account required',
    'f_free1'  => 'Check up to 200 words or 500 chars',
    'f_free2'  => '4 scientific sources (+ PubMed & DOAJ)',
    'f_free3'  => 'PDF / Word file uploads',
    'f_free4'  => 'Full reports & export',
    'f_paid1'  => 'Unlimited words per check',
    'f_paid2'  => 'All six scientific sources',
    'f_paid3'  => 'Smart AI paraphrasing',
    'f_paid4'  => 'Files up to 20MB + API key',
    'cta_guest'      => 'Continue as guest',
    'cta_free'       => 'Create free account',
    'cta_paid'       => 'How to subscribe?',
    'cta_logged_free' => 'Your plan: Free — upgrade now',
    'faq_title' => 'Frequently asked questions',
    'faq1_q' => 'Do I need to register to try it?',
    'faq1_a' => 'No. Click "Instant guest trial" and you get a trial session with checks up to 100 words per text and 3 daily checks — no personal data required.',
    'faq2_q' => 'What is the difference between free and paid?',
    'faq2_a' => 'Free: checks up to 200 words or 500 characters, 10 daily checks, 4 scientific sources. Paid: unlimited checks, all six sources, smart paraphrasing, file uploads up to 20MB, and an API key for integrations.',
    'faq3_q' => 'Is my text safe?',
    'faq3_a' => 'Yes. Text chunks are compared through the official APIs of scientific databases (Crossref, OpenAlex, etc.) to retrieve paper metadata only — your text is never stored in any external database.',
    'faq4_q' => 'Does it support Arabic?',
    'faq4_a' => 'Fully — the interface is Arabic-first with an English switch, and the word/character counters understand Arabic text accurately.',
    'faq5_q' => 'How do I upgrade to the paid plan?',
    'faq5_a' => 'Create a free account first, then visit the "Upgrade" page for payment instructions and to redeem the activation code you receive after payment confirmation.',
    'final_title' => 'Ready to check your research?',
    'final_sub'   => 'Start with a free trial now — no signup, or create your permanent free account.',
    'footer_services' => 'Services',
    'footer_plans'    => 'Plans & pricing',
    'footer_portal'   => 'Main portal',
    'footer_note'     => 'A complete research services portal — scientific plagiarism detection & content analysis',
    'nav_platform'      => 'E-Learning Platform',
    'platform_kicker'   => 'OUR E-LEARNING PLATFORM',
    'platform_f1' => 'Organized interactive courses & lessons',
    'platform_f2' => 'Online tests & proctored exams',
    'platform_f3' => 'Verifiable completion certificates',
    'platform_f4' => 'Live classes & streaming',
    'platform_f5' => 'Step-by-step student progress tracking',
    'platform_f6' => 'Dedicated dashboards: student / teacher / admin',
    'platform_cta'      => 'Enter the Learning Platform',
    'platform_hint'     => 'Opens in a new tab — if it does not load, start the learning platform via start-portal.bat',
    'faq6_q' => 'What is the relation between the research tools and the learning platform?',
    'faq6_a' => 'The Learning Platform (Knowledge Academy) is an independent, complementary section: there you manage courses, tests, certificates and live classes, while here you check research scientifically. You can enter it anytime via the "E-Learning Platform" button at the top or the dedicated section on this page.',
    'footer_platform'   => 'E-Learning Platform',
],
];
$t = $T[$lang] ?? $T['ar'];

// الاسم والوصف المضبوطان من لوحة المالك (admin-settings.php) يتقدمان على الافتراضي
$__brand = KaSettings::brandName($config, $lang);
if ($__brand !== '') { $t['brand'] = $__brand; }
$__brandDesc = KaSettings::brandDescription($config, $lang);
if ($__brandDesc !== '') { $t['footer_note'] = $__brandDesc; }
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars($lang) ?>" dir="<?= $dir ?>">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= htmlspecialchars($t['brand']) ?> — <?= htmlspecialchars($t['services_title']) ?></title>
    <meta name="description" content="<?= htmlspecialchars(mb_substr($t['hero_sub'], 0, 150)) ?>">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800;900&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <style>
        :root {
            --primary: #1a56db;
            --primary-dark: #0f3dab;
            --primary-light: #e8f0ff;
            --accent: #f59e0b;
            --success: #16a34a;
            --success-light: #dcfce7;
            --warning: #d97706;
            --warning-light: #fef3c7;
            --info: #0891b2;
            --info-light: #cffafe;
            --violet: #4f46e5;
            --violet-light: #eef2ff;
            --green: #059669;
            --green-light: #ecfdf5;
            --bg: #f8fafc;
            --surface: #ffffff;
            --surface-2: #f1f5f9;
            --border: #e2e8f0;
            --text: #0f172a;
            --text-muted: #64748b;
            --radius: 14px;
            --radius-lg: 20px;
            --shadow-sm: 0 1px 2px rgba(0,0,0,0.05);
            --shadow-md: 0 4px 6px -1px rgba(0,0,0,0.08), 0 2px 4px -2px rgba(0,0,0,0.06);
            --shadow-lg: 0 10px 15px -3px rgba(0,0,0,0.10), 0 4px 6px -4px rgba(0,0,0,0.05);
            --shadow-xl: 0 20px 40px -12px rgba(15, 23, 42, 0.18);
            --max-width: 1160px;
        }
        [dir="rtl"] { --font: 'Tajawal', 'Inter', system-ui, sans-serif; }
        [dir="ltr"] { --font: 'Inter', 'Tajawal', system-ui, sans-serif; }

        * { box-sizing: border-box; margin: 0; padding: 0; }
        html { scroll-behavior: smooth; }
        body {
            font-family: var(--font);
            background: var(--bg);
            color: var(--text);
            line-height: 1.7;
            -webkit-font-smoothing: antialiased;
        }
        a { text-decoration: none; color: inherit; }
        .container { max-width: var(--max-width); margin: 0 auto; padding: 0 20px; }

        /* ============ NAVBAR ============ */
        .navbar {
            position: sticky; top: 0; z-index: 100;
            background: rgba(255,255,255,0.92);
            backdrop-filter: blur(12px);
            border-bottom: 1px solid var(--border);
        }
        .navbar-inner {
            max-width: var(--max-width); margin: 0 auto; padding: 12px 20px;
            display: flex; align-items: center; gap: 18px;
        }
        .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; color: var(--primary-dark); }
        .brand-icon {
            width: 38px; height: 38px; border-radius: 11px;
            background: linear-gradient(135deg, var(--primary), var(--primary-dark));
            color: #fff; display: flex; align-items: center; justify-content: center;
        }
        .nav-links { display: flex; gap: 22px; margin-inline-start: 12px; }
        .nav-links a { color: var(--text-muted); font-size: 14.5px; font-weight: 600; transition: color .2s; }
        .nav-links a:hover { color: var(--primary); }
        .nav-cta { margin-inline-start: auto; display: flex; align-items: center; gap: 10px; }

        .btn {
            display: inline-flex; align-items: center; justify-content: center; gap: 8px;
            padding: 10px 20px; border-radius: 10px; font-family: inherit;
            font-size: 14.5px; font-weight: 700; cursor: pointer;
            border: 1.5px solid transparent; transition: all .2s; white-space: nowrap;
        }
        .btn-primary { background: var(--primary); color: #fff; }
        .btn-primary:hover { background: var(--primary-dark); transform: translateY(-1px); }
        .btn-ghost { color: var(--text); border-color: var(--border); background: var(--surface); }
        .btn-ghost:hover { border-color: var(--primary); color: var(--primary); }
        .btn-accent {
            background: linear-gradient(135deg, #d97706, #f59e0b); color: #fff;
            box-shadow: 0 4px 14px rgba(245, 158, 11, 0.35);
        }
        .btn-accent:hover { transform: translateY(-1px); }
        .btn-lg { padding: 14px 28px; font-size: 16px; border-radius: 12px; }
        .btn-block { width: 100%; }

        /* ============ HERO ============ */
        .hero {
            background: linear-gradient(140deg, #0f172a 0%, #1e3a8a 45%, #1a56db 80%, #3b82f6 100%);
            color: #fff; padding: 84px 0 96px; position: relative; overflow: hidden;
        }
        .hero::before, .hero::after {
            content: ''; position: absolute; border-radius: 50%; opacity: .12; background: #fff;
        }
        .hero::before { width: 480px; height: 480px; top: -220px; inset-inline-end: -140px; }
        .hero::after { width: 300px; height: 300px; bottom: -160px; inset-inline-start: -80px; }
        .hero-inner { max-width: 820px; margin: 0 auto; text-align: center; position: relative; z-index: 1; padding: 0 20px; }
        .hero-badge {
            display: inline-flex; align-items: center; gap: 8px;
            background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.22);
            color: #dbeafe; font-size: 13.5px; font-weight: 600;
            padding: 7px 16px; border-radius: 999px; margin-bottom: 26px;
        }
        .hero h1 { font-size: clamp(28px, 4.6vw, 46px); font-weight: 900; line-height: 1.35; margin-bottom: 18px; }
        .hero h1 .hl { color: #fbbf24; }
        .hero p { font-size: clamp(15px, 2vw, 18px); color: #cbd5e1; max-width: 640px; margin: 0 auto 34px; }
        .hero-ctas { display: flex; gap: 14px; justify-content: center; flex-wrap: wrap; margin-bottom: 30px; }
        .btn-hero-primary { background: #fff; color: var(--primary-dark); font-size: 16px; padding: 14px 30px; border-radius: 12px; font-weight: 800; box-shadow: var(--shadow-lg); }
        .btn-hero-primary:hover { transform: translateY(-2px); box-shadow: var(--shadow-xl); }
        .btn-hero-guest {
            background: rgba(255,255,255,0.1); color: #fff; font-size: 15px; padding: 14px 26px;
            border-radius: 12px; font-weight: 700; border: 1.5px solid rgba(255,255,255,0.35);
        }
        .btn-hero-guest:hover { background: rgba(255,255,255,0.18); }
        .hero-trust { display: flex; gap: 26px; justify-content: center; flex-wrap: wrap; color: #93c5fd; font-size: 13.5px; font-weight: 600; }
        .hero-trust span { display: inline-flex; align-items: center; gap: 6px; }

        /* ============ HERO 2 (المنصة التعليمية) — نفس نسق الهيرو الرئيسي ============ */
        .hero--platform {
            background: linear-gradient(140deg, #022c22 0%, #065f46 45%, #059669 80%, #34d399 100%);
            padding: 76px 0 88px;
        }
        .hero--platform .hero-badge { color: #d1fae5; border-color: rgba(255,255,255,0.28); }
        .hero--platform h1 .hl2 { color: #6ee7b7; }
        .hero--platform p { color: #a7f3d0; }
        .hero--platform .hero-trust { color: #6ee7b7; }
        .btn-hero-platform {
            background: #fff; color: #065f46; font-size: 16px; padding: 14px 30px;
            border-radius: 12px; font-weight: 800; box-shadow: var(--shadow-lg);
            display: inline-flex; align-items: center; gap: 9px;
        }
        .btn-hero-platform:hover { transform: translateY(-2px); box-shadow: var(--shadow-xl); }
        .btn-hero-more {
            background: rgba(255,255,255,0.1); color: #fff; font-size: 15px; padding: 14px 26px;
            border-radius: 12px; font-weight: 700; border: 1.5px solid rgba(255,255,255,0.35);
        }
        .btn-hero-more:hover { background: rgba(255,255,255,0.18); }

        /* ============ HERO DUO: الخدمات + المنصة جنباً إلى جنب في نفس المستوى ============ */
        .hero-duo { display: grid; grid-template-columns: 1fr 1fr; }
        .hero-duo .hero { display: flex; align-items: center; justify-content: center; padding: 76px 0 88px; }
        .hero-duo .hero-inner { max-width: 620px; width: 100%; }
        .hero-duo .hero-badge { font-size: 12.5px; padding: 6px 14px; margin-bottom: 20px; }
        .hero-duo .hero h1 { font-size: clamp(22px, 2.5vw, 33px); line-height: 1.42; margin-bottom: 14px; }
        .hero-duo .hero p { font-size: clamp(14px, 1.35vw, 16px); margin-bottom: 26px; }
        .hero-duo .hero-ctas { gap: 10px; margin-bottom: 24px; }
        .hero-duo .btn-hero-primary, .hero-duo .btn-hero-platform { font-size: 15px; padding: 13px 24px; }
        .hero-duo .btn-hero-guest, .hero-duo .btn-hero-more { font-size: 13.5px; padding: 13px 19px; }
        .hero-duo .hero-trust { gap: 16px; font-size: 12.5px; }

        /* ============ STATS STRIP ============ */
        .stats-strip { margin-top: -46px; position: relative; z-index: 5; }
        .stats-grid {
            background: var(--surface); border-radius: var(--radius-lg);
            box-shadow: var(--shadow-xl); padding: 26px 34px;
            display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px;
        }
        .stat-cell { text-align: center; }
        .stat-num { font-size: 26px; font-weight: 900; color: var(--primary); }
        .stat-lbl { font-size: 13px; color: var(--text-muted); font-weight: 600; }

        /* ============ SECTIONS ============ */
        section.block { padding: 84px 0; }
        .section-head { text-align: center; max-width: 640px; margin: 0 auto 52px; }
        .section-head h2 { font-size: clamp(24px, 3.4vw, 34px); font-weight: 900; margin-bottom: 12px; }
        .section-head p { color: var(--text-muted); font-size: 16px; }
        .kicker {
            display: inline-block; color: var(--primary); background: var(--primary-light);
            font-size: 12.5px; font-weight: 800; letter-spacing: .5px;
            padding: 5px 14px; border-radius: 999px; margin-bottom: 14px;
        }

        /* ============ SERVICE CARDS ============ */
        .services-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; }
        .svc-card {
            background: var(--surface); border: 1px solid var(--border);
            border-radius: var(--radius-lg); padding: 30px 26px;
            display: flex; flex-direction: column; position: relative;
            transition: transform .25s, box-shadow .25s;
        }
        .svc-card:hover { transform: translateY(-6px); box-shadow: var(--shadow-xl); }
        .svc-icon {
            width: 56px; height: 56px; border-radius: 16px;
            display: flex; align-items: center; justify-content: center;
            color: #fff; margin-bottom: 18px;
        }
        .svc-icon-blue  { background: linear-gradient(135deg, #1a56db, #3b82f6); }
        .svc-icon-violet{ background: linear-gradient(135deg, #4f46e5, #818cf8); }
        .svc-icon-green { background: linear-gradient(135deg, #059669, #10b981); }
        .svc-badge {
            position: absolute; top: 20px; inset-inline-end: 20px;
            font-size: 11px; font-weight: 800; padding: 4px 11px; border-radius: 999px;
        }
        .badge-live { background: var(--success-light); color: var(--success); }
        .badge-pro  { background: var(--warning-light); color: var(--warning); }
        .svc-card h3 { font-size: 19px; font-weight: 800; margin-bottom: 10px; }
        .svc-card > p { color: var(--text-muted); font-size: 14px; margin-bottom: 18px; flex: 1; }
        .svc-features { list-style: none; margin-bottom: 22px; }
        .svc-features li {
            font-size: 13.5px; color: var(--text-muted); padding: 4px 0;
            display: flex; align-items: center; gap: 8px;
        }
        .svc-features li::before { content: '✓'; color: var(--success); font-weight: 800; }
        .svc-card .btn { margin-top: auto; }

        /* ============ HOW IT WORKS ============ */
        .how-wrap { background: var(--surface); border-block: 1px solid var(--border); }
        .how-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; }
        .how-card { text-align: center; padding: 12px 18px; position: relative; }
        .how-num {
            width: 52px; height: 52px; margin: 0 auto 16px; border-radius: 50%;
            background: var(--primary-light); color: var(--primary);
            font-size: 21px; font-weight: 900;
            display: flex; align-items: center; justify-content: center;
        }
        .how-card h3 { font-size: 17.5px; font-weight: 800; margin-bottom: 8px; }
        .how-card p { color: var(--text-muted); font-size: 14px; }

        /* ============ PRICING ============ */
        .pricing-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; align-items: stretch; }
        .price-card {
            background: var(--surface); border: 1.5px solid var(--border);
            border-radius: var(--radius-lg); padding: 32px 28px;
            display: flex; flex-direction: column; position: relative;
            transition: transform .25s, box-shadow .25s;
        }
        .price-card:hover { transform: translateY(-4px); box-shadow: var(--shadow-lg); }
        .price-card.featured {
            border-color: var(--primary);
            box-shadow: var(--shadow-xl);
            background: linear-gradient(180deg, #f0f6ff 0%, #ffffff 40%);
        }
        .price-ribbon {
            position: absolute; top: -14px; inset-inline-start: 50%; transform: translateX(-50%);
            background: linear-gradient(135deg, var(--primary), var(--primary-dark)); color: #fff;
            font-size: 12px; font-weight: 800; padding: 5px 18px; border-radius: 999px; white-space: nowrap;
        }
        [dir="rtl"] .price-ribbon { transform: translateX(50%); }
        .price-name { font-size: 17px; font-weight: 800; margin-bottom: 4px; }
        .price-tag { font-size: 34px; font-weight: 900; color: var(--text); line-height: 1.2; }
        .price-note { font-size: 12.5px; color: var(--text-muted); margin-bottom: 20px; }
        .price-limits { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; }
        .limit-chip {
            font-size: 12px; font-weight: 700; padding: 5px 12px; border-radius: 999px;
            background: var(--surface-2); color: var(--text-muted); border: 1px solid var(--border);
        }
        .limit-chip.hot { background: var(--success-light); color: var(--success); border-color: transparent; }
        .price-features { list-style: none; margin-bottom: 26px; flex: 1; }
        .price-features li {
            font-size: 14px; color: var(--text-muted); padding: 7px 0;
            display: flex; align-items: flex-start; gap: 9px;
        }
        .price-features li::before { content: '✓'; color: var(--success); font-weight: 800; }
        .price-features li.dim { opacity: .55; }
        .price-features li.dim::before { content: '✕'; color: var(--text-light, #94a3b8); }

        /* ============ FAQ ============ */
        .faq-list { max-width: 760px; margin: 0 auto; display: grid; gap: 12px; }
        .faq-item {
            background: var(--surface); border: 1px solid var(--border);
            border-radius: var(--radius); overflow: hidden;
        }
        .faq-item summary {
            padding: 18px 22px; cursor: pointer; font-weight: 700; font-size: 15.5px;
            list-style: none; display: flex; align-items: center; justify-content: space-between; gap: 12px;
        }
        .faq-item summary::-webkit-details-marker { display: none; }
        .faq-item summary::after { content: '+'; font-size: 22px; color: var(--primary); font-weight: 400; transition: transform .2s; }
        .faq-item[open] summary::after { transform: rotate(45deg); }
        .faq-item .faq-a { padding: 0 22px 20px; color: var(--text-muted); font-size: 14.5px; }

        /* ============ EDUCATIONAL PLATFORM ============ */
        .nav-platform {
            display: inline-flex; align-items: center; gap: 6px;
            color: var(--violet); background: var(--violet-light);
            padding: 6px 14px; border-radius: 999px;
            font-size: 13.5px; font-weight: 800;
            border: 1px solid #c7d2fe; transition: all .2s; white-space: nowrap;
        }
        .nav-platform:hover { background: #e0e7ff; transform: translateY(-1px); }
        .nav-platform svg { flex-shrink: 0; }
        /* نسخة الزر داخل nav-cta: مخفية على الديسكتوب (مكرر) وتظهر على الموبايل لأن nav-links تخفى */
        .nav-platform-mobile { display: none; }
        .platform-banner {
            background: linear-gradient(135deg, #064e3b 0%, #047857 45%, #059669 80%, #10b981 100%);
            border-radius: 26px; color: #fff;
            padding: 58px 36px; text-align: center; position: relative; overflow: hidden;
            box-shadow: var(--shadow-xl);
        }
        .platform-banner::before, .platform-banner::after {
            content: ''; position: absolute; border-radius: 50%; background: #fff; opacity: .1;
        }
        .platform-banner::before { width: 380px; height: 380px; top: -180px; inset-inline-end: -120px; }
        .platform-banner::after { width: 240px; height: 240px; bottom: -130px; inset-inline-start: -70px; }
        .platform-banner > * { position: relative; z-index: 1; }
        .platform-cap {
            width: 74px; height: 74px; margin: 0 auto 20px; border-radius: 22px;
            background: rgba(255,255,255,0.15); border: 1.5px solid rgba(255,255,255,0.3);
            display: flex; align-items: center; justify-content: center; color: #fff;
        }
        .platform-banner .kicker-inv {
            display: inline-block; background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.25);
            color: #d1fae5; font-size: 12.5px; font-weight: 800; letter-spacing: .5px;
            padding: 5px 15px; border-radius: 999px; margin-bottom: 14px;
        }
        .platform-banner h2 { font-size: clamp(25px, 3.6vw, 36px); font-weight: 900; margin-bottom: 12px; }
        .platform-banner .platform-tag { color: #a7f3d0; max-width: 680px; margin: 0 auto 26px; font-size: 15.5px; }
        .platform-feats {
            display: flex; flex-wrap: wrap; gap: 10px; justify-content: center;
            max-width: 780px; margin: 0 auto 30px;
        }
        .platform-feats span {
            display: inline-flex; align-items: center; gap: 7px;
            background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.22);
            color: #ecfdf5; font-size: 13px; font-weight: 700;
            padding: 8px 16px; border-radius: 999px;
        }
        .platform-feats span::before { content: '✓'; font-weight: 900; color: #6ee7b7; }
        .btn-platform-cta {
            display: inline-flex; align-items: center; gap: 10px;
            background: #fff; color: #065f46;
            font-size: 16.5px; font-weight: 800; padding: 15px 34px;
            border-radius: 13px; box-shadow: 0 12px 28px rgba(0,0,0,0.25);
            transition: all .2s;
        }
        .btn-platform-cta:hover { transform: translateY(-2px); box-shadow: 0 18px 36px rgba(0,0,0,0.3); }
        .platform-note { margin-top: 16px; font-size: 12.5px; color: rgba(255,255,255,0.65); }

        /* ============ FINAL CTA ============ */
        .final-cta {
            background: linear-gradient(140deg, #1e3a8a, #1a56db 60%, #3b82f6);
            border-radius: var(--radius-lg); color: #fff;
            padding: 58px 34px; text-align: center; position: relative; overflow: hidden;
        }
        .final-cta h2 { font-size: clamp(23px, 3.4vw, 32px); font-weight: 900; margin-bottom: 10px; }
        .final-cta p { color: #cbd5e1; margin-bottom: 28px; }
        .final-cta .hero-ctas { margin-bottom: 0; }

        /* ============ FOOTER ============ */
        footer { border-top: 1px solid var(--border); padding: 34px 0; margin-top: 40px; }
        .footer-inner { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
        .footer-links { display: flex; gap: 20px; flex-wrap: wrap; font-size: 13.5px; color: var(--text-muted); }
        .footer-links a:hover { color: var(--primary); }
        .footer-copy { font-size: 12.5px; color: #94a3b8; }

        /* ============ RESPONSIVE ============ */
        @media (max-width: 900px) {
            .services-grid, .how-grid, .pricing-grid { grid-template-columns: 1fr; }
            .stats-grid { grid-template-columns: repeat(2, 1fr); }
            .nav-links { display: none; }
            .nav-platform-mobile { display: inline-flex; }
            .platform-banner { padding: 44px 24px; }
            .hero-duo { grid-template-columns: 1fr; }
            .hero-duo .hero { padding: 60px 0 70px; }
            .hero-duo .hero-inner { max-width: 640px; }
            .hero-duo .hero h1 { font-size: clamp(24px, 5.4vw, 32px); }
            .hero-duo .hero p { font-size: 15px; }
            .hero-duo .btn-hero-primary, .hero-duo .btn-hero-platform { font-size: 15px; padding: 13px 26px; }
            .hero-duo .btn-hero-guest, .hero-duo .btn-hero-more { font-size: 14px; padding: 13px 22px; }
        }
        @media (max-width: 560px) {
            .nav-cta .btn-ghost { display: none; }
            .nav-platform-label { display: none; }
            .nav-platform-mobile { padding: 8px 11px; }
            .brand { font-size: 15px; white-space: nowrap; gap: 7px; }
            .brand-icon { width: 32px; height: 32px; }
            .navbar-inner { gap: 10px; padding: 10px 14px; }
            .hero { padding: 60px 0 80px; }
            .stats-grid { padding: 20px; }
        }
    </style>
</head>
<body>

    <!-- ============ NAVBAR ============ -->
    <nav class="navbar">
        <div class="navbar-inner">
            <a href="<?= $SELF ?>" class="brand">
                <span class="brand-icon">
                    <svg viewBox="0 0 64 64" width="22" height="22" fill="none" stroke="currentColor" stroke-width="3">
                        <path d="M12 12 L12 52 L20 52 L20 24 L32 36 L44 24 L44 52 L52 52 L52 12 L32 32 Z"/>
                    </svg>
                </span>
                <?= htmlspecialchars($t['brand']) ?>
            </a>
            <div class="nav-links">
                <a href="#services"><?= htmlspecialchars($t['nav_services']) ?></a>
                <a href="#how"><?= htmlspecialchars($t['nav_how']) ?></a>
                <a href="#pricing"><?= htmlspecialchars($t['nav_pricing']) ?></a>
                <a href="#faq"><?= htmlspecialchars($t['nav_faq']) ?></a>
                <a href="<?= htmlspecialchars($platformUrl) ?>" target="_blank" rel="noopener" class="nav-platform" title="<?= htmlspecialchars($platformName) ?>">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12.5v4.5c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>
                    <?= htmlspecialchars($t['nav_platform']) ?>
                </a>
            </div>
            <div class="nav-cta">
                <a href="<?= htmlspecialchars($platformUrl) ?>" target="_blank" rel="noopener" class="nav-platform nav-platform-mobile" title="<?= htmlspecialchars($t['nav_platform']) ?>">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12.5v4.5c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>
                    <span class="nav-platform-label"><?= htmlspecialchars($t['nav_platform']) ?></span>
                </a>
                <?php if ($isAdmin && $ssoUrl): ?>
                    <a href="<?= $RT ?>dashboard.php" class="btn btn-ghost"><?= $isRtl ? 'لوحة التحكم' : 'Dashboard' ?></a>
                    <a href="<?= htmlspecialchars($ssoUrl) ?>" class="btn btn-primary" title="<?= $isRtl ? 'دخول تلقائي للمنصة بحساب المالك الموحد' : 'Auto sign-in to the platform with the unified owner account' ?>">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" style="vertical-align:-2px;"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12.5v4.5c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>
                        <?= $isRtl ? 'المنصة التعليمية' : 'Edu Platform' ?>
                    </a>
                <?php elseif ($isLoggedIn && !$isGuest): ?>
                    <a href="<?= $RT ?>dashboard.php" class="btn btn-primary"><?= $isRtl ? 'لوحة التحكم' : 'Dashboard' ?></a>
                <?php elseif (!$ownerReady): ?>
                    <a href="<?= $RT ?>init.php" class="btn btn-primary" title="<?= $isRtl ? 'أول تشغيل: أنشئ حساب المالك الموحد' : 'First run: create the unified owner account' ?>">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="vertical-align:-2px;"><path d="M12 5v14M5 12h14"/></svg>
                        <?= $isRtl ? 'تهيئة النظام' : 'System Setup' ?>
                    </a>
                <?php else: ?>
                    <a href="<?= $RT ?>index.php" class="btn btn-ghost"><?= htmlspecialchars($t['nav_login']) ?></a>
                    <a href="<?= $RT ?>index.php?guest=1" class="btn btn-accent"><?= htmlspecialchars($t['nav_guest']) ?></a>
                <?php endif; ?>
                <a href="?lang=<?= $isRtl ? 'en' : 'ar' ?>" class="btn btn-ghost" style="padding:9px 14px;"><?= $isRtl ? 'EN' : 'عربي' ?></a>
            </div>
        </div>
    </nav>

    <!-- ============ HERO DUO: الخدمات + المنصة جنباً إلى جنب في نفس المستوى ============ -->
    <div class="hero-duo">
    <header class="hero">
        <div class="hero-inner">
            <span class="hero-badge">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 7.7l5.4-.8z"/></svg>
                <?= htmlspecialchars($t['hero_badge']) ?>
            </span>
            <h1><?= htmlspecialchars($t['hero_title']) ?></h1>
            <p><?= htmlspecialchars($t['hero_sub']) ?></p>
            <div class="hero-ctas">
                <?php if ($isLoggedIn && !$isGuest): ?>
                    <a href="<?= $RT ?>dashboard.php" class="btn btn-hero-primary"><?= $isRtl ? 'اذهب إلى لوحة التحكم' : 'Go to dashboard' ?></a>
                    <a href="<?= $RT ?>upgrade.php" class="btn btn-hero-guest"><?= $isRtl ? 'ترقية الحساب' : 'Upgrade plan' ?></a>
                <?php else: ?>
                    <a href="<?= $RT ?>register.php" class="btn btn-hero-primary"><?= htmlspecialchars($t['hero_cta_register']) ?></a>
                    <a href="<?= $RT ?>index.php?guest=1" class="btn btn-hero-guest"><?= htmlspecialchars($t['hero_cta_guest']) ?></a>
                <?php endif; ?>
            </div>
            <div class="hero-trust">
                <span>⚡ <?= htmlspecialchars($t['hero_trust1']) ?></span>
                <span>🚀 <?= htmlspecialchars($t['hero_trust2']) ?></span>
                <span>🌍 <?= htmlspecialchars($t['hero_trust3']) ?></span>
            </div>
        </div>
    </header>

    <!-- المنصة التعليمية — في نفس المستوى بجوار خدمات البحث -->
    <header class="hero hero--platform" id="platform-hero">
        <div class="hero-inner">
            <span class="hero-badge">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12.5v4.5c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>
                <?= htmlspecialchars($t['hero2_badge']) ?>
            </span>
            <h1><?= htmlspecialchars($t['hero2_title']) ?> <span class="hl2"><?= htmlspecialchars($t['hero2_title_hl']) ?></span></h1>
            <p><?= htmlspecialchars($t['hero2_sub']) ?></p>
            <div class="hero-ctas">
                <a href="<?= htmlspecialchars($platformUrl) ?>" target="_blank" rel="noopener" class="btn-hero-platform">
                    <?= htmlspecialchars($t['hero2_cta_enter']) ?>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                </a>
                <a href="#platform" class="btn-hero-more"><?= htmlspecialchars($t['hero2_cta_more']) ?></a>
            </div>
            <div class="hero-trust">
                <span>📚 <?= htmlspecialchars($t['hero2_trust1']) ?></span>
                <span>🎓 <?= htmlspecialchars($t['hero2_trust2']) ?></span>
                <span>🎥 <?= htmlspecialchars($t['hero2_trust3']) ?></span>
            </div>
        </div>
    </header>
    </div><!-- /hero-duo -->

    <!-- ============ STATS STRIP ============ -->
    <div class="container stats-strip">
        <div class="stats-grid">
            <div class="stat-cell">
                <div class="stat-num">5</div>
                <div class="stat-lbl"><?= htmlspecialchars($t['stats_sources']) ?></div>
            </div>
            <div class="stat-cell">
                <div class="stat-num">+250M</div>
                <div class="stat-lbl"><?= htmlspecialchars($t['stats_papers']) ?></div>
            </div>
            <div class="stat-cell">
                <div class="stat-num">5</div>
                <div class="stat-lbl"><?= htmlspecialchars($t['stats_algos']) ?></div>
            </div>
            <div class="stat-cell">
                <div class="stat-num">AR / EN</div>
                <div class="stat-lbl"><?= htmlspecialchars($t['stats_langs']) ?></div>
            </div>
        </div>
    </div>

    <!-- ============ SERVICES ============ -->
    <section class="block" id="services">
        <div class="container">
            <div class="section-head">
                <span class="kicker"><?= $isRtl ? 'خدمات البحث' : 'RESEARCH TOOLS' ?></span>
                <h2><?= htmlspecialchars($t['services_title']) ?></h2>
                <p><?= htmlspecialchars($t['services_sub']) ?></p>
            </div>
            <div class="services-grid">
                <!-- كاشف الانتحال -->
                <article class="svc-card">
                    <span class="svc-badge badge-live"><?= htmlspecialchars($t['svc1_badge']) ?></span>
                    <div class="svc-icon svc-icon-blue">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6M8 8h6M8 14h4"/></svg>
                    </div>
                    <h3><?= htmlspecialchars($t['svc1_title']) ?></h3>
                    <p><?= htmlspecialchars($t['svc1_desc']) ?></p>
                    <ul class="svc-features">
                        <li><?= htmlspecialchars($t['svc1_f1']) ?></li>
                        <li><?= htmlspecialchars($t['svc1_f2']) ?></li>
                        <li><?= htmlspecialchars($t['svc1_f3']) ?></li>
                    </ul>
                    <a href="<?= $RT ?>dashboard.php" class="btn btn-primary btn-block"><?= htmlspecialchars($t['svc1_cta']) ?></a>
                </article>

                <!-- كاشف الذكاء الاصطناعي -->
                <article class="svc-card">
                    <span class="svc-badge badge-live"><?= htmlspecialchars($t['svc2_badge']) ?></span>
                    <div class="svc-icon svc-icon-violet">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h6v6H9z"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3"/></svg>
                    </div>
                    <h3><?= htmlspecialchars($t['svc2_title']) ?></h3>
                    <p><?= htmlspecialchars($t['svc2_desc']) ?></p>
                    <ul class="svc-features">
                        <li><?= htmlspecialchars($t['svc2_f1']) ?></li>
                        <li><?= htmlspecialchars($t['svc2_f2']) ?></li>
                        <li><?= htmlspecialchars($t['svc2_f3']) ?></li>
                    </ul>
                    <a href="<?= $RT ?>analyze.php" class="btn btn-primary btn-block"><?= htmlspecialchars($t['svc2_cta']) ?></a>
                </article>

                <!-- إعادة الصياغة -->
                <article class="svc-card">
                    <span class="svc-badge badge-pro"><?= htmlspecialchars($t['svc3_badge']) ?></span>
                    <div class="svc-icon svc-icon-green">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/></svg>
                    </div>
                    <h3><?= htmlspecialchars($t['svc3_title']) ?></h3>
                    <p><?= htmlspecialchars($t['svc3_desc']) ?></p>
                    <ul class="svc-features">
                        <li><?= htmlspecialchars($t['svc3_f1']) ?></li>
                        <li><?= htmlspecialchars($t['svc3_f2']) ?></li>
                        <li><?= htmlspecialchars($t['svc3_f3']) ?></li>
                    </ul>
                    <a href="<?= $RT ?>paraphrase.php" class="btn <?= $aiConfigured ? 'btn-primary' : 'btn-ghost' ?> btn-block"><?= htmlspecialchars($t['svc3_cta']) ?></a>
                </article>
            </div>
        </div>
    </section>

    <!-- ============ HOW IT WORKS ============ -->
    <section class="block how-wrap" id="how">
        <div class="container">
            <div class="section-head">
                <span class="kicker"><?= $isRtl ? 'خطوات بسيطة' : 'SIMPLE STEPS' ?></span>
                <h2><?= htmlspecialchars($t['how_title']) ?></h2>
                <p><?= htmlspecialchars($t['how_sub']) ?></p>
            </div>
            <div class="how-grid">
                <div class="how-card">
                    <div class="how-num">1</div>
                    <h3><?= htmlspecialchars($t['how1_t']) ?></h3>
                    <p><?= htmlspecialchars($t['how1_d']) ?></p>
                </div>
                <div class="how-card">
                    <div class="how-num">2</div>
                    <h3><?= htmlspecialchars($t['how2_t']) ?></h3>
                    <p><?= htmlspecialchars($t['how2_d']) ?></p>
                </div>
                <div class="how-card">
                    <div class="how-num">3</div>
                    <h3><?= htmlspecialchars($t['how3_t']) ?></h3>
                    <p><?= htmlspecialchars($t['how3_d']) ?></p>
                </div>
            </div>
        </div>
    </section>

    <!-- ============ PRICING ============ -->
    <section class="block" id="pricing">
        <div class="container">
            <div class="section-head">
                <span class="kicker"><?= $isRtl ? 'الأسعار' : 'PRICING' ?></span>
                <h2><?= htmlspecialchars($t['pricing_title']) ?></h2>
                <p><?= htmlspecialchars($t['pricing_sub']) ?></p>
            </div>
            <div class="pricing-grid">
                <!-- خطة الضيف -->
                <div class="price-card">
                    <span class="price-badge" style="font-size:12px;font-weight:800;color:var(--warning);background:var(--warning-light);padding:4px 12px;border-radius:999px;align-self:flex-start;margin-bottom:14px;"><?= htmlspecialchars($t['plan_guest_badge']) ?></span>
                    <div class="price-name"><?= htmlspecialchars($guestPlan['label_ar'] ?? '') ?><?= $isRtl ? '' : ' (Guest)' ?></div>
                    <div class="price-tag"><?= htmlspecialchars($t['plan_guest_price']) ?></div>
                    <div class="price-note"><?= htmlspecialchars($t['plan_guest_note']) ?></div>
                    <div class="price-limits">
                        <span class="limit-chip"><?= (int)$guestPlan['max_words'] ?> <?= htmlspecialchars($t['words_limit']) ?> / <?= htmlspecialchars($t['per_check']) ?></span>
                        <span class="limit-chip"><?= (int)$guestPlan['daily_checks'] ?> <?= htmlspecialchars($t['daily_checks']) ?></span>
                        <span class="limit-chip"><?= count($guestPlan['sources']) ?> <?= htmlspecialchars($t['sources_count']) ?></span>
                    </div>
                    <ul class="price-features">
                        <li><?= htmlspecialchars($t['f_guest1']) ?></li>
                        <li><?= htmlspecialchars($t['f_guest2']) ?></li>
                        <li><?= htmlspecialchars($t['f_guest3']) ?></li>
                        <li><?= htmlspecialchars($t['f_guest4']) ?></li>
                        <li class="dim"><?= htmlspecialchars($t['f_paid3']) ?></li>
                        <li class="dim"><?= htmlspecialchars($t['f_paid1']) ?></li>
                    </ul>
                    <a href="<?= $RT ?>index.php?guest=1" class="btn btn-ghost btn-block"><?= htmlspecialchars($t['cta_guest']) ?></a>
                </div>

                <!-- الخطة المجانية -->
                <div class="price-card">
                    <span style="font-size:12px;font-weight:800;color:var(--info);background:var(--info-light);padding:4px 12px;border-radius:999px;align-self:flex-start;margin-bottom:14px;"><?= $isRtl ? 'بداية مجانية' : 'FREE START' ?></span>
                    <div class="price-name"><?= htmlspecialchars($freePlan['label_ar'] ?? '') ?><?= $isRtl ? '' : ' (Free)' ?></div>
                    <div class="price-tag"><?= htmlspecialchars($t['plan_free_price']) ?></div>
                    <div class="price-note"><?= htmlspecialchars($t['plan_free_note']) ?></div>
                    <div class="price-limits">
                        <span class="limit-chip"><?= (int)$freePlan['max_words'] ?> <?= htmlspecialchars($t['words_limit']) ?> <?= $isRtl ? 'أو' : 'or' ?> <?= (int)$freePlan['max_chars'] ?> <?= htmlspecialchars($t['chars_limit']) ?></span>
                        <span class="limit-chip"><?= (int)$freePlan['daily_checks'] ?> <?= htmlspecialchars($t['daily_checks']) ?></span>
                        <span class="limit-chip"><?= count($freePlan['sources']) ?> <?= htmlspecialchars($t['sources_count']) ?></span>
                    </div>
                    <ul class="price-features">
                        <li><?= htmlspecialchars($t['f_free1']) ?></li>
                        <li><?= htmlspecialchars($t['f_free2']) ?></li>
                        <li><?= htmlspecialchars($t['f_free3']) ?></li>
                        <li><?= htmlspecialchars($t['f_free4']) ?></li>
                        <li class="dim"><?= htmlspecialchars($t['f_paid3']) ?></li>
                        <li class="dim"><?= htmlspecialchars($t['f_paid1']) ?></li>
                    </ul>
                    <a href="<?= $RT ?>register.php" class="btn btn-primary btn-block"><?= htmlspecialchars($t['cta_free']) ?></a>
                </div>

                <!-- الخطة المدفوعة -->
                <div class="price-card featured">
                    <span class="price-ribbon"><?= htmlspecialchars($t['plan_paid_badge']) ?></span>
                    <div class="price-name" style="margin-top:6px;"><?= htmlspecialchars($paidPlan['label_ar'] ?? '') ?><?= $isRtl ? '' : ' (Pro)' ?></div>
                    <div class="price-tag" style="color:var(--primary);"><?= $paidPrice ?: htmlspecialchars($t['plan_paid_badge']) ?></div>
                    <div class="price-note"><?= htmlspecialchars($t['plan_paid_note']) ?></div>
                    <div class="price-limits">
                        <span class="limit-chip hot"><?= $isRtl ? 'كلمات غير محدودة' : 'Unlimited words' ?></span>
                        <span class="limit-chip hot"><?= $isRtl ? 'فحوصات غير محدودة' : 'Unlimited checks' ?></span>
                        <span class="limit-chip hot">6 <?= htmlspecialchars($t['sources_count']) ?></span>
                    </div>
                    <ul class="price-features">
                        <li><?= htmlspecialchars($t['f_paid1']) ?></li>
                        <li><?= htmlspecialchars($t['f_paid2']) ?></li>
                        <li><?= htmlspecialchars($t['f_paid3']) ?></li>
                        <li><?= htmlspecialchars($t['f_paid4']) ?></li>
                    </ul>
                    <a href="<?= $RT ?>upgrade.php" class="btn btn-accent btn-block"><?= htmlspecialchars($t['cta_paid']) ?></a>
                </div>
            </div>
        </div>
    </section>

    <!-- ============ EDUCATIONAL PLATFORM ============ -->
    <section class="block" id="platform">
        <div class="container">
            <div class="platform-banner">
                <div class="platform-cap">
                    <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12.5v4.5c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>
                </div>
                <span class="kicker-inv"><?= htmlspecialchars($t['platform_kicker']) ?></span>
                <h2><?= htmlspecialchars($platformName) ?></h2>
                <p class="platform-tag"><?= htmlspecialchars($platformTagline) ?></p>
                <div class="platform-feats">
                    <span><?= htmlspecialchars($t['platform_f1']) ?></span>
                    <span><?= htmlspecialchars($t['platform_f2']) ?></span>
                    <span><?= htmlspecialchars($t['platform_f3']) ?></span>
                    <span><?= htmlspecialchars($t['platform_f4']) ?></span>
                    <span><?= htmlspecialchars($t['platform_f5']) ?></span>
                    <span><?= htmlspecialchars($t['platform_f6']) ?></span>
                </div>
                <a href="<?= htmlspecialchars($platformUrl) ?>" target="_blank" rel="noopener" class="btn-platform-cta">
                    <?= htmlspecialchars($t['platform_cta']) ?>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                </a>
                <div class="platform-note"><?= htmlspecialchars($t['platform_hint']) ?></div>
            </div>
        </div>
    </section>

    <!-- ============ FAQ ============ -->
    <section class="block how-wrap" id="faq">
        <div class="container">
            <div class="section-head">
                <span class="kicker"><?= $isRtl ? 'استفسارات' : 'FAQ' ?></span>
                <h2><?= htmlspecialchars($t['faq_title']) ?></h2>
            </div>
            <div class="faq-list">
                <details class="faq-item" open>
                    <summary><?= htmlspecialchars($t['faq1_q']) ?></summary>
                    <div class="faq-a"><?= htmlspecialchars($t['faq1_a']) ?></div>
                </details>
                <details class="faq-item">
                    <summary><?= htmlspecialchars($t['faq2_q']) ?></summary>
                    <div class="faq-a"><?= htmlspecialchars($t['faq2_a']) ?></div>
                </details>
                <details class="faq-item">
                    <summary><?= htmlspecialchars($t['faq3_q']) ?></summary>
                    <div class="faq-a"><?= htmlspecialchars($t['faq3_a']) ?></div>
                </details>
                <details class="faq-item">
                    <summary><?= htmlspecialchars($t['faq4_q']) ?></summary>
                    <div class="faq-a"><?= htmlspecialchars($t['faq4_a']) ?></div>
                </details>
                <details class="faq-item">
                    <summary><?= htmlspecialchars($t['faq5_q']) ?></summary>
                    <div class="faq-a"><?= htmlspecialchars($t['faq5_a']) ?></div>
                </details>
                <details class="faq-item">
                    <summary><?= htmlspecialchars($t['faq6_q']) ?></summary>
                    <div class="faq-a"><?= htmlspecialchars($t['faq6_a']) ?></div>
                </details>
            </div>
        </div>
    </section>

    <!-- ============ FINAL CTA ============ -->
    <section class="block">
        <div class="container">
            <div class="final-cta">
                <h2><?= htmlspecialchars($t['final_title']) ?></h2>
                <p><?= htmlspecialchars($t['final_sub']) ?></p>
                <div class="hero-ctas">
                    <?php if ($isLoggedIn && !$isGuest): ?>
                        <a href="<?= $RT ?>dashboard.php" class="btn btn-hero-primary"><?= $isRtl ? 'ابدأ الفحص الآن' : 'Start checking now' ?></a>
                    <?php else: ?>
                        <a href="<?= $RT ?>index.php?guest=1" class="btn btn-hero-primary"><?= htmlspecialchars($t['cta_guest']) ?></a>
                        <a href="<?= $RT ?>register.php" class="btn btn-hero-guest"><?= htmlspecialchars($t['cta_free']) ?></a>
                    <?php endif; ?>
                </div>
            </div>
        </div>
    </section>

    <!-- ============ FOOTER ============ -->
    <footer>
        <div class="container footer-inner">
            <div class="footer-links">
                <a href="#services"><?= htmlspecialchars($t['footer_services']) ?></a>
                <a href="#pricing"><?= htmlspecialchars($t['footer_plans']) ?></a>
                <a href="<?= htmlspecialchars($platformUrl) ?>" target="_blank" rel="noopener"><?= htmlspecialchars($t['footer_platform']) ?></a>
                <a href="<?= $RT ?>upgrade.php"><?= $isRtl ? 'الترقية' : 'Upgrade' ?></a>
                <?php if ($isAdmin && $ssoUrl): ?>
                    <a href="<?= $RT ?>admin-settings.php" style="display:inline-flex;align-items:center;gap:5px;">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                        <?= $isRtl ? 'إعدادات النظام' : 'System settings' ?>
                    </a>
                <?php else: ?>
                    <a href="<?= $RT ?><?= $ownerReady ? 'index.php' : 'init.php' ?>" title="<?= $isRtl ? ($ownerReady ? 'دخول المالك لكل شاشات النظام' : 'تهيئة النظام: إنشاء حساب المالك الموحد') : ($ownerReady ? 'Owner sign-in for the whole system' : 'System setup: create the unified owner account') ?>" style="display:inline-flex;align-items:center;gap:5px;">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                        <?= $ownerReady ? ($isRtl ? 'دخول المالك' : 'Owner sign-in') : ($isRtl ? 'تهيئة النظام' : 'System setup') ?>
                    </a>
                <?php endif; ?>
            </div>
            <div class="footer-copy">
                © <?= date('Y') ?> <?= htmlspecialchars($t['brand']) ?> · <?= htmlspecialchars($t['footer_note']) ?>
            </div>
        </div>
    </footer>

</body>
</html>
