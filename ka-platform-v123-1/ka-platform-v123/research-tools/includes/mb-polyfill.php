<?php
/**
 * Polyfill لدوال mbstring - mbstring Polyfill
 * يُحمّل تلقائياً إذا كانت إضافة mbstring غير مفعّلة
 * يوفر بديلاً أساسياً للدوال الأكثر استخداماً
 *
 * ملاحظة: هذا بديل مبسط - للحصول على دعم كامل للعربية واليابانية
 * يُنصح بشدة تفعيل extension=mbstring في php.ini
 */

if (!extension_loaded('mbstring')) {

    if (!function_exists('mb_strlen')) {
        function mb_strlen(string $string, ?string $encoding = null): int {
            return strlen($string);
        }
    }

    if (!function_exists('mb_strtolower')) {
        function mb_strtolower(string $string, ?string $encoding = null): string {
            return strtolower($string);
        }
    }

    if (!function_exists('mb_strtoupper')) {
        function mb_strtoupper(string $string, ?string $encoding = null): string {
            return strtoupper($string);
        }
    }

    if (!function_exists('mb_substr')) {
        function mb_substr(string $string, int $start, ?int $length = null, ?string $encoding = null): string {
            // بديل بسيط: استخدم substr (قد لا يعمل بشكل صحيح مع UTF-8 متعدد البايتات)
            if ($length === null) {
                return substr($string, $start);
            }
            return substr($string, $start, $length);
        }
    }

    if (!function_exists('mb_strpos')) {
        function mb_strpos(string $haystack, string $needle, int $offset = 0, ?string $encoding = null) {
            return strpos($haystack, $needle, $offset);
        }
    }

    if (!function_exists('mb_stripos')) {
        function mb_stripos(string $haystack, string $needle, int $offset = 0, ?string $encoding = null) {
            return stripos($haystack, $needle, $offset);
        }
    }

    if (!function_exists('mb_convert_encoding')) {
        function mb_convert_encoding(string $string, ?string $to_encoding, $from_encoding = null): string {
            return $string;
        }
    }

    if (!function_exists('mb_internal_encoding')) {
        function mb_internal_encoding($encoding = null) {
            return 'UTF-8';
        }
    }

    if (!function_exists('mb_detect_encoding')) {
        function mb_detect_encoding(string $string, $encodings = null, bool $strict = false) {
            return 'UTF-8';
        }
    }
}

// دوال مساعدة إضافية قد تُستخدم
if (!function_exists('mb_check_encoding')) {
    function mb_check_encoding($value, ?string $encoding = null): bool {
        return true;
    }
}
