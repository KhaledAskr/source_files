<?php
/**
 * خوارزميات التشابه المحسّنة - Advanced Similarity Algorithms
 *
 * - BM25 (Okapi BM25) - معيار الاسترجاع المعلوماتي الذهبي
 * - Cosine Similarity مع TF-IDF
 * - Jaccard N-gram
 * - Phrase matching (subsequence search)
 * - similar_text (PHP built-in)
 * - MinHash للفحص السريع (تقريب LSH)
 * - تطبيع قوي: stemming بسيط، إزالة stop words، تطبيع Unicode
 *
 * @author  Scientific Plagiarism Checker
 * @version 2.0
 */

declare(strict_types=1);

class Similarity
{
    private int $ngramSize;
    private array $weights;
    private array $bm25Params;
    private array $documentFreqs = []; // عدد المستندات التي تحتوي كل كلمة (لـ IDF)
    private int $totalDocuments = 0;

    public function __construct(int $ngramSize = 3, array $weights = [], array $bm25Params = [])
    {
        $this->ngramSize = $ngramSize;
        $this->weights = array_merge([
            'bm25'    => 0.35,
            'jaccard' => 0.25,
            'cosine'  => 0.20,
            'simtext' => 0.15,
            'phrase'  => 0.05,
        ], $weights);
        $this->bm25Params = array_merge(['k1' => 1.5, 'b' => 0.75], $bm25Params);
    }

    /**
     * بناء فهرس المستندات لحساب IDF (يُستدعى قبل الفحص)
     */
    public function buildCorpusStats(array $documents): void
    {
        $this->documentFreqs = [];
        $this->totalDocuments = count($documents);

        foreach ($documents as $doc) {
            $tokens = $this->tokenize($doc);
            $uniqueTokens = array_unique($tokens);
            foreach ($uniqueTokens as $token) {
                $this->documentFreqs[$token] = ($this->documentFreqs[$token] ?? 0) + 1;
            }
        }
    }

    /**
     * درجة التشابه الكلية - مدمجة من 5 خوارزميات
     */
    public function compute(string $text1, string $text2): float
    {
        $text1 = $this->normalize($text1);
        $text2 = $this->normalize($text2);
        if (strlen($text1) < 5 || strlen($text2) < 5) return 0.0;

        // 1) BM25 (35%) - الأقوى
        $bm25 = $this->bm25Score($text1, $text2);

        // 2) Jaccard N-gram (25%)
        $jaccard = $this->jaccardNgram($text1, $text2, $this->ngramSize);

        // 3) Cosine similarity (20%)
        $cosine = $this->cosineSimilarity($text1, $text2);

        // 4) similar_text (15%)
        $simText = 0;
        if (strlen($text1) < 5000 && strlen($text2) < 5000) {
            similar_text($text1, $text2, $percent);
            $simText = $percent / 100;
        } else {
            // تقسيم على أجزاء للنصوص الطويلة
            $simText = $this->similarTextChunked($text1, $text2);
        }

        // 5) Phrase matching (5%) - تطابق العبارات المقطعية
        $phrase = $this->phraseMatchScore($text1, $text2);

        // تطبيق الأوزان
        $combined = $this->weights['bm25']    * $bm25
                   + $this->weights['jaccard'] * $jaccard
                   + $this->weights['cosine']  * $cosine
                   + $this->weights['simtext'] * $simText
                   + $this->weights['phrase']  * $phrase;

        return round(min(1.0, max(0.0, $combined)), 4);
    }

    /**
     * تطبيع النص - إزالة المسافات والرموز وتطبيع عميق
     */
    public function normalize(string $text): string
    {
        // تحويل لأحرف صغيرة
        if (function_exists('mb_strtolower')) {
            $text = mb_strtolower($text, 'UTF-8');
        } else {
            $text = strtolower($text);
        }

        // إزالة HTML
        $text = strip_tags($text);

        // إزالة الأقواس ومحتواها (الاستشهادات مثل [1], (Smith, 2020))
        $text = preg_replace('/\[[^\]]*\]/u', ' ', $text);
        $text = preg_replace('/\([^)]*\)/u', ' ', $text);

        // إزالة علامات الترقيم (مع الحفاظ على الحروف والأرقام)
        $text = preg_replace('/[^\p{L}\p{N}\s]/u', ' ', $text);

        // تطبيع Unicode (NFKC)
        if (class_exists('Normalizer')) {
            $text = \Normalizer::normalize($text, \Normalizer::FORM_KC);
        }

        // تطبيع المسافات
        $text = preg_replace('/\s+/', ' ', $text);

        // Stemming بسيط للإنجليزية (Porter-lite)
        $text = $this->simpleStem($text);

        return trim($text);
    }

    /**
     * Stemming بسيط (Porter-lite) - للإنجليزية فقط
     * يخفف الكلمات إلى الجذر المشترك
     */
    private function simpleStem(string $text): string
    {
        // نطبّق على كلمات إنجليزية فقط (للحفاظ على العربية)
        return preg_replace_callback('/\b([a-zA-Z]+)\b/', function($m) {
            $word = strtolower($m[1]);
            // لاحقات شائعة
            $suffixes = ['ing', 'edly', 'edly', 'ed', 'ly', 'ies', 'ies', 'ied', 'ied',
                         'ies', 'y', 'es', 's', 'ment', 'ness', 'tion', 'sion', 'able', 'ible'];
            foreach ($suffixes as $s) {
                if (strlen($word) > strlen($s) + 2 && substr($word, -strlen($s)) === $s) {
                    return substr($word, 0, -strlen($s));
                }
            }
            return $word;
        }, $text);
    }

    /**
     * تقسيم النص إلى tokens (كلمات) - مع إزالة stop words موسعة
     */
    public function tokenize(string $text): array
    {
        $tokens = preg_split('/\s+/', $text, -1, PREG_SPLIT_NO_EMPTY);
        if (!$tokens) return [];

        $stopwords = self::getStopwords();
        return array_values(array_filter($tokens, function($t) use ($stopwords) {
            $len = function_exists('mb_strlen') ? mb_strlen($t) : strlen($t);
            return $len > 1 && !isset($stopwords[$t]);
        }));
    }

    /**
     * قائمة stop words موسعة (عربي + إنجليزي)
     */
    public static function getStopwords(): array
    {
        $stop = [
            // English
            'the','a','an','is','are','was','were','be','been','being','am',
            'and','or','but','if','then','else','when','where','why','how',
            'in','on','at','to','of','for','with','by','from','as','this','that',
            'these','those','it','its','his','her','their','our','your','my',
            'has','have','had','do','does','did','will','would','can','could',
            'should','may','might','must','shall','not','no','yes','so','too','very',
            'i','you','he','she','we','they','me','him','us','them',
            'about','than','also','just','only','such','some','any','all','each',
            'every','most','other','more','less','many','much','few','several',
            // Arabic stop words
            'في','من','على','إلى','عن','أن','إن','كان','كانت','يكون','تكون',
            'هذا','هذه','ذلك','تلك','هؤلاء','الذين','التي','الذي','اللتان','اللذان',
            'و','أو','ثم','حتى','لكن','بل','إلا','لا','نعم','كلا','بلى',
            'هو','هي','هم','هن','أنا','نحن','انت','أنت','أنتم','هما',
            'التي','الذي','الذين','اللاتي','اللواتي','اللاتي','اللواتي',
            'ب','ل','ك','ف','س','و','ال',
            'قد','كل','بعض','غير','سوف','لن','لم','لما','لولا','لوما',
            'ما','من','ما','أين','متى','كيف','عند','عندما',
            'بها','به','بهم','بنا','بكم','بها',
            'لها','له','لهم','لنا','لكم','لها',
            'فيها','فيه','فيهم','فينا','فيكم','فيها',
            'عليها','عليه','عليهم','علينا','عليكم','عليها',
            'إليها','إليه','إليهم','إلينا','إليكم','إليها',
            'هنا','هناك',
            'قال','قالت','يقول','تقول','يقولون','يقولون',
            'بعد','قبل','عند','دون','خلال','ضمن','بين','مع',
            'أي','بعض','كل','معظم','نحو','سوى','سواء','كذلك','أيضا',
            'به','بها','لهم','لها','لكم','لكن','كأن','حيث','إذ','إذا','لذا',
        ];
        return array_flip($stop);
    }

    /**
     * توليد N-grams (shingles)
     */
    public function ngrams(string $text, int $n = 3): array
    {
        $tokens = $this->tokenize($text);
        $ngrams = [];
        $count = count($tokens);
        if ($count < $n) return [];
        for ($i = 0; $i <= $count - $n; $i++) {
            $ngram = implode(' ', array_slice($tokens, $i, $n));
            $ngrams[$ngram] = ($ngrams[$ngram] ?? 0) + 1;
        }
        return $ngrams;
    }

    /**
     * Jaccard similarity using N-grams
     */
    public function jaccardNgram(string $text1, string $text2, int $n = 3): float
    {
        $set1 = array_keys($this->ngrams($text1, $n));
        $set2 = array_keys($this->ngrams($text2, $n));
        if (empty($set1) || empty($set2)) return 0.0;
        $intersection = count(array_intersect($set1, $set2));
        $union = count(array_unique(array_merge($set1, $set2)));
        return $union > 0 ? $intersection / $union : 0.0;
    }

    /**
     * BM25 Score - معيار Okapi BM25 (الاسترجاع المعلوماتي الذهبي)
     *
     * BM25(D, Q) = Σ IDF(qi) · [f(qi, D) · (k1+1)] / [f(qi, D) + k1·(1-b+b·|D|/avgdl)]
     *
     * @param string $query   نص الاستعلام
     * @param string $doc     نص المستند
     * @return float درجة [0, ~10] - نطبّعها لـ [0, 1]
     */
    public function bm25Score(string $query, string $doc): float
    {
        $queryTokens = $this->tokenize($query);
        $docTokens = $this->tokenize($doc);

        if (empty($queryTokens) || empty($docTokens)) return 0.0;

        $docFreq = array_count_values($docTokens);
        $docLen = count($docTokens);
        $avgdl = max(1, $docLen); // تقريب: لو ما عندناش corpus، نستخدم طول المستند

        $k1 = $this->bm25Params['k1'];
        $b  = $this->bm25Params['b'];

        $score = 0.0;
        foreach ($queryTokens as $qt) {
            $f = $docFreq[$qt] ?? 0;
            if ($f === 0) continue;

            // IDF: ln((N - n(q) + 0.5) / (n(q) + 0.5) + 1)
            // لو ما عندناش إحصاءات corpus، نستخدم IDF=1
            $n_qi = $this->documentFreqs[$qt] ?? 1;
            $N = max(2, $this->totalDocuments);
            $idf = log(($N - $n_qi + 0.5) / ($n_qi + 0.5) + 1);

            // TF saturation
            $num = $f * ($k1 + 1);
            $den = $f + $k1 * (1 - $b + $b * ($docLen / $avgdl));
            $score += $idf * ($num / $den);
        }

        // تطبيع لـ [0, 1] - BM25 الخام قد يصل لـ 10+
        return min(1.0, $score / 5.0);
    }

    /**
     * Cosine similarity using TF-IDF vectors
     */
    public function cosineSimilarity(string $text1, string $text2): float
    {
        $tokens1 = $this->tokenize($text1);
        $tokens2 = $this->tokenize($text2);
        if (empty($tokens1) || empty($tokens2)) return 0.0;

        $freq1 = array_count_values($tokens1);
        $freq2 = array_count_values($tokens2);
        $allTokens = array_unique(array_merge(array_keys($freq1), array_keys($freq2)));

        // TF-IDF weight
        $N = max(2, $this->totalDocuments);
        $v1 = [];
        $v2 = [];
        foreach ($allTokens as $token) {
            $tf1 = $freq1[$token] ?? 0;
            $tf2 = $freq2[$token] ?? 0;
            $df = $this->documentFreqs[$token] ?? 1;
            $idf = log($N / $df);
            $v1[] = $tf1 * $idf;
            $v2[] = $tf2 * $idf;
        }

        $dot = 0.0;
        $mag1 = 0.0;
        $mag2 = 0.0;
        $n = count($v1);
        for ($i = 0; $i < $n; $i++) {
            $dot  += $v1[$i] * $v2[$i];
            $mag1 += $v1[$i] * $v1[$i];
            $mag2 += $v2[$i] * $v2[$i];
        }
        if ($mag1 == 0 || $mag2 == 0) return 0.0;
        return $dot / (sqrt($mag1) * sqrt($mag2));
    }

    /**
     * similar_text على نصوص طويلة (مقسّمة)
     */
    private function similarTextChunked(string $text1, string $text2): float
    {
        // استخدم N-gram cosine بدلاً من similar_text للنصوص الطويلة (أسرع وأدق)
        $cos = $this->cosineSimilarity($text1, $text2);
        $jac = $this->jaccardNgram($text1, $text2, 3);
        return ($cos + $jac) / 2;
    }

    /**
     * Phrase matching - بحث عن عبارات مقطعية مطابقة
     * يبحث عن أطول عبارة مشتركة بين النصين
     */
    public function phraseMatchScore(string $text1, string $text2): float
    {
        $tokens1 = $this->tokenize($text1);
        $tokens2 = $this->tokenize($text2);
        if (empty($tokens1) || empty($tokens2)) return 0.0;

        // إيجاد أطول عبارة مشتركة (Longest Common Subsequence على مستوى الكلمات)
        $lcs = $this->lcsLength($tokens1, $tokens2);
        $maxLen = min(count($tokens1), count($tokens2));
        if ($maxLen === 0) return 0.0;
        return $lcs / $maxLen;
    }

    /**
     * أطول نتيجة مشتركة (LCS) - على مستوى الكلمات
     */
    private function lcsLength(array $a, array $b): int
    {
        $m = count($a);
        $n = count($b);
        // توفير ذاكرة: نستخدم صف واحد
        $prev = array_fill(0, $n + 1, 0);
        $curr = array_fill(0, $n + 1, 0);
        for ($i = 1; $i <= $m; $i++) {
            for ($j = 1; $j <= $n; $j++) {
                if ($a[$i - 1] === $b[$j - 1]) {
                    $curr[$j] = $prev[$j - 1] + 1;
                } else {
                    $curr[$j] = max($prev[$j], $curr[$j - 1]);
                }
            }
            $prev = $curr;
        }
        return $prev[$n];
    }

    /**
     * MinHash - للفحص السريع للنصوص الطويلة
     * يستخدم تقريب LSH لإيجاد التشابه السريع
     */
    public function minHashSignature(string $text, int $numHashes = 128): array
    {
        $tokens = $this->tokenize($text);
        if (empty($tokens)) return array_fill(0, $numHashes, PHP_INT_MAX);

        $signature = array_fill(0, $numHashes, PHP_INT_MAX);
        // مولدات عشوائية ثابتة (للتكرارية)
        $aCoeffs = $this->generateCoefficients($numHashes, 1);
        $bCoeffs = $this->generateCoefficients($numHashes, 2);
        $prime = 2147483647; // أكبر prime تحت INT_MAX

        foreach ($tokens as $token) {
            $tokenHash = crc32($token);
            for ($i = 0; $i < $numHashes; $i++) {
                $h = (($aCoeffs[$i] * $tokenHash + $bCoeffs[$i]) % $prime + $prime) % $prime;
                if ($h < $signature[$i]) {
                    $signature[$i] = $h;
                }
            }
        }
        return $signature;
    }

    private function generateCoefficients(int $n, int $seed): array
    {
        mt_srand($seed);
        $coeffs = [];
        for ($i = 0; $i < $n; $i++) {
            $coeffs[] = mt_rand(1, 2147483647);
        }
        return $coeffs;
    }

    /**
     * تقدير التشابه عبر MinHash (سريع جداً للنصوص الطويلة)
     */
    public function minHashSimilarity(array $sig1, array $sig2): float
    {
        $n = count($sig1);
        if ($n === 0 || $n !== count($sig2)) return 0.0;
        $matches = 0;
        for ($i = 0; $i < $n; $i++) {
            if ($sig1[$i] === $sig2[$i]) $matches++;
        }
        return $matches / $n;
    }

    /**
     * استخراج الكلمات المفتاحية عبر TF-IDF
     * يعيد أعلى K كلمة بـ TF-IDF score
     */
    public function extractKeywords(string $text, int $topK = 8): array
    {
        $tokens = $this->tokenize($text);
        if (empty($tokens)) return [];

        $freq = array_count_values($tokens);
        $totalTokens = count($tokens);
        $N = max(2, $this->totalDocuments);

        $scores = [];
        foreach ($freq as $token => $tf) {
            // TF-IDF = tf × log(N / df)
            $df = $this->documentFreqs[$token] ?? 1;
            $idf = log($N / $df);
            $scores[$token] = $tf * $idf;
        }

        arsort($scores);
        return array_slice(array_keys($scores), 0, $topK);
    }

    /**
     * استخراج العبارات المفتاحية (phrases) من نص
     * يعيد أطول 3 عبارات (4-6 كلمات)
     */
    public function extractPhrases(string $text, int $maxPhrases = 3): array
    {
        $tokens = $this->tokenize($text);
        if (count($tokens) < 4) return [];

        $phrases = [];
        $n = count($tokens);
        // نأخذ نوافذ من 4 إلى 6 كلمات
        for ($windowSize = 6; $windowSize >= 4; $windowSize--) {
            for ($i = 0; $i <= $n - $windowSize; $i++) {
                $phrase = implode(' ', array_slice($tokens, $i, $windowSize));
                $phrases[] = $phrase;
                if (count($phrases) >= $maxPhrases * 5) break 2;
            }
        }

        // نأخذ أطول العبارات التي تحتوي كلمات مفتاحية عالية TF-IDF
        $uniquePhrases = array_unique($phrases);
        $scored = [];
        foreach ($uniquePhrases as $p) {
            $scored[$p] = strlen($p);
        }
        arsort($scored);
        return array_slice(array_keys($scored), 0, $maxPhrases);
    }

    /**
     * تصنيف درجة التشابه - تصنيف ثلاثي
     */
    public static function classify(float $score): string
    {
        if ($score < 0.20) return 'low';
        if ($score < 0.40) return 'moderate';
        return 'high';
    }

    /**
     * تصنيف نسبة الانتحال الإجمالية - تصنيف ثلاثي محسّن
     */
    public static function classifyOverall(float $score): string
    {
        if ($score < 0.10) return 'no_plagiarism';
        if ($score < 0.30) return 'potential_plagiarism';
        return 'extensive_plagiarism';
    }
}
