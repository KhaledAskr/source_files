<?php
/**
 * إعادة تعيين كلمة المرور (غلاف الجذر) — Reset Password (root wrapper)
 * نفس الصفحة تعمل أيضاً من /research-tools/reset-password.php
 */

declare(strict_types=1);

$GLOBALS['ka_root_wrapper'] = true; // يفعّل وسم <base> في الصفحة لتصحيح المسارات من الجذر
chdir(__DIR__ . '/research-tools');
require __DIR__ . '/research-tools/reset-password.php';
