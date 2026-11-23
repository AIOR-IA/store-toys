import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { db } from './admin';

/**
 * `dailySellerSummaries/{dateKey}_{sellerId}` — resumen de caja (efectivo/QR)
 * de UN vendedor en UN día, escrito EN LA MISMA transacción que ya mueve el
 * dinero real (`createSale`/`cancelSale`/`activateGiftCard`/`topUpGiftCard`),
 * nunca en una llamada aparte — write-time aggregation, igual que
 * `dailySummaries` (plan §19.2), pero particionado por vendedor para que
 * `getSellerCashbox` resuelva "caja de Mariela el 17/11" con UNA sola lectura
 * de documento en vez de 3 agregaciones sobre `sales`/`giftCardIssues`/
 * `giftCardTopUps`.
 *
 * Representa exactamente DINERO NUEVO cobrado por ese vendedor: cash/QR de
 * ventas (incluido el complemento de un pago mixto o de Gift Card+efectivo/QR,
 * nunca `giftCardCents` aplicado), cash/QR de activaciones (payments[] de la
 * emisión, nunca un `origin: 'replacement'`) y cash/QR de recargas. El ID
 * determinista (`${dateKey}_${sellerId}`) usa el UID de Firebase Auth —
 * nunca el nombre — que son los caracteres que ya usan como ID de documento
 * en todo el proyecto (`users/{uid}`): seguros para un path de Firestore.
 *
 * Mismo motivo que `dailySummaries` para NUNCA usar `FieldValue.increment()`
 * en los campos de dinero: puede degradar a `doubleValue` cuando el valor base
 * es exactamente `0` (caso real ya documentado en `sales.ts`). Se lee dentro
 * de la misma transacción, se suma en JavaScript como entero, se verifica y
 * se escribe como literal.
 */
export function dailySellerSummaryRef(dateKey: string, sellerId: string) {
    return db.doc(`dailySellerSummaries/${dateKey}_${sellerId}`);
}

function assertSafeIntegerCents(value: number, field: string): number {
    if (!Number.isSafeInteger(value)) {
        throw new HttpsError('internal', `Error interno de cálculo monetario en "${field}". Intenta nuevamente.`);
    }
    return value;
}

/**
 * Origen del dinero (ajuste posterior — desglose de caja, Historial de
 * Ventas): identifica CUÁL de los 5 eventos que ya actualizaban `cashCents`/
 * `qrCents` consolidados generó este delta. Los nombres espejan tal cual los
 * campos homólogos ya existentes en `dailySummaries` (`giftCardIssuesCashCents`,
 * `giftCardTopUpsCashCents`, `accountSalePaymentsCashCents`) — mismo
 * vocabulario, nunca una convención nueva.
 */
export type SellerSummarySource = 'sales' | 'giftCardIssues' | 'giftCardTopUps' | 'accountSalePayments';

export interface SellerSummaryDelta {
    dateKey: string;
    sellerId: string;
    sellerName: string;
    /** De qué evento viene este delta — alimenta el desglose aditivo, nunca cambia `cashCents`/`qrCents`. */
    source: SellerSummarySource;
    cashDeltaCents: number;
    qrDeltaCents: number;
}

const SELLER_SUMMARY_SOURCES: readonly SellerSummarySource[] = [
    'sales',
    'giftCardIssues',
    'giftCardTopUps',
    'accountSalePayments',
];

/**
 * Aplica el delta (positivo en `createSale`/activaciones/recargas/abonos,
 * negativo en `cancelSale`) sobre el documento ya leído (`tx.get(ref)`, ANTES
 * de cualquier escritura de la transacción — mismo requisito de Firestore que
 * ya respeta `dailySummaries`). `snap` es ese mismo read.
 *
 * Ajuste posterior (desglose de caja, Historial de Ventas): además de
 * `cashCents`/`qrCents` (el TOTAL consolidado, semántica SIN CAMBIOS), escribe
 * en la MISMA llamada el desglose aditivo por origen —
 * `${source}CashCents`/`${source}QrCents` — una sola actualización de
 * transacción, nunca dos llamadas al mismo documento (plan, punto §29).
 * Documentos anteriores a este ajuste no tienen los 8 campos de desglose:
 * se leen con `?? 0`, nunca backfill — `getSellerCashbox` es quien detecta
 * esa brecha histórica (comparando el desglose contra el total) y marca
 * `breakdownAvailable: false`, nunca inventa ceros engañosos.
 */
export function applySellerSummaryDelta(
    tx: FirebaseFirestore.Transaction,
    ref: FirebaseFirestore.DocumentReference,
    snap: FirebaseFirestore.DocumentSnapshot,
    delta: SellerSummaryDelta,
): void {
    const cashCents = assertSafeIntegerCents(
        ((snap.exists ? (snap.get('cashCents') as number) : 0) ?? 0) + delta.cashDeltaCents,
        'dailySellerSummaries.cashCents',
    );
    const qrCents = assertSafeIntegerCents(
        ((snap.exists ? (snap.get('qrCents') as number) : 0) ?? 0) + delta.qrDeltaCents,
        'dailySellerSummaries.qrCents',
    );

    const cashField = `${delta.source}CashCents`;
    const qrField = `${delta.source}QrCents`;
    const sourceCashCents = assertSafeIntegerCents(
        ((snap.exists ? (snap.get(cashField) as number | undefined) : undefined) ?? 0) + delta.cashDeltaCents,
        `dailySellerSummaries.${cashField}`,
    );
    const sourceQrCents = assertSafeIntegerCents(
        ((snap.exists ? (snap.get(qrField) as number | undefined) : undefined) ?? 0) + delta.qrDeltaCents,
        `dailySellerSummaries.${qrField}`,
    );

    if (!snap.exists) {
        const breakdownBaseline: Record<string, number> = {};
        for (const source of SELLER_SUMMARY_SOURCES) {
            breakdownBaseline[`${source}CashCents`] = 0;
            breakdownBaseline[`${source}QrCents`] = 0;
        }
        tx.create(ref, {
            dateKey: delta.dateKey,
            sellerId: delta.sellerId,
            sellerName: delta.sellerName,
            cashCents,
            qrCents,
            ...breakdownBaseline,
            [cashField]: sourceCashCents,
            [qrField]: sourceQrCents,
            updatedAt: FieldValue.serverTimestamp(),
        });
        return;
    }
    tx.update(ref, {
        sellerName: delta.sellerName,
        cashCents,
        qrCents,
        [cashField]: sourceCashCents,
        [qrField]: sourceQrCents,
        updatedAt: FieldValue.serverTimestamp(),
    });
}
