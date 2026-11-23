/**
 * Verificación de "¿el monto recibido cubre el objetivo?" (nuevo módulo,
 * FASE C, prompt §16-§18) — implementación PROPIA y pequeña para Ventas a
 * Cuenta, no una extracción de `sales-pos.component.ts` (prompt §3: una
 * extracción compartida con el POS arriesgaría una regresión sobre un
 * componente que ya pasó por un fix de validación de pagos; es más seguro
 * reimplementar esta pieza, chica y pura, aquí mismo).
 *
 * Misma semántica de 3 estados que ya usa el POS (amarillo/verde/azul,
 * CLAUDE.md "Ventas"): el "objetivo" aquí es el monto a abonar elegido por
 * el vendedor, nunca el total de la cuenta — a diferencia de una venta
 * normal, donde el total siempre está fijo.
 */
export type MoneyFlowSeverity = 'warning' | 'success' | 'info';

export interface MoneyFlowResult {
    severity: MoneyFlowSeverity;
    /** `warning` → cuánto falta. `info` → cuánto sobra (cambio o exceso, según el método). `success` → 0. */
    diffCents: number;
}

export function moneyFlowSummary(receivedCents: number, targetCents: number): MoneyFlowResult {
    if (receivedCents < targetCents) {
        return { severity: 'warning', diffCents: targetCents - receivedCents };
    }
    if (receivedCents === targetCents) {
        return { severity: 'success', diffCents: 0 };
    }
    return { severity: 'info', diffCents: receivedCents - targetCents };
}
