import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { db } from './admin';
import { assertActive, assertAdmin } from './guards';
import { dateKeys } from './date-keys';
import { normalize } from './normalize';
import { resolveGiftCardBalance, resolveGiftCardBalanceRevision } from './giftcards';
import { applySellerSummaryDelta, dailySellerSummaryRef } from './daily-seller-summary';
import { applyDiscount, parseDiscountCents } from './sale-discount';

/**
 * Cloud Functions de Ventas a Cuenta (nuevo módulo, docs/architecture/mi-pimpollito-plan.md
 * §26 — FASE A, solo backend/modelo, sin UI todavía).
 *
 * Permite compras donde el cliente no paga todo en el momento: paga en varias visitas
 * ("abonos") hasta llegar a saldo 0, y solo entonces los productos quedan listos para que el
 * vendedor confirme la entrega física.
 *
 * Entidad COMPLETAMENTE SEPARADA de `sales` (plan §26.1): nunca se crea un documento en
 * `sales` al completar el pago — los abonos cash/QR son el único dinero real, y crearla al
 * final duplicaría dinero ya contabilizado abono por abono (ver §26.16, bloqueante de
 * integración con Reportes, todavía pendiente a propósito en esta fase).
 *
 * Región `southamerica-west1`, la misma que Firestore y el resto de las Functions (plan §7.3).
 *
 * Los validadores de forma de `items[]`/`payments[]` de abajo están DUPLICADOS (no
 * importados) de los equivalentes en `sales.ts` — ese archivo no los exporta hoy, y esta fase
 * pide explícitamente no tocar módulos existentes. Ver plan §26.14 para el porqué completo.
 */
const REGION = 'southamerica-west1';
const MAX_ITEMS = 50;
const MAX_CUSTOMER_NAME_LENGTH = 120;
const MAX_EXTRA_NAME_LENGTH = 80;
const MAX_CANCEL_REASON_LENGTH = 300;

type PaymentMethod = 'cash' | 'qr' | 'giftcard';
const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'qr', 'giftcard'];

type AccountSaleItemKind = 'PRODUCT' | 'EXTRA';

interface AccountSaleProductItemInput {
    kind: 'PRODUCT';
    productId: string;
    quantity: number;
}

interface AccountSaleExtraItemInput {
    kind: 'EXTRA';
    name: string;
    unitPriceCents: number;
    quantity: number;
}

type AccountSaleItemInput = AccountSaleProductItemInput | AccountSaleExtraItemInput;

interface CreateAccountSaleData {
    accountSaleRequestId: string;
    customerName: string;
    items: AccountSaleItemInput[];
    // Rebaja fija opcional (plan §26.23, igual semántica que `createSale`,
    // `functions/src/sale-discount.ts`). Ausente = sin rebaja. El servidor
    // nunca confía en un `totalCents` enviado por el cliente: siempre lo
    // recalcula como `subtotalCents - discountCents`.
    discountCents?: number;
}

interface AccountPaymentInput {
    method: PaymentMethod;
    amountCents: number;
    // Solo si method === 'giftcard' — mismo contrato que CreateSalePaymentInput en sales.ts:
    // el servidor nunca confía en el monto, solo en el ciclo exacto a citar.
    giftCardId?: string;
    giftCardCycleId?: string;
}

interface RegisterAccountPaymentData {
    accountPaymentId: string;
    accountSaleId: string;
    payments: AccountPaymentInput[];
}

interface CancelAccountSaleData {
    accountSaleId: string;
    reason: string;
}

interface DeliverAccountSaleData {
    accountSaleId: string;
}

function requireDocId(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
        throw new HttpsError('invalid-argument', `El campo "${field}" es inválido.`);
    }
    return value;
}

function assertSafeIntegerCents(value: number, field: string): number {
    if (!Number.isSafeInteger(value)) {
        throw new HttpsError(
            'internal',
            `Error interno de cálculo monetario en "${field}". Intenta nuevamente.`,
        );
    }
    return value;
}

function requireItemQuantity(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        throw new HttpsError('invalid-argument', 'La cantidad de cada artículo debe ser un entero mayor a 0.');
    }
    return value;
}

function requireExtraName(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new HttpsError('invalid-argument', 'El nombre del extra es obligatorio.');
    }
    return value.trim().slice(0, MAX_EXTRA_NAME_LENGTH);
}

function requireExtraUnitPriceCents(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        throw new HttpsError('invalid-argument', 'El precio del extra es inválido.');
    }
    return value;
}

function requireCustomerName(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new HttpsError('invalid-argument', 'El nombre del cliente es obligatorio.');
    }
    return value.trim().slice(0, MAX_CUSTOMER_NAME_LENGTH);
}

interface ValidatedAccountSaleItems {
    products: AccountSaleProductItemInput[];
    extras: AccountSaleExtraItemInput[];
}

/**
 * Valida la FORMA del payload de items, antes de cualquier lectura de Firestore — mismo
 * criterio que `validateItemsShape` de `sales.ts`: PRODUCT se fusiona por `productId`
 * (escanear el mismo código dos veces suma cantidad en una sola línea); EXTRA nunca se
 * fusiona (cada línea del carrito queda como su propia entrada).
 */
function validateAccountSaleItemsShape(value: unknown): ValidatedAccountSaleItems {
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ITEMS) {
        throw new HttpsError(
            'invalid-argument',
            `La cuenta debe tener entre 1 y ${MAX_ITEMS} artículos.`,
        );
    }

    const merged = new Map<string, number>();
    const extras: AccountSaleExtraItemInput[] = [];

    for (const raw of value) {
        const kind: AccountSaleItemKind = (raw as { kind?: unknown })?.kind === 'EXTRA' ? 'EXTRA' : 'PRODUCT';

        if (kind === 'EXTRA') {
            const name = requireExtraName((raw as { name?: unknown })?.name);
            const unitPriceCents = requireExtraUnitPriceCents(
                (raw as { unitPriceCents?: unknown })?.unitPriceCents,
            );
            const quantity = requireItemQuantity((raw as { quantity?: unknown })?.quantity);
            extras.push({ kind: 'EXTRA', name, unitPriceCents, quantity });
            continue;
        }

        const productId = requireDocId((raw as { productId?: unknown })?.productId, 'productId');
        const quantity = requireItemQuantity((raw as { quantity?: unknown })?.quantity);
        merged.set(productId, (merged.get(productId) ?? 0) + quantity);
    }

    const products = Array.from(merged, ([productId, quantity]) => ({
        kind: 'PRODUCT' as const,
        productId,
        quantity,
    }));
    return { products, extras };
}

/**
 * Valida la FORMA de `payments[]` de UN ABONO: mismas combinaciones que `createSale`
 * (plan §26.9) — cash, qr, cash+qr, giftcard, giftcard+cash, giftcard+qr. Máximo 2 pagos, ≤ 1
 * gift card, ningún método repetido. A diferencia de `validatePaymentsShape` de `sales.ts`,
 * aquí NO se valida que la suma calce contra un total fijo — eso lo hace el caller contra el
 * `balanceCents` leído dentro de la transacción (un abono es, por diseño, parcial).
 */
function validateAccountPaymentsShape(value: unknown): AccountPaymentInput[] {
    if (!Array.isArray(value) || value.length < 1) {
        throw new HttpsError('invalid-argument', 'El abono debe tener al menos una forma de pago.');
    }
    if (value.length > 2) {
        throw new HttpsError(
            'invalid-argument',
            'Un abono admite como máximo dos formas de pago (efectivo + QR, gift card + efectivo o gift card + QR).',
        );
    }

    const payments = value.map((raw) => {
        const method = (raw as { method?: unknown })?.method;
        if (typeof method !== 'string' || !PAYMENT_METHODS.includes(method as PaymentMethod)) {
            throw new HttpsError('invalid-argument', 'Esa forma de pago todavía no está disponible.');
        }
        const amountCents = (raw as { amountCents?: unknown })?.amountCents;
        if (
            typeof amountCents !== 'number' ||
            !Number.isSafeInteger(amountCents) ||
            amountCents <= 0
        ) {
            throw new HttpsError('invalid-argument', 'El monto abonado es inválido.');
        }

        if (method === 'giftcard') {
            const giftCardId = requireDocId((raw as { giftCardId?: unknown })?.giftCardId, 'giftCardId');
            const giftCardCycleId = requireDocId(
                (raw as { giftCardCycleId?: unknown })?.giftCardCycleId,
                'giftCardCycleId',
            );
            return { method: method as PaymentMethod, amountCents, giftCardId, giftCardCycleId };
        }
        return { method: method as PaymentMethod, amountCents };
    });

    const giftcardCount = payments.filter((p) => p.method === 'giftcard').length;
    if (giftcardCount > 1) {
        throw new HttpsError('invalid-argument', 'Solo se admite una gift card por abono.');
    }
    if (new Set(payments.map((p) => p.method)).size !== payments.length) {
        throw new HttpsError('invalid-argument', 'No se puede repetir la misma forma de pago en un abono.');
    }

    return payments;
}

async function assertStaffRole(auth: Parameters<typeof assertActive>[0]) {
    const snap = await assertActive(auth);
    const role = snap.get('role');
    if (role !== 'admin' && role !== 'user') {
        throw new HttpsError('permission-denied', 'Rol no autorizado.');
    }
    return snap;
}

function staffName(snap: FirebaseFirestore.DocumentSnapshot): string {
    return `${snap.get('firstName')} ${snap.get('lastName')}`.trim();
}

/**
 * Techo defensivo de intentos al buscar el siguiente código AC libre (plan §26.13, mismo
 * criterio que `MAX_GENERATION_ATTEMPTS` de `giftcards.ts`): a esta escala nunca se acerca,
 * solo evita que un contador corrupto a mano cuelgue la Function en un bucle infinito.
 */
const MAX_CODE_GENERATION_ATTEMPTS = 10000;
const ACCOUNT_SALE_CODE_COUNTER_ID = 'global';
const ACCOUNT_SALE_CODE_MIN_DIGITS = 6;

function buildAccountSaleCode(seq: number): string {
    return `AC${String(seq).padStart(ACCOUNT_SALE_CODE_MIN_DIGITS, '0')}`;
}

/**
 * Reserva el siguiente código AC libre, DENTRO de la misma transacción que crea la cuenta
 * (plan §26.13, mismo patrón que `reserveGeneratedCodes` de `giftcards.ts`): el contador solo
 * indica por dónde empezar a buscar — la fuente real de unicidad sigue siendo
 * `accountSales/{code}`, verificada candidato por candidato antes de aceptarlo.
 */
async function reserveAccountSaleCode(tx: FirebaseFirestore.Transaction): Promise<{
    code: string;
    counterRef: FirebaseFirestore.DocumentReference;
    counterExists: boolean;
    finalSeq: number;
}> {
    const counterRef = db.doc(`accountSaleCodeCounters/${ACCOUNT_SALE_CODE_COUNTER_ID}`);
    const counterSnap = await tx.get(counterRef);
    const counterExists = counterSnap.exists;
    let seq = counterExists ? ((counterSnap.get('seq') as number) ?? 0) : 0;

    let attempts = 0;
    while (true) {
        attempts++;
        if (attempts > MAX_CODE_GENERATION_ATTEMPTS) {
            throw new HttpsError('internal', 'No se pudo generar un código único. Intenta nuevamente.');
        }
        seq++;
        const candidate = buildAccountSaleCode(seq);
        const candidateSnap = await tx.get(db.doc(`accountSales/${candidate}`));
        if (!candidateSnap.exists) {
            return { code: candidate, counterRef, counterExists, finalSeq: seq };
        }
    }
}

function writeAccountSaleCodeCounter(
    tx: FirebaseFirestore.Transaction,
    counterRef: FirebaseFirestore.DocumentReference,
    counterExists: boolean,
    finalSeq: number,
): void {
    if (counterExists) {
        tx.update(counterRef, { seq: finalSeq, updatedAt: FieldValue.serverTimestamp() });
    } else {
        tx.create(counterRef, {
            seq: finalSeq,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
        });
    }
}

/**
 * Crea una Venta a Cuenta (plan §26.6, §26.12): recalcula precios/total en servidor, reserva
 * stock de los PRODUCT (mismo mecanismo que `createSale`), genera el código AC, y queda
 * `PENDING` con `paidCents: 0`. NO recibe el primer pago — eso es una llamada separada a
 * `registerAccountPayment` (decisión explícita de Fase A, para simplificar tests/idempotencia;
 * ver plan §26 — si una fase futura necesita atomicidad única cuenta+primer pago, se revisa
 * antes de producción).
 *
 * Idempotente por `accountSaleRequestId` (plan §26.12): un doble clic/retry no puede crear
 * dos cuentas ni reservar stock dos veces — a diferencia de `createSale` (que usa `tx.create()`
 * sobre un ID pre-generado como único mecanismo), aquí el ID del recurso final (el código AC)
 * lo decide el SERVIDOR, así que la idempotencia necesita su propio ledger de intención
 * (`accountSaleRequests/{accountSaleRequestId}`), mismo patrón que `topUpGiftCard`.
 *
 * Rebaja fija opcional (plan §26.23, ajuste posterior a la Fase A — ya NO es "sin rebajas"):
 * solo se puede elegir AQUÍ, al crear — `registerAccountPayment`/`cancelAccountSale`/
 * `deliverAccountSale` nunca la tocan, y no existe ningún `editAccountSale`.
 * `totalCents = subtotalCents - discountCents` SIEMPRE se calcula en servidor
 * (`applyDiscount`/`parseDiscountCents`, reutilizados tal cual de `sale-discount.ts`, el mismo
 * módulo que ya usa `createSale` — nunca duplicados); el cliente nunca decide el total. La
 * rebaja nunca es dinero: no toca `dailySummaries`/`dailySellerSummaries` (eso sigue siendo
 * exclusivo de los abonos reales, plan §26.21).
 */
export const createAccountSale = onCall<CreateAccountSaleData>({ region: REGION }, async (request) => {
    const staffSnap = await assertStaffRole(request.auth);
    const uid = request.auth!.uid;
    const name = staffName(staffSnap);

    const requestId = requireDocId(request.data.accountSaleRequestId, 'accountSaleRequestId');
    const customerName = requireCustomerName(request.data.customerName);
    const { products: productItems, extras: extraItems } = validateAccountSaleItemsShape(
        request.data.items,
    );
    // Rebaja (plan §26.23): misma lista cerrada y misma validación de FORMA que `createSale`
    // (`parseDiscountCents`, reutilizada sin duplicar) — todavía no se valida contra el
    // subtotal (eso exige haber recalculado los precios reales, más abajo).
    const discountCents = parseDiscountCents(request.data.discountCents);

    const settingsSnap = await db.doc('settings/app').get();
    const allowSaleWithoutStock = settingsSnap.get('allowSaleWithoutStock') !== false;
    const timezone = (settingsSnap.get('timezone') as string) || 'America/La_Paz';

    const requestRef = db.doc(`accountSaleRequests/${requestId}`);
    const productRefs = productItems.map((item) => db.doc(`products/${item.productId}`));

    // Firma determinística de la intención (plan §26.12/§26.23): `productItems` ya viene
    // fusionado por `productId` desde `validateAccountSaleItemsShape`, así que dos envíos
    // equivalentes del mismo carrito producen SIEMPRE la misma firma, sin importar el orden
    // original. `discountCents` forma parte de la intención: el mismo requestId con los
    // mismos items pero otra rebaja es una intención DISTINTA, nunca el mismo retry.
    const itemsSignature = JSON.stringify({
        products: productItems.map((p) => [p.productId, p.quantity]),
        extras: extraItems.map((e) => [e.name, e.unitPriceCents, e.quantity]),
        discountCents,
    });

    const result = await db.runTransaction(async (tx) => {
        // Idempotencia: PRIMERA lectura de la transacción (mismo orden que `topUpGiftCard`).
        const existingRequestSnap = await tx.get(requestRef);
        if (existingRequestSnap.exists) {
            const sameRequest =
                existingRequestSnap.get('customerName') === customerName &&
                existingRequestSnap.get('itemsSignature') === itemsSignature &&
                existingRequestSnap.get('performedBy') === uid;
            if (!sameRequest) {
                throw new HttpsError(
                    'failed-precondition',
                    'Este identificador de solicitud ya fue utilizado para otra operación.',
                );
            }
            return {
                code: existingRequestSnap.get('resultCode') as string,
                totalCents: existingRequestSnap.get('resultTotalCents') as number,
            };
        }

        const productSnaps = await Promise.all(productRefs.map((ref) => tx.get(ref)));

        const items: {
            kind: 'PRODUCT';
            productId: string;
            code: string;
            name: string;
            unitPriceCents: number;
            quantity: number;
            subtotalCents: number;
        }[] = [];

        for (let i = 0; i < productItems.length; i++) {
            const snap = productSnaps[i];
            if (!snap.exists) {
                throw new HttpsError('not-found', 'Uno de los productos ya no existe.');
            }
            if (snap.get('isActive') !== true) {
                throw new HttpsError(
                    'failed-precondition',
                    `El producto "${snap.get('name')}" no está disponible.`,
                );
            }
            const quantity = productItems[i].quantity;
            const stock = snap.get('stock') as number;
            if (!allowSaleWithoutStock && stock < quantity) {
                throw new HttpsError('failed-precondition', `Stock insuficiente para "${snap.get('name')}".`);
            }
            const unitPriceCents = assertSafeIntegerCents(
                snap.get('priceCents') as number,
                'products.priceCents',
            );
            items.push({
                kind: 'PRODUCT',
                productId: snap.id,
                code: snap.get('code') as string,
                name: snap.get('name') as string,
                unitPriceCents,
                quantity,
                subtotalCents: assertSafeIntegerCents(unitPriceCents * quantity, 'items[].subtotalCents'),
            });
        }

        const extraSaleItems = extraItems.map((extra) => ({
            kind: 'EXTRA' as const,
            name: extra.name,
            unitPriceCents: extra.unitPriceCents,
            quantity: extra.quantity,
            subtotalCents: assertSafeIntegerCents(
                extra.unitPriceCents * extra.quantity,
                'items[].subtotalCents',
            ),
        }));
        const allItems = [...items, ...extraSaleItems];

        const subtotalCents = assertSafeIntegerCents(
            allItems.reduce((sum, item) => sum + item.subtotalCents, 0),
            'accountSale.subtotalCents',
        );
        // Rebaja fija opcional (plan §26.23): misma función que `createSale`
        // (`applyDiscount`, reutilizada sin duplicar) — nunca deja el total en 0 o negativo,
        // y el total SIEMPRE se recalcula aquí, nunca se confía en nada enviado por Angular.
        const totalCents = assertSafeIntegerCents(
            applyDiscount(subtotalCents, discountCents),
            'accountSale.totalCents',
        );

        const { code, counterRef, counterExists, finalSeq } = await reserveAccountSaleCode(tx);
        const { dateKey, monthKey, year } = dateKeys(new Date(), timezone);

        // Solo escrituras de aquí en adelante.
        const accountSaleRef = db.doc(`accountSales/${code}`);
        tx.create(accountSaleRef, {
            code,
            customerName,
            customerNameLower: normalize(customerName),
            items: allItems,
            subtotalCents,
            discountCents,
            totalCents,
            paidCents: 0,
            balanceCents: totalCents,
            status: 'PENDING',
            createdAt: FieldValue.serverTimestamp(),
            createdBy: uid,
            createdByName: name,
            dateKey,
            monthKey,
            year,
            paidAt: null,
            deliveredAt: null,
            deliveredBy: null,
            deliveredByName: null,
            cancelledAt: null,
            cancelledBy: null,
            cancelledByName: null,
            cancelReason: null,
        });

        writeAccountSaleCodeCounter(tx, counterRef, counterExists, finalSeq);

        for (let i = 0; i < productItems.length; i++) {
            tx.update(productRefs[i], {
                stock: FieldValue.increment(-productItems[i].quantity),
                updatedAt: FieldValue.serverTimestamp(),
            });
        }

        tx.create(requestRef, {
            customerName,
            itemsSignature,
            performedBy: uid,
            resultCode: code,
            resultTotalCents: totalCents,
            createdAt: FieldValue.serverTimestamp(),
        });

        return { code, totalCents };
    });

    return result;
});

/**
 * Registra un abono sobre una Venta a Cuenta `PENDING` (plan §26.9-§26.12): valida la forma
 * del/los pago(s), resuelve y redime la gift card si corresponde (reutilizando
 * `resolveGiftCardBalance`/`resolveGiftCardBalanceRevision` de `giftcards.ts`, EXACTAMENTE la
 * misma secuencia de validación/actualización que `createSale`), y nunca permite que
 * `Σ payments[].amountCents` supere el `balanceCents` leído dentro de la transacción.
 *
 * Idempotente por `accountPaymentId` (plan §26.12, mismo patrón que `topUpGiftCard`): el
 * propio documento del abono es el ledger — un reintento con el mismo id y el mismo payload
 * devuelve el resultado ya guardado, sin bajar el saldo ni redimir la gift card de nuevo.
 */
export const registerAccountPayment = onCall<RegisterAccountPaymentData>(
    { region: REGION },
    async (request) => {
        const staffSnap = await assertStaffRole(request.auth);
        const uid = request.auth!.uid;
        const name = staffName(staffSnap);

        const paymentId = requireDocId(request.data.accountPaymentId, 'accountPaymentId');
        const accountSaleId = requireDocId(request.data.accountSaleId, 'accountSaleId');
        const payments = validateAccountPaymentsShape(request.data.payments);

        const settingsSnap = await db.doc('settings/app').get();
        const timezone = (settingsSnap.get('timezone') as string) || 'America/La_Paz';

        const paymentRef = db.doc(`accountSalePayments/${paymentId}`);
        const accountSaleRef = db.doc(`accountSales/${accountSaleId}`);

        const paymentsSignature = JSON.stringify(
            payments.map((p) => [p.method, p.amountCents, p.giftCardId ?? null, p.giftCardCycleId ?? null]),
        );

        const result = await db.runTransaction(async (tx) => {
            // Idempotencia: PRIMERA lectura de la transacción.
            const existingPaymentSnap = await tx.get(paymentRef);
            if (existingPaymentSnap.exists) {
                const sameRequest =
                    existingPaymentSnap.get('accountSaleId') === accountSaleId &&
                    existingPaymentSnap.get('paymentsSignature') === paymentsSignature &&
                    existingPaymentSnap.get('performedBy') === uid;
                if (!sameRequest) {
                    throw new HttpsError(
                        'failed-precondition',
                        'Este identificador de abono ya fue utilizado para otra operación.',
                    );
                }
                return {
                    accountSaleId,
                    status: existingPaymentSnap.get('resultStatus') as string,
                    paidCents: existingPaymentSnap.get('resultPaidCents') as number,
                    balanceCents: existingPaymentSnap.get('resultBalanceCents') as number,
                    amountCents: existingPaymentSnap.get('amountCents') as number,
                };
            }

            const accountSaleSnap = await tx.get(accountSaleRef);
            if (!accountSaleSnap.exists) {
                throw new HttpsError('not-found', 'Venta a cuenta no encontrada.');
            }
            if (accountSaleSnap.get('status') !== 'PENDING') {
                throw new HttpsError('failed-precondition', 'Esta cuenta no admite más abonos.');
            }
            const balanceBeforeCents = accountSaleSnap.get('balanceCents') as number;
            if (!(balanceBeforeCents > 0)) {
                throw new HttpsError('failed-precondition', 'Esta cuenta no tiene saldo pendiente.');
            }

            const giftcardPayment = payments.find((p) => p.method === 'giftcard');
            const giftCardRef = giftcardPayment ? db.doc(`giftCards/${giftcardPayment.giftCardId}`) : null;
            const giftCardSnap = giftCardRef ? await tx.get(giftCardRef) : null;
            let giftCardIssueSnap: FirebaseFirestore.DocumentSnapshot | null = null;

            let giftCardAppliedCents = 0;
            let giftCardBalanceBeforeCents = 0;
            let giftCardBalanceAfterCents = 0;
            let giftCardBalanceRevisionBefore = 0;
            let giftCardBalanceRevisionAfter = 0;

            if (giftcardPayment && giftCardSnap) {
                if (!giftCardSnap.exists) {
                    throw new HttpsError('not-found', 'Gift card no encontrada.');
                }
                if (giftCardSnap.get('status') !== 'ACTIVE') {
                    throw new HttpsError(
                        'failed-precondition',
                        'Esta gift card no está activa: no se puede usar como pago.',
                    );
                }
                if (giftCardSnap.get('activeCycleId') !== giftcardPayment.giftCardCycleId) {
                    throw new HttpsError(
                        'failed-precondition',
                        'Esta gift card ya fue reutilizada: vuelve a escanearla.',
                    );
                }
                giftCardIssueSnap = await tx.get(db.doc(`giftCardIssues/${giftcardPayment.giftCardCycleId}`));
                if (
                    !giftCardIssueSnap.exists ||
                    giftCardIssueSnap.get('status') !== 'active' ||
                    giftCardIssueSnap.get('cycleNumber') !== giftCardSnap.get('cycleNumber')
                ) {
                    throw new HttpsError(
                        'failed-precondition',
                        'Esta gift card ya fue reutilizada: vuelve a escanearla.',
                    );
                }

                giftCardBalanceBeforeCents = resolveGiftCardBalance(
                    {
                        status: giftCardSnap.get('status') as string,
                        amountCents: giftCardSnap.get('amountCents') as number,
                        balanceCents: giftCardSnap.get('balanceCents') as number | undefined,
                        pendingReplacement: giftCardSnap.get('pendingReplacement') as boolean | undefined,
                    },
                    { balanceCents: giftCardIssueSnap.get('balanceCents') as number | undefined },
                );
                giftCardBalanceRevisionBefore = resolveGiftCardBalanceRevision(
                    { balanceRevision: giftCardSnap.get('balanceRevision') as number | undefined },
                    { balanceRevision: giftCardIssueSnap.get('balanceRevision') as number | undefined },
                );
                giftCardAppliedCents = Math.min(giftCardBalanceBeforeCents, balanceBeforeCents);
                giftCardBalanceAfterCents = giftCardBalanceBeforeCents - giftCardAppliedCents;
                giftCardBalanceRevisionAfter = giftCardBalanceRevisionBefore + 1;
                if (giftcardPayment.amountCents !== giftCardAppliedCents) {
                    throw new HttpsError(
                        'failed-precondition',
                        'El monto de la gift card no coincide con el saldo pendiente de la cuenta. Vuelve a intentar.',
                    );
                }
            }

            const paidThisCents = assertSafeIntegerCents(
                payments.reduce((sum, p) => sum + p.amountCents, 0),
                'accountPayment.amountCents',
            );
            if (paidThisCents > balanceBeforeCents) {
                throw new HttpsError(
                    'failed-precondition',
                    'El monto abonado supera el saldo pendiente de la cuenta.',
                );
            }

            const cashCents = assertSafeIntegerCents(
                payments.filter((p) => p.method === 'cash').reduce((sum, p) => sum + p.amountCents, 0),
                'accountPayment.cashCents',
            );
            const qrCents = assertSafeIntegerCents(
                payments.filter((p) => p.method === 'qr').reduce((sum, p) => sum + p.amountCents, 0),
                'accountPayment.qrCents',
            );

            const { dateKey, monthKey, year } = dateKeys(new Date(), timezone);
            const balanceAfterCents = assertSafeIntegerCents(
                balanceBeforeCents - paidThisCents,
                'accountSale.balanceCents',
            );
            const paidBeforeCents = accountSaleSnap.get('paidCents') as number;
            const paidAfterCents = assertSafeIntegerCents(
                paidBeforeCents + paidThisCents,
                'accountSale.paidCents',
            );
            const newStatus = balanceAfterCents === 0 ? 'PAID' : 'PENDING';

            // Integración financiera (FASE E, plan §26.21): el abono recién calculado
            // (`paidThisCents`/`cashCents`/`qrCents`/`giftCardAppliedCents`) entra a
            // `dailySummaries`/`dailySellerSummaries` del `dateKey` DE ESTE PAGO —
            // nunca el total de la cuenta — dentro de la MISMA transacción que crea el
            // `accountSalePayment` y actualiza la Gift Card. Lecturas (regla de
            // Firestore: todas antes de cualquier escritura).
            const summaryRef = db.doc(`dailySummaries/${dateKey}`);
            const summarySnap = await tx.get(summaryRef);
            const sellerSummaryRef = dailySellerSummaryRef(dateKey, uid);
            const sellerSummarySnap = await tx.get(sellerSummaryRef);

            // Solo escrituras de aquí en adelante.
            tx.create(paymentRef, {
                id: paymentId,
                accountSaleId,
                payments: payments.map((p) => {
                    if (p.method === 'giftcard') {
                        return {
                            method: p.method,
                            amountCents: p.amountCents,
                            giftCardId: p.giftCardId,
                            giftCardCode: p.giftCardId,
                            giftCardCycleNumber: giftCardSnap!.get('cycleNumber') as number,
                            giftCardCycleId: p.giftCardCycleId,
                            giftCardBalanceBeforeCents,
                            giftCardBalanceAfterCents,
                            giftCardBalanceRevisionBefore,
                            giftCardBalanceRevisionAfter,
                        };
                    }
                    return { method: p.method, amountCents: p.amountCents };
                }),
                amountCents: paidThisCents,
                balanceBeforeCents,
                balanceAfterCents,
                cashCents,
                qrCents,
                giftCardCents: giftCardAppliedCents,
                performedBy: uid,
                performedByName: name,
                paymentsSignature,
                resultStatus: newStatus,
                resultPaidCents: paidAfterCents,
                resultBalanceCents: balanceAfterCents,
                createdAt: FieldValue.serverTimestamp(),
                dateKey,
                monthKey,
                year,
            });

            tx.update(accountSaleRef, {
                paidCents: paidAfterCents,
                balanceCents: balanceAfterCents,
                status: newStatus,
                ...(newStatus === 'PAID' ? { paidAt: FieldValue.serverTimestamp() } : {}),
            });

            // dailySummaries (plan §26.21, prompt §5/§7/§23-§29): campos ADITIVOS y
            // OPCIONALES — un día sin ningún abono a cuenta, o un resumen anterior a
            // esta fase, simplemente no los tiene; se leen con `?? 0`, nunca se
            // retroactivan (mismo criterio que `giftCardTopUpsCents`, plan §16.22).
            // `accountSalePaymentsCents` = cash + qr + giftcard aplicada de este abono
            // (actividad de cuentas); el DINERO NUEVO real es solo
            // `accountSalePaymentsCashCents` + `accountSalePaymentsQrCents` —
            // `accountSalePaymentsGiftCardCents` nunca es ingreso nuevo (ya se cobró
            // al vender/recargar la tarjeta). Nunca se usa `FieldValue.increment()`
            // en campos de dinero (puede degradar a `doubleValue` si el valor base es
            // exactamente 0 — mismo motivo documentado en `sales.ts`).
            if (!summarySnap.exists) {
                tx.create(summaryRef, {
                    dateKey,
                    monthKey,
                    year,
                    salesCount: 0,
                    itemsCount: 0,
                    totalCents: 0,
                    discountCents: 0,
                    cashCents: 0,
                    qrCents: 0,
                    giftCardCents: 0,
                    giftCardsIssuedCents: 0,
                    giftCardForfeitedCents: 0,
                    giftCardIssuesCashCents: 0,
                    giftCardIssuesQrCents: 0,
                    giftCardTopUpsCents: 0,
                    giftCardTopUpsCashCents: 0,
                    giftCardTopUpsQrCents: 0,
                    products: {},
                    extras: {},
                    accountSalePaymentsCents: paidThisCents,
                    accountSalePaymentsCashCents: cashCents,
                    accountSalePaymentsQrCents: qrCents,
                    accountSalePaymentsGiftCardCents: giftCardAppliedCents,
                    updatedAt: FieldValue.serverTimestamp(),
                });
            } else {
                const newAccountSalePaymentsCents = assertSafeIntegerCents(
                    ((summarySnap.get('accountSalePaymentsCents') as number | undefined) ?? 0) + paidThisCents,
                    'dailySummaries.accountSalePaymentsCents',
                );
                const newAccountSalePaymentsCashCents = assertSafeIntegerCents(
                    ((summarySnap.get('accountSalePaymentsCashCents') as number | undefined) ?? 0) + cashCents,
                    'dailySummaries.accountSalePaymentsCashCents',
                );
                const newAccountSalePaymentsQrCents = assertSafeIntegerCents(
                    ((summarySnap.get('accountSalePaymentsQrCents') as number | undefined) ?? 0) + qrCents,
                    'dailySummaries.accountSalePaymentsQrCents',
                );
                const newAccountSalePaymentsGiftCardCents = assertSafeIntegerCents(
                    ((summarySnap.get('accountSalePaymentsGiftCardCents') as number | undefined) ?? 0) +
                        giftCardAppliedCents,
                    'dailySummaries.accountSalePaymentsGiftCardCents',
                );
                tx.update(summaryRef, {
                    accountSalePaymentsCents: newAccountSalePaymentsCents,
                    accountSalePaymentsCashCents: newAccountSalePaymentsCashCents,
                    accountSalePaymentsQrCents: newAccountSalePaymentsQrCents,
                    accountSalePaymentsGiftCardCents: newAccountSalePaymentsGiftCardCents,
                    updatedAt: FieldValue.serverTimestamp(),
                });
            }

            // dailySellerSummaries (prompt §9): SOLO cash/qr reales del abono, nunca
            // `giftCardAppliedCents` — atribuido a quien RECIBE el abono
            // (`request.auth!.uid`, = `performedBy`), nunca a `accountSale.createdBy`.
            applySellerSummaryDelta(tx, sellerSummaryRef, sellerSummarySnap, {
                dateKey,
                sellerId: uid,
                sellerName: name,
                source: 'accountSalePayments',
                cashDeltaCents: cashCents,
                qrDeltaCents: qrCents,
            });

            if (giftcardPayment && giftCardRef && giftCardSnap && giftCardIssueSnap) {
                const cycleId = giftcardPayment.giftCardCycleId!;
                const cycleNumber = giftCardSnap.get('cycleNumber') as number;
                const issueRef = db.doc(`giftCardIssues/${cycleId}`);

                if (giftCardBalanceAfterCents > 0) {
                    tx.update(giftCardRef, {
                        balanceCents: giftCardBalanceAfterCents,
                        balanceRevision: giftCardBalanceRevisionAfter,
                        updatedAt: FieldValue.serverTimestamp(),
                    });
                    tx.update(issueRef, {
                        balanceCents: giftCardBalanceAfterCents,
                        balanceRevision: giftCardBalanceRevisionAfter,
                    });
                } else {
                    tx.update(giftCardRef, {
                        status: 'AVAILABLE',
                        balanceCents: 0,
                        balanceRevision: giftCardBalanceRevisionAfter,
                        activeCycleId: null,
                        currentBuyerName: null,
                        activatedAt: null,
                        activatedBy: null,
                        activatedByName: null,
                        updatedAt: FieldValue.serverTimestamp(),
                    });
                    tx.update(issueRef, {
                        status: 'redeemed',
                        balanceCents: 0,
                        balanceRevision: giftCardBalanceRevisionAfter,
                        redeemedAt: FieldValue.serverTimestamp(),
                        saleId: null,
                        redeemedAmountCents: giftCardAppliedCents,
                        forfeitedAmountCents: 0,
                        closedAt: FieldValue.serverTimestamp(),
                    });
                }

                tx.create(db.collection('giftCardMovements').doc(), {
                    giftCardId: giftcardPayment.giftCardId,
                    codeSnapshot: giftcardPayment.giftCardId,
                    amountCents: giftCardAppliedCents,
                    balanceRevisionBefore: giftCardBalanceRevisionBefore,
                    balanceRevisionAfter: giftCardBalanceRevisionAfter,
                    balanceBeforeCents: giftCardBalanceBeforeCents,
                    balanceAfterCents: giftCardBalanceAfterCents,
                    cycleNumber,
                    cycleId,
                    type: 'REDEEMED' as const,
                    createdAt: FieldValue.serverTimestamp(),
                    performedBy: uid,
                    performedByName: name,
                    buyerNameSnapshot: giftCardIssueSnap.get('buyerName') ?? null,
                    // Nunca una Sale real: `saleId` sigue significando únicamente eso. La
                    // referencia a esta Venta a Cuenta vive en el campo nuevo de abajo.
                    saleId: null,
                    accountSaleId,
                    reason: null,
                });
            }

            return {
                accountSaleId,
                status: newStatus,
                paidCents: paidAfterCents,
                balanceCents: balanceAfterCents,
                amountCents: paidThisCents,
            };
        });

        return result;
    },
);

/**
 * Anula una Venta a Cuenta (plan §26.7, solo admin): únicamente si sigue `PENDING` y nunca
 * recibió ningún abono (`paidCents === 0`) — no existe todavía una política de reembolso o
 * saldo a favor, y esta Function no la inventa. Restaura el stock de los items `PRODUCT`
 * (mismo mecanismo que `cancelSale`) y marca `status: 'CANCELLED'`.
 *
 * Idempotente por el propio chequeo de `status`: un reintento después de un éxito encuentra
 * `status !== 'PENDING'` y se rechaza limpio, sin restaurar el stock una segunda vez — mismo
 * principio que ya protege `cancelSale` contra una doble anulación.
 */
export const cancelAccountSale = onCall<CancelAccountSaleData>({ region: REGION }, async (request) => {
    const adminSnap = await assertAdmin(request.auth);
    const adminName = staffName(adminSnap);

    const accountSaleId = requireDocId(request.data.accountSaleId, 'accountSaleId');
    const reason = request.data.reason;
    if (typeof reason !== 'string' || !reason.trim()) {
        throw new HttpsError('invalid-argument', 'Escribe un motivo de anulación.');
    }
    const cancelReason = reason.trim().slice(0, MAX_CANCEL_REASON_LENGTH);

    const accountSaleRef = db.doc(`accountSales/${accountSaleId}`);

    await db.runTransaction(async (tx) => {
        const snap = await tx.get(accountSaleRef);
        if (!snap.exists) {
            throw new HttpsError('not-found', 'Venta a cuenta no encontrada.');
        }
        if (snap.get('status') !== 'PENDING') {
            throw new HttpsError('failed-precondition', 'Solo se puede cancelar una cuenta pendiente.');
        }
        if ((snap.get('paidCents') as number) > 0) {
            throw new HttpsError(
                'failed-precondition',
                'No se puede cancelar: esta cuenta ya tiene abonos registrados.',
            );
        }

        const items =
            (snap.get('items') as { kind: AccountSaleItemKind; productId?: string; quantity: number }[]) ?? [];
        const productItems = items.filter((i) => i.kind === 'PRODUCT') as {
            productId: string;
            quantity: number;
        }[];
        const productRefs = productItems.map((i) => db.doc(`products/${i.productId}`));
        const productSnaps = await Promise.all(productRefs.map((ref) => tx.get(ref)));

        // Solo escrituras de aquí en adelante.
        tx.update(accountSaleRef, {
            status: 'CANCELLED',
            cancelledAt: FieldValue.serverTimestamp(),
            cancelledBy: request.auth!.uid,
            cancelledByName: adminName,
            cancelReason,
        });

        for (let i = 0; i < productItems.length; i++) {
            if (!productSnaps[i].exists) continue; // soft delete: no debería pasar nunca
            tx.update(productRefs[i], {
                stock: FieldValue.increment(productItems[i].quantity),
                updatedAt: FieldValue.serverTimestamp(),
            });
        }
    });

    return { accountSaleId, status: 'cancelled' as const };
});

/**
 * Confirma la entrega física de una Venta a Cuenta ya `PAID` (plan §26.5): admin y vendedor
 * por igual (es una acción de mostrador, no financiera — el dinero ya se cobró). Nunca toca
 * stock (ya se reservó al crear, plan §26.6) ni dinero ni resúmenes. No admite más abonos
 * después: `registerAccountPayment` exige `status === 'PENDING'`.
 *
 * Idempotente por el propio chequeo de `status`: un reintento después de un éxito encuentra
 * `status !== 'PAID'` (ya `DELIVERED`) y se rechaza limpio.
 */
export const deliverAccountSale = onCall<DeliverAccountSaleData>({ region: REGION }, async (request) => {
    const staffSnap = await assertStaffRole(request.auth);
    const uid = request.auth!.uid;
    const name = staffName(staffSnap);

    const accountSaleId = requireDocId(request.data.accountSaleId, 'accountSaleId');
    const accountSaleRef = db.doc(`accountSales/${accountSaleId}`);

    await db.runTransaction(async (tx) => {
        const snap = await tx.get(accountSaleRef);
        if (!snap.exists) {
            throw new HttpsError('not-found', 'Venta a cuenta no encontrada.');
        }
        if (snap.get('status') !== 'PAID') {
            throw new HttpsError('failed-precondition', 'Solo se puede entregar una cuenta pagada por completo.');
        }
        if ((snap.get('balanceCents') as number) !== 0) {
            throw new HttpsError('failed-precondition', 'Esta cuenta todavía tiene saldo pendiente.');
        }

        tx.update(accountSaleRef, {
            status: 'DELIVERED',
            deliveredAt: FieldValue.serverTimestamp(),
            deliveredBy: uid,
            deliveredByName: name,
        });
    });

    return { accountSaleId, status: 'delivered' as const };
});
