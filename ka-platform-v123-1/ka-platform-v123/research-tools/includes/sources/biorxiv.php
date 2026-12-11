<?php
/**
 * bioRxiv Adapter - أكبر مستودع برينبرينتات للعلوم الحيوية
 * - برينبرينتات قبل مراجعة الأقران (2+ مليون، من 2013 حتى اليوم)
 * - الوصول عبر فهرس البرينبرينت المفتوح في Europe PMC (SRC:PPR + PUBLISHER:"bioRxiv")
 *   لأن واجهة api.biorxiv.org تدعم الاسترجاع بالتاريخ/DOI فقط دون بحث نصي
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/Preprints
 */

declare(strict_types=1);

class BiorxivSource extends EuropePmcPreprintSource
{
    protected string $name = 'biorxiv';

    protected function epmcPublisher(): string
    {
        return 'bioRxiv';
    }
}
