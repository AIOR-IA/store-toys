import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { db } from './admin';
import { assertActive } from './guards';
import { dailySellerSummaryRef } from './daily-seller-summary';

/**
 * `getSellerCashbox` — caja (efectivo/QR) de UN día, para Historial de
 * Ventas (plan §29-ter). Fuente autoritativa en backend: el cliente nunca lee
 * `giftCardIssues`/`giftCardTopUps` ni hace agregaciones — ahora es
 * literalmente **UNA lectura de documento**, gracias al write-time
 * aggregation de `dailySellerSummaries` (ver `daily-seller-summary.ts`),
 * actualizado en la MISMA transacción que `createSale`/`cancelSale`/
 * `activateGiftCard`/`topUpGiftCard`.
 *
 * - vendedor (o admin con `sellerId`): `dailySellerSummaries/{dateKey}_{sellerId}`.
 * - admin SIN `sellerId` (caso "Todos"): `dailySummaries/{dateKey}` — MISMA
 *   fórmula que ya usa Reportes (`receivedTotals` en `reports.service.ts`,
 *   frontend): `cashCents = cashCents + giftCardIssuesCashCents +
 *   giftCardTopUpsCashCents + accountSalePaymentsCashCents` (ídem QR). No es
 *   una definición nueva: es la única fórmula aprobada de "dinero nuevo
 *   recibido", reutilizada tal cual — extendida en FASE E (plan §26.21) con
 *   los abonos de Ventas a Cuenta, EXACTAMENTE igual que ya se extendió con
 *   las recargas de Gift Card en la Fase F. `accountSalePaymentsGiftCardCents`
 *   nunca entra aquí: la Gift Card aplicada en un abono no es dinero nuevo
 *   (ya se cobró al vender/recargar la tarjeta).
 *
 * Seguridad: igual que antes — vendedor SIEMPRE su propio UID (si pide
 * explícitamente otro, `permission-denied`, nunca se ignora en silencio);
 * admin decide (vendedor puntual o "todos").
 *
 * `firestore.rules` no cambia: `dailySellerSummaries` queda tan cerrada al
 * cliente como `giftCardTopUps` siempre lo estuvo — el Admin SDK dentro de
 * esta Function no depende de esas Rules en absoluto.
 *
 * Ajuste posterior (desglose de caja, Historial de Ventas): el problema no era
 * contable — `cashCents`/`qrCents` arriba YA eran correctos — sino de
 * TRAZABILIDAD VISUAL (la tabla de `sales` no explica un total que puede venir
 * de Gift Cards/Ventas a Cuenta). `breakdown` desglosa el mismo total en sus 4
 * fuentes reales, nunca una magnitud nueva. `breakdownAvailable` es la MISMA
 * comprobación para dos problemas a la vez: (1) nunca mostrar un desglose
 * engañoso cuando un documento histórico (vendedor) no tiene los 8 campos
 * nuevos, y (2) nunca ocultar en silencio una discrepancia real — ambos casos
 * se detectan igual, comparando la suma del desglose contra el total ya
 * autoritativo.
 */
const REGION = 'southamerica-west1';
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface GetSellerCashboxData {
    dateKey: string;
    sellerId?: string;
}

interface SellerCashboxBreakdownEntry {
    cashCents: number;
    qrCents: number;
}

interface SellerCashboxBreakdown {
    sales: SellerCashboxBreakdownEntry;
    giftCardIssues: SellerCashboxBreakdownEntry;
    giftCardTopUps: SellerCashboxBreakdownEntry;
    accountSalePayments: SellerCashboxBreakdownEntry;
}

interface SellerCashboxResult {
    cashCents: number;
    qrCents: number;
    breakdown: SellerCashboxBreakdown;
    /** `false` únicamente cuando `breakdown` NO explica exactamente `cashCents`/`qrCents` —
     * documento de vendedor anterior a este ajuste (sin los 8 campos nuevos) o una
     * discrepancia real. Nunca se oculta: el frontend debe mostrar un aviso, no ceros. */
    breakdownAvailable: boolean;
}

function requireDateKey(value: unknown): string {
    if (typeof value !== 'string' || !DATE_KEY_PATTERN.test(value)) {
        throw new HttpsError('invalid-argument', 'La fecha debe tener el formato YYYY-MM-DD.');
    }
    return value;
}

function optionalSellerId(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || !value.trim()) {
        throw new HttpsError('invalid-argument', 'El vendedor informado no es válido.');
    }
    return value;
}

export const getSellerCashbox = onCall<GetSellerCashboxData>({ region: REGION }, async (request) => {
    const staffSnap = await assertActive(request.auth);
    const role = staffSnap.get('role');
    if (role !== 'admin' && role !== 'user') {
        throw new HttpsError('permission-denied', 'Rol no autorizado.');
    }

    const dateKey = requireDateKey(request.data?.dateKey);
    const requestedSellerId = optionalSellerId(request.data?.sellerId);

    let sellerId: string | undefined;
    if (role === 'admin') {
        sellerId = requestedSellerId; // undefined => "todos los vendedores" (dailySummaries global)
    } else {
        if (requestedSellerId !== undefined && requestedSellerId !== request.auth!.uid) {
            throw new HttpsError('permission-denied', 'Solo puedes consultar tu propia caja.');
        }
        sellerId = request.auth!.uid;
    }

    if (sellerId) {
        const snap = await dailySellerSummaryRef(dateKey, sellerId).get();
        const cashCents = (snap.get('cashCents') as number | undefined) ?? 0;
        const qrCents = (snap.get('qrCents') as number | undefined) ?? 0;
        // Desglose por vendedor (ajuste posterior): campos nuevos de
        // `dailySellerSummaries` — ausentes en un documento anterior a este
        // ajuste, `?? 0` nunca backfill.
        const breakdown: SellerCashboxBreakdown = {
            sales: {
                cashCents: (snap.get('salesCashCents') as number | undefined) ?? 0,
                qrCents: (snap.get('salesQrCents') as number | undefined) ?? 0,
            },
            giftCardIssues: {
                cashCents: (snap.get('giftCardIssuesCashCents') as number | undefined) ?? 0,
                qrCents: (snap.get('giftCardIssuesQrCents') as number | undefined) ?? 0,
            },
            giftCardTopUps: {
                cashCents: (snap.get('giftCardTopUpsCashCents') as number | undefined) ?? 0,
                qrCents: (snap.get('giftCardTopUpsQrCents') as number | undefined) ?? 0,
            },
            accountSalePayments: {
                cashCents: (snap.get('accountSalePaymentsCashCents') as number | undefined) ?? 0,
                qrCents: (snap.get('accountSalePaymentsQrCents') as number | undefined) ?? 0,
            },
        };
        const result: SellerCashboxResult = {
            cashCents,
            qrCents,
            breakdown,
            breakdownAvailable: isBreakdownConsistent(breakdown, cashCents, qrCents),
        };
        return result;
    }

    const snap = await db.doc(`dailySummaries/${dateKey}`).get();
    // `dailySummaries.cashCents`/`qrCents` SIEMPRE significaron "solo ventas" —
    // ningún campo nuevo que leer para la fuente "sales" del admin "Todos".
    const breakdown: SellerCashboxBreakdown = {
        sales: {
            cashCents: (snap.get('cashCents') as number | undefined) ?? 0,
            qrCents: (snap.get('qrCents') as number | undefined) ?? 0,
        },
        giftCardIssues: {
            cashCents: (snap.get('giftCardIssuesCashCents') as number | undefined) ?? 0,
            qrCents: (snap.get('giftCardIssuesQrCents') as number | undefined) ?? 0,
        },
        giftCardTopUps: {
            cashCents: (snap.get('giftCardTopUpsCashCents') as number | undefined) ?? 0,
            qrCents: (snap.get('giftCardTopUpsQrCents') as number | undefined) ?? 0,
        },
        accountSalePayments: {
            cashCents: (snap.get('accountSalePaymentsCashCents') as number | undefined) ?? 0,
            qrCents: (snap.get('accountSalePaymentsQrCents') as number | undefined) ?? 0,
        },
    };
    const cashCents =
        breakdown.sales.cashCents +
        breakdown.giftCardIssues.cashCents +
        breakdown.giftCardTopUps.cashCents +
        breakdown.accountSalePayments.cashCents;
    const qrCents =
        breakdown.sales.qrCents +
        breakdown.giftCardIssues.qrCents +
        breakdown.giftCardTopUps.qrCents +
        breakdown.accountSalePayments.qrCents;
    // El total del admin "Todos" SIEMPRE se define como la suma de estas 4
    // fuentes (nunca hay un campo "total" aparte que pueda divergir) —
    // `breakdownAvailable` es siempre `true` aquí, por construcción.
    const result: SellerCashboxResult = {
        cashCents,
        qrCents,
        breakdown,
        breakdownAvailable: true,
    };
    return result;
});

/**
 * `true` solo si `breakdown` explica EXACTAMENTE el total ya autoritativo —
 * nunca al revés (el total nunca se recalcula a partir del desglose). Cubre
 * dos casos reales con la misma comprobación: un documento histórico de
 * vendedor sin los 8 campos nuevos (todo el desglose en 0, total > 0 → no
 * coincide) y cualquier discrepancia real futura (nunca se oculta).
 */
function isBreakdownConsistent(
    breakdown: SellerCashboxBreakdown,
    cashCents: number,
    qrCents: number,
): boolean {
    const breakdownCashCents =
        breakdown.sales.cashCents +
        breakdown.giftCardIssues.cashCents +
        breakdown.giftCardTopUps.cashCents +
        breakdown.accountSalePayments.cashCents;
    const breakdownQrCents =
        breakdown.sales.qrCents +
        breakdown.giftCardIssues.qrCents +
        breakdown.giftCardTopUps.qrCents +
        breakdown.accountSalePayments.qrCents;
    return breakdownCashCents === cashCents && breakdownQrCents === qrCents;
}
