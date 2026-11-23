/**
 * Mapeo de errores de `createAccountSale`/`registerAccountPayment` (nuevo
 * módulo, FASE C, prompt §34) — pequeño y local a este módulo, no una
 * extracción compartida con Ventas/Gift Cards.
 *
 * `failed-precondition`/`invalid-argument`/`already-exists` siempre traen un
 * `message` que NOSOTROS redactamos en `functions/src/account-sales.ts` —
 * "esta cuenta no admite más abonos", "el monto abonado supera el saldo
 * pendiente", "esta gift card no está activa", "este identificador de abono
 * ya fue utilizado para otra operación"... Mostrar ESE texto no es el
 * "mensaje crudo de Firebase" que hay que evitar: es nuestro propio mensaje,
 * ya en español y seguro — mismo criterio que `ToastService.errorMessage()`
 * documenta para `functions/src/users.ts`. Cualquier otro código (`permission-denied`,
 * `not-found`, `unavailable`, o uno inesperado) cae a una clave genérica
 * traducida, SIN mostrar nunca el `message` técnico real (podría describir
 * detalles internos que no le sirven de nada al vendedor).
 */
export interface AccountSalesErrorDescription {
    /** `true` → texto ya seguro, en español, listo para mostrar tal cual (usar `ToastService.errorMessage`). */
    safe: boolean;
    /** Si `safe`, el propio texto a mostrar. Si no, una CLAVE de `es.json` a traducir. */
    text: string;
}

export function describeAccountSalesError(error: unknown): AccountSalesErrorDescription {
    const code = (error as { code?: string } | undefined)?.code;
    const message = (error as { message?: string } | undefined)?.message;

    if ((code === 'failed-precondition' || code === 'invalid-argument' || code === 'already-exists') && message) {
        return { safe: true, text: message };
    }
    if (code === 'permission-denied') {
        return { safe: false, text: 'app.accountSales.errors.permissionDenied' };
    }
    if (code === 'not-found') {
        return { safe: false, text: 'app.accountSales.errors.notFound' };
    }
    if (code === 'unavailable') {
        return { safe: false, text: 'app.accountSales.errors.network' };
    }
    return { safe: false, text: 'app.common.errors.general' };
}
