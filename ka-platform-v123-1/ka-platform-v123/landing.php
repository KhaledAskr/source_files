<?php
/**
 * صفحة هبوط الخدمات (غلاف الجذر) — Landing Page (root wrapper)
 * ============================================================
 * 🔧 BUGFIX (C8): كانت هذه النسخة الجذرية تُحمّل includes/ وconfig من
 * جذر المستودع (غير موجودين) فتنهار بـ HTTP 500 عند زيارة الصفحة
 * الرئيسية للموقع. الصحيح — مثل index.php — أن تُحيل الطلب إلى
 * research-tools/landing.php حيث ملفات النظام الفعلية.
 *
 * ملاحظة: .htaccess في الجذر يجعل هذه الصفحة هي الأولى عند زيارة /
 * لكن index.php يقوم بالوظيفة نفسها بأمان — الغلافان متكافئان الآن.
 */

declare(strict_types=1);

$GLOBALS['ka_root_wrapper'] = true; // يفعّل وسم <base> في الصفحة لتصحيح المسارات من الجذر
chdir(__DIR__ . '/research-tools');
require __DIR__ . '/research-tools/landing.php';
