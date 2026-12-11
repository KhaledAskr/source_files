<?php
/**
 * الصفحة الرئيسية للموقع (Homepage)
 * تعرض صفحة هبوط الخدمات مباشرة عند فتح جذر الموقع /
 * نفس الصفحة تعمل أيضاً من /research-tools/landing.php
 */

declare(strict_types=1);

chdir(__DIR__ . '/research-tools');
require __DIR__ . '/research-tools/landing.php';
