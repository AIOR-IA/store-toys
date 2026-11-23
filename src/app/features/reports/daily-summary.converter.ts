import {
    DocumentData,
    FirestoreDataConverter,
    QueryDocumentSnapshot,
    SnapshotOptions,
} from '@angular/fire/firestore';
import { DailySummary } from './daily-summary.model';

/**
 * `withConverter` de `dailySummaries` (CLAUDE.md, "Datos"). Solo lectura:
 * Reportes nunca escribe aquí.
 *
 * `giftCardIssuesCashCents`/`giftCardIssuesQrCents` son campos NUEVOS de la
 * Fase 6 (plan §8.7): un `dailySummaries/{dateKey}` creado por `createSale`
 * ANTES de que la Fase 6 existiera nunca los tuvo, y nada los retroactiva —
 * `createSale`/`cancelSale` solo tocan esos dos campos cuando además hay una
 * gift card de por medio, y un `update` de Firestore nunca agrega un campo
 * que no menciona. Verificado en vivo: `dailySummaries/2026-09-13` (un día
 * sin ninguna `giftCardIssues.dateKey == '2026-09-13'`) no tiene esos dos
 * campos en absoluto — no es un descuadre financiero, es un día sin
 * actividad de gift card, así que su valor real siempre fue 0. Coalescer a 0
 * aquí es el mismo criterio defensivo que ya usa el servidor
 * (`functions/src/sales.ts`, `assertSafeIntegerCents`) para leer un campo que
 * puede faltar en un documento antiguo — nunca un intento de maquillar un
 * total que no cuadra.
 */
export const dailySummaryConverter: FirestoreDataConverter<DailySummary> = {
    toFirestore(summary: DailySummary): DocumentData {
        return summary;
    },
    fromFirestore(snapshot: QueryDocumentSnapshot, options?: SnapshotOptions): DailySummary {
        const data = snapshot.data(options) as DailySummary;
        return {
            ...data,
            // Resúmenes anteriores al ajuste de rebaja (mismo criterio que los
            // dos campos de gift card de abajo): sin el campo = sin rebajas.
            discountCents: data.discountCents ?? 0,
            giftCardIssuesCashCents: data.giftCardIssuesCashCents ?? 0,
            giftCardIssuesQrCents: data.giftCardIssuesQrCents ?? 0,
            // Recargas de saldo (Fase C, plan §16.22): un resumen anterior a
            // esta fase (o un día sin ninguna recarga) no tiene estos campos
            // — mismo criterio defensivo que los de arriba.
            giftCardTopUpsCents: data.giftCardTopUpsCents ?? 0,
            giftCardTopUpsCashCents: data.giftCardTopUpsCashCents ?? 0,
            giftCardTopUpsQrCents: data.giftCardTopUpsQrCents ?? 0,
            // Abonos de Ventas a Cuenta (FASE E): un resumen anterior a esta
            // fase, o un día sin ningún abono, no tiene estos 4 campos —
            // mismo criterio defensivo que los de recargas de arriba.
            accountSalePaymentsCents: data.accountSalePaymentsCents ?? 0,
            accountSalePaymentsCashCents: data.accountSalePaymentsCashCents ?? 0,
            accountSalePaymentsQrCents: data.accountSalePaymentsQrCents ?? 0,
            accountSalePaymentsGiftCardCents: data.accountSalePaymentsGiftCardCents ?? 0,
            // Rediseño del PDF ejecutivo: un resumen anterior a este ajuste
            // (o un día sin ningún Extra vendido) no tiene este campo — sin
            // Extras ese día, mismo criterio defensivo de arriba.
            extras: data.extras ?? {},
        };
    },
};
