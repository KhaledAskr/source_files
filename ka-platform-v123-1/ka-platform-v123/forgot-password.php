<?php
/**
 * نسيت كلمة المرور (غلاف الجذر) — Forgot Password (root wrapper)
 * نفس الصفحة تعمل أيضاً من /research-tools/forgot-password.php
 */

declare(strict_types=1);

$GLOBALS['ka_root_wrapper'] = true; // يفعّل وسم <base> في الصفحة لتصحيح المسارات من الجذر
chdir(__DIR__ . '/research-tools');
require __DIR__ . '/research-tools/forgot-password.php';
