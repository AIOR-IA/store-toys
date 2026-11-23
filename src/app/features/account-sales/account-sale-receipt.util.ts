import { AccountSale, AccountSalePayment } from './account-sale.model';

/**
 * Cálculos puros para recibos de Ventas a Cuenta (nuevo módulo, FASE D,
 * prompt §14/§23). Deliberadamente SIN ninguna dependencia de Angular: son
 * los mismos cálculos que debe reproducir cualquier reimpresión futura, y
 * probarlos como funciones puras es más fiable que probarlos a través de un
 * PDF.
 */

/**
 * Detecta si `payment` fue el PRIMER abono de `accountSale` (prompt §14).
 *
 * Criterio elegido, auditado contra el modelo real: `createAccountSale`
 * (Fase A, `functions/src/account-sales.ts`) SIEMPRE crea la cuenta con
 * `paidCents: 0` y `balanceCents: totalCents` — nunca admite un pago
 * inicial en la misma llamada (decisión explícita de Fase A). Por
 * construcción, el PRIMER `registerAccountPayment` que se aplique sobre esa
 * cuenta lee un `balanceCents` que todavía es exactamente `totalCents`, y
 * ese es el valor que queda congelado para siempre en
 * `payment.balanceBeforeCents` (nunca se recalcula después). Por lo tanto
 * `payment.balanceBeforeCents === accountSale.totalCents` identifica el
 * primer abono de forma estable, sin depender de paginación, orden de
 * carga, ni de un índice de UI — y sin que una rebaja futura lo rompa: en
 * esta fase `totalCents` nunca cambia después de crear la cuenta (no hay
 * rebajas en Ventas a Cuenta, prompt Fase C §7).
 */
export function isFirstAccountSalePayment(accountSale: AccountSale, payment: AccountSalePayment): boolean {
    return payment.balanceBeforeCents === accountSale.totalCents;
}

/**
 * Cuánto estaba pagado ANTES de este abono — reconstruido desde el propio
 * snapshot del pago, nunca sumando abonos anteriores ni leyendo el estado
 * ACTUAL de `accountSale` (prompt §23: un recibo histórico debe permanecer
 * estable aunque la cuenta siga avanzando después de este pago).
 */
export function previousPaidCents(accountSale: AccountSale, payment: AccountSalePayment): number {
    return accountSale.totalCents - payment.balanceBeforeCents;
}

/**
 * Cuánto quedó pagado EN TOTAL justo después de este abono — mismo
 * criterio que `previousPaidCents`, nunca el `accountSale.paidCents` actual.
 */
export function totalPaidAfterCents(accountSale: AccountSale, payment: AccountSalePayment): number {
    return accountSale.totalCents - payment.balanceAfterCents;
}
