<?php
/**
 * محرك كشف الانتحال المحسّن - Enhanced Plagiarism Detection Engine
 *
 * الميزات الجديدة:
 * - فحص متوازي (cURL multi) عبر جميع المصادر والقطع
 * - استخراج الكلمات المفتاحية (TF-IDF top-k) بدل أول 12 كلمة
 * - استخراج DOI والتحقق منه مباشرة عبر Crossref
 * - تقييم ثقة (confidence) منفصل عن similarity
 * - تتبع المصادر المتعددة: لو نفس النص ظهر في 2+ مصادر = bonus
 * - تقسيم أكثر دقة (6 جمل بدل 12) لزيادة الدقة
 * - تطبيع أقوى (stemming, stop words موسعة)
 *
 * @author  Scientific Plagiarism Checker
 * @version 2.0
 */

declare(strict_types=1);

require_once __DIR__ . '/sources/base.php';
require_once __DIR__ . '/sources/crossref.php';
require_once __DIR__ . '/sources/openalex.php';
require_once __DIR__ . '/sources/semantic-scholar.php';
require_once __DIR__ . '/sources/pubmed.php';
require_once __DIR__ . '/sources/doaj.php';
require_once __DIR__ . '/sources/google-scholar.php';
require_once __DIR__ . '/keyword-extractor.php';
require_once __DIR__ . '/doi-extractor.php';

class PlagiarismChecker
{
    private array $config;
    private Similarity $similarity;
    private KeywordExtractor $keywordExtractor;
    private DoiExtractor $doiExtractor;
    private array $sources = [];
    private array $sourcesSupportingBatch = ['crossref', 'openalex', 'semantic_scholar'];
    private float $startTime;
    private array $sourceMap = [
        'crossref'         => CrossrefSource::class,
        'openalex'         => OpenAlexSource::class,
        'semantic_scholar' => SemanticScholarSource::class,
        'pubmed'           => PubMedSource::class,
        'doaj'             => DoajSource::class,
        'google_scholar'   => GoogleScholarSource::class,
    ];

    public function __construct(array $config)
    {
        // دمج الأوزان الجديدة مع similarity
        $this->config = $config;
        $this->similarity = new Similarity(
            $config['plagiarism']['ngram_size'] ?? 3,
            $config['plagiarism']['weights'] ?? [],
            $config['plagiarism']['bm25'] ?? []
        );
        $this->keywordExtractor = new KeywordExtractor($this->similarity, $config);
        $this->doiExtractor = new DoiExtractor($config);
        $this->startTime = microtime(true);

        // تحميل المصادر المفعلة فقط (المفعّلة في config['sources'])
        foreach ($config['sources'] as $name => $enabled) {
            if ($enabled && isset($this->sourceMap[$name])) {
                $this->sources[$name] = new $this->sourceMap[$name]($config);
            }
        }
    }

    /**
     * استبعاد قسم المراجع من النص
     * - يقطع النص عند بداية قسم المراجع
     * - يُستخدم عندما يكون exclude_references.enabled = true
     */
    private function excludeReferencesSection(string $text): string
    {
        $excludeConfig = $this->config['plagiarism']['exclude_references'] ?? null;
        if (!$excludeConfig || empty($excludeConfig['enabled'])) {
            return $text;
        }

        $patterns = $excludeConfig['reference_section_patterns'] ?? [];
        foreach ($patterns as $pattern) {
            // البحث عن أول ظهور لعنوان قسم المراجع
            if (preg_match($pattern, $text, $m, PREG_OFFSET_CAPTURE)) {
                // اقطع النص عند بداية قسم المراجع
                $cutPos = $m[0][1];
                if ($cutPos > 0 && $cutPos < strlen($text)) {
                    $before = substr($text, 0, $cutPos);
                    // تأكد أن النص المتبقي ليس قصيراً جداً
                    if (strlen(trim($before)) >= 200) {
                        return trim($before);
                    }
                }
            }
        }
        return $text;
    }

    /**
     * تطبيق إعدادات ديناميكية (مثلاً من الفورم)
     * - يمكن تمرير sources: ['crossref' => true, 'openalex' => false, ...]
     * - أو date_filter: ['enabled' => true, 'date_from' => '2020-01-01', 'date_to' => '2021-12-31']
     * - أو exclude_references: true/false
     */
    public function applyRuntimeSettings(array $settings): void
    {
        // تحديث المصادر المفعّلة
        if (!empty($settings['sources']) && is_array($settings['sources'])) {
            $this->sources = [];
            foreach ($settings['sources'] as $name => $enabled) {
                if ($enabled && isset($this->sourceMap[$name])) {
                    $this->config['sources'][$name] = true;
                    $this->sources[$name] = new $this->sourceMap[$name]($this->config);
                } else {
                    $this->config['sources'][$name] = false;
                }
            }
        }

        // تحديث فلتر التاريخ
        if (isset($settings['date_filter'])) {
            $this->config['date_filter'] = array_merge(
                $this->config['date_filter'] ?? [],
                $settings['date_filter']
            );
            foreach ($this->sources as $name => $source) {
                $this->sources[$name] = new $this->sourceMap[$name]($this->config);
            }
        }

        // تحديث خيار استبعاد المراجع
        if (isset($settings['exclude_references'])) {
            if (!isset($this->config['plagiarism']['exclude_references'])) {
                $this->config['plagiarism']['exclude_references'] = ['enabled' => false];
            }
            $this->config['plagiarism']['exclude_references']['enabled'] = (bool) $settings['exclude_references'];
        }

        // تحديث عدد الكلمات في الجملة (chunk_words)
        if (isset($settings['chunk_words'])) {
            $cw = (int) $settings['chunk_words'];
            // الحد الأدنى 3، الأقصى 8
            $cw = max(3, min(8, $cw));
            $this->config['plagiarism']['chunk_words'] = $cw;
        }
    }

    /**
     * فحص النص بشكل كامل
     */
    public function check(string $text): array
    {
        $this->startTime = microtime(true);
        $text = trim($text);
        if (strlen($text) < $this->config['plagiarism']['min_chunk_length']) {
            return [
                'success' => false,
                'error'   => 'error_no_text',
            ];
        }

        // استبعاد قسم المراجع (إن كان مفعّلاً)
        $excludeRefsEnabled = $this->config['plagiarism']['exclude_references']['enabled'] ?? false;
        $originalTextLength = strlen($text);
        $text = $this->excludeReferencesSection($text);
        $excludedLength = $originalTextLength - strlen($text);
        $excludedReferences = $excludedLength > 0;

        // فحص جودة النص - لو معظمه باينات، نحاول تنظيفه أو نُخبر المستخدم
        $nonPrintable = @preg_match_all('/[\x00-\x08\x0E-\x1F\x7F]/', $text, $m);
        $totalChars = strlen($text);
        if ($totalChars > 0 && $nonPrintable !== false && ($nonPrintable / $totalChars) > 0.20) {
            // النص يحوي نسبة عالية من الباينات - نحاول تنظيفه
            $cleanedText = $this->sanitizeBinaryText($text);
            if (strlen($cleanedText) < $this->config['plagiarism']['min_chunk_length']) {
                return [
                    'success' => false,
                    'error'   => 'error_no_text',
                    'message' => 'Text appears to be binary or corrupted (likely PDF extraction failed). Try a different PDF or use text input instead.',
                ];
            }
            // استخدم النص المنظف
            $text = $cleanedText;
        }

        // 1) استخراج DOIs من النص كله (للتحقق المباشر)
        $doiMatches = [];
        if ($this->config['plagiarism']['doi_extraction']['enabled'] ?? true) {
            $dois = $this->doiExtractor->extract($text);
            if (!empty($dois)) {
                $verified = $this->doiExtractor->verifyBatch($dois);
                foreach ($verified as $v) {
                    if ($v['valid'] && !empty($v['metadata'])) {
                        $m = $v['metadata'];
                        $m['similarity'] = 1.0;
                        $m['similarity_percent'] = 100.0;
                        $m['classification'] = 'high';
                        $m['confidence'] = 1.0;
                        $m['match_type'] = 'doi_direct';
                        $m['original_doi'] = $v['doi'];
                        $doiMatches[] = $m;
                    }
                }
            }
        }

        // 2) تقسيم النص إلى قطع (chunks) - أصغر للدقة
        $chunks = $this->splitIntoChunks($text);
        $chunksToCheck = array_slice($chunks, 0, $this->config['plagiarism']['max_chunks_per_doc']);

        // 3) بناء corpus stats لـ IDF
        $chunkTexts = array_column($chunksToCheck, 'text');
        $this->keywordExtractor->buildCorpus($chunkTexts);

        // 4) استخراج الكلمات المفتاحية لكل قطعة
        $chunkQueries = [];
        foreach ($chunksToCheck as $idx => $chunk) {
            $extracted = $this->keywordExtractor->extractFromChunk($chunk['text']);
            $chunkQueries[$idx] = $extracted;
        }

        // 5) فحص متوازي لكل قطعة (يستخدم searchBatch في كل مصدر)
        $chunkResults = [];
        $allMatches = [];
        $sourcesUsed = [];

        foreach ($chunksToCheck as $idx => $chunk) {
            $extracted = $chunkQueries[$idx];
            $chunkRes = $this->checkChunkParallel($chunk['text'], $extracted);
            $chunkRes['chunk_index'] = $idx;
            $chunkRes['chunk_text'] = $chunk['text'];
            $chunkRes['chunk_preview'] = $this->preview($chunk['text'], 120);
            $chunkRes['sentences'] = $chunk['sentences'];
            $chunkRes['keywords'] = $extracted['keywords'];
            $chunkRes['phrases'] = $extracted['phrases'];
            $chunkResults[] = $chunkRes;

            if (!empty($chunkRes['matches'])) {
                foreach ($chunkRes['matches'] as $match) {
                    $allMatches[] = $match;
                    $sourcesUsed[$match['source']] = ($sourcesUsed[$match['source']] ?? 0) + 1;
                }
            }
        }

        // 6) إضافة DOI matches (مطابقات مباشرة عبر DOI)
        foreach ($doiMatches as $doiMatch) {
            $allMatches[] = $doiMatch;
            $sourcesUsed[$doiMatch['source']] = ($sourcesUsed[$doiMatch['source']] ?? 0) + 1;
        }

        // 7) حساب confidence score لكل match
        $allMatches = $this->applyConfidenceScores($allMatches);

        // 8) حساب النسبة الإجمالية (مع مراعاة confidence)
        $overallScore = $this->calculateOverallScore($chunkResults, $doiMatches, count($chunksToCheck));

        // 9) تجميع النتائج
        $processingTime = round(microtime(true) - $this->startTime, 2);
        $matchedChunksCount = count(array_filter($chunkResults, fn($c) => !empty($c['matches'])));

        return [
            'success'         => true,
            'overall_score'   => $overallScore,
            'overall_percent' => round($overallScore * 100, 2),
            'classification'  => Similarity::classifyOverall($overallScore),
            'applied_settings' => [
                'sources'     => array_keys($this->sources),
                'date_filter' => $this->config['date_filter'] ?? ['enabled' => false],
                'exclude_references' => $excludedReferences,
                'excluded_chars' => $excludedLength,
                'chunk_words' => $this->config['plagiarism']['chunk_words'] ?? 6,
                'chunking_mode' => isset($this->config['plagiarism']['chunk_words']) ? 'words' : 'sentences',
            ],
            'stats' => [
                'total_words'        => (function() use ($text) { preg_match_all('/[\\p{L}\\p{N}]+/u', $text, $__m); return count($__m[0]); })(),
                'total_chars'        => function_exists('mb_strlen') ? mb_strlen($text, 'UTF-8') : strlen($text),
                'original_chars'     => $originalTextLength,
                'excluded_chars'     => $excludedLength,
                'total_chunks'       => count($chunksToCheck),
                'matched_chunks'    => $matchedChunksCount,
                'unique_chunks'      => count($chunksToCheck) - $matchedChunksCount,
                'sources_used'       => array_keys($sourcesUsed),
                'sources_count'      => count($sourcesUsed),
                'total_matches'      => count($allMatches),
                'doi_matches'        => count($doiMatches),
                'processing_time_sec'=> $processingTime,
                'sources_distribution' => $sourcesUsed,
            ],
            'chunks'          => $chunkResults,
            'doi_matches'     => $doiMatches,
            'top_matches'     => $this->rankMatches($allMatches),
        ];
    }

    /**
     * فحص قطعة واحدة بشكل متوازي عبر جميع المصادر
     */
    private function checkChunkParallel(string $chunkText, array $extracted): array
    {
        $matches = [];
        $bestScore = 0.0;
        $resultsPerSource = $this->config['plagiarism']['results_per_source'];
        $threshold = $this->config['plagiarism']['similarity_threshold'];

        // الاستعلام الأساسي: أهم الكلمات المفتاحية فقط
        // (phrase matching معطّل افتراضياً للأداء - يستهلك طلبات إضافية)
        $query = $extracted['query'] ?? '';

        // التحقق من الوقت الكلي المتبقي - لو قارب على 240 ثانية، توقف
        $elapsed = microtime(true) - $this->startTime;
        if ($elapsed > 240) {
            return [
                'matches'       => [],
                'matches_count' => 0,
                'best_score'    => 0.0,
                'best_percent'  => 0.0,
                'is_plagiarized'=> false,
                'skipped'       => true,
                'skip_reason'   => 'time_limit',
            ];
        }

        foreach ($this->sources as $name => $source) {
            try {
                if (in_array($name, $this->sourcesSupportingBatch, true) && method_exists($source, 'searchBatch')) {
                    // فحص متوازي - استعلام واحد فقط (keywords)
                    $batchResults = $source->searchBatch([$query], $resultsPerSource);
                    $results = $batchResults[$query] ?? [];
                } else {
                    // فحص تسلسلي (للمصادر التي لا تدعم batch)
                    $results = $source->search($query, $resultsPerSource);
                }

                // تحليل النتائج
                foreach ($results as $result) {
                    $referenceText = trim(($result['title'] ?? '') . ' ' . ($result['abstract'] ?? ''));
                    $refLen = function_exists('mb_strlen') ? mb_strlen($referenceText) : strlen($referenceText);
                    if ($refLen < 20) continue;

                    $score = $this->similarity->compute($chunkText, $referenceText);

                    // bonus لو العنوان نفسه متطابق بشكل كبير
                    $titleScore = !empty($result['title'])
                        ? $this->similarity->compute($chunkText, $result['title']) * 0.3
                        : 0;
                    $finalScore = min(1.0, $score + $titleScore);

                    if ($finalScore >= $threshold) {
                        $matches[] = [
                            'source'      => $name,
                            'title'       => $result['title'] ?? '',
                            'authors'     => $result['authors'] ?? [],
                            'year'        => $result['year'] ?? '',
                            'doi'         => $result['doi'] ?? '',
                            'journal'     => $result['journal'] ?? '',
                            'url'         => $result['url'] ?? '',
                            'abstract'    => $result['abstract'] ?? '',
                            'similarity'  => $finalScore,
                            'similarity_percent' => round($finalScore * 100, 2),
                            'classification' => Similarity::classify($finalScore),
                            'match_type'  => 'text_similarity',
                        ];
                        if ($finalScore > $bestScore) $bestScore = $finalScore;
                    }
                }
            } catch (Throwable $e) {
                continue;
            }
        }

        // ترتيب المتطابقات
        usort($matches, fn($a, $b) => $b['similarity'] <=> $a['similarity']);
        $matches = array_slice($matches, 0, 10);

        return [
            'matches'        => $matches,
            'matches_count'  => count($matches),
            'best_score'     => $bestScore,
            'best_percent'   => round($bestScore * 100, 2),
            'is_plagiarized' => !empty($matches),
        ];
    }

    /**
     * دمج نتائج بحث متعدد (keywords + phrases) - إزالة التكرار
     */
    private function mergeBatchResults(array $batchResults, array $queries): array
    {
        $merged = [];
        $seen = [];
        foreach ($batchResults as $results) {
            foreach ($results as $r) {
                $key = ($r['doi'] ?? '') ?: ($r['url'] ?? '') ?: md5($r['title'] ?? '');
                if (isset($seen[$key])) continue;
                $seen[$key] = true;
                $merged[] = $r;
            }
        }
        return $merged;
    }

    /**
     * تطبيق confidence scoring على المتطابقات
     * - bonus لو ظهر في مصدرين+
     * - bonus لو similarity عالية
     * - bonus لو العنوان متطابق
     */
    private function applyConfidenceScores(array $matches): array
    {
        // تتبع عدد مرات ظهور كل عمل (حسب DOI/URL)
        $occurrences = [];
        foreach ($matches as $m) {
            $key = ($m['doi'] ?? '') ?: ($m['url'] ?? '') ?: md5($m['title'] ?? '');
            $occurrences[$key] = ($occurrences[$key] ?? 0) + 1;
        }

        $conf = $this->config['plagiarism']['confidence'] ?? [];
        $multiBonus = $conf['multi_source_bonus'] ?? 0.15;
        $highBonus = $conf['high_score_bonus'] ?? 0.20;

        foreach ($matches as &$m) {
            $key = ($m['doi'] ?? '') ?: ($m['url'] ?? '') ?: md5($m['title'] ?? '');
            $occurrenceCount = $occurrences[$key] ?? 1;

            $confidence = $m['similarity'] ?? 0;

            // bonus لو ظهر في 2+ مصادر
            if ($occurrenceCount >= 2) {
                $confidence += $multiBonus * ($occurrenceCount - 1);
            }

            // bonus لو similarity عالية جداً
            if (($m['similarity'] ?? 0) >= 0.50) {
                $confidence += $highBonus;
            }

            // bonus لو DOI match مباشر
            if (($m['match_type'] ?? '') === 'doi_direct') {
                $confidence = 1.0;
            }

            $m['confidence'] = round(min(1.0, $confidence), 3);
            $m['confidence_percent'] = round($m['confidence'] * 100, 1);
            $m['source_count'] = $occurrenceCount;
        }
        return $matches;
    }

    /**
     * حساب النسبة الإجمالية بطريقة موزونة
     * - 70% من similarity scores
     * - 30% من confidence scores
     * - يأخذ المتوسط المرجّح للقطع المطابقة
     * - مطابقات DOI لها حد أقصى للمساهمة (لتفادي نسبة 100% بسبب المراجع)
     */
    private function calculateOverallScore(array $chunkResults, array $doiMatches, int $totalChunks): float
    {
        if ($totalChunks === 0) return 0.0;

        $matchedChunks = array_filter($chunkResults, fn($c) => !empty($c['matches']));
        if (empty($matchedChunks) && empty($doiMatches)) return 0.0;

        $similaritySum = 0.0;
        $confidenceSum = 0.0;

        foreach ($matchedChunks as $chunk) {
            $similaritySum += $chunk['best_score'];
            $maxConf = 0;
            foreach ($chunk['matches'] as $m) {
                if (($m['confidence'] ?? 0) > $maxConf) $maxConf = $m['confidence'];
            }
            $confidenceSum += $maxConf;
        }

        // مطابقات DOI: مساهمة محدودة بدل 100% لكل واحدة
        // - حتى لو كان 50 DOI، النسبة لا تتخطى الحد الأقصى
        $doiConfig = $this->config['plagiarism']['exclude_references'] ?? [];
        $doiMaxContribution = $doiConfig['doi_match_max_contribution'] ?? 0.05;
        $doiWeight = $doiConfig['doi_match_weight'] ?? 0.01;

        if (!empty($doiMatches)) {
            $doiContribution = count($doiMatches) * $doiWeight;
            $doiContribution = min($doiContribution, $doiMaxContribution);
            $similaritySum += $doiContribution;
            $confidenceSum += $doiContribution;
        }

        // متوسط موزون: 70% similarity + 30% confidence
        $avgSim = $similaritySum / $totalChunks;
        $avgConf = $confidenceSum / $totalChunks;
        $overall = 0.7 * $avgSim + 0.3 * $avgConf;

        return min(1.0, max(0.0, $overall));
    }

    /**
     * تقسيم النص إلى قطع (chunks) - أصغر وأدق
     */
    private function splitIntoChunks(string $text): array
    {
        // حماية: لو النص فارغ أو binary، نعالجه
        if (empty($text) || strlen($text) < 5) {
            return [];
        }

        // حماية: لو النص يحوي نسبة عالية من باينات غير قابلة للقراءة، نحاول تطبيعه
        $nonPrintable = @preg_match_all('/[\x00-\x08\x0E-\x1F\x7F]/', $text, $m);
        $totalChars = strlen($text);
        if ($totalChars > 0 && $nonPrintable !== false && ($nonPrintable / $totalChars) > 0.20) {
            $text = $this->sanitizeBinaryText($text);
            if (empty($text) || strlen($text) < 5) {
                return [];
            }
        }

        // التحقق من وضع التقسيم: chunk_words (تقسيم حسب عدد الكلمات) أو chunk_size (تقسيم حسب عدد الجمل)
        $chunkWords = $this->config['plagiarism']['chunk_words'] ?? null;
        if (!empty($chunkWords) && $chunkWords >= 3 && $chunkWords <= 8) {
            // وضع جديد: تقسيم حسب عدد الكلمات
            return $this->splitIntoChunksByWords($text, $chunkWords);
        }

        // وضع أصلي: تقسيم حسب عدد الجمل
        return $this->splitIntoChunksBySentences($text);
    }

    /**
     * تقسيم النص إلى قطع حسب عدد الكلمات (3-8 كلمات لكل قطعة)
     * - يستخدم نافذة منزلقة (sliding window) من N كلمات
     * - كل قطعة = N كلمات، يبدأ من بداية كل جملة
     */
    private function splitIntoChunksByWords(string $text, int $wordsPerChunk): array
    {
        $minChunkLen = $this->config['plagiarism']['min_chunk_length'];

        // تنظيف النص من الباينات
        $text = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $text);
        if (!is_string($text) || empty($text)) return [];

        // تطبيع المسافات
        $text = preg_replace('/\s+/u', ' ', $text);
        if (!is_string($text) || empty($text)) return [];

        // تقسيم إلى جمل أولاً
        $sentences = @preg_split('/(?<=[.!?؟۔])\s+/u', $text);
        if ($sentences === false || empty($sentences)) {
            $sentences = [$text];
        }

        $chunks = [];
        $chunkIndex = 0;
        $maxChunks = $this->config['plagiarism']['max_chunks_per_doc'];

        foreach ($sentences as $sentence) {
            $sentence = is_string($sentence) ? trim($sentence) : '';
            if (empty($sentence)) continue;

            // إزالة الباينات من الجملة
            $sentence = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $sentence);
            if (!is_string($sentence) || empty($sentence)) continue;

            // تقسيم الجملة إلى كلمات
            $tokens = preg_split('/\s+/u', $sentence, -1, PREG_SPLIT_NO_EMPTY);
            if (!is_array($tokens) || empty($tokens)) continue;

            $tokenCount = count($tokens);

            // لو الجملة أقصر من $wordsPerChunk، استخدمها كقطعة كاملة
            if ($tokenCount <= $wordsPerChunk) {
                $chunkLen = function_exists('mb_strlen') ? mb_strlen($sentence) : strlen($sentence);
                if ($chunkLen >= $minChunkLen) {
                    $chunks[] = [
                        'text' => $sentence,
                        'sentences' => [$sentence],
                    ];
                    $chunkIndex++;
                    if ($chunkIndex >= $maxChunks) break;
                }
                continue;
            }

            // نافذة منزلقة: نأخذ قطعاً من $wordsPerChunk كلمات
            // مع تداخل بنسبة 50% لتغطية أفضل
            $step = max(1, (int)($wordsPerChunk / 2));  // خطوة 3 لو words=6
            for ($i = 0; $i < $tokenCount; $i += $step) {
                $chunkTokens = array_slice($tokens, $i, $wordsPerChunk);
                if (count($chunkTokens) < 3) break;  // لا قطع أقصر من 3 كلمات
                $chunkText = implode(' ', $chunkTokens);
                $chunkLen = function_exists('mb_strlen') ? mb_strlen($chunkText) : strlen($chunkText);
                if ($chunkLen >= $minChunkLen) {
                    $chunks[] = [
                        'text' => $chunkText,
                        'sentences' => [$chunkText],
                    ];
                    $chunkIndex++;
                    if ($chunkIndex >= $maxChunks) break 2;
                }
            }
        }
        return $chunks;
    }

    /**
     * تقسيم النص إلى قطع حسب عدد الجمل (الطريقة الأصلية)
     */
    private function splitIntoChunksBySentences(string $text): array
    {
        // تقسيم إلى جمل - يدعم العربية والإنجليزية
        $sentences = @preg_split('/(?<=[.!?؟۔])\s+(?=[A-Z0-9"\'«])|(?<=[.!?؟۔])\s+(?=\S)/u', $text);

        // حماية: لو فشل preg_split (يعيد false)، نستخدم تقسيم بسيط
        if ($sentences === false) {
            $sentences = preg_split('/\.\s+|\!\s+|\?\s+/u', $text);
            if ($sentences === false) {
                $sentences = [$text];
            }
        }

        // تنظيف الجمل
        $sentences = array_values(array_filter(array_map(function($s) {
            $s = is_string($s) ? trim($s) : '';
            $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $s);
            $s = trim($s);
            return $s;
        }, $sentences), function($s) {
            $len = function_exists('mb_strlen') ? mb_strlen($s) : strlen($s);
            return $len >= 10;
        }));

        if (empty($sentences)) {
            $cleanText = $this->sanitizeBinaryText($text);
            if (!empty($cleanText)) {
                $sentences = [substr($cleanText, 0, 1000)];
            } else {
                return [];
            }
        }

        $chunkSize = $this->config['plagiarism']['chunk_size'];
        $minChunkLen = $this->config['plagiarism']['min_chunk_length'];
        $chunks = [];
        $currentSentences = [];
        $currentLength = 0;

        foreach ($sentences as $sentence) {
            $currentSentences[] = $sentence;
            $currentLength += function_exists('mb_strlen') ? mb_strlen($sentence) : strlen($sentence);
            if (count($currentSentences) >= $chunkSize || $currentLength >= 500) {
                $chunkText = implode(' ', $currentSentences);
                $chunkLen = function_exists('mb_strlen') ? mb_strlen($chunkText) : strlen($chunkText);
                if ($chunkLen >= $minChunkLen) {
                    $chunks[] = [
                        'text'      => $chunkText,
                        'sentences' => $currentSentences,
                    ];
                }
                $currentSentences = [];
                $currentLength = 0;
            }
        }
        if (!empty($currentSentences)) {
            $chunkText = implode(' ', $currentSentences);
            $chunkLen = function_exists('mb_strlen') ? mb_strlen($chunkText) : strlen($chunkText);
            if ($chunkLen >= $minChunkLen) {
                $chunks[] = [
                    'text'      => $chunkText,
                    'sentences' => $currentSentences,
                ];
            } elseif (!empty($chunks)) {
                $lastIdx = count($chunks) - 1;
                $chunks[$lastIdx]['text'] .= ' ' . $chunkText;
                $chunks[$lastIdx]['sentences'] = array_merge($chunks[$lastIdx]['sentences'], $currentSentences);
            }
        }
        return $chunks;
    }

    /**
     * تنظيف النص من الباينات والرموز غير القابلة للقراءة
     * - يستخدم عندما يكون النص غالباً باينات (فشل استخراج النص من PDF)
     */
    private function sanitizeBinaryText(string $text): string
    {
        // إزالة الباينات غير القابلة للطباعة
        $text = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $text);

        // فك تشفير UTF-8 غير الصالح
        // mb_convert_encoding مع //IGNORE يزيل الباينات الفاسدة
        if (function_exists('mb_convert_encoding')) {
            $converted = @mb_convert_encoding($text, 'UTF-8', 'UTF-8');
            if ($converted !== false) {
                $text = $converted;
            }
        }

        // إزالة تسلسلات التحكم الطويلة (مثل \x12\x03\x80\x12)
        $text = preg_replace('/[\x80-\xFF]{4,}/u', ' ', $text);

        // تطبيع المسافات
        $text = preg_replace('/\s+/', ' ', $text);
        $text = trim($text);

        // لو بعد التنظيف النص قصير جداً → غير قابل للاستخدام
        if (function_exists('mb_strlen')) {
            if (mb_strlen($text) < 20) return '';
        } else {
            if (strlen($text) < 20) return '';
        }

        // التحقق من نسبة الحروف القابلة للقراءة
        // لو أقل من 50% من النص حروف/أرقام → غير قابل للاستخدام
        if (function_exists('mb_strlen')) {
            $total = mb_strlen($text);
            $readable = preg_match_all('/[\p{L}\p{N}\s]/u', $text);
            if ($total > 0 && ($readable / $total) < 0.50) {
                return ''; // النص معظمه رموز غير قابلة للقراءة
            }
        }

        return $text;
    }

    /**
     * معاينة قصيرة من النص
     */
    private function preview(string $text, int $len = 120): string
    {
        $text = trim($text);
        $textLen = function_exists('mb_strlen') ? mb_strlen($text) : strlen($text);
        if ($textLen <= $len) return $text;
        return (function_exists('mb_substr') ? mb_substr($text, 0, $len) : substr($text, 0, $len)) . '...';
    }

    /**
     * ترتيب المتطابقات عبر جميع القطع (حسب confidence + similarity)
     */
    private function rankMatches(array $matches): array
    {
        if (empty($matches)) return [];

        // ترتيب: أولاً confidence ثم similarity
        usort($matches, function($a, $b) {
            $c = ($b['confidence'] ?? 0) <=> ($a['confidence'] ?? 0);
            if ($c !== 0) return $c;
            return ($b['similarity'] ?? 0) <=> ($a['similarity'] ?? 0);
        });

        // إزالة التكرار حسب DOI/URL
        $unique = [];
        $seen = [];
        foreach ($matches as $m) {
            $key = ($m['doi'] ?? '') ?: ($m['url'] ?? '') ?: md5($m['title'] ?? '');
            if (isset($seen[$key])) continue;
            $seen[$key] = true;
            $unique[] = $m;
        }
        return array_slice($unique, 0, 25);
    }

    /**
     * قائمة المصادر المفعلة
     */
    public function getEnabledSources(): array
    {
        return array_keys($this->sources);
    }
}
