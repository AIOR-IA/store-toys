import { Injectable, inject } from '@angular/core';
import {
    Firestore,
    QueryConstraint,
    QueryDocumentSnapshot,
    collection,
    doc,
    endAt,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    startAfter,
    startAt,
    where,
} from '@angular/fire/firestore';
import { Functions, httpsCallable } from '@angular/fire/functions';
import { Observable, from, map } from 'rxjs';
import { CursorPager } from '@core/data';
import { normalize } from '@core/utils';
import { accountSaleConverter, accountSalePaymentConverter } from './account-sale.converter';
import { AccountSale, AccountSalePayment, AccountSaleStatus } from './account-sale.model';
import { PaymentMethod } from '../sales/sale.model';

export type AccountSalesFilter = 'all' | AccountSaleStatus;

/**
 * Tamaño de página PROPIO de este módulo (prompt §10: "NO cambiar el PageSize
 * global de otros módulos"), nunca el `PageSize` (5/10/15) de `core/data` —
 * esta operación es poco frecuente, así que 5/7/10 (default 7) alcanza y
 * sobra. `CursorPager` acepta este tipo propio a través de su segundo
 * parámetro genérico (`core/data/paged-query.ts`), sin afectar a ningún otro
 * módulo que lo siga usando con el `PageSize` global de siempre.
 */
export type AccountSalePageSize = 5 | 7 | 10;
export const ACCOUNT_SALE_PAGE_SIZE_OPTIONS: AccountSalePageSize[] = [5, 7, 10];
export const DEFAULT_ACCOUNT_SALE_PAGE_SIZE: AccountSalePageSize = 7;

/** Cuántos abonos se traen por "página" en el historial del detalle (plan §26, prompt §25). */
const DEFAULT_PAYMENTS_PAGE_SIZE = 20;

/**
 * Cuántos abonos se traen por "página" en la sección "Abonos de Ventas a
 * Cuenta" del Historial de Ventas (ajuste posterior, prompt §17): sección
 * secundaria, "Cargar más" — un default chico, nunca el mismo tamaño que el
 * historial de abonos del detalle de una cuenta (ese es un historial
 * completo de UNA cuenta; este es un vistazo del día completo).
 */
const DEFAULT_HISTORY_PAYMENTS_PAGE_SIZE = 5;

/**
 * "¿Esto parece un código AC?" (prompt §13-§14) — mismo criterio que
 * `looksLikeCode` de Productos (`core/utils/code.util.ts`): un código nunca
 * lleva espacios, y el único formato que este módulo genera es `AC` +
 * dígitos (`functions/src/account-sales.ts`, `buildAccountSaleCode`). No se
 * reutiliza `looksLikeCode` directo porque ese heurístico es específico de
 * Productos (EAN/`MP…`) — este es su equivalente para Ventas a Cuenta, no
 * una variación de él.
 */
export function looksLikeAccountSaleCode(term: string): boolean {
    const value = term.trim();
    if (!value || /\s/.test(value)) return false;
    return /^ac\d+$/i.test(value);
}

export interface AccountSalePaymentsPage {
    rows: AccountSalePayment[];
    hasMore: boolean;
    lastDoc: QueryDocumentSnapshot<AccountSalePayment> | null;
}

/** Item de `createAccountSale` (mismo contrato que `functions/src/account-sales.ts`). */
export type CreateAccountSaleItemInput =
    | { kind: 'PRODUCT'; productId: string; quantity: number }
    | { kind: 'EXTRA'; name: string; unitPriceCents: number; quantity: number };

export interface CreateAccountSaleInput {
    accountSaleRequestId: string;
    customerName: string;
    items: CreateAccountSaleItemInput[];
    /** Rebaja fija opcional (plan §26.23), misma contrato que `createSale`. 0 = sin rebaja. */
    discountCents: number;
}

export interface CreateAccountSaleResult {
    code: string;
    totalCents: number;
}

/** Un pago de UN abono (mismo contrato que `registerAccountPayment`, plan §26.9). */
export interface AccountPaymentInput {
    method: PaymentMethod;
    amountCents: number;
    // Solo si method === 'giftcard' — el servidor nunca confía en el monto, solo en el ciclo citado.
    giftCardId?: string;
    giftCardCycleId?: string;
}

export interface RegisterAccountPaymentInput {
    accountPaymentId: string;
    accountSaleId: string;
    payments: AccountPaymentInput[];
}

export interface RegisterAccountPaymentResult {
    accountSaleId: string;
    status: AccountSaleStatus;
    paidCents: number;
    balanceCents: number;
    amountCents: number;
}

export interface DeliverAccountSaleInput {
    accountSaleId: string;
}

export interface DeliverAccountSaleResult {
    accountSaleId: string;
    status: 'delivered';
}

export interface CancelAccountSaleInput {
    accountSaleId: string;
    reason: string;
}

export interface CancelAccountSaleResult {
    accountSaleId: string;
    status: 'cancelled';
}

/**
 * Datos de `accountSales`/`accountSalePayments` (nuevo módulo, FASE B — solo
 * lectura/navegación, plan §26). Ninguna escritura pasa por aquí: crear,
 * abonar, cancelar y entregar son Cloud Functions que llegan en una fase
 * posterior — esta fase solo necesita listar, buscar y leer el detalle.
 */
@Injectable({ providedIn: 'root' })
export class AccountSalesService {
    private readonly firestore = inject(Firestore);
    private readonly functions = inject(Functions);

    private readonly accountSalesCollection = collection(this.firestore, 'accountSales').withConverter(
        accountSaleConverter,
    );
    private readonly paymentsCollection = collection(this.firestore, 'accountSalePayments').withConverter(
        accountSalePaymentConverter,
    );

    /**
     * Genera el ID de INTENCIÓN de creación, en el cliente, sin escribir nada
     * (plan §26.12, prompt §10/§32): mismo mecanismo que
     * `SalesService.generateSaleId()`/`GiftCardsService.generateTopUpId()` —
     * un `doc(collection(...)).id` del SDK, nunca timestamp ni `Math.random()`
     * manual. Una sola intención de creación = un solo id, reutilizado en
     * cada reintento; una intención NUEVA (otra cuenta) pide uno nuevo.
     */
    generateAccountSaleRequestId(): string {
        return doc(collection(this.firestore, 'accountSaleRequests')).id;
    }

    /**
     * Genera el ID de UN abono, en el cliente (prompt §11/§31) — mismo
     * mecanismo que arriba, aplicado a `accountSalePayments`.
     */
    generateAccountPaymentId(): string {
        return doc(collection(this.firestore, 'accountSalePayments')).id;
    }

    /** `createAccountSale` (Function, staff, Fase A): recalcula todo en servidor y reserva stock. */
    createAccountSale(input: CreateAccountSaleInput): Observable<CreateAccountSaleResult> {
        const callable = httpsCallable<CreateAccountSaleInput, CreateAccountSaleResult>(
            this.functions,
            'createAccountSale',
        );
        return from(callable(input)).pipe(map((result) => result.data));
    }

    /** `registerAccountPayment` (Function, staff, Fase A): aplica un abono, nunca supera el saldo. */
    registerAccountPayment(input: RegisterAccountPaymentInput): Observable<RegisterAccountPaymentResult> {
        const callable = httpsCallable<RegisterAccountPaymentInput, RegisterAccountPaymentResult>(
            this.functions,
            'registerAccountPayment',
        );
        return from(callable(input)).pipe(map((result) => result.data));
    }

    /** `deliverAccountSale` (Function, staff: admin y vendedor, FASE F): solo si PAID y balance 0. */
    deliverAccountSale(accountSaleId: string): Observable<DeliverAccountSaleResult> {
        const callable = httpsCallable<DeliverAccountSaleInput, DeliverAccountSaleResult>(
            this.functions,
            'deliverAccountSale',
        );
        return from(callable({ accountSaleId })).pipe(map((result) => result.data));
    }

    /** `cancelAccountSale` (Function, solo admin, FASE F): solo si PENDING y paidCents === 0. */
    cancelAccountSale(accountSaleId: string, reason: string): Observable<CancelAccountSaleResult> {
        const callable = httpsCallable<CancelAccountSaleInput, CancelAccountSaleResult>(
            this.functions,
            'cancelAccountSale',
        );
        return from(callable({ accountSaleId, reason })).pipe(map((result) => result.data));
    }

    /**
     * Paginador por cursores (plan §12.1/§26), con dos caminos igual que
     * Productos (plan §12.2):
     *
     * - Sin término → `orderBy('createdAt', 'desc')` (prompt §11: más
     *   recientes primero), con o sin filtro de estado.
     * - Con término → prefijo sobre `customerNameLower` (`startAt`/`endAt`).
     *
     * La búsqueda POR CÓDIGO no pasa por aquí: se resuelve con `lookupByCode`
     * (1 lectura), nunca contra esta colección (prompt §14).
     */
    createPager(
        filter: AccountSalesFilter,
        searchTerm: string,
        pageSize: AccountSalePageSize,
    ): CursorPager<AccountSale, AccountSalePageSize> {
        const term = normalize(searchTerm);

        const baseConstraints = (): QueryConstraint[] => {
            const constraints: QueryConstraint[] = [];
            if (filter !== 'all') {
                constraints.push(where('status', '==', filter));
            }
            if (term) {
                constraints.push(orderBy('customerNameLower'));
                constraints.push(startAt(term));
                constraints.push(endAt(term + ''));
            } else {
                constraints.push(orderBy('createdAt', 'desc'));
            }
            return constraints;
        };

        return new CursorPager<AccountSale, AccountSalePageSize>(
            (extra) => query(this.accountSalesCollection, ...baseConstraints(), ...extra),
            () => query(this.accountSalesCollection, ...baseConstraints()),
            pageSize,
        );
    }

    /** Resuelve un código AC a su cuenta (prompt §14). 1 lectura, nunca recorre la colección. */
    lookupByCode(code: string): Observable<AccountSale | null> {
        const normalized = code.trim().toUpperCase();
        return from(getDoc(doc(this.accountSalesCollection, normalized))).pipe(
            map((snap) => (snap.exists() ? snap.data() : null)),
        );
    }

    /** Lectura directa del detalle (prompt §18/§27): mismo mecanismo que `lookupByCode`. */
    getAccountSale(code: string): Observable<AccountSale | null> {
        return this.lookupByCode(code);
    }

    /**
     * Lee UN abono directo por su ID (FASE D, prompt §18/§19): el ID del
     * documento es exactamente `accountPaymentId` (plan §26), así que esto
     * es 1 lectura, nunca una búsqueda — se usa para ofrecer "Imprimir
     * comprobante" justo después de crear la cuenta o de registrar un
     * abono nuevo, sin tener que paginar el historial para encontrarlo.
     */
    getPayment(paymentId: string): Observable<AccountSalePayment | null> {
        return from(getDoc(doc(this.paymentsCollection, paymentId))).pipe(
            map((snap) => (snap.exists() ? snap.data() : null)),
        );
    }

    /**
     * Historial de abonos de UNA cuenta (prompt §22/§25), paginado "cargar
     * más" (nunca la colección completa, nunca sin `limit()`): orden
     * cronológico ascendente, para leer el historial igual que el prompt lo
     * ejemplifica (el abono más viejo primero). Requiere el índice compuesto
     * `accountSalePayments(accountSaleId, createdAt)`.
     */
    async listPaymentsPage(
        accountSaleId: string,
        after: QueryDocumentSnapshot<AccountSalePayment> | null = null,
        pageSize = DEFAULT_PAYMENTS_PAGE_SIZE,
    ): Promise<AccountSalePaymentsPage> {
        const constraints: QueryConstraint[] = [
            where('accountSaleId', '==', accountSaleId),
            orderBy('createdAt', 'asc'),
        ];
        if (after) constraints.push(startAfter(after));
        constraints.push(limit(pageSize + 1));

        const snap = await getDocs(query(this.paymentsCollection, ...constraints));
        const docs = snap.docs.slice(0, pageSize);
        return {
            rows: docs.map((d) => d.data()),
            hasMore: snap.docs.length > pageSize,
            lastDoc: docs.length ? docs[docs.length - 1] : null,
        };
    }

    /**
     * Abonos de Ventas a Cuenta de UN día (ajuste posterior, sección
     * "Abonos de Ventas a Cuenta" del Historial de Ventas, prompt §13-§17):
     * query directa (no una Cloud Function — "serán pocos registros", prompt
     * §16), siempre acotada con `dateKey` + `limit()`, nunca la colección
     * completa. `sellerId` opcional filtra por `performedBy` — QUIEN COBRÓ el
     * abono, nunca `createdBy` de la cuenta (prompt §15).
     *
     * Dos formas de query reales, cada una con su propio índice compuesto
     * (`firestore.indexes.json`): sin `sellerId` → `(dateKey, createdAt)`;
     * con `sellerId` → `(dateKey, performedBy, createdAt)`. El llamador
     * decide `sellerId` según el rol — un vendedor SIEMPRE pasa su propio UID,
     * nunca `undefined` (eso es exclusivo de "admin + Todos").
     */
    async listPaymentsByDate(
        dateKey: string,
        sellerId: string | undefined,
        after: QueryDocumentSnapshot<AccountSalePayment> | null = null,
        pageSize = DEFAULT_HISTORY_PAYMENTS_PAGE_SIZE,
    ): Promise<AccountSalePaymentsPage> {
        const constraints: QueryConstraint[] = [where('dateKey', '==', dateKey)];
        if (sellerId) constraints.push(where('performedBy', '==', sellerId));
        constraints.push(orderBy('createdAt', 'asc'));
        if (after) constraints.push(startAfter(after));
        constraints.push(limit(pageSize + 1));

        const snap = await getDocs(query(this.paymentsCollection, ...constraints));
        const docs = snap.docs.slice(0, pageSize);
        return {
            rows: docs.map((d) => d.data()),
            hasMore: snap.docs.length > pageSize,
            lastDoc: docs.length ? docs[docs.length - 1] : null,
        };
    }
}
