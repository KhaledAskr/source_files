<?php
/**
 * Preprints.org Adapter - منصة برينبرينتات MDPI متعددة التخصصات
 * - 130+ ألف برينبرينت مفهرس قبل مراجعة الأقران (كل المجالات تقريباً)
 * - الوصول عبر فهرس البرينبرينت المفتوح في Europe PMC (SRC:PPR + PUBLISHER:"Preprints.org")
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/Preprints
 */

declare(strict_types=1);

class PreprintsOrgSource extends EuropePmcPreprintSource
{
    protected string $name = 'preprints_org';

    protected function epmcPublisher(): string
    {
        return 'Preprints.org';
    }
}
