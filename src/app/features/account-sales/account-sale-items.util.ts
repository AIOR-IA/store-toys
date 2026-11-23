import { formatProductName } from '@shared/utils';
import { SaleItem } from '../sales/sale.model';

/**
 * Representación compacta de `items[]` (nuevo módulo, usada por el listado
 * desde la Fase B y por los recibos desde la Fase D — prompt Fase D §13: la
 * misma línea "2x NOMBRE · 1x NOMBRE", solo que el listado la recorta a
 * `maxItems` ("+N más") y un recibo la muestra COMPLETA, sin recortar).
 */
export interface CompactItemsResult {
    label: string;
    /** 0 cuando no se pidió recorte (`maxItems` ausente) o no sobra nada. */
    moreCount: number;
}

export function formatCompactItemsLine(items: SaleItem[], maxItems?: number): CompactItemsResult {
    const shown = typeof maxItems === 'number' ? items.slice(0, maxItems) : items;
    const moreCount = typeof maxItems === 'number' ? Math.max(0, items.length - maxItems) : 0;
    return {
        label: shown.map((item) => `${item.quantity}x ${formatProductName(item.name)}`).join(' · '),
        moreCount,
    };
}
