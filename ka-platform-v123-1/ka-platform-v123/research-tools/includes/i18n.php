<?php
/**
 * نظام ثنائي اللغة - Bilingual Support (Arabic/English)
 * - Translation strings
 * - RTL/LTR direction switching
 */

declare(strict_types=1);

class I18n
{
    private static array $strings = [
        'ar' => [
            // Common
            'app_name'           => 'فاحص الانتحال العلمي',
            'app_description'    => 'نظام لكشف الانتحال باستخدام قواعد البيانات العلمية',
            'login'              => 'تسجيل الدخول',
            'logout'             => 'تسجيل الخروج',
            'username'           => 'اسم المستخدم',
            'password'           => 'كلمة المرور',
            'sign_in'            => 'دخول',
            'login_failed'       => 'فشل تسجيل الدخول - تحقق من البيانات',
            'dashboard'          => 'لوحة التحكم',
            'welcome'            => 'مرحباً',
            'switch_language'    => 'English',

            // استرجاع كلمة المرور — Password Recovery
            'forgot_password'    => 'نسيت كلمة المرور؟',
            'forgot_title'       => 'استعادة كلمة المرور',
            'forgot_desc'        => 'أدخل اسم المستخدم أو البريد الإلكتروني المسجل وسنرسل لك رابط إعادة التعيين',
            'identifier'         => 'اسم المستخدم أو البريد الإلكتروني',
            'send_reset_link'    => 'إرسال رابط الاسترجاع',
            'reset_sent'         => 'إذا كان هذا الحساب مسجلاً لدينا فقد أرسلنا رابط إعادة التعيين إلى بريده المسجل. تحقق من صندوق الوارد وبريد الرسائل غير المرغوبة.',
            'reset_local_hint'   => 'لم يُضبط بريد صادر على هذا السيرفر — حُفظت رسالة الاسترجاع في صندوق البريد المحلي (data/mailbox) ويمكنك فتح رابط التعيين مباشرة:',
            'open_reset_link'    => 'فتح رابط إعادة التعيين',
            'no_email_hint'      => 'لو لم تصلك رسالة خلال بضع دقائق فربما لا يوجد بريد مسجل لحسابك — تواصل مع إدارة البوابة.',
            'reset_title'        => 'تعيين كلمة مرور جديدة',
            'reset_desc'         => 'اختر كلمة مرور جديدة قوية لحسابك',
            'new_password'       => 'كلمة المرور الجديدة',
            'confirm_password'   => 'تأكيد كلمة المرور',
            'reset_btn'          => 'إعادة تعيين كلمة المرور',
            'reset_success'      => 'تم تغيير كلمة مرورك بنجاح. يمكنك الآن تسجيل الدخول بالكلمة الجديدة.',
            'reset_login_now'    => 'تسجيل الدخول الآن',
            'invalid_reset'      => 'رابط الاسترجاع غير صالح أو منتهي الصلاحية. اطلب رابطاً جديداً من صفحة "نسيت كلمة المرور".',
            'weak_password'      => 'كلمة المرور يجب ألا تقل عن 6 أحرف',
            'password_mismatch'  => 'كلمتا المرور غير متطابقتين',
            'missing_fields'     => 'يرجى ملء جميع الحقول',
            'recovery'           => 'استرجاع كلمة المرور',

            // Upload & check
            'new_check'          => 'فحص جديد',
            'upload_document'   => 'رفع مستند',
            'paste_text'         => 'لصق النص',
            'check_url'          => 'فحص رابط',
            'choose_file'        => 'اختر ملف',
            'file_types'         => 'PDF, Word (.docx), أو نص',
            'max_size'           => 'الحجم الأقصى: 20 MB',
            'or_paste_text_here' => 'أو الصق النص هنا',
            'enter_url'          => 'أدخل رابط المقال',
            'start_check'        => 'بدء الفحص',
            'checking'           => 'جاري الفحص...',
            'cancel'             => 'إلغاء',
            'reset'              => 'إعادة تعيين',

            // Results
            'results'            => 'النتائج',
            'overall_similarity' => 'نسبة التشابه الإجمالية',
            'similarity_score'   => 'درجة التشابه',
            'matched_sources'    => 'المصادر المطابقة',
            'source'             => 'المصدر',
            'title'              => 'العنوان',
            'authors'             => 'المؤلفون',
            'year'               => 'السنة',
            'doi'                => 'DOI',
            'journal'            => 'المجلة',
            'url'                => 'الرابط',
            'no_matches'         => 'لم يتم العثور على تطابقات',
            'low_similarity'     => 'تشابه منخفض',
            'moderate_similarity'=> 'تشابه متوسط',
            'high_similarity'    => 'تشابه عالٍ',
            'no_plagiarism'      => 'لم يتم كشف انتحال',
            'potential_plagiarism' => 'انتحال محتمل',
            'extensive_plagiarism' => 'انتحال واسع',
            'preview'            => 'معاينة',
            'matched_text'       => 'النص المطابق',
            'original_text'      => 'النص الأصلي',
            'export_report'      => 'تصدير التقرير',
            'export_json'        => 'تصدير JSON',
            'export_html'        => 'تصدير HTML',

            // Sources
            'source_crossref'    => 'Crossref',
            'source_openalex'    => 'OpenAlex',
            'source_semantic_scholar' => 'Semantic Scholar',
            'source_pubmed'      => 'PubMed',
            'source_doaj'        => 'DOAJ',
            'source_google_scholar' => 'Google Scholar',

            // Settings
            'settings'          => 'الإعدادات',
            'sources_enabled'   => 'المصادر المفعلة',
            'similarity_threshold' => 'عتبة التشابه',
            'language'          => 'اللغة',
            'api_key'           => 'مفتاح API',
            'your_api_key'       => 'مفتاح الـ API الخاص بك',

            // Errors
            'error_no_input'    => 'يرجى رفع ملف أو لصق نص أو إدخال رابط',
            'error_invalid_file'=> 'نوع ملف غير صالح',
            'error_file_too_large' => 'الملف كبير جداً',
            'error_extraction_failed' => 'فشل استخراج النص',
            'error_no_text'     => 'لا يوجد نص للفحص',
            'error_api'         => 'خطأ في الاتصال بالـ API',
            'error_generic'      => 'حدث خطأ غير متوقع',

            // Stats
            'words_analyzed'    => 'كلمات تم تحليلها',
            'chunks_analyzed'   => 'قطع تم فحصها',
            'sources_checked'   => 'مصادر تم فحصها',
            'processing_time'   => 'زمن المعالجة',
            'chunks_matched'    => 'قطع لها تطابق',
            'unique_chunks'     => 'قطع أصلية',
        ],
        'en' => [
            // Common
            'app_name'           => 'Scientific Plagiarism Checker',
            'app_description'    => 'Plagiarism detection system using scientific databases',
            'login'              => 'Login',
            'logout'             => 'Logout',
            'username'           => 'Username',
            'password'           => 'Password',
            'sign_in'            => 'Sign In',
            'login_failed'       => 'Login failed - check credentials',
            'dashboard'          => 'Dashboard',
            'welcome'           => 'Welcome',
            'switch_language'    => 'العربية',

            // Password Recovery
            'forgot_password'    => 'Forgot password?',
            'forgot_title'       => 'Password Recovery',
            'forgot_desc'        => 'Enter your username or registered email and we will send you a reset link',
            'identifier'         => 'Username or Email',
            'send_reset_link'    => 'Send Reset Link',
            'reset_sent'         => 'If the account exists, a reset link has been sent to its registered email. Check your inbox and spam folder.',
            'reset_local_hint'   => 'No outgoing mail is configured on this server — the reset email was saved to the local mailbox (data/mailbox) and you can open the reset link directly:',
            'open_reset_link'    => 'Open Reset Link',
            'no_email_hint'      => 'If no email arrives within a few minutes, your account may have no registered email — contact the portal administrator.',
            'reset_title'        => 'Set a New Password',
            'reset_desc'         => 'Choose a strong new password for your account',
            'new_password'       => 'New Password',
            'confirm_password'   => 'Confirm Password',
            'reset_btn'          => 'Reset Password',
            'reset_success'      => 'Your password has been changed successfully. You can now sign in with the new one.',
            'reset_login_now'    => 'Sign In Now',
            'invalid_reset'      => 'This reset link is invalid or has expired. Please request a new one from the Forgot password page.',
            'weak_password'      => 'Password must be at least 6 characters',
            'password_mismatch'  => 'Passwords do not match',
            'missing_fields'     => 'Please fill in all fields',
            'recovery'           => 'Password Recovery',

            // Upload & check
            'new_check'          => 'New Check',
            'upload_document'    => 'Upload Document',
            'paste_text'         => 'Paste Text',
            'check_url'          => 'Check URL',
            'choose_file'        => 'Choose File',
            'file_types'         => 'PDF, Word (.docx), or text',
            'max_size'           => 'Max size: 20 MB',
            'or_paste_text_here' => 'Or paste your text here',
            'enter_url'          => 'Enter article URL',
            'start_check'        => 'Start Check',
            'checking'           => 'Checking...',
            'cancel'             => 'Cancel',
            'reset'              => 'Reset',

            // Results
            'results'            => 'Results',
            'overall_similarity' => 'Overall Similarity',
            'similarity_score'   => 'Similarity Score',
            'matched_sources'    => 'Matched Sources',
            'source'             => 'Source',
            'title'              => 'Title',
            'authors'            => 'Authors',
            'year'               => 'Year',
            'doi'                => 'DOI',
            'journal'            => 'Journal',
            'url'                => 'URL',
            'no_matches'         => 'No matches found',
            'low_similarity'     => 'Low similarity',
            'moderate_similarity'=> 'Moderate similarity',
            'high_similarity'    => 'High similarity',
            'no_plagiarism'      => 'No plagiarism detected',
            'potential_plagiarism' => 'Potential plagiarism',
            'extensive_plagiarism' => 'Extensive plagiarism',
            'preview'            => 'Preview',
            'matched_text'       => 'Matched Text',
            'original_text'      => 'Original Text',
            'export_report'      => 'Export Report',
            'export_json'        => 'Export JSON',
            'export_html'        => 'Export HTML',

            // Sources
            'source_crossref'    => 'Crossref',
            'source_openalex'    => 'OpenAlex',
            'source_semantic_scholar' => 'Semantic Scholar',
            'source_pubmed'      => 'PubMed',
            'source_doaj'        => 'DOAJ',
            'source_google_scholar' => 'Google Scholar',

            // Settings
            'settings'          => 'Settings',
            'sources_enabled'   => 'Enabled Sources',
            'similarity_threshold' => 'Similarity Threshold',
            'language'          => 'Language',
            'api_key'           => 'API Key',
            'your_api_key'       => 'Your API Key',

            // Errors
            'error_no_input'    => 'Please upload a file, paste text, or enter a URL',
            'error_invalid_file'=> 'Invalid file type',
            'error_file_too_large' => 'File is too large',
            'error_extraction_failed' => 'Text extraction failed',
            'error_no_text'     => 'No text to check',
            'error_api'         => 'API connection error',
            'error_generic'      => 'Unexpected error occurred',

            // Stats
            'words_analyzed'    => 'Words analyzed',
            'chunks_analyzed'   => 'Chunks analyzed',
            'sources_checked'   => 'Sources checked',
            'processing_time'   => 'Processing time',
            'chunks_matched'    => 'Chunks with matches',
            'unique_chunks'     => 'Unique chunks',
        ],
    ];

    private static ?string $currentLang = null;

    public static function init(): void
    {
        if (self::$currentLang === null) {
            // 1) من الجلسة
            if (isset($_SESSION['lang']) && isset(self::$strings[$_SESSION['lang']])) {
                self::$currentLang = $_SESSION['lang'];
                return;
            }
            // 2) من الكوكيز
            if (isset($_COOKIE['spc_lang']) && isset(self::$strings[$_COOKIE['spc_lang']])) {
                self::$currentLang = $_COOKIE['spc_lang'];
                return;
            }
            // 3) من الهيدر
            if (isset($_SERVER['HTTP_ACCEPT_LANGUAGE'])) {
                $browserLang = substr($_SERVER['HTTP_ACCEPT_LANGUAGE'], 0, 2);
                if (isset(self::$strings[$browserLang])) {
                    self::$currentLang = $browserLang;
                    return;
                }
            }
            // 4) الافتراضي
            self::$currentLang = 'ar';
        }
    }

    public static function t(string $key, ?string $lang = null): string
    {
        self::init();
        $lang = $lang ?? self::$currentLang;
        return self::$strings[$lang][$key] ?? self::$strings['en'][$key] ?? $key;
    }

    public static function setLang(string $lang): void
    {
        if (isset(self::$strings[$lang])) {
            self::$currentLang = $lang;
            $_SESSION['lang'] = $lang;
            setcookie('spc_lang', $lang, time() + 86400 * 30, '/');
        }
    }

    public static function getLang(): string
    {
        self::init();
        return self::$currentLang;
    }

    public static function getDir(): string
    {
        self::init();
        return self::$currentLang === 'ar' ? 'rtl' : 'ltr';
    }

    public static function isRtl(): bool
    {
        return self::getDir() === 'rtl';
    }

    public static function getAllStrings(): array
    {
        self::init();
        return self::$strings[self::$currentLang];
    }
}
