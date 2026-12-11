<?php
/**
 * Research Square Adapter - منصة برينبرينتات متعددة التخصصات (Springer Nature)
 * - برينبرينتات "In Review" قبل مراجعة الأقران: طب، حيوان، فيزياء، اجتماعي
 * - الوصول عبر فهرس البرينبرينت المفتوح في Europe PMC (SRC:PPR + PUBLISHER:"Research Square")
 * - مجاني بلا مفتاح - Docs: https://europepmc.org/Preprints
 */

declare(strict_types=1);

class ResearchSquareSource extends EuropePmcPreprintSource
{
    protected string $name = 'research_square';

    protected function epmcPublisher(): string
    {
        return 'Research Square';
    }
}
