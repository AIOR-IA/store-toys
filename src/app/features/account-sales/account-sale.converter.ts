import {
    DocumentData,
    FirestoreDataConverter,
    QueryDocumentSnapshot,
    SnapshotOptions,
} from '@angular/fire/firestore';
import { AccountSale, AccountSalePayment } from './account-sale.model';

/**
 * `withConverter` de `accountSales`/`accountSalePayments` (CLAUDE.md, "Datos":
 * *un `withConverter` por colección*). Solo de LECTURA en la práctica: el
 * cliente nunca escribe estas colecciones (plan §26.15) — `toFirestore` existe
 * únicamente porque el tipo del SDK lo exige.
 *
 * A diferencia de `saleConverter`, no hacía falta normalizar ningún campo ausente de
 * documentos "históricos": estas dos colecciones nacieron ya con la forma completa (Fase A).
 *
 * Ajuste posterior (plan §26.23 — rebaja): `discountCents` SÍ necesita `?? 0` al leer, mismo
 * criterio que `giftCardTopUpsCents` en `daily-summary.converter.ts` — robusto por si alguna
 * vez existe un documento sin el campo, sin que eso implique ningún backfill.
 */
export const accountSaleConverter: FirestoreDataConverter<AccountSale> = {
    toFirestore(value: AccountSale): DocumentData {
        const { code, ...data } = value;
        return data;
    },
    fromFirestore(snapshot: QueryDocumentSnapshot, options?: SnapshotOptions): AccountSale {
        const data = snapshot.data(options);
        return { ...data, code: snapshot.id, discountCents: (data['discountCents'] as number | undefined) ?? 0 } as AccountSale;
    },
};

export const accountSalePaymentConverter: FirestoreDataConverter<AccountSalePayment> = {
    toFirestore(value: AccountSalePayment): DocumentData {
        const { id, ...data } = value;
        return data;
    },
    fromFirestore(snapshot: QueryDocumentSnapshot, options?: SnapshotOptions): AccountSalePayment {
        const data = snapshot.data(options);
        return { ...data, id: snapshot.id } as AccountSalePayment;
    },
};
