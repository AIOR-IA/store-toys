import { Timestamp } from '@angular/fire/firestore';
import { Payment, SaleItem } from '../sales/sale.model';

/**
 * Modelo de `accountSales/{code}` / `accountSalePayments/{id}` (nuevo módulo,
 * docs/architecture/mi-pimpollito-plan.md §26). `items`/`payments[]` reutilizan
 * EXACTAMENTE los tipos de `sale.model.ts` (`SaleItem` = `ProductSaleItem |
 * ExtraSaleItem`, `Payment`): son los mismos snapshots que ya escribe
 * `createSale`, y `functions/src/account-sales.ts` los produce con la misma
 * forma — no hay ningún tipo nuevo que inventar para el contenido de la
 * cuenta o de un abono, solo para la cuenta/el abono en sí.
 *
 * FASE B (solo lectura): el cliente nunca escribe estos documentos — las
 * Rules cierran `allow create, update, delete: if false` (plan §26.15); solo
 * `createAccountSale`/`registerAccountPayment`/`cancelAccountSale`/
 * `deliverAccountSale` (Admin SDK) los producen.
 */
export type AccountSaleStatus = 'PENDING' | 'PAID' | 'DELIVERED' | 'CANCELLED';

export interface AccountSale {
    code: string; // del ID del documento — NO se guarda en el documento

    customerName: string;
    customerNameLower: string; // búsqueda por prefijo, mismo patrón que Product.nameLower

    items: SaleItem[]; // snapshot congelado, mismo tipo que Sale.items

    subtotalCents: number; // suma de items antes de rebaja
    /**
     * Rebaja fija opcional (plan §26.23, ajuste posterior — ya NO "sin rebajas"), igual
     * semántica que `Sale.discountCents`: solo se elige al CREAR, congelada para siempre
     * después — no existe `editAccountSale`. Opcional/`?? 0` al leer (`account-sale.converter.ts`):
     * una `AccountSale` anterior a este ajuste no tiene el campo, se interpreta como sin rebaja.
     */
    discountCents: number;
    totalCents: number; // = subtotalCents - discountCents (recalculado SIEMPRE en servidor)

    paidCents: number; // snapshot autoritativo — NUNCA sumar accountSalePayments en el cliente
    balanceCents: number; // snapshot autoritativo — ídem

    status: AccountSaleStatus;

    createdAt: Timestamp;
    createdBy: string;
    createdByName: string;
    dateKey: string; // 'YYYY-MM-DD' en America/La_Paz
    monthKey: string;
    year: number;

    paidAt: Timestamp | null;

    deliveredAt: Timestamp | null;
    deliveredBy: string | null;
    deliveredByName: string | null;

    cancelledAt: Timestamp | null;
    cancelledBy: string | null;
    cancelledByName: string | null;
    cancelReason: string | null;
}

/** `accountSalePayments/{id}` — un abono. Solo auditoría/visualización (plan §26.4). */
export interface AccountSalePayment {
    id: string; // del ID del documento — NO se guarda en el documento
    accountSaleId: string; // = AccountSale.code

    payments: Payment[]; // misma forma que Sale.payments (incluye los campos de Gift Card)

    amountCents: number; // = Σ payments[].amountCents, lo que bajó el saldo de la cuenta
    balanceBeforeCents: number;
    balanceAfterCents: number;

    cashCents: number;
    qrCents: number;
    giftCardCents: number;

    performedBy: string; // QUIEN COBRÓ este abono — no necesariamente quien creó la cuenta
    performedByName: string;

    createdAt: Timestamp;
    dateKey: string;
    monthKey: string;
    year: number;
}
