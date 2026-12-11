<?php
/**
 * SSRN Adapter - شبكة البحوث الاجتماعية (Elsevier)
 * - أكبر مستودع برينبرينتات للاقتصاد والقانون والإدارة والعلوم الاجتماعية
 * - ملاحظة شفافة: فهرس Europe PMC يشمل الجزء الصحي/الحيوي الموسع من SSRN
 *   (SRC:PPR + PUBLISHER:"SSRN")؛ الواجهة الرسمية api.ssrn.com تتطلب مفتاحاً
 *   خاصاً وترجع 403 على معظم الاستضافات، لذا نعتمد الفهرس المفتوح الموثوق
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/Preprints
 */

declare(strict_types=1);

class SsrnSource extends EuropePmcPreprintSource
{
    protected string $name = 'ssrn';

    protected function epmcPublisher(): string
    {
        return 'SSRN';
    }
}
