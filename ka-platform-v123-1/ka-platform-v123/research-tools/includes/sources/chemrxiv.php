<?php
/**
 * ChemRxiv Adapter - مستودع برينبرينتات الكيمياء (Cambridge Open Engage)
 * - برينبرينتات الكيمياء وعلوم المواد قبل مراجعة الأقران
 * - الوصول عبر فهرس البرينبرينت المفتوح في Europe PMC (SRC:PPR + PUBLISHER:"ChemRxiv")
 *   لأن الواجهة المباشرة (chemrxiv.org/engage/.../public-api/v1/items)
 *   محجوبة خلف Cloudflare على أغلب الاستضافات السحابية
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/Preprints
 */

declare(strict_types=1);

class ChemrxivSource extends EuropePmcPreprintSource
{
    protected string $name = 'chemrxiv';

    protected function epmcPublisher(): string
    {
        return 'ChemRxiv';
    }
}
