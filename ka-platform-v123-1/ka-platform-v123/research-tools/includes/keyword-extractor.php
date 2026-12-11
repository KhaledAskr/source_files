<?php
/**
 * مستخرج الكلمات المفتاحية والعبارات - Keyword & Phrase Extractor
 * - يستخرج أهم K كلمة من كل قطعة عبر TF-IDF
 * - يستخرج عبارات مقطعية (4-6 كلمات) للبحث المباشر
 * - يدعم العربية والإنجليزية
 */

declare(strict_types=1);

class KeywordExtractor
{
    private Similarity $similarity;
    private array $config;

    public function __construct(Similarity $similarity, array $config)
    {
        $this->similarity = $similarity;
        $this->config = $config;
    }

    /**
     * استخراج استعلام بحث أمثل من قطعة نصية
     * - يعيد: array of [keywords, phrases, raw_query, exact_phrase_query]
     */
    public function extractFromChunk(string $chunk): array
    {
        $cfg = $this->config['plagiarism']['keyword_extraction'] ?? [];
        $topK = $cfg['top_k'] ?? 8;

        $keywords = $this->similarity->extractKeywords($chunk, $topK);

        // بناء استعلام بحث: نأخذ أهم الكلمات المفتاحية + عبارات مقطعية
        $phraseCfg = $this->config['plagiarism']['phrase_matching'] ?? [];
        $phrases = [];
        if ($phraseCfg['enabled'] ?? true) {
            $maxPhrases = $phraseCfg['max_phrases_per_chunk'] ?? 3;
            $phrases = $this->similarity->extractPhrases($chunk, $maxPhrases);
        }

        // الاستعلام الرئيسي: أهم الكلمات المفتاحية معاً
        $query = implode(' ', array_slice($keywords, 0, min(8, count($keywords))));

        // استعلام عبارة مقطعية (يحطّ في "" للبحث المقطعي الدقيق)
        $exactPhrase = !empty($phrases) ? '"' . $phrases[0] . '"' : '';

        return [
            'keywords'      => $keywords,
            'phrases'       => $phrases,
            'query'         => $query,
            'exact_phrase'  => $exactPhrase,
            'top_keywords'  => array_slice($keywords, 0, 5),
        ];
    }

    /**
     * بناء corpus من كل القطع (لحساب IDF)
     */
    public function buildCorpus(array $chunks): void
    {
        $this->similarity->buildCorpusStats($chunks);
    }
}
