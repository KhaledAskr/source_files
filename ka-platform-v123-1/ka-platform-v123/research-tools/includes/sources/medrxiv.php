<?php
/**
 * medRxiv Adapter - مستودع برينبرينتات العلوم الطبية والصحية
 * - برينبرينتات قبل مراجعة الأقران (600+ ألف، من 2019 حتى اليوم)
 * - الوصول عبر فهرس البرينبرينت المفتوح في Europe PMC (SRC:PPR + PUBLISHER:"medRxiv")
 *   لأن واجهة api.biorxiv.org تدعم الاسترجاع بالتاريخ/DOI فقط دون بحث نصي
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/Preprints
 */

declare(strict_types=1);

class MedrxivSource extends EuropePmcPreprintSource
{
    protected string $name = 'medrxiv';

    protected function epmcPublisher(): string
    {
        return 'medRxiv';
    }
}
