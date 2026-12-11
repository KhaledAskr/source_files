<?php
/**
 * OCR Service - استخراج النص من الصور و PDFs الممسوحة ضوئياً
 * 
 * Uses Tesseract OCR (if available) or fallback to OCR.space API (free)
 * 
 * Usage:
 * $ocr = new OCRService($config);
 * $text = $ocr->extractText($filePath);
 */

declare(strict_types=1);

class OCRService
{
    private array $config;
    private string $tempDir;

    // OCR.space API (free tier: 25,000 requests/month)
    private string $ocrSpaceApiUrl = 'https://api.ocr.space/parse/image';

    public function __construct(array $config)
    {
        $this->config = $config;
        $this->tempDir = sys_get_temp_dir();
    }

    /**
     * Extract text from a PDF/image file using OCR
     * 
     * @param string $filePath Path to the file
     * @return array ['success' => bool, 'text' => string, 'method' => string]
     */
    public function extractText(string $filePath): array
    {
        $methods = [];

        // Method 1: Try Tesseract (local, fastest)
        if ($this->isTesseractAvailable()) {
            $result = $this->extractWithTesseract($filePath);
            if ($result['success']) {
                $result['method'] = 'tesseract';
                return $result;
            }
            $methods[] = 'tesseract: ' . ($result['error'] ?? 'failed');
        }

        // Method 2: Try OCR.space API (free, cloud-based)
        $ocrApiKey = $this->config['api_keys']['ocr_space'] ?? '';
        if (!empty($ocrApiKey)) {
            $result = $this->extractWithOcrSpace($filePath, $ocrApiKey);
            if ($result['success']) {
                $result['method'] = 'ocr_space';
                return $result;
            }
            $methods[] = 'ocr_space: ' . ($result['error'] ?? 'failed');
        }

        // Method 3: Convert PDF pages to images then OCR (requires Imagick + Tesseract)
        if ($this->isTesseractAvailable() && extension_loaded('imagick')) {
            $result = $this->extractPdfWithImagick($filePath);
            if ($result['success']) {
                $result['method'] = 'imagick_tesseract';
                return $result;
            }
            $methods[] = 'imagick_tesseract: ' . ($result['error'] ?? 'failed');
        }

        return [
            'success' => false,
            'text' => '',
            'method' => 'none',
            'error' => 'All OCR methods failed: ' . implode(' | ', $methods),
        ];
    }

    /**
     * Check if Tesseract is available
     */
    private function isTesseractAvailable(): bool
    {
        $output = [];
        $returnCode = 0;
        @exec("tesseract --version 2>&1", $output, $returnCode);
        return $returnCode === 0 && !empty($output);
    }

    /**
     * Extract text using Tesseract OCR
     */
    private function extractWithTesseract(string $filePath): array
    {
        $outputFile = $this->tempDir . '/ocr_' . uniqid();
        $lang = 'eng+ara'; // English + Arabic

        $cmd = "tesseract " . escapeshellarg($filePath) . " " . escapeshellarg($outputFile) . " -l " . $lang . " 2>&1";
        @exec($cmd, $output, $returnCode);

        if ($returnCode !== 0) {
            return ['success' => false, 'error' => 'Tesseract failed: ' . implode(' ', $output)];
        }

        $textFile = $outputFile . '.txt';
        if (!file_exists($textFile)) {
            return ['success' => false, 'error' => 'Output file not created'];
        }

        $text = (string) file_get_contents($textFile);
        @unlink($textFile);

        if (strlen(trim($text)) < 10) {
            return ['success' => false, 'error' => 'No text extracted'];
        }

        return ['success' => true, 'text' => $text];
    }

    /**
     * Extract text using OCR.space API (free tier)
     */
    private function extractWithOcrSpace(string $filePath, string $apiKey): array
    {
        $mimeType = mime_content_type($filePath);
        $fileName = basename($filePath);

        $ch = curl_init();
        curl_setopt_array($ch, [
            CURLOPT_URL => $this->ocrSpaceApiUrl,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_TIMEOUT => 60,
            CURLOPT_POSTFIELDS => [
                'file' => new CURLFile($filePath, $mimeType, $fileName),
                'apikey' => $apiKey,
                'language' => 'eng,ara',
                'isOverlayRequired' => 'false',
                'scale' => 'true',
                'isTable' => 'true',
            ],
        ]);

        $response = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);

        if ($response === false) {
            return ['success' => false, 'error' => 'CURL: ' . $error];
        }

        $data = json_decode((string) $response, true);
        if (!$data || !isset($data['ParsedResults'][0]['ParsedText'])) {
            return ['success' => false, 'error' => 'Invalid API response'];
        }

        $text = $data['ParsedResults'][0]['ParsedText'];
        if (strlen(trim($text)) < 10) {
            return ['success' => false, 'error' => 'No text in OCR response'];
        }

        return ['success' => true, 'text' => $text];
    }

    /**
     * Convert PDF to images using Imagick, then OCR each page
     */
    private function extractPdfWithImagick(string $filePath): array
    {
        try {
            $imagick = new Imagick();
            $imagick->setResolution(300, 300);
            $imagick->readImage($filePath);

            $fullText = '';
            $pages = $imagick->getNumberImages();

            // Limit to first 20 pages for performance
            $maxPages = min($pages, 20);

            for ($i = 0; $i < $maxPages; $i++) {
                $imagick->setIteratorIndex($i);
                $imagePath = $this->tempDir . '/ocr_page_' . $i . '_' . uniqid() . '.png';
                $imagick->writeImage($imagePath);

                $result = $this->extractWithTesseract($imagePath);
                if ($result['success']) {
                    $fullText .= $result['text'] . "\n\n";
                }
                @unlink($imagePath);
            }

            $imagick->clear();
            $imagick->destroy();

            if (strlen(trim($fullText)) < 10) {
                return ['success' => false, 'error' => 'No text extracted from any page'];
            }

            return ['success' => true, 'text' => $fullText];

        } catch (Throwable $e) {
            return ['success' => false, 'error' => 'Imagick: ' . $e->getMessage()];
        }
    }

    /**
     * Check if a PDF is likely scanned (image-based)
     */
    public function isScannedPdf(string $filePath): bool
    {
        $content = @file_get_contents($filePath);
        if ($content === false) return false;

        // Count image objects vs text objects
        $imageCount = preg_match_all('/\/Image\b/', $content);
        $textCount = preg_match_all('/\/Text\b/', $content);

        // If many images and little text, it's likely scanned
        return $imageCount > 5 && $textCount < 3;
    }
}
