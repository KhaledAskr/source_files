<?php
/**
 * مستخرج النصوص - Text Extractor
 * - PDF parsing (using smalot/pdfparser if available, fallback to pdftotext)
 * - Word .docx parsing (using phpoffice/phpword if available, fallback to XML)
 * - URL content extraction (fetch HTML and strip tags)
 */

declare(strict_types=1);

class TextExtractor
{
    private array $config;

    public function __construct(array $config)
    {
        $this->config = $config;
    }

    /**
     * استخراج النص من مصدر متعدد
     */
    public function extract(array $input): array
    {
        $text = '';
        $source = '';

        try {
            // التحقق من حالة رفع الملف (لو فيه خطأ، اعرض رسالة واضحة)
            if (!empty($input['file']) && isset($input['file']['error']) && $input['file']['error'] !== UPLOAD_ERR_OK && $input['file']['error'] !== UPLOAD_ERR_NO_FILE) {
                $errorMsg = $this->getUploadErrorMessage($input['file']['error']);
                return ['success' => false, 'error' => 'error_extraction_failed', 'message' => $errorMsg];
            }

            if (!empty($input['file']) && isset($input['file']['tmp_name']) && is_uploaded_file($input['file']['tmp_name'])) {
                $text = $this->extractFromFile($input['file']);
                $source = 'file:' . ($input['file']['name'] ?? 'uploaded');
            } elseif (!empty($input['text'])) {
                $text = $this->cleanText($input['text']);
                $source = 'text:pasted';
            } elseif (!empty($input['url'])) {
                $text = $this->extractFromUrl($input['url']);
                $source = 'url:' . $input['url'];
            } else {
                return ['success' => false, 'error' => 'error_no_input'];
            }
        } catch (Throwable $e) {
            return ['success' => false, 'error' => 'error_extraction_failed', 'message' => $e->getMessage()];
        }

        $text = trim($text);
        $textLen = function_exists('mb_strlen') ? mb_strlen($text) : strlen($text);
        if ($textLen < $this->config['plagiarism']['min_chunk_length']) {
            return ['success' => false, 'error' => 'error_no_text'];
        }

        // عدّ الكلمات بطريقة تدعم العربية (str_word_count لا يفهم الحروف العربية)
        preg_match_all('/[\\p{L}\\p{N}]+/u', $text, $__wcMatches);
        $wordCount = count($__wcMatches[0]);
        return [
            'success'     => true,
            'text'        => $text,
            'source'      => $source,
            'word_count'  => $wordCount,
            'char_count'  => function_exists('mb_strlen') ? mb_strlen($text) : strlen($text),
        ];
    }

    /**
     * ترجمة رموز خطأ الرفع
     */
    private function getUploadErrorMessage(int $errorCode): string
    {
        switch ($errorCode) {
            case UPLOAD_ERR_INI_SIZE:
                return 'File exceeds server maximum upload size (upload_max_filesize in php.ini). Try a smaller file.';
            case UPLOAD_ERR_FORM_SIZE:
                return 'File exceeds form maximum upload size (MAX_UPLOAD_SIZE in HTML form).';
            case UPLOAD_ERR_PARTIAL:
                return 'File was only partially uploaded. Please try again.';
            case UPLOAD_ERR_NO_TMP_DIR:
                return 'Missing temporary folder on server. Check PHP configuration.';
            case UPLOAD_ERR_CANT_WRITE:
                return 'Failed to write file to disk. Check server permissions.';
            case UPLOAD_ERR_EXTENSION:
                return 'A PHP extension stopped the file upload.';
            default:
                return 'Unknown upload error (code: ' . $errorCode . ')';
        }
    }

    /**
     * استخراج النص من ملف مرفوع
     */
    private function extractFromFile(array $file): string
    {
        $ext = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));
        $tmp = $file['tmp_name'];

        if ($file['size'] > MAX_UPLOAD_SIZE) {
            throw new RuntimeException('error_file_too_large');
        }

        if (!in_array($ext, ALLOWED_FILE_TYPES, true)) {
            throw new RuntimeException('error_invalid_file');
        }

        return match ($ext) {
            'pdf'  => $this->extractFromPdf($tmp),
            'docx' => $this->extractFromDocx($tmp),
            'txt'  => $this->cleanText((string) file_get_contents($tmp)),
            default => throw new RuntimeException('error_invalid_file'),
        };
    }

    /**
     * استخراج النص من PDF
     */
    private function extractFromPdf(string $filePath): string
    {
        $text = '';
        $attempts = [];
        $lastError = '';
        $diagnostics = [];

        // فحص توفر المكتبات والأدوات (للتشخيص)
        $diagnostics['smalot_installed'] = class_exists('\Smalot\PdfParser\Parser');
        $diagnostics['zlib_installed'] = function_exists('gzuncompress');
        $diagnostics['pdftotext_installed'] = $this->isPdftotextAvailable();
        $diagnostics['composer_autoload_exists'] = file_exists(__DIR__ . '/../vendor/autoload.php');
        $diagnostics['phpword_installed'] = class_exists('\PhpOffice\PhpWord\IOFactory');

        // محاولة 1: smalot/pdfparser (مكتبة PHP)
        if (class_exists('\Smalot\PdfParser\Parser')) {
            try {
                $parser = new \Smalot\PdfParser\Parser();
                $pdf = $parser->parseFile($filePath);

                // محاولة 1a: getText() - الطريقة الأساسية
                $text = $pdf->getText();
                if (!empty($text)) {
                    // محاولة تطبيع النص (UTF-16 → UTF-8, cp1256 → UTF-8, إلخ)
                    $normalized = $this->normalizeExtractedText($text);
                    if ($this->isReadableText($normalized)) {
                        return $this->cleanText($normalized);
                    }
                    // لو التطبيع لم يحل المشكلة، نحاول النص الأصلي
                    if ($this->isReadableText($text)) {
                        return $this->cleanText($text);
                    }
                    $attempts[] = 'smalot getText: succeeded but text not readable (len=' . strlen($text) . ')';
                } else {
                    $attempts[] = 'smalot getText: empty output';
                }

                // محاولة 1b: استخراج نص من كل صفحة على حدة (يحدث فرقاً في بعض PDFs)
                $pages = $pdf->getPages();
                $pageTexts = '';
                $pageCount = 0;
                foreach ($pages as $page) {
                    try {
                        $pageText = $page->getText();
                        if (!empty($pageText)) {
                            $pageTexts .= $pageText . "\n";
                            $pageCount++;
                        }
                    } catch (Throwable $e) {
                        // تجاهل الأخطاء في صفحة واحدة
                        continue;
                    }
                    if ($pageCount >= 50) break;  // حد أقصى 50 صفحة
                }
                if (!empty($pageTexts)) {
                    $normalized = $this->normalizeExtractedText($pageTexts);
                    if ($this->isReadableText($normalized)) {
                        return $this->cleanText($normalized);
                    }
                    if ($this->isReadableText($pageTexts)) {
                        return $this->cleanText($pageTexts);
                    }
                    $attempts[] = "smalot getPages: extracted from $pageCount pages but not readable";
                }

                // محاولة 1c: استخراج كل عنصر نصي على حدة ( getText من كل Text element)
                if (method_exists($pdf, 'getText')) {
                    $text = $pdf->getText();
                    if (!empty($text)) {
                        // تنظيف عميق: إزالة المسافات الصفرية والباينات
                        $cleaned = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $text);
                        $cleaned = preg_replace('/\s+/u', ' ', $cleaned);
                        $cleaned = trim($cleaned);
                        if ($this->isReadableText($cleaned)) {
                            return $this->cleanText($cleaned);
                        }
                    }
                }
            } catch (Throwable $e) {
                $attempts[] = 'smalot: ' . $e->getMessage();
                $lastError = $e->getMessage();
            }
        } else {
            $attempts[] = 'smalot: NOT INSTALLED (run: composer require smalot/pdfparser)';
        }

        // محاولة 2: pdftotext (أداة نظامية poppler-utils)
        if ($this->isPdftotextAvailable()) {
            try {
                $text = $this->extractPdfSystem($filePath);
                if (!empty($text) && $this->isReadableText($text)) {
                    return $this->cleanText($text);
                }
                $attempts[] = 'pdftotext: empty or unreadable output (length=' . strlen($text) . ')';
                // أضف رسائل pdftotext الأخيرة لو متوفرة
                if (!empty($this->lastPdftotextErrors)) {
                    $attempts[] = 'pdftotext errors: ' . implode(' | ', array_slice($this->lastPdftotextErrors, 0, 3));
                }
            } catch (Throwable $e) {
                $attempts[] = 'pdftotext: ' . $e->getMessage();
                $lastError = $e->getMessage();
            }
        } else {
            $attempts[] = 'pdftotext: NOT INSTALLED (install poppler-utils)';
        }

        // محاولة 3: استخراج PDF/HTML (للملفات التي تحوي HTML داخلها)
        try {
            $text = $this->extractPdfTextStreams($filePath);
            if (!empty($text)) {
                // محاولة تطبيع النص المستخرج من streams
                $normalized = $this->normalizeExtractedText($text);
                if ($this->isReadableText($normalized)) {
                    return $this->cleanText($normalized);
                }
                if ($this->isReadableText($text)) {
                    return $this->cleanText($text);
                }
                $attempts[] = 'text_streams: extracted but not readable (length=' . strlen($text) . ')';
            } else {
                $attempts[] = 'text_streams: empty or unreadable output (stream length: 0)';
            }
        } catch (Throwable $e) {
            $attempts[] = 'text_streams: ' . $e->getMessage();
            $lastError = $e->getMessage();
        }

        // كل المحاولات فشلت - نُرجع رسالة واضحة مع توصيات
        $errorMsg = "PDF text extraction failed.\n\n";
        $errorMsg .= "Likely reasons:\n";
        $errorMsg .= "- PDF is scanned/image (needs OCR)\n";
        $errorMsg .= "- PDF is password-protected\n";
        $errorMsg .= "- PDF uses unusual encoding\n\n";

        $errorMsg .= "Available extraction methods:\n";
        $errorMsg .= "- smalot/pdfparser (PHP library): " . ($diagnostics['smalot_installed'] ? 'YES' : 'NO') . "\n";
        $errorMsg .= "- zlib compression: " . ($diagnostics['zlib_installed'] ? 'YES' : 'NO') . "\n";
        $errorMsg .= "- pdftotext (poppler-utils): " . ($diagnostics['pdftotext_installed'] ? 'YES' : 'NO') . "\n";
        $errorMsg .= "- composer autoloader: " . ($diagnostics['composer_autoload_exists'] ? 'YES' : 'NO') . "\n";
        $errorMsg .= "- phpoffice/phpword (for DOCX): " . ($diagnostics['phpword_installed'] ? 'YES' : 'NO') . "\n\n";

        $errorMsg .= "Recommendations:\n";
        if (!$diagnostics['composer_autoload_exists']) {
            $errorMsg .= "1. Install Composer (if not installed):\n";
            $errorMsg .= "   https://getcomposer.org/download/\n";
            $errorMsg .= "   Or via PHP:\n";
            $errorMsg .= "   php -r \"copy('https://getcomposer.org/installer', 'composer-setup.php');\"\n";
            $errorMsg .= "   php composer-setup.php\n";
            $errorMsg .= "   php -r \"unlink('composer-setup.php');\"\n\n";
            $errorMsg .= "2. Install smalot/pdfparser in your project folder:\n";
            $errorMsg .= "   cd " . dirname(__DIR__) . "\n";
            $errorMsg .= "   composer require smalot/pdfparser\n\n";
            $errorMsg .= "3. After installation, RESTART the PHP server (Ctrl+C, then run.bat again).\n\n";
        } elseif (!$diagnostics['smalot_installed']) {
            $errorMsg .= "1. composer autoloader exists but smalot/pdfparser class not found.\n";
            $errorMsg .= "   Run: cd " . dirname(__DIR__) . "\n";
            $errorMsg .= "   composer require smalot/pdfparser\n";
            $errorMsg .= "   Then RESTART the PHP server.\n\n";
        }
        if (!$diagnostics['pdftotext_installed']) {
            $errorMsg .= "4. Install poppler-utils (pdftotext) for additional PDF support:\n";
            $errorMsg .= "   - Windows: download from https://github.com/oschwartz10612/poppler-windows\n";
            $errorMsg .= "     Extract to C:\\poppler and add C:\\poppler\\Library\\bin to PATH\n";
            $errorMsg .= "   - Linux: sudo apt install poppler-utils\n";
            $errorMsg .= "   - Mac: brew install poppler\n\n";
        }
        if ($diagnostics['smalot_installed'] && $diagnostics['pdftotext_installed']) {
            $errorMsg .= "PDF may be scanned/image - use OCR tool like Tesseract\n";
            $errorMsg .= "Or convert PDF to text manually and paste it\n";
        }
        $errorMsg .= "Alternative: Convert PDF to DOCX using Word or LibreOffice,\n";
        $errorMsg .= "then upload the DOCX file (DOCX extraction works perfectly).\n";

        $errorMsg .= "\nAttempts: " . implode(" | ", $attempts);
        if ($lastError) {
            $errorMsg .= "\nLast error: " . $lastError;
        }

        throw new RuntimeException($errorMsg);
    }

    /**
     * التحقق من توفر pdftotext فعلاً في PATH
     * - على Windows: نتحقق أن الأمر ينفذ بدون رسالة "not recognized"
     * - على Linux/Mac: نستخدم which
     */
    private function isPdftotextAvailable(): bool
    {
        $output = [];
        $returnCode = 0;

        // محاولة: نسأل pdftotext عن إصداره
        @exec("pdftotext -v 2>&1", $output, $returnCode);

        // الحالات التي يعني فيها أن pdftotext مثبت فعلاً:
        // 1) returnCode = 0 (نجح)
        // 2) returnCode = 99 (بعض الإصدارات تُرجع هذا الكود لـ -v)
        // 3) الناتج يحوي كلمة "pdftotext" أو "Poppler" (إصدار حقيقي)
        if ($returnCode === 0) return true;
        if ($returnCode === 99) return true;

        $outputStr = implode(' ', $output);
        // فحص أن الناتج فعلاً من pdftotext (وليس رسالة "not recognized")
        if (preg_match('/pdftotext\s+version|poppler/i', $outputStr)) {
            return true;
        }
        // لو الناتج يحوي "not recognized" → غير مثبت
        if (stripos($outputStr, 'not recognized') !== false) {
            return false;
        }
        // لو الناتج يحوي "command not found" → غير مثبت
        if (stripos($outputStr, 'command not found') !== false) {
            return false;
        }
        // لو الناتج يحوي "No such file" → غير مثبت
        if (stripos($outputStr, 'No such file') !== false) {
            return false;
        }

        // على Windows: where pdftotext
        if (PHP_OS_FAMILY === 'Windows') {
            @exec("where pdftotext 2>&1", $whereOutput, $whereRc);
            return $whereRc === 0 && !empty($whereOutput)
                && stripos(implode(' ', $whereOutput), 'not recognized') === false
                && stripos(implode(' ', $whereOutput), 'INFO: Could not find') === false;
        }

        // على Linux/Mac: which pdftotext
        @exec("which pdftotext 2>&1", $whichOutput, $whichRc);
        return $whichRc === 0 && !empty($whichOutput);
    }

    /**
     * التحقق هل النص قابل للقراءة (ليس باينات)
     * - أكثر تسامحاً مع PDFs التي تحتوي على نصوص عربية أو رموز خصوصية
     * - يعالج حالة "succeeded but text not readable"
     */
    private function isReadableText(string $text): bool
    {
        // حماية: التأكد أن النص فعلاً string
        if (!is_string($text) || $text === '' || $text === null) {
            return false;
        }

        $text = trim($text);
        if (strlen($text) < 10) return false;

        $total = strlen($text);

        // نسبة الباينات غير القابلة للطباعة (أكثر تسامحاً: 25% بدل 15%)
        $nonPrintable = @preg_match_all('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $text, $m);
        if ($nonPrintable === false) $nonPrintable = 0;
        if (($nonPrintable / $total) > 0.25) return false;

        // نسبة الحروف والأرقام (أكثر تسامحاً: 30% بدل 50%)
        $readable = @preg_match_all('/[\p{L}\p{N}\s]/u', $text);
        if ($readable === false) $readable = 0;
        if (($readable / $total) < 0.30) return false;

        // التحقق من وجود كلمات حقيقية (3+ أحرف متتالية)
        $words = @preg_match_all('/[\p{L}\p{N}]{3,}/u', $text);
        if ($words === false) $words = 0;
        if ($words < 2) return false;  // على الأقل كلمتان بـ 3+ أحرف

        return true;
    }

    /**
     * نسخة public لـ isReadableText - للاستخدام في صفحة الاختبار
     */
    public function isReadableTextPublic(string $text): bool
    {
        return $this->isReadableText($text);
    }

    /**
     * محاولة تحويل النص إلى UTF-8 قابل للقراءة
     * - مفيد لـ PDFs التي تستخرج نصوص بـ UTF-16 BE/LE
     */
    private function normalizeExtractedText(string $text): string
    {
        if (empty($text) || !is_string($text)) return '';

        // محاولة 1: لو النص يحوي UTF-16 BOM أو باينات تشبه UTF-16
        // UTF-16 BE BOM = 0xFE 0xFF, UTF-16 LE BOM = 0xFF 0xFE
        $first2 = substr($text, 0, 2);
        if ($first2 === "\xFE\xFF" || $first2 === "\xFF\xFE") {
            $converted = @mb_convert_encoding($text, 'UTF-8', $first2 === "\xFE\xFF" ? 'UTF-16BE' : 'UTF-16LE');
            if ($converted !== false && $this->isReadableText($converted)) {
                return $converted;
            }
        }

        // محاولة 2: فحص هل النص يحوي باينات شبه UTF-16 (نمط 0x00 X 0x00 Y)
        // هذا يحدث في PDFs بـ CID Fonts بدون ToUnicode
        if (strlen($text) > 50) {
            // فحص نسبة الباينات 0x00 (شائعة في UTF-16 BE)
            $nullBytes = substr_count($text, "\x00");
            if ($nullBytes > strlen($text) * 0.3) {
                // محاولة تحويل من UTF-16 BE
                $converted = @mb_convert_encoding($text, 'UTF-8', 'UTF-16BE');
                if ($converted !== false && $this->isReadableText($converted)) {
                    return $converted;
                }
                // محاولة من UTF-16 LE
                $converted = @mb_convert_encoding($text, 'UTF-8', 'UTF-16LE');
                if ($converted !== false && $this->isReadableText($converted)) {
                    return $converted;
                }
            }
        }

        // محاولة 3: فحص هل النص يحوي أحرف لاتينية مشفّرة (Latin-1 / Windows-1256)
        // Windows-1256 = العربية على Windows
        if (function_exists('mb_convert_encoding')) {
            // لو النص يحوي باينات في نطاق 0x80-0xFF (Latin-1 / cp1256)
            $extended = @preg_match_all('/[\x80-\xFF]/', $text);
            if ($extended !== false && $extended > 0 && ($extended / strlen($text)) > 0.10) {
                // محاولة cp1256 (Windows Arabic)
                $converted = @mb_convert_encoding($text, 'UTF-8', 'Windows-1256');
                if ($converted !== false && $this->isReadableText($converted)) {
                    return $converted;
                }
                // محاولة ISO-8859-6 (Latin/Arabic)
                $converted = @mb_convert_encoding($text, 'UTF-8', 'ISO-8859-6');
                if ($converted !== false && $this->isReadableText($converted)) {
                    return $converted;
                }
                // محاولة cp1252 (Latin-1)
                $converted = @mb_convert_encoding($text, 'UTF-8', 'Windows-1252');
                if ($converted !== false && $this->isReadableText($converted)) {
                    return $converted;
                }
            }
        }

        return $text;
    }

    /**
     * استخراج PDF باستخدام أدوات النظام (pdftotext)
     * - يحاول أوامر مختلفة مع خيارات محسّنة
     * - يجمع رسائل الخطأ من pdftotext للتشخيص
     */
    private function extractPdfSystem(string $filePath): string
    {
        $output = [];
        $returnCode = 0;
        $errors = [];

        // محاولة 1: pdftotext مع الحفاظ على التخطيط (layout)
        @exec("pdftotext -enc UTF-8 -layout " . escapeshellarg($filePath) . " - 2>&1", $output, $returnCode);
        if ($returnCode === 0 && !empty($output)) {
            $text = implode("\n", $output);
            if (strlen($text) > 30) return $text;
        }
        if ($returnCode !== 0) $errors[] = "layout: rc=$returnCode, out=" . substr(implode(' ', $output), 0, 100);

        // محاولة 2: بدون layout
        @exec("pdftotext -enc UTF-8 " . escapeshellarg($filePath) . " - 2>&1", $output, $returnCode);
        if ($returnCode === 0 && !empty($output)) {
            $text = implode("\n", $output);
            if (strlen($text) > 30) return $text;
        }
        if ($returnCode !== 0) $errors[] = "default: rc=$returnCode, out=" . substr(implode(' ', $output), 0, 100);

        // محاولة 3: إخراج لملف مؤقت ثم قراءته (الأكثر توافقاً مع Windows)
        $tempFile = tempnam(sys_get_temp_dir(), 'spc_pdf_') . '.txt';
        @exec("pdftotext -enc UTF-8 " . escapeshellarg($filePath) . " " . escapeshellarg($tempFile) . " 2>&1", $output, $returnCode);
        $text = '';
        if ($returnCode === 0 && file_exists($tempFile)) {
            $text = (string) @file_get_contents($tempFile);
        }
        if (file_exists($tempFile)) @unlink($tempFile);
        if (!empty($text) && strlen($text) > 30) return $text;
        if ($returnCode !== 0) $errors[] = "tempfile: rc=$returnCode, out=" . substr(implode(' ', $output), 0, 100);

        // محاولة 4: بدون -enc (السماح لـ pdftotext باختيار الترميز)
        @exec("pdftotext " . escapeshellarg($filePath) . " - 2>&1", $output, $returnCode);
        if ($returnCode === 0 && !empty($output)) {
            $text = implode("\n", $output);
            if (strlen($text) > 30) return $text;
        }
        if ($returnCode !== 0) $errors[] = "noenc: rc=$returnCode, out=" . substr(implode(' ', $output), 0, 100);

        // محاولة 5: -raw mode (يستخرج النص الخام فقط)
        @exec("pdftotext -raw " . escapeshellarg($filePath) . " - 2>&1", $output, $returnCode);
        if ($returnCode === 0 && !empty($output)) {
            $text = implode("\n", $output);
            if (strlen($text) > 30) return $text;
        }

        // محاولة 6: pdfinfo لفهم نوع PDF
        $info = [];
        @exec("pdfinfo " . escapeshellarg($filePath) . " 2>&1", $info, $infoRc);
        if ($infoRc === 0) {
            $errors[] = "pdfinfo: " . substr(implode(' ', $info), 0, 300);
        }

        // لو كل المحاولات فشلت، نُرجع فارغ + نحفظ الأخطاء للاستخدام لاحقاً
        $this->lastPdftotextErrors = $errors;
        return '';
    }

    /** @var array|null رسائل خطأ pdftotext للاستخدام في التشخيص */
    private $lastPdftotextErrors = null;

    /**
     * استخراج نص من PDF عبر streams النصية (Tj, TJ operators)
     * - يدعم فك ضغط FlateDecode (zlib) و ASCIIHexDecode و ASCII85Decode
     * - يحلل Page streams بشكل كامل
     * - يدعم ToUnicode CMap (مهم جداً لـ CID fonts بدون unicode mapping)
     * - يستخدم لـ PDFs بدون أداة نظامية
     */
    private function extractPdfTextStreams(string $filePath): string
    {
        $content = @file_get_contents($filePath);
        if ($content === false || $content === null || $content === '' || !is_string($content)) {
            return '';
        }

        // تجربة 1: استخراج كل الـ streams مع فك تشفيرها
        $text = $this->extractAllPdfStreams($content);

        // تجربة 2: لو فشلت الأولى، نحاول القراءة المباشرة من PDF binary
        if (strlen($text) < 30) {
            $directText = $this->extractTextFromPdfStream($content);
            $text .= $directText;
        }

        // تجربة 3: استخراج ToUnicode CMaps (مهم جداً لـ PDFs بدون نص واضح)
        if (strlen($text) < 30) {
            $cmapText = $this->extractToUnicodeCMaps($content);
            $text .= $cmapText;
        }

        return $text;
    }

    /**
     * استخراج ToUnicode CMaps من PDF
     * - يفك تشفير كل CMap stream
     * - يحاول استخراج النص من الـ mapping
     * - مفيد جداً لـ PDFs بـ CID fonts بدون ToUnicode قابلة للقراءة
     */
    private function extractToUnicodeCMaps(string $content): string
    {
        $text = '';

        // ابحث عن كل الـ ToUnicode streams
        $pattern = '/<<([^>]*?(?:<<(?:[^>]*?)*>[^>]*?)*?)>>\s*stream\s*\r?\n(.*?)\r?\nendstream/s';
        if (@preg_match_all($pattern, $content, $streams, PREG_SET_ORDER) === false) {
            return '';
        }

        foreach ($streams as $stream) {
            $dict = $stream[1] ?? '';
            $data = $stream[2] ?? '';

            // فقط الـ streams التي تحوي /ToUnicode
            if (stripos($dict, 'ToUnicode') === false) continue;

            // فك تشفير
            $decoded = $this->tryFlateDecode($data);
            if (empty($decoded)) $decoded = $data;

            // استخراج النص من CMap
            // CMaps عادة تحتوي على: beginbfchar <hex1> <hex2> endbfchar
            // و: beginbfrange <hex_low> <hex_high> <hex_replacement> endbfrange
            $text .= $this->parseCMap($decoded);
        }
        return $text;
    }

    /**
     * تحليل CMap واستخراج النص منه
     * CMaps تحوي mappings من codes إلى Unicode characters
     */
    private function parseCMap(string $cmapContent): string
    {
        $text = '';

        // استخراج bfchar entries: <0001> <0048> (يعني code 1 → 'H')
        if (@preg_match_all('/<([0-9A-Fa-f]{2,8})>\s*<([0-9A-Fa-f]{2,8})>/u', $cmapContent, $matches)) {
            foreach ($matches[2] as $hex) {
                $decoded = @hex2bin($hex);
                if ($decoded !== false && !empty($decoded)) {
                    $text .= $decoded;
                }
            }
        }

        // استخراج bfrange entries: <0000> <0010> [<0041> <0042> ...] (range)
        if (@preg_match_all('/<([0-9A-Fa-f]{2,8})>\s*<([0-9A-Fa-f]{2,8})>\s*\[([^\]]+)\]/u', $cmapContent, $ranges)) {
            foreach ($ranges[3] as $rangeChars) {
                if (@preg_match_all('/<([0-9A-Fa-f]{2,8})>/u', $rangeChars, $chars)) {
                    foreach ($chars[1] as $hex) {
                        $decoded = @hex2bin($hex);
                        if ($decoded !== false && !empty($decoded)) {
                            $text .= $decoded;
                        }
                    }
                }
            }
        }

        // استخراج بسيط لـ strings بين أقواس (آخر محاولة)
        if (strlen($text) < 10) {
            if (@preg_match_all('/<([0-9A-Fa-f]{4,})>/u', $cmapContent, $allHex)) {
                foreach ($allHex[1] as $hex) {
                    if (strlen($hex) >= 4 && strlen($hex) <= 8) {  // UTF-16 chars
                        $decoded = @hex2bin($hex);
                        if ($decoded !== false && mb_check_encoding($decoded, 'UTF-16')) {
                            $text .= mb_convert_encoding($decoded, 'UTF-8', 'UTF-16');
                        }
                    }
                }
            }
        }

        return $text;
    }

    /**
     * استخراج كل PDF streams مع فك تشفيرها حسب نوع الفلتر
     * - يدعم streams متداخلة (CIDFontType2 subset streams)
     * - يحاول استخراج النص من الـ font glyph streams
     */
    private function extractAllPdfStreams(string $content): string
    {
        $text = '';
        $streamsDecoded = 0;

        // البحث عن كل Content Streams (بين "stream" و "endstream")
        // مع الـ dictionary الذي يسبقها
        // نمط متسامح مع nested <<...>>
        $pattern = '/<<([^>]*?(?:<<(?:[^>]*?)*>[^>]*?)*?)>>\s*stream\s*\r?\n(.*?)\r?\nendstream/s';

        if (@preg_match_all($pattern, $content, $streamMatches, PREG_SET_ORDER) !== false) {
            foreach ($streamMatches as $match) {
                $dictContent = $match[1] ?? '';
                $streamData = $match[2] ?? '';

                if (empty($streamData)) continue;

                // تحديد نوع الفلتر
                $filter = '';
                if (@preg_match('/\/Filter\s*\/([a-zA-Z0-9]+)/', $dictContent, $fMatch)) {
                    $filter = $fMatch[1];
                }

                // فك التشفير حسب النوع
                $decoded = '';

                if (empty($filter) || stripos($filter, 'FlateDecode') !== false) {
                    // FlateDecode (zlib compression) - الأكثر شيوعاً
                    $decoded = $this->tryFlateDecode($streamData);
                } elseif (stripos($filter, 'ASCIIHexDecode') !== false) {
                    // ASCII Hex
                    $hex = preg_replace('/[^0-9A-Fa-f]/', '', $streamData);
                    $decoded = @hex2bin($hex) ?: '';
                } elseif (stripos($filter, 'ASCII85Decode') !== false) {
                    // ASCII85 - نادر
                    $decoded = $this->ascii85Decode($streamData);
                } elseif (stripos($filter, 'LZWDecode') !== false) {
                    // LZW - نادر
                    $decoded = ''; // لا دعم حالياً
                }

                // لو فشل فك التشفير، نحاول القراءة المباشرة
                if (empty($decoded) || $decoded === false || !is_string($decoded)) {
                    if (empty($decoded) && (empty($filter) || stripos($filter, 'FlateDecode') !== false)) {
                        $decoded = $this->tryFlateDecode($streamData);
                    }
                    if (empty($decoded)) {
                        $decoded = $streamData; // استخدام النص الخام
                    }
                }

                if (!is_string($decoded) || empty($decoded)) continue;
                $streamsDecoded++;

                // استخراج النص من الـ stream المفكوك
                $streamText = $this->extractTextFromPdfStream($decoded);
                $text .= $streamText . ' ';
            }
        }

        // محاولة إضافية: استخراج الـ streams بدون dictionary
        // (بعض PDFs لها streams مختصرة بدون <<...>>)
        if (strlen($text) < 30) {
            $pattern2 = '/stream\s*\r?\n(.*?)\r?\nendstream/s';
            if (@preg_match_all($pattern2, $content, $rawStreams) !== false) {
                foreach ($rawStreams[1] as $rawStream) {
                    $decoded = $this->tryFlateDecode($rawStream);
                    if (empty($decoded)) $decoded = $rawStream;
                    $text .= $this->extractTextFromPdfStream($decoded);
                }
            }
        }

        return $text;
    }

    /**
     * محاولة فك FlateDecode بطرق متعددة
     */
    private function tryFlateDecode(string $data): string
    {
        $result = '';

        // محاولة 1: gzuncompress (zlib header)
        if (function_exists('gzuncompress')) {
            $result = @gzuncompress($data);
            if ($result !== false && !empty($result)) return $result;
        }

        // محاولة 2: gzinflate (raw deflate - بدون zlib header)
        if (function_exists('gzinflate')) {
            $result = @gzinflate($data);
            if ($result !== false && !empty($result)) return $result;

            // محاولة بإضافة zlib header
            $result = @gzinflate("\x78\x9c" . $data);
            if ($result !== false && !empty($result)) return $result;
        }

        // محاولة 3: zlib_decode
        if (function_exists('zlib_decode')) {
            $result = @zlib_decode($data);
            if ($result !== false && !empty($result)) return $result;
        }

        // محاولة 4: gzdecode (gzip format)
        if (function_exists('gzdecode')) {
            $result = @gzdecode($data);
            if ($result !== false && !empty($result)) return $result;
        }

        return '';
    }

    /**
     * فك ASCII85 (نادر لكن مدعوم)
     */
    private function ascii85Decode(string $data): string
    {
        $data = trim($data);
        if (empty($data)) return '';

        // ASCII85 يبدأ بـ <~ وينتهي بـ ~>
        if (substr($data, 0, 2) === '<~') $data = substr($data, 2);
        if (substr($data, -2) === '~>') $data = substr($data, 0, -2);

        $output = '';
        $chunk = '';
        $i = 0;
        $len = strlen($data);
        while ($i < $len) {
            $c = $data[$i];
            if ($c === 'z' && empty($chunk)) {
                $output .= "\x00\x00\x00\x00";
                $i++;
                continue;
            }
            if (ctype_space($c)) { $i++; continue; }
            if ($c === '~') break;

            $chunk .= $c;
            $i++;

            if (strlen($chunk) === 5) {
                $num = 0;
                for ($j = 0; $j < 5; $j++) {
                    $num = $num * 85 + (ord($chunk[$j]) - 33);
                }
                $output .= chr(($num >> 24) & 0xFF) . chr(($num >> 16) & 0xFF) . chr(($num >> 8) & 0xFF) . chr($num & 0xFF);
                $chunk = '';
            }
        }
        // معالجة الـ chunk المتبقي (1-4 chars)
        if (!empty($chunk)) {
            $padding = 5 - strlen($chunk);
            $num = 0;
            for ($j = 0; $j < 5; $j++) {
                $num = $num * 85 + ($j < strlen($chunk) ? (ord($chunk[$j]) - 33) : 84);
            }
            $output .= substr(chr(($num >> 24) & 0xFF) . chr(($num >> 16) & 0xFF) . chr(($num >> 8) & 0xFF) . chr($num & 0xFF), 0, 5 - $padding);
        }
        return $output;
    }

    /**
     * استخراج النص من PDF stream مفكوك
     * يدعم: Tj, TJ, BT...ET, hex strings, octal escapes
     * - مع دعم CID font glyphs (لو ToUnicode مفقود، نحاول التعرف على patterns)
     */
    private function extractTextFromPdfStream(string $content): string
    {
        if (empty($content) || !is_string($content)) return '';

        $text = '';

        // 1) استخراج من Tj (نص بسيط): (text) Tj أو <hex> Tj
        $tjMatches = @preg_match_all('/(?:\(((?:[^()\\\\]|\\\\.)*)\)|<([0-9A-Fa-f\s]+)>)\s*Tj/u', $content, $matches);
        if ($tjMatches !== false && $tjMatches > 0) {
            // matches[1] = parenthesized strings, matches[2] = hex strings
            foreach ($matches[1] as $i => $str) {
                if (!empty($str)) {
                    $text .= $this->decodePdfString($str) . ' ';
                } elseif (!empty($matches[2][$i])) {
                    $decoded = $this->decodePdfHexString($matches[2][$i]);
                    if (!empty($decoded)) $text .= $decoded . ' ';
                }
            }
        }

        // 2) استخراج من TJ (array of strings): [(str1) -250 <hex1> 30 (str2)] TJ
        $tjArrayMatches = @preg_match_all('/\[([^\]]+)\]\s*TJ/u', $content, $matches);
        if ($tjArrayMatches !== false && $tjArrayMatches > 0 && !empty($matches[1])) {
            foreach ($matches[1] as $arr) {
                if (!is_string($arr)) continue;
                // استخراج كل النصوص بين الأقواس في الـ array (parenthesized and hex)
                $strsMatch = @preg_match_all('/(?:\(([^()]*)\)|<([0-9A-Fa-f\s]+)>)/u', $arr, $strs);
                if ($strsMatch !== false && $strsMatch > 0) {
                    foreach ($strs[1] as $i => $s) {
                        if (!empty($s)) {
                            $text .= $this->decodePdfString($s);
                        } elseif (!empty($strs[2][$i])) {
                            $decoded = $this->decodePdfHexString($strs[2][$i]);
                            if (!empty($decoded)) $text .= $decoded;
                        }
                    }
                    $text .= ' ';
                }
            }
        }

        // 3) استخراج من BT...ET blocks (Text Block)
        $btMatches = @preg_match_all('/BT\s*(.*?)\s*ET/s', $content, $blocks);
        if ($btMatches !== false && $btMatches > 0 && !empty($blocks[1])) {
            foreach ($blocks[1] as $block) {
                if (!is_string($block) || strlen($block) < 2) continue;
                $strsMatch = @preg_match_all('/(?:\(([^()]*)\)|<([0-9A-Fa-f\s]+)>)/u', $block, $strs);
                if ($strsMatch !== false && $strsMatch > 0) {
                    foreach ($strs[1] as $i => $s) {
                        if (!empty($s)) {
                            $text .= $this->decodePdfString($s) . ' ';
                        } elseif (!empty($strs[2][$i])) {
                            $decoded = $this->decodePdfHexString($strs[2][$i]);
                            if (!empty($decoded)) $text .= $decoded . ' ';
                        }
                    }
                }
            }
        }

        return $text;
    }

    /**
     * فك تشفير PDF hex string (CID fonts)
     * - يدعم UTF-16BE (الافتراضي في PDFs)
     * - يدعم UTF-16LE (إذا يحوي BOM)
     */
    private function decodePdfHexString(string $hex): string
    {
        $hex = preg_replace('/\s+/', '', $hex);
        if (empty($hex)) return '';

        $decoded = @hex2bin($hex);
        if ($decoded === false) return '';

        // محاولة 1: UTF-16BE (افتراضي في PDF CID fonts)
        if (function_exists('mb_convert_encoding')) {
            // التحقق هل هو UTF-16 BE صحيح (نسبة 0x00 كافية)
            if (strlen($decoded) >= 4) {
                $firstBytes = substr($decoded, 0, 4);
                // UTF-16 BE: 0x00 X 0x00 Y
                if (ord($firstBytes[0]) === 0 || ord($firstBytes[2]) === 0) {
                    $converted = @mb_convert_encoding($decoded, 'UTF-8', 'UTF-16BE');
                    if ($converted !== false && mb_check_encoding($converted, 'UTF-8')) {
                        return $converted;
                    }
                }
                // UTF-16 LE: X 0x00 Y 0x00
                if (ord($firstBytes[1]) === 0 || ord($firstBytes[3]) === 0) {
                    $converted = @mb_convert_encoding($decoded, 'UTF-8', 'UTF-16LE');
                    if ($converted !== false && mb_check_encoding($converted, 'UTF-8')) {
                        return $converted;
                    }
                }
            }
        }

        // محاولة 2: ASCII مباشر (لو النص كله أحرف لاتينية)
        if (mb_check_encoding($decoded, 'ASCII')) {
            return $decoded;
        }

        // محاولة 3: UTF-8
        if (mb_check_encoding($decoded, 'UTF-8')) {
            return $decoded;
        }

        // محاولة 4: Windows-1256 (للعربية من Word)
        if (function_exists('mb_convert_encoding')) {
            $converted = @mb_convert_encoding($decoded, 'UTF-8', 'Windows-1256');
            if ($converted !== false && mb_check_encoding($converted, 'UTF-8')) {
                return $converted;
            }
        }

        // لو كل المحاولات فشلت، نُرجع النص الخام (قد يحوي باينات)
        return $decoded;
    }

    /**
     * فك تشفير PDF string (hex escapes, octal escapes, line continuation)
     * مثال: "Hello\(World\)" → "Hello(World)"
     * مثال: "\123\145" → "Se" (octal)
     * مثال: "<48656C6C6F>" → "Hello" (hex)
     */
    private function decodePdfString(string $str): string
    {
        if (empty($str)) return '';

        // لو النص بصيغة hex (يبدأ بـ < وينتهي بـ >)
        if (preg_match('/^<([0-9A-Fa-f\s]+)>$/', $str, $hexMatch)) {
            $hex = preg_replace('/\s+/', '', $hexMatch[1]);
            $decoded = @hex2bin($hex);
            if ($decoded !== false) return $decoded;
        }

        // فك octal escapes: \123 → حرف برمز ASCII 83
        $str = preg_replace_callback('/\\\\([0-7]{1,3})/', function($m) {
            return chr(octdec($m[1]));
        }, $str);

        // فك escape sequences
        $escapeMap = [
            '\\n' => "\n",
            '\\r' => "\r",
            '\\t' => "\t",
            '\\b' => "\x08",
            '\\f' => "\x0C",
            '\\(' => '(',
            '\\)' => ')',
            '\\\\' => '\\',
            '\\<' => '<',
            '\\>' => '>',
        ];
        $str = strtr($str, $escapeMap);

        // إزالة الباينات غير القابلة للقراءة (إلا المسافات والأسطر)
        $str = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $str);

        return $str;
    }

    /**
     * استخراج النص من ملف Word .docx (ZIP مع XML)
     */
    private function extractFromDocx(string $filePath): string
    {
        $text = '';

        // محاولة استخدام phpoffice/phpword
        if (class_exists('\PhpOffice\PhpWord\IOFactory')) {
            try {
                $phpWord = \PhpOffice\PhpWord\IOFactory::load($filePath);
                foreach ($phpWord->getSections() as $section) {
                    foreach ($section->getElements() as $element) {
                        if (method_exists($element, 'getText')) {
                            $text .= $element->getText() . "\n";
                        } elseif (method_exists($element, 'getElements')) {
                            foreach ($element->getElements() as $sub) {
                                if (method_exists($sub, 'getText')) {
                                    $text .= $sub->getText() . "\n";
                                }
                            }
                        }
                    }
                }
            } catch (Throwable $e) {
                $text = $this->extractDocxXml($filePath);
            }
        } else {
            $text = $this->extractDocxXml($filePath);
        }

        return $this->cleanText($text);
    }

    /**
     * استخراج مباشر من XML داخل DOCX (بدون مكتبات)
     */
    private function extractDocxXml(string $filePath): string
    {
        if (!extension_loaded('zip')) {
            throw new RuntimeException('error_extraction_failed: zip extension required');
        }
        $zip = new ZipArchive();
        if ($zip->open($filePath) !== true) {
            throw new RuntimeException('error_extraction_failed: cannot open docx');
        }
        $content = $zip->getFromName('word/document.xml');
        $zip->close();
        if ($content === false) {
            throw new RuntimeException('error_extraction_failed: no document.xml');
        }
        // استخراج النص من XML
        $xml = simplexml_load_string($content);
        if ($xml === false) {
            return '';
        }
        $xml->registerXPathNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main');
        $paragraphs = $xml->xpath('//w:p');
        $text = '';
        foreach ($paragraphs as $p) {
            $texts = $p->xpath('.//w:t');
            foreach ($texts as $t) {
                $text .= (string) $t;
            }
            $text .= "\n";
        }
        return $text;
    }

    /**
     * استخراج النص من رابط URL
     */
    private function extractFromUrl(string $url): string
    {
        if (!filter_var($url, FILTER_VALIDATE_URL)) {
            throw new RuntimeException('error_invalid_url');
        }
        $html = $this->fetchUrl($url);
        return $this->htmlToText($html);
    }

    /**
     * 🔐 SECURITY FIX (C6) — حماية SSRF
     * هل الهدف عنوان داخلي/محجوز؟ نمنع: localhost، الشبكات الخاصة
     * (10/8، 172.16/12، 192.168/16)، link-local (169.254/16 — يشمل
     * metadata السحابي 169.254.169.254)، loopback، 0.0.0.0، IPv6 المحلي.
     */
    private function isPrivateTarget(string $host): bool
    {
        $host = trim(strtolower($host));
        $endsLocal = ($host === '' || $host === 'localhost'
            || substr($host, -10) === '.localhost'
            || substr($host, -6) === '.local'
            || substr($host, -9) === '.internal');
        if ($endsLocal) {
            return true;
        }
        // صيغ IP مخفية (decimal/hex/octal) — نحللها إن كانت عنواناً
        $ip = filter_var($host, FILTER_VALIDATE_IP) ? $host : @gethostbyname($host);
        if ($ip === $host && !filter_var($host, FILTER_VALIDATE_IP)) {
            return true; // فشل تحليل النطاق — نرفض بدل المخاطرة
        }
        if (!filter_var($ip, FILTER_VALIDATE_IP)) {
            return true;
        }
        return (bool) (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false);
    }

    /**
     * جلب محتوى URL بأمان:
     *   - http/https فقط (منع file:// وftp:// وgopher:// ...).
     *   - المنافذ القياسية 80/443 فقط.
     *   - فحص النطاق/عنوان الوجهة قبل الاتصال (منع الوصول للشبكة الداخلية
     *     وقاعدة البيانات والخدمات السحابية metadata).
     *   - إعادة التوجيه تُتبع يدوياً (5 كحد أقصى) مع إعادة فحص كل وجهة —
     *     CURLOPT_FOLLOWLOCATION الأعمى كان يسمح بالالتفاف على الفحص
     *     عبر تحويل من نطاق عام إلى 127.0.0.1.
     *   - TLS مُفعّل بالتحقق الكامل (كان معطلاً).
     */
    private function fetchUrl(string $url): string
    {
        $maxRedirects = 5;
        $currentUrl = $url;

        for ($hop = 0; $hop <= $maxRedirects; $hop++) {
            $parts = parse_url($currentUrl);
            if (!$parts || !isset($parts['scheme'], $parts['host'])) {
                throw new RuntimeException('error_invalid_url');
            }
            $scheme = strtolower($parts['scheme']);
            if ($scheme !== 'http' && $scheme !== 'https') {
                throw new RuntimeException('error_invalid_url');
            }
            $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
            if ($port !== 80 && $port !== 443) {
                throw new RuntimeException('error_invalid_url');
            }
            if ($this->isPrivateTarget($parts['host'])) {
                throw new RuntimeException('error_invalid_url');
            }

            $ch = curl_init($currentUrl);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => false, // نتبع التحويل يدوياً بعد الفحص
                CURLOPT_TIMEOUT        => $this->config['http']['timeout'],
                CURLOPT_CONNECTTIMEOUT => $this->config['http']['connect_timeout'],
                CURLOPT_USERAGENT      => $this->config['http']['user_agent'],
                // TLS كامل: الأصل والمضيف والمراجع — الطلب مصدره مستخدم نهائي
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                CURLOPT_PROTOCOLS      => CURLPROTO_HTTP | CURLPROTO_HTTPS,
                CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            ]);
            $response = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $redirectUrl = curl_getinfo($ch, CURLINFO_REDIRECT_URL);
            $error = curl_error($ch);
            curl_close($ch);

            if ($response === false) {
                throw new RuntimeException('error_api: ' . $error);
            }
            if ($status >= 300 && $status < 400) {
                if ($redirectUrl === '' || $redirectUrl === null) {
                    throw new RuntimeException('error_api: redirect without location');
                }
                $currentUrl = $redirectUrl; // يُفحص من جديد في اللفة التالية
                continue;
            }
            return (string) $response;
        }

        throw new RuntimeException('error_api: too many redirects');
    }

    /**
     * تحويل HTML إلى نص نقي
     */
    private function htmlToText(string $html): string
    {
        // إزالة السكربتات والأنماط
        $html = preg_replace('/<script[^>]*>.*?<\/script>/is', '', $html);
        $html = preg_replace('/<style[^>]*>.*?<\/style>/is', '', $html);
        $html = preg_replace('/<nav[^>]*>.*?<\/nav>/is', '', $html);
        $html = preg_replace('/<footer[^>]*>.*?<\/footer>/is', '', $html);

        // استبدال العناصر بمسافات جديدة
        $html = preg_replace('/<(br|p|div|h[1-6]|li|tr)[^>]*>/i', "\n", $html);
        $html = strip_tags($html);
        $html = html_entity_decode($html, ENT_QUOTES | ENT_HTML5, 'UTF-8');

        return $this->cleanText($html);
    }

    /**
     * تنظيف النص
     */
    private function cleanText(?string $text): string
    {
        // حماية: لو النص null أو فارغ
        if ($text === null || $text === '' || !is_string($text)) {
            return '';
        }

        // إزالة الباينات غير القابلة للطباعة (شائع في PDF المستخرج)
        $cleaned = @preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $text);
        if ($cleaned !== null) $text = $cleaned;

        // إصلاح ترميز UTF-8 غير الصالح
        if (function_exists('mb_convert_encoding')) {
            $converted = @mb_convert_encoding($text, 'UTF-8', 'UTF-8');
            if ($converted !== false && $converted !== null) $text = $converted;
        }

        // إزالة المسافات الزائدة
        $cleaned = @preg_replace('/[ \t]+/', ' ', $text);
        if ($cleaned !== null) $text = $cleaned;
        // تحويل الأسطر المتعددة إلى سطر واحد
        $cleaned = @preg_replace('/\n{3,}/', "\n\n", $text);
        if ($cleaned !== null) $text = $cleaned;
        // إزالة المسافات في بداية ونهاية الأسطر
        $cleaned = @preg_replace('/^[ \t]+|[ \t]+$/m', '', $text);
        if ($cleaned !== null) $text = $cleaned;
        // تطبيع اليونيكود
        if (class_exists('Normalizer')) {
            $normalized = @\Normalizer::normalize($text, \Normalizer::FORM_C);
            if ($normalized !== false && $normalized !== null) $text = $normalized;
        }
        return is_string($text) ? trim($text) : '';
    }
}
