<?php
/**
 * محلل تقرير الانتحال — Plagiarism Report Parser
 * ================================================================
 * يفكّك ملف تقرير الانتحال المُصدَّر من هذه الأداة (HTML المستقل أو
 * ملف Word .doc بنفس البنية) ويستخرج منه فقرات الانتحال المُظلّلة:
 *
 *   <mark class="tr-m" style="--tr-c:#ffb6b6" title="43%">…النص المنتحل…</mark>
 *   (عرض HTML)   ·   <span class="tr-m" …>…</span> (تصدير Word)
 *   <td class="tr-td-m">…خلية جدول متطابقة…</td>
 *
 * ويستثني المقاطع المحايدة (tr-m-neutral) والمتروكة (tr-skip).
 *
 * الناتج: قائمة مقاطع [ 'text' , 'pct' ] لتغذيتها إلى البارافريزر
 * بحيث تُعاد صياغة فقرات الانتحال تحديداً.
 */

declare(strict_types=1);

class ReportParser
{
    /** أقل طول نصي لمقطع انتحال قابل لإعادة الصياغة */
    private const MIN_MATCH_LEN = 12;

    /**
     * تحليل ملف تقرير مرفوع
     *
     * @param string $filePath المسار المؤقت للملف المرفوع
     * @param string $origName الاسم الأصلي (للتحقق من النوع والعرض)
     * @return array{success:bool,error?:string,segments?:array,stats?:array}
     */
    public static function parseFile(string $filePath, string $origName = ''): array
    {
        if (!is_file($filePath) || !is_readable($filePath)) {
            return ['success' => false, 'error' => 'error_file_unreadable'];
        }
        $size = filesize($filePath);
        if ($size <= 0) {
            return ['success' => false, 'error' => 'error_empty_file'];
        }
        if ($size > 24 * 1024 * 1024) { // التقرير الحقيقي أصغر بكثير
            return ['success' => false, 'error' => 'error_file_too_large'];
        }

        $html = (string) file_get_contents($filePath);
        // ملف Word الثنائي الحقيقي (.doc ببنية OLE) ليس HTML — نرفضه بلطف
        if ($html === '' || (substr($html, 0, 8) === "\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1")) {
            return ['success' => false, 'error' => 'error_not_html_report'];
        }

        // .docx تقرير غير مدعوم (تصديرنا .doc وليس .docx) — لكن لو رُفع docx
        // فيكون مضغوطاً: نرفضه برسالة واضحة بدل تحليل كلام غير مفهوم
        $ext = strtolower(pathinfo($origName, PATHINFO_EXTENSION));
        if ($ext === 'docx' || substr($html, 0, 2) === "PK") {
            return ['success' => false, 'error' => 'error_docx_not_report'];
        }

        $segments = self::extractMatchedSegments($html);
        if ($segments === []) {
            return ['success' => false, 'error' => 'error_no_matches_found'];
        }
        return [
            'success'  => true,
            'segments' => $segments,
            'stats'    => [
                'matches'     => count($segments),
                'total_words' => array_sum(array_map(static fn ($s) => str_word_count_utf8_safe($s['text']), $segments)),
            ],
        ];
    }

    /**
     * استخراج مقاطع الانتحال المُظللة من HTML التقرير
     *
     * @return array<int, array{text:string,pct:?float}>
     */
    public static function extractMatchedSegments(string $html): array
    {
        if (trim($html) === '') return [];
        if (!class_exists('DOMDocument')) return [];

        $dom = new DOMDocument();
        libxml_use_internal_errors(true);
        // حزمة UTF-8 لأن loadHTML يفترض Latin-1 بدونها
        $ok = $dom->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NOWARNING | LIBXML_NOERROR);
        libxml_clear_errors();
        if (!$ok) return [];

        $xp = new DOMXPath($dom);
        // مقاطع التظليل: mark.tr-m أو span.tr-m (تصدير Word) أو خلايا الجداول tr-td-m
        // مع استثناء المحايد tr-m-neutral والسكيب
        $nodes = [];
        foreach (['//mark', '//span', '//td'] as $tag) {
            $list = $xp->query($tag . "[contains(concat(' ', normalize-space(@class), ' '), ' tr-m ')]");
            if ($list === false) continue;
            foreach ($list as $node) {
                $cls = ' ' . trim((string) $node->getAttribute('class')) . ' ';
                if (str_contains($cls, ' tr-m-neutral ')) continue; // محايد — ليس انتحالاً
                $nodes[] = $node;
            }
        }
        $cells = $xp->query("//td[contains(concat(' ', normalize-space(@class), ' '), ' tr-td-m ')]");
        if ($cells !== false) {
            foreach ($cells as $cell) {
                $cls = ' ' . trim((string) $cell->getAttribute('class')) . ' ';
                if (str_contains($cls, ' tr-td-neutral ')) continue;
                $nodes[] = $cell;
            }
        }

        $segments = [];
        $seen = [];
        foreach ($nodes as $node) {
            // نص المقطع (بما فيه أعلام الأرقام داخل tr-flag — نزيلها)
            $clone = $node->cloneNode(true);
            foreach (iterator_to_array($clone->getElementsByTagName('a')) as $a) {
                if (str_contains(' ' . $a->getAttribute('class') . ' ', 'tr-flag')) {
                    $a->parentNode?->removeChild($a);
                }
            }
            foreach (iterator_to_array($clone->getElementsByTagName('span')) as $sp) {
                if (str_contains(' ' . $sp->getAttribute('class') . ' ', 'tr-flag')) {
                    $sp->parentNode?->removeChild($sp);
                }
            }
            $text = trim(preg_replace('/\s+/u', ' ', (string) $clone->textContent) ?? '');
            if (mb_strlen($text) < self::MIN_MATCH_LEN) continue;

            // نسبة التشابه من title="43%" إن وجدت
            $pct = null;
            $title = trim((string) $node->getAttribute('title'));
            if ($title !== '' && preg_match('/([\d.]+)\s*%/', $title, $m)) {
                $pct = (float) $m[1];
            } else {
                // في تصدير Word قد تكون النسبة داخل style لا title — نتركها null
                $style = (string) $node->getAttribute('style');
                if ($style !== '' && preg_match('/([\d.]+)\s*%/', $style, $m2)) {
                    $pct = (float) $m2[1];
                }
            }

            $key = md5($text);
            if (isset($seen[$key])) continue; // تكرار لنفس المقطع (رأس الجدول مثلاً)
            $seen[$key] = true;
            $segments[] = ['text' => $text, 'pct' => $pct];
        }
        return $segments;
    }
}

if (!function_exists('str_word_count_utf8_safe')) {
    /** عدّ كلمات يدعم العربية (مثل Plans::countWords لكن مستقلة عن التحميل) */
    function str_word_count_utf8_safe(string $text): int
    {
        preg_match_all('/[\p{L}\p{N}]+/u', $text, $m);
        return count($m[0] ?? []);
    }
}
