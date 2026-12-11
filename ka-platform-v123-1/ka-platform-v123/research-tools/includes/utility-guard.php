<?php
/**
 * حارس صفحات الأدوات — Utility Pages Guard
 * ------------------------------------------------------------
 * صفحات التشخيص والتثبيت والاختبار (diagnostics / setup / install /
 * test-extract) مخصصة للتشغيل المحلي أثناء التطوير فقط:
 *   - من سطر الأوامر (CLI): مسموحة دائماً
 *   - من الويب على سيرفر عام: للمالك المسجل فقط (الدور admin)
 *     وأي زائر آخر يحصل على 404 كأن الصفحة غير موجودة
 * يضمن ألا تكشف هذه الصفحات معلومات عن النظام أو تعيد تثبيته
 * على نشر Render العام.
 * ------------------------------------------------------------
 */

require_once __DIR__ . '/auth.php';

if (PHP_SAPI !== 'cli') {
    Auth::init();
    $kaGuardUser = Auth::user();
    if (!$kaGuardUser || (($kaGuardUser['role'] ?? '') !== 'admin')) {
        http_response_code(404);
        header('Content-Type: text/html; charset=utf-8');
        echo '<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8">'
            . '<title>404</title>'
            . '<body style="font-family:Tahoma,Arial,sans-serif;text-align:center;padding:64px;background:#0f172a;color:#e2e8f0">'
            . '<h1 style="margin:0 0 12px">404</h1>'
            . '<p>الصفحة غير متاحة.</p>'
            . '</body></html>';
        exit;
    }
}
