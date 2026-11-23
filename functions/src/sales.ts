import { randomUUID } from 'crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { db, storage } from './admin';
import { assertActive, assertAdmin } from './guards';
import { dateKeys } from './date-keys';
import { applyDiscount, parseDiscountCents } from './sale-discount';
import { resolveGiftCardBalance, resolveGiftCardBalanceRevision } from './giftcards';
import { applySellerSummaryDelta, dailySellerSummaryRef } from './daily-seller-summary';

/**
 * Cloud Functions de Ventas (plan §15).
 *
 * Región `southamerica-west1`, la misma que Firestore (plan §7.3).
 *
 * `createSale` es la única forma de escribir en `sales`: las Rules cierran
 * `allow write: if false` (plan §10.2) precisamente porque el total, el
 * descuento de stock y el resumen diario tienen que nacer de una sola
 * transacción que primero LEE el estado real — algo que ni una Rule ni un
 * `writeBatch` de cliente pueden hacer (plan §15.2).
 */
const REGION = 'southamerica-west1';
const MAX_ITEMS = 50;
const MAX_CUSTOMER_NAME_LENGTH = 120;
/** Venta Extra (nueva funcionalidad): "longitud razonable" del nombre del concepto vendido. */
const MAX_EXTRA_NAME_LENGTH = 80;
const MAX_CANCEL_REASON_LENGTH = 300;
const MAX_VOUCHER_BYTES = 3 * 1024 * 1024;
const VOUCHER_EXTENSION_BY_MIME: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
};

type PaymentMethod = 'cash' | 'qr' | 'giftcard';
const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'qr', 'giftcard'];

type SaleItemKind = 'PRODUCT' | 'EXTRA';

/**
 * Venta Extra (nueva funcionalidad): un concepto vendido que NO es un
 * `Product` registrado — chocolates, envoltura, servicios ocasionales — sin
 * código de barras ni inventario. No existe en `products` ni en `barcodes`;
 * vive SOLO como snapshot dentro de la venta, nunca en una colección propia.
 *
 * Cualquier item SIN `kind` (payload de un cliente anterior a este ajuste,
 * o el campo simplemente omitido) se trata como `'PRODUCT'` — el valor por
 * defecto histórico, antes de que existiera la distinción.
 */
interface CreateSaleProductItemInput {
    kind: 'PRODUCT';
    productId: string;
    quantity: number;
}

/**
 * El precio SÍ viene del cliente (no hay otra fuente: a diferencia de un
 * Product, no hay ningún documento server-side del que leerlo) — pero el
 * SUBTOTAL nunca se confía: `createSale` siempre recalcula
 * `unitPriceCents * quantity` dentro de la transacción (prompt §12).
 */
interface CreateSaleExtraItemInput {
    kind: 'EXTRA';
    name: string;
    unitPriceCents: number;
    quantity: number;
}

type CreateSaleItemInput = CreateSaleProductItemInput | CreateSaleExtraItemInput;

interface CreateSalePaymentInput {
    method: PaymentMethod;
    amountCents: number;
    // Solo si method === 'giftcard' (Fase 6): lo que el cliente OBSERVÓ al
    // escanear/teclear la tarjeta. El servidor nunca confía en esto para el
    // monto — lo recalcula desde `giftCards`/`giftCardIssues` reales dentro
    // de la transacción (§21 del prompt de Fase 6) — pero SÍ lo usa como el
    // identificador exacto del ciclo que el cliente cree estar cobrando: si
    // `giftCardCycleId` ya no coincide con `giftCards/{id}.activeCycleId`,
    // la venta se rechaza (protección contra reintentos de un ciclo viejo,
    // prompt §23, §44).
    giftCardId?: string;
    giftCardCycleId?: string;
}

interface CreateSaleData {
    saleId: string;
    items: CreateSaleItemInput[];
    payments: CreateSalePaymentInput[];
    customerName?: string;
    /**
     * Rebaja fija opcional (en centavos) sobre el subtotal de la venta. Solo
     * es la INTENCIÓN del vendedor: el servidor la valida contra la lista
     * cerrada y contra el subtotal que él mismo recalcula. Ausente = sin rebaja.
     */
    discountCents?: number;
}

interface CancelSaleData {
    saleId: string;
    reason: string;
}

interface AttachVoucherData {
    saleId: string;
    paymentIndex: number;
    /** Imagen ya comprimida en el cliente (`compressVoucherImage`), codificada en base64. */
    fileBase64: string;
    contentType: string;
}

function requireDocId(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
        throw new HttpsError('invalid-argument', `El campo "${field}" es inválido.`);
    }
    return value;
}

/**
 * Todo campo `*Cents` es dinero en centavos: un entero seguro, siempre (plan
 * §17.1). Se afirma explícitamente en cada punto donde un monto se computa o
 * está a punto de persistirse — no solo en la entrada del cliente — porque
 * `FieldValue.increment()` de Firestore puede degradar a `doubleValue` un
 * campo `*Cents` cuando el valor ACTUAL almacenado es exactamente `0` (caso
 * real encontrado: `qrCents` nace en `0` en la primera venta en efectivo del
 * día, y el incremento de la primera venta QR posterior llegó como
 * `doubleValue` pese a que el operando y el valor previo eran enteros). Por
 * eso los campos `*Cents` de `dailySummaries` ya NO usan
 * `FieldValue.increment()`: se leen dentro de la misma transacción, se suman
 * en JavaScript como enteros comunes, se verifican aquí, y se escriben como
 * literales — el mismo camino de serialización que ya probó producir
 * `integerValue` de forma consistente para los snapshots de `sales`.
 */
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

/** Venta Extra (nueva funcionalidad, prompt §12): nombre no vacío, longitud razonable. */
function requireExtraName(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new HttpsError('invalid-argument', 'El nombre del extra es obligatorio.');
    }
    return value.trim().slice(0, MAX_EXTRA_NAME_LENGTH);
}

/** Venta Extra (nueva funcionalidad, prompt §12): precio unitario entero en centavos, mayor a 0. */
function requireExtraUnitPriceCents(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        throw new HttpsError('invalid-argument', 'El precio del extra es inválido.');
    }
    return value;
}

interface ValidatedSaleItems {
    products: CreateSaleProductItemInput[];
    extras: CreateSaleExtraItemInput[];
}

/**
 * Valida la FORMA del payload (plan §15.3, paso 2; ampliado por Venta Extra)
 * — antes de cualquier lectura de Firestore.
 *
 * PRODUCT: el precio y el total **nunca** vienen del cliente (plan §30,
 * §2.1 C-9): el ítem solo trae `productId`/`quantity` — se fusionan por
 * `productId` (mismo comportamiento de siempre, sin cambios) para que
 * escanear el mismo código dos veces sume cantidad en una sola línea.
 *
 * EXTRA: NUNCA se fusiona con otro — cada línea que el cliente mandó queda
 * como su propia entrada, igual que en el carrito (dos "Chocolate" por
 * separado son dos líneas, no una con cantidad duplicada).
 */
function validateItemsShape(value: unknown): ValidatedSaleItems {
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ITEMS) {
        throw new HttpsError(
            'invalid-argument',
            `La venta debe tener entre 1 y ${MAX_ITEMS} artículos.`,
        );
    }

    const merged = new Map<string, number>();
    const extras: CreateSaleExtraItemInput[] = [];

    for (const raw of value) {
        const kind: SaleItemKind = (raw as { kind?: unknown })?.kind === 'EXTRA' ? 'EXTRA' : 'PRODUCT';

        if (kind === 'EXTRA') {
            const name = requireExtraName((raw as { name?: unknown })?.name);
            const unitPriceCents = requireExtraUnitPriceCents(
                (raw as { unitPriceCents?: unknown })?.unitPriceCents,
            );
            const quantity = requireItemQuantity((raw as { quantity?: unknown })?.quantity);
            extras.push({ kind: 'EXTRA', name, unitPriceCents, quantity });
            continue;
        }

        const productId = requireDocId(
            (raw as { productId?: unknown })?.productId,
            'productId',
        );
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

function validatePaymentsShape(value: unknown): CreateSalePaymentInput[] {
    if (!Array.isArray(value) || value.length < 1) {
        throw new HttpsError('invalid-argument', 'La venta debe tener al menos una forma de pago.');
    }
    if (value.length > 2) {
        // Gift card + efectivo + QR (tres pagos) NO se permite (decisión de
        // negocio, plan §15.1): antes de este mensaje caía en el genérico de
        // "al menos una forma de pago", que confundía.
        throw new HttpsError(
            'invalid-argument',
            'Una venta admite como máximo dos formas de pago (efectivo + QR, gift card + efectivo o gift card + QR).',
        );
    }

    const payments = value.map((raw) => {
        const method = (raw as { method?: unknown })?.method;
        if (typeof method !== 'string' || !PAYMENT_METHODS.includes(method as PaymentMethod)) {
            throw new HttpsError(
                'invalid-argument',
                'Esa forma de pago todavía no está disponible.',
            );
        }
        const amountCents = (raw as { amountCents?: unknown })?.amountCents;
        if (
            typeof amountCents !== 'number' ||
            !Number.isSafeInteger(amountCents) ||
            amountCents <= 0
        ) {
            throw new HttpsError('invalid-argument', 'El monto pagado es inválido.');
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

    // ≤ 1 pago 'giftcard' (plan §15.1, §15.3).
    const giftcardCount = payments.filter((p) => p.method === 'giftcard').length;
    if (giftcardCount > 1) {
        throw new HttpsError('invalid-argument', 'Solo se admite una gift card por venta.');
    }

    // Un pago por método como máximo. Con el máximo de 2 pagos de arriba, esto
    // deja EXACTAMENTE tres combinaciones mixtas posibles: efectivo + QR,
    // gift card + efectivo y gift card + QR (plan §15.1). Sin esta regla se
    // aceptaban `cash + cash` o `qr + qr` (dos vouchers para un mismo método).
    if (new Set(payments.map((p) => p.method)).size !== payments.length) {
        throw new HttpsError(
            'invalid-argument',
            'No se puede repetir la misma forma de pago en una venta.',
        );
    }

    return payments;
}

type ExtrasMap = Record<string, { name: string; qty: number; totalCents: number }>;

/**
 * Reportes (rediseño del PDF ejecutivo): agrupa un Extra por nombre
 * normalizado (trim + lowercase) — "Chocolate", " chocolate " y "CHOCOLATE"
 * son el mismo concepto en `dailySummaries.extras`, aunque en el carrito/
 * `sales.items[]` sigan siendo líneas separadas (eso no cambia: la fusión es
 * solo para el agregado del reporte). Se conserva el primer nombre legible
 * visto para mostrar, nunca la clave normalizada.
 */
function normalizeExtraKey(name: string): string {
    return name.trim().toLowerCase();
}

/**
 * Pliega una lista de líneas EXTRA sobre un mapa `extras` existente (vacío
 * para la primera venta del día). Simétrico a como `createSale` ya pliega
 * `saleItems` sobre `products` — misma idea, pero agrupado por nombre
 * normalizado en vez de por `productId`, porque un Extra no tiene ID real.
 */
function foldExtrasIntoMap(
    base: ExtrasMap,
    items: { name: string; quantity: number; subtotalCents: number }[],
): ExtrasMap {
    const result: ExtrasMap = { ...base };
    for (const item of items) {
        const key = normalizeExtraKey(item.name);
        const existing = result[key];
        result[key] = {
            name: existing?.name ?? item.name.trim(),
            qty: (existing?.qty ?? 0) + item.quantity,
            totalCents: assertSafeIntegerCents(
                (existing?.totalCents ?? 0) + item.subtotalCents,
                `dailySummaries.extras.${key}.totalCents`,
            ),
        };
    }
    return result;
}

/** Inverso de `foldExtrasIntoMap`, para `cancelSale`. */
function subtractExtrasFromMap(
    base: ExtrasMap,
    items: { name: string; quantity: number; subtotalCents: number }[],
): ExtrasMap {
    const result: ExtrasMap = { ...base };
    for (const item of items) {
        const key = normalizeExtraKey(item.name);
        const existing = result[key];
        result[key] = {
            name: existing?.name ?? item.name.trim(),
            qty: (existing?.qty ?? 0) - item.quantity,
            totalCents: assertSafeIntegerCents(
                (existing?.totalCents ?? 0) - item.subtotalCents,
                `dailySummaries.extras.${key}.totalCents`,
            ),
        };
    }
    return result;
}

/**
 * Registra una venta (plan §15.3): recalcula precios y total en servidor,
 * aplica `allowSaleWithoutStock`, y descuenta stock + actualiza el resumen
 * diario dentro de la misma transacción que crea la venta.
 *
 * Idempotente por diseño: `saleId` lo genera el cliente y la Function escribe
 * con `tx.create()`, que falla si el documento ya existe — un doble clic en
 * "Confirmar" (o un reintento tras perder la respuesta) nunca duplica la
 * venta ni descuenta el stock dos veces.
 */
export const createSale = onCall<CreateSaleData>({ region: REGION }, async (request) => {
    const sellerSnap = await assertActive(request.auth);
    const role = sellerSnap.get('role');
    if (role !== 'admin' && role !== 'user') {
        throw new HttpsError('permission-denied', 'Rol no autorizado para vender.');
    }

    const saleId = requireDocId(request.data.saleId, 'saleId');
    const { products: productItems, extras: extraItems } = validateItemsShape(request.data.items);
    const payments = validatePaymentsShape(request.data.payments);
    const discountCents = parseDiscountCents(request.data.discountCents);
    const customerNameRaw = request.data.customerName;
    const customerName =
        typeof customerNameRaw === 'string' && customerNameRaw.trim()
            ? customerNameRaw.trim().slice(0, MAX_CUSTOMER_NAME_LENGTH)
            : undefined;

    const settingsSnap = await db.doc('settings/app').get();
    const allowSaleWithoutStock = settingsSnap.get('allowSaleWithoutStock') !== false;
    const timezone = (settingsSnap.get('timezone') as string) || 'America/La_Paz';

    const saleRef = db.doc(`sales/${saleId}`);
    // Un Extra NUNCA genera una referencia a `products/*` (prompt §13): solo
    // los items PRODUCT llegan a leer/escribir esa colección.
    const productRefs = productItems.map((item) => db.doc(`products/${item.productId}`));

    try {
        const giftcardPayment = payments.find((p) => p.method === 'giftcard');
        const giftCardRef = giftcardPayment
            ? db.doc(`giftCards/${giftcardPayment.giftCardId}`)
            : null;

        await db.runTransaction(async (tx) => {
            const productSnaps = await Promise.all(productRefs.map((ref) => tx.get(ref)));

            // Lectura de la gift card ANTES de cualquier escritura (Firestore
            // exige que todas las lecturas de la transacción precedan a las
            // escrituras) — se resuelve aquí mismo, junto a los productos,
            // aunque las escrituras que dependen de ella ocurran más abajo.
            const giftCardSnap = giftCardRef ? await tx.get(giftCardRef) : null;
            let giftCardIssueSnap: FirebaseFirestore.DocumentSnapshot | null = null;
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
                // Protección anti-carrera de ciclo (prompt §23, §44): si el
                // ciclo que el cliente observó ya no es el vigente —la
                // tarjeta se redimió y se volvió a vender mientras tanto—,
                // esta venta se rechaza en vez de afectar el ciclo nuevo.
                if (giftCardSnap.get('activeCycleId') !== giftcardPayment.giftCardCycleId) {
                    throw new HttpsError(
                        'failed-precondition',
                        'Esta gift card ya fue reutilizada: vuelve a escanearla.',
                    );
                }
                giftCardIssueSnap = await tx.get(
                    db.doc(`giftCardIssues/${giftcardPayment.giftCardCycleId}`),
                );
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
            }

            const saleItems: {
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
                    throw new HttpsError(
                        'not-found',
                        'Uno de los productos de la venta ya no existe.',
                    );
                }
                if (snap.get('isActive') !== true) {
                    throw new HttpsError(
                        'failed-precondition',
                        `El producto "${snap.get('name')}" no está disponible para la venta.`,
                    );
                }

                const quantity = productItems[i].quantity;
                const stock = snap.get('stock') as number;
                if (!allowSaleWithoutStock && stock < quantity) {
                    throw new HttpsError(
                        'failed-precondition',
                        `Stock insuficiente para "${snap.get('name')}".`,
                    );
                }

                const unitPriceCents = assertSafeIntegerCents(
                    snap.get('priceCents') as number,
                    'products.priceCents',
                );
                saleItems.push({
                    kind: 'PRODUCT',
                    productId: snap.id,
                    code: snap.get('code') as string,
                    name: snap.get('name') as string,
                    unitPriceCents,
                    quantity,
                    subtotalCents: assertSafeIntegerCents(
                        unitPriceCents * quantity,
                        'items[].subtotalCents',
                    ),
                });
            }

            // Venta Extra (nueva funcionalidad, prompt §11-§13): NUNCA lee
            // `products`/`barcodes`, nunca toca stock — el precio lo trae el
            // cliente (no hay otra fuente), pero el subtotal SIEMPRE se
            // recalcula aquí, nunca se confía en uno enviado por el cliente.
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
            const allSaleItems = [...saleItems, ...extraSaleItems];

            // Orden del cálculo (Ajuste de Ventas, obs. 1): subtotal de
            // Products + Extras con los precios REALES → rebaja fija
            // validada → total final. Todo lo que sigue (gift card, pagos,
            // resumen) trabaja sobre `totalCents`, que sigue siendo el total
            // FINAL cobrado — la rebaja no es un método de pago y nunca
            // aparece en `payments[]`.
            const subtotalCents = assertSafeIntegerCents(
                allSaleItems.reduce((sum, item) => sum + item.subtotalCents, 0),
                'sale.subtotalCents',
            );
            const totalCents = assertSafeIntegerCents(
                applyDiscount(subtotalCents, discountCents),
                'sale.totalCents',
            );

            // Saldo persistente, consumo PARCIAL (Fase B, plan §16.18/§16.20
            // — reemplaza el consumo TOTAL del plan §16.2/E3-E4 original): el
            // monto aplicado nunca lo decide el cliente — se recalcula desde
            // el saldo EFECTIVO real de la tarjeta (`resolveGiftCardBalance`,
            // nunca `amountCents` directo: una tarjeta ya adoptada por el
            // modelo nuevo puede tener menos saldo que su monto nominal). Si
            // la compra alcanza o supera el saldo, se aplica el saldo
            // completo (el resto, si sobra compra, se cubre con el segundo
            // pago cash/qr) y el ciclo se CIERRA (`giftCardBalanceAfterCents
            // === 0`); si la compra es menor, se aplica solo lo que cubre la
            // compra y el SOBRANTE QUEDA EN EL SALDO — ya no existe
            // `forfeit` para ventas nuevas (plan §16.18, "FORFEITED se
            // preserva históricamente, no se retroactiva"): el campo
            // `giftCardForfeitCents` se mantiene por compatibilidad de forma
            // con el snapshot histórico, pero para toda venta nueva es
            // siempre `0`.
            let giftCardAppliedCents = 0;
            const giftCardForfeitCents = 0;
            let giftCardBalanceBeforeCents = 0;
            let giftCardBalanceAfterCents = 0;
            // Contador balanceRevision (ajuste sobre Fase B, plan §16.21): el
            // saldo solo no basta para que `cancelSale` detecte una
            // operación posterior (puede repetir un valor tras una futura
            // recarga) — `balanceRevision` sube 1 en CADA operación de
            // saldo, nunca se repite dentro del mismo ciclo. Ver
            // `resolveGiftCardBalanceRevision`.
            let giftCardBalanceRevisionBefore = 0;
            let giftCardBalanceRevisionAfter = 0;
            if (giftcardPayment && giftCardSnap && giftCardIssueSnap) {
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
                giftCardAppliedCents = Math.min(giftCardBalanceBeforeCents, totalCents);
                giftCardBalanceAfterCents = giftCardBalanceBeforeCents - giftCardAppliedCents;
                giftCardBalanceRevisionAfter = giftCardBalanceRevisionBefore + 1;
                if (giftcardPayment.amountCents !== giftCardAppliedCents) {
                    throw new HttpsError(
                        'failed-precondition',
                        'El monto de la gift card no coincide con el total de la venta. Vuelve a intentar.',
                    );
                }
            }

            const paidCents = payments.reduce((sum, p) => sum + p.amountCents, 0);
            if (paidCents !== totalCents) {
                throw new HttpsError(
                    'failed-precondition',
                    'El monto pagado no coincide con el total de la venta. Vuelve a intentar.',
                );
            }

            const cashCents = assertSafeIntegerCents(
                payments
                    .filter((p) => p.method === 'cash')
                    .reduce((sum, p) => sum + p.amountCents, 0),
                'sale.cashCents',
            );
            const qrCents = assertSafeIntegerCents(
                payments
                    .filter((p) => p.method === 'qr')
                    .reduce((sum, p) => sum + p.amountCents, 0),
                'sale.qrCents',
            );
            const paymentMethods = Array.from(new Set(payments.map((p) => p.method)));

            const { dateKey, monthKey, year } = dateKeys(new Date(), timezone);
            // Venta Extra (nueva funcionalidad, prompt §16): el conteo de
            // artículos del día incluye Products Y Extras — financieramente
            // ambos son ventas reales. El ranking POR PRODUCTO, más abajo,
            // sigue leyendo solo `saleItems` (nunca `allSaleItems`): un Extra
            // nunca contamina esa métrica (prompt §17).
            const totalItems = allSaleItems.reduce((sum, item) => sum + item.quantity, 0);
            const summaryRef = db.doc(`dailySummaries/${dateKey}`);
            const summarySnap = await tx.get(summaryRef);
            const sellerName = `${sellerSnap.get('firstName')} ${sellerSnap.get('lastName')}`.trim();
            const sellerSummaryRef = dailySellerSummaryRef(dateKey, request.auth!.uid);
            const sellerSummarySnap = await tx.get(sellerSummaryRef);

            // A partir de aquí solo escrituras (Firestore exige que todas las
            // lecturas de la transacción precedan a las escrituras).
            tx.create(saleRef, {
                sellerId: request.auth!.uid,
                sellerName,
                items: allSaleItems,
                subtotalCents,
                discountCents,
                totalCents,
                payments: payments.map((p) => {
                    if (p.method === 'qr') {
                        return { method: p.method, amountCents: p.amountCents, voucherStatus: 'pending' };
                    }
                    if (p.method === 'giftcard') {
                        return {
                            method: p.method,
                            amountCents: p.amountCents, // = giftCardAppliedCents, el monto realmente tomado del saldo
                            giftCardId: p.giftCardId,
                            giftCardCode: p.giftCardId,
                            giftCardCycleNumber: giftCardSnap!.get('cycleNumber') as number,
                            giftCardCycleId: p.giftCardCycleId,
                            giftCardForfeitedCents: giftCardForfeitCents, // siempre 0 en ventas nuevas (Fase B) — campo conservado por forma histórica
                            // Saldo persistente (Fase B, plan §16.18): snapshot que permite
                            // reconstruir saldo antes/aplicado/después SIN leer el estado futuro
                            // de la tarjeta — lo que `cancelSale` necesita para restaurar.
                            giftCardBalanceBeforeCents,
                            giftCardBalanceAfterCents,
                            giftCardBalanceRevisionBefore,
                            giftCardBalanceRevisionAfter,
                        };
                    }
                    return { method: p.method, amountCents: p.amountCents };
                }),
                paymentMethods,
                cashCents,
                qrCents,
                giftCardCents: giftCardAppliedCents,
                ...(customerName ? { customerName } : {}),
                status: 'completed',
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
                dateKey,
                monthKey,
                year,
            });

            // Solo Products descuentan stock — un Extra nunca llega a este
            // loop (prompt §13): `productRefs`/`productItems` ya excluyen
            // cualquier línea EXTRA desde su construcción.
            for (let i = 0; i < productItems.length; i++) {
                tx.update(productRefs[i], {
                    stock: FieldValue.increment(-productItems[i].quantity),
                    updatedAt: FieldValue.serverTimestamp(),
                });
            }

            // Redención de la gift card, saldo persistente (Fase B, plan
            // §16.18/§16.20): TODO en esta misma transacción — la venta, el
            // descuento de stock y la actualización de `giftCards`/
            // `giftCardIssues` (invariante card.balanceCents ===
            // issue.balanceCents, nunca uno sin el otro) nacen o fallan
            // juntos. Dos cajas que intenten usar el mismo ciclo a la vez
            // nunca pueden tener éxito las dos: la segunda pierde la carrera
            // de la transacción (Firestore reintenta con una lectura fresca
            // de `activeCycleId`/saldo, que ya no coincide) o, si llega a
            // ejecutarse igual, la comprobación de arriba la rechaza.
            //
            // `giftCardBalanceAfterCents > 0` → redención PARCIAL: el ciclo
            // sigue abierto exactamente igual (mismo `activeCycleId`, mismo
            // `cycleNumber`, card sigue `ACTIVE`, issue sigue `active`) —
            // solo el saldo baja. `=== 0` → redención COMPLETA: el plástico
            // vuelve a `AVAILABLE` y el ciclo se cierra, igual que el
            // comportamiento histórico (`cycleNumber` NO cambia aquí — solo
            // avanza en la PRÓXIMA activación real).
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
                        saleId,
                        redeemedAmountCents: giftCardAppliedCents,
                        forfeitedAmountCents: giftCardForfeitCents, // siempre 0 en ventas nuevas, campo conservado por forma
                        closedAt: FieldValue.serverTimestamp(),
                    });
                }
                // Un solo movimiento REDEEMED expresa tanto la redención
                // parcial como la completa (plan §16.18/Fase B, prompt §9):
                // `balanceBeforeCents`/`balanceAfterCents` ya dejan clara la
                // diferencia, sin necesidad de un tipo de movimiento nuevo.
                // `FORFEITED` NUNCA se crea para una venta nueva (prompt §7):
                // ya no existe sobrante que perder con saldo persistente.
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
                    performedBy: request.auth!.uid,
                    performedByName: `${sellerSnap.get('firstName')} ${sellerSnap.get('lastName')}`.trim(),
                    buyerNameSnapshot: giftCardIssueSnap.get('buyerName') ?? null,
                    saleId,
                    reason: null,
                });
            }

            if (!summarySnap.exists) {
                const products: Record<string, unknown> = {};
                for (const item of saleItems) {
                    products[item.productId] = {
                        code: item.code,
                        name: item.name,
                        qty: item.quantity,
                        totalCents: item.subtotalCents,
                    };
                }
                // Reportes: agregado de Extras, simétrico a `products` pero
                // agrupado por nombre normalizado (prompt §1-§2). Siempre se
                // escribe, aunque quede `{}` (venta solo de Products) — misma
                // simetría que `products` ya tiene hoy.
                const extras = foldExtrasIntoMap({}, extraSaleItems);
                tx.create(summaryRef, {
                    dateKey,
                    monthKey,
                    year,
                    salesCount: 1,
                    itemsCount: totalItems,
                    totalCents,
                    discountCents,
                    cashCents,
                    qrCents,
                    giftCardCents: giftCardAppliedCents,
                    giftCardsIssuedCents: 0,
                    giftCardForfeitedCents: giftCardForfeitCents,
                    giftCardIssuesCashCents: 0,
                    giftCardIssuesQrCents: 0,
                    products,
                    extras,
                    updatedAt: FieldValue.serverTimestamp(),
                });
            } else {
                // Los campos `*Cents` se leen y se suman aquí mismo, en vez de
                // `FieldValue.increment()` — ver el comentario de
                // `assertSafeIntegerCents` sobre por qué el incremento de un
                // campo de dinero puede degradar a `doubleValue`.
                const newTotalCents = assertSafeIntegerCents(
                    ((summarySnap.get('totalCents') as number) ?? 0) + totalCents,
                    'dailySummaries.totalCents',
                );
                const newCashCents = assertSafeIntegerCents(
                    ((summarySnap.get('cashCents') as number) ?? 0) + cashCents,
                    'dailySummaries.cashCents',
                );
                const newQrCents = assertSafeIntegerCents(
                    ((summarySnap.get('qrCents') as number) ?? 0) + qrCents,
                    'dailySummaries.qrCents',
                );
                const newGiftCardCents = assertSafeIntegerCents(
                    ((summarySnap.get('giftCardCents') as number) ?? 0) + giftCardAppliedCents,
                    'dailySummaries.giftCardCents',
                );
                const newGiftCardForfeitedCents = assertSafeIntegerCents(
                    ((summarySnap.get('giftCardForfeitedCents') as number) ?? 0) +
                        giftCardForfeitCents,
                    'dailySummaries.giftCardForfeitedCents',
                );

                const update: Record<string, unknown> = {
                    salesCount: FieldValue.increment(1),
                    itemsCount: FieldValue.increment(totalItems),
                    totalCents: newTotalCents,
                    cashCents: newCashCents,
                    qrCents: newQrCents,
                    giftCardCents: newGiftCardCents,
                    giftCardForfeitedCents: newGiftCardForfeitedCents,
                    updatedAt: FieldValue.serverTimestamp(),
                };
                // Un resumen de un día anterior al ajuste no tiene este campo:
                // solo se escribe cuando esta venta trae rebaja (nunca se
                // retroactiva a documentos que no la necesitan).
                if (discountCents > 0) {
                    update['discountCents'] = assertSafeIntegerCents(
                        ((summarySnap.get('discountCents') as number) ?? 0) + discountCents,
                        'dailySummaries.discountCents',
                    );
                }
                for (const item of saleItems) {
                    const existing = summarySnap.get(`products.${item.productId}`) as
                        | { totalCents?: number }
                        | undefined;
                    const newProductTotalCents = assertSafeIntegerCents(
                        (existing?.totalCents ?? 0) + item.subtotalCents,
                        `dailySummaries.products.${item.productId}.totalCents`,
                    );
                    update[`products.${item.productId}.code`] = item.code;
                    update[`products.${item.productId}.name`] = item.name;
                    update[`products.${item.productId}.qty`] = FieldValue.increment(item.quantity);
                    update[`products.${item.productId}.totalCents`] = newProductTotalCents;
                }
                // Reportes: agregado de Extras (prompt §1-§2). Un nombre de
                // Extra es texto libre del vendedor —puede traer '.', '/' o
                // cualquier carácter— así que NUNCA se escribe por dot-path
                // (`extras.${key}.qty`, como sí es seguro con `products.${productId}`,
                // que siempre es un ID de Firestore): se lee el mapa completo,
                // se pliega en JavaScript y se reemplaza entero de una vez.
                if (extraSaleItems.length > 0) {
                    const currentExtras = (summarySnap.get('extras') as ExtrasMap | undefined) ?? {};
                    update['extras'] = foldExtrasIntoMap(currentExtras, extraSaleItems);
                }
                tx.update(summaryRef, update);
            }

            // `dailySellerSummaries` (write-time aggregation por vendedor,
            // plan §29-ter): SOLO cash/QR reales — nunca `giftCardAppliedCents`.
            applySellerSummaryDelta(tx, sellerSummaryRef, sellerSummarySnap, {
                dateKey,
                sellerId: request.auth!.uid,
                sellerName,
                source: 'sales',
                cashDeltaCents: cashCents,
                qrDeltaCents: qrCents,
            });
        });
    } catch (error) {
        if (error instanceof HttpsError) throw error;
        const code = (error as { code?: number | string })?.code;
        if (code === 6 || code === 'already-exists') {
            throw new HttpsError('already-exists', 'Esta venta ya fue registrada.');
        }
        throw new HttpsError('internal', 'No se pudo registrar la venta. Intenta nuevamente.');
    }

    return { saleId };
});

/**
 * Anula una venta (plan §15.4, solo admin): devuelve el stock, revierte los
 * totales del resumen diario y marca `status: 'cancelled'` — nunca borra ni
 * edita los datos originales de la venta.
 *
 * Gift card (Fase 6, prompt §31): si la venta se pagó (total o parcialmente)
 * con una gift card, la anulación solo se revierte cuando el ciclo que esa
 * venta redimió sigue EXACTAMENTE como la redención lo dejó — la tarjeta
 * AVAILABLE, sin ninguna activación posterior. Si la tarjeta ya se volvió a
 * vender (nuevo ciclo, `cycleNumber` avanzado), la anulación completa se
 * RECHAZA — nada se anula, ni el stock — para no arriesgarse a pisar el
 * ciclo de otro comprador. Ver el comentario largo dentro de la función.
 */
export const cancelSale = onCall<CancelSaleData>({ region: REGION }, async (request) => {
    const adminSnap = await assertAdmin(request.auth);
    const adminName = `${adminSnap.get('firstName')} ${adminSnap.get('lastName')}`.trim();

    const saleId = requireDocId(request.data.saleId, 'saleId');
    const reason = request.data.reason;
    if (typeof reason !== 'string' || !reason.trim()) {
        throw new HttpsError('invalid-argument', 'Escribe un motivo de anulación.');
    }
    const cancelReason = reason.trim().slice(0, MAX_CANCEL_REASON_LENGTH);

    const saleRef = db.doc(`sales/${saleId}`);

    await db.runTransaction(async (tx) => {
        const saleSnap = await tx.get(saleRef);
        if (!saleSnap.exists) {
            throw new HttpsError('not-found', 'Venta no encontrada.');
        }
        if (saleSnap.get('status') !== 'completed') {
            throw new HttpsError('failed-precondition', 'Esta venta ya fue anulada.');
        }

        // Venta Extra (nueva funcionalidad, prompt §19): un item SIN `kind`
        // es una venta ANTERIOR a este ajuste — se trata como `'PRODUCT'`
        // (el único tipo que existía entonces), igual que el resto del
        // código trata los campos ausentes de ventas históricas. Filtrar
        // ANTES de construir `productRefs` es obligatorio: un Extra no tiene
        // `productId` real, así que nunca debe llegar a leerse/escribirse en
        // `products`.
        const allItems = (saleSnap.get('items') as {
            kind?: SaleItemKind;
            productId?: string;
            name?: string;
            quantity: number;
            subtotalCents: number;
        }[]) ?? [];
        const productItems = allItems.filter((item) => (item.kind ?? 'PRODUCT') === 'PRODUCT') as {
            productId: string;
            quantity: number;
            subtotalCents: number;
        }[];
        // Reportes: items EXTRA de la venta que se anula, para revertir su
        // entrada en `dailySummaries.extras` (prompt §1). Un item sin `kind`
        // es histórico y SIEMPRE es PRODUCT (nunca EXTRA) — el filtro exacto
        // `=== 'EXTRA'` ya lo excluye correctamente, sin necesitar `?? ...`.
        const extraItems = allItems.filter((item) => item.kind === 'EXTRA') as {
            name: string;
            quantity: number;
            subtotalCents: number;
        }[];
        const productRefs = productItems.map((item) => db.doc(`products/${item.productId}`));
        const productSnaps = await Promise.all(productRefs.map((ref) => tx.get(ref)));

        const dateKey = saleSnap.get('dateKey') as string;
        const summaryRef = db.doc(`dailySummaries/${dateKey}`);
        const summarySnap = await tx.get(summaryRef);
        // Vendedor ORIGINAL de la venta (nunca quien ejecuta la anulación,
        // siempre admin): `dailySellerSummaries` debe revertirse exactamente
        // donde `createSale` sumó.
        const originalSellerId = saleSnap.get('sellerId') as string;
        const originalSellerName = (saleSnap.get('sellerName') as string | undefined) ?? '';
        const sellerSummaryRef = dailySellerSummaryRef(dateKey, originalSellerId);
        const sellerSummarySnap = await tx.get(sellerSummaryRef);

        // Gift card involucrada (Fase 6, prompt §31): el plan original
        // (§15.4) revertía siempre "la emisión vuelve a 'active'", una regla
        // escrita ANTES de que el cliente confirmara que las tarjetas son
        // reutilizables. Con reutilización real, reabrir a ciegas el ciclo
        // que esta venta redimió podría pisar un ciclo POSTERIOR de otro
        // comprador (dinero fantasma). Decisión tomada con el cliente en
        // vivo: si el ciclo sigue exactamente como esta venta lo dejó —la
        // tarjeta AVAILABLE, sin reactivar desde entonces— se revierte con
        // seguridad; si no, la anulación completa se RECHAZA (no se anula
        // nada, ni siquiera el stock) y hay que resolverlo manualmente.
        const giftcardPaymentEntry = (
            (saleSnap.get('payments') as
                | {
                      method: string;
                      amountCents: number;
                      giftCardId?: string;
                      giftCardCycleId?: string;
                      giftCardCycleNumber?: number;
                      giftCardForfeitedCents?: number;
                      giftCardBalanceBeforeCents?: number;
                      giftCardBalanceAfterCents?: number;
                      giftCardBalanceRevisionBefore?: number;
                      giftCardBalanceRevisionAfter?: number;
                  }[]
                | undefined) ?? []
        ).find((p) => p.method === 'giftcard');

        let giftCardRevert: {
            cardRef: FirebaseFirestore.DocumentReference;
            issueRef: FirebaseFirestore.DocumentReference;
            issueSnap: FirebaseFirestore.DocumentSnapshot;
            appliedCents: number;
            forfeitedCents: number;
            // Saldo persistente (Fase B, plan §16.18/§16.20): 'balance' es una
            // venta que ya guardó el snapshot before/after nuevo; 'legacy' es
            // una venta ANTERIOR a esta fase (consumo TOTAL, sin saldo
            // persistente) — su restauración sigue EXACTAMENTE como antes.
            mode: 'legacy' | 'balance';
            balanceBeforeCents: number;
            balanceAfterCents: number;
            // balanceRevision (ajuste sobre Fase B, plan §16.21): el valor que
            // la venta dejó al terminar (= el actual, ya verificado). La
            // restauración SIEMPRE avanza desde aquí (`+ 1`), nunca retrocede
            // a `giftCardBalanceRevisionBefore` — si retrocediera,
            // `balanceRevision` podría repetir un valor ya usado y dejaría de
            // ser una garantía.
            balanceRevisionAtCancel: number;
        } | null = null;

        if (giftcardPaymentEntry?.giftCardId && giftcardPaymentEntry.giftCardCycleId) {
            const cardRef = db.doc(`giftCards/${giftcardPaymentEntry.giftCardId}`);
            const issueRef = db.doc(`giftCardIssues/${giftcardPaymentEntry.giftCardCycleId}`);
            const [cardSnap, issueSnap] = await Promise.all([tx.get(cardRef), tx.get(issueRef)]);

            const hasBalanceSnapshot =
                typeof giftcardPaymentEntry.giftCardBalanceBeforeCents === 'number' &&
                typeof giftcardPaymentEntry.giftCardBalanceAfterCents === 'number' &&
                typeof giftcardPaymentEntry.giftCardBalanceRevisionBefore === 'number' &&
                typeof giftcardPaymentEntry.giftCardBalanceRevisionAfter === 'number';

            if (hasBalanceSnapshot) {
                // Regla ESTRICTA (prompt §12, §14, ampliada por el hallazgo de
                // balanceRevision): el saldo EFECTIVO actual debe ser
                // EXACTAMENTE `giftCardBalanceAfterCents` — nunca contra
                // `balanceBeforeCents` (ese no es el saldo real inmediatamente
                // después de la propia venta). PERO el saldo solo no basta:
                // tras una futura recarga puede repetir un valor que ya tuvo
                // antes, sin que eso signifique "nada pasó". `balanceRevision`
                // es el chequeo autoritativo — sube en cada operación de
                // saldo y nunca se repite, así que SOLO si
                // `currentBalanceRevision === giftCardBalanceRevisionAfter` es
                // seguro afirmar que nada tocó el ciclo desde esta venta. Si
                // cualquiera de los dos no coincide, se rechaza completo,
                // nunca se restaura parcialmente ni se toca stock/resumen.
                const afterCents = giftcardPaymentEntry.giftCardBalanceAfterCents!;
                const beforeCents = giftcardPaymentEntry.giftCardBalanceBeforeCents!;
                const balanceRevisionAfter = giftcardPaymentEntry.giftCardBalanceRevisionAfter!;
                const wasFullyRedeemed = afterCents === 0;

                const currentEffectiveBalance = cardSnap.exists
                    ? resolveGiftCardBalance(
                          {
                              status: cardSnap.get('status') as string,
                              amountCents: cardSnap.get('amountCents') as number,
                              balanceCents: cardSnap.get('balanceCents') as number | undefined,
                              pendingReplacement: cardSnap.get('pendingReplacement') as boolean | undefined,
                          },
                          {
                              balanceCents: issueSnap.exists
                                  ? (issueSnap.get('balanceCents') as number | undefined)
                                  : undefined,
                          },
                      )
                    : null;
                const currentBalanceRevision = cardSnap.exists
                    ? resolveGiftCardBalanceRevision(
                          { balanceRevision: cardSnap.get('balanceRevision') as number | undefined },
                          {
                              balanceRevision: issueSnap.exists
                                  ? (issueSnap.get('balanceRevision') as number | undefined)
                                  : undefined,
                          },
                      )
                    : null;

                const cycleMatches =
                    cardSnap.exists && cardSnap.get('cycleNumber') === giftcardPaymentEntry.giftCardCycleNumber;
                // Redención COMPLETA: el ciclo debe seguir cerrado exactamente
                // como la venta lo dejó (mismo criterio que la rama legacy).
                // Redención PARCIAL: el ciclo nunca se cerró — debe seguir
                // ACTIVE/active, sin reutilizarse.
                const statusMatches = wasFullyRedeemed
                    ? cardSnap.exists &&
                      cardSnap.get('status') === 'AVAILABLE' &&
                      cardSnap.get('activeCycleId') === null &&
                      issueSnap.exists &&
                      issueSnap.get('status') === 'redeemed' &&
                      issueSnap.get('saleId') === saleId
                    : cardSnap.exists &&
                      cardSnap.get('status') === 'ACTIVE' &&
                      issueSnap.exists &&
                      issueSnap.get('status') === 'active';

                const safeToRevert =
                    cycleMatches &&
                    statusMatches &&
                    currentEffectiveBalance === afterCents &&
                    currentBalanceRevision === balanceRevisionAfter;

                if (!safeToRevert) {
                    throw new HttpsError(
                        'failed-precondition',
                        'No se puede anular: el saldo de la gift card usada en esta venta ya cambió por ' +
                            'una operación posterior. Resuélvelo manualmente (contacta al administrador del sistema).',
                    );
                }

                giftCardRevert = {
                    cardRef,
                    issueRef,
                    issueSnap,
                    appliedCents: giftcardPaymentEntry.amountCents,
                    forfeitedCents: giftcardPaymentEntry.giftCardForfeitedCents ?? 0,
                    mode: 'balance',
                    balanceBeforeCents: beforeCents,
                    balanceAfterCents: afterCents,
                    balanceRevisionAtCancel: balanceRevisionAfter,
                };
            } else {
                // LEGACY (venta anterior a la Fase B): comportamiento EXACTO
                // sin cambios — consumo TOTAL, sin saldo persistente.
                const safeToRevert =
                    cardSnap.exists &&
                    cardSnap.get('status') === 'AVAILABLE' &&
                    cardSnap.get('activeCycleId') === null &&
                    cardSnap.get('cycleNumber') === giftcardPaymentEntry.giftCardCycleNumber &&
                    issueSnap.exists &&
                    issueSnap.get('status') === 'redeemed' &&
                    issueSnap.get('saleId') === saleId;

                if (!safeToRevert) {
                    throw new HttpsError(
                        'failed-precondition',
                        'No se puede anular: la gift card usada en esta venta ya se reutilizó en otro ' +
                            'ciclo. Resuélvelo manualmente (contacta al administrador del sistema).',
                    );
                }

                giftCardRevert = {
                    cardRef,
                    issueRef,
                    issueSnap,
                    appliedCents: giftcardPaymentEntry.amountCents,
                    forfeitedCents: giftcardPaymentEntry.giftCardForfeitedCents ?? 0,
                    mode: 'legacy',
                    balanceBeforeCents: 0,
                    balanceAfterCents: 0,
                    balanceRevisionAtCancel: 0, // no aplica en la rama legacy: nunca se escribe `balanceRevision`
                };
            }
        }

        // Solo escrituras de aquí en adelante.
        tx.update(saleRef, {
            status: 'cancelled',
            cancelledAt: FieldValue.serverTimestamp(),
            cancelledBy: request.auth!.uid,
            cancelReason,
            updatedAt: FieldValue.serverTimestamp(),
        });

        // Venta Extra (prompt §19): solo Products restauran stock — un Extra
        // nunca tuvo stock que devolver, así que ni siquiera aparece aquí
        // (`productItems` ya los excluyó arriba).
        for (let i = 0; i < productItems.length; i++) {
            if (!productSnaps[i].exists) continue; // soft delete: no debería pasar nunca
            tx.update(productRefs[i], {
                stock: FieldValue.increment(productItems[i].quantity),
                updatedAt: FieldValue.serverTimestamp(),
            });
        }

        if (giftCardRevert) {
            const cycleNumber = giftCardRevert.issueSnap.get('cycleNumber') as number;
            const cycleId = giftCardRevert.issueRef.id;
            const buyerName = (giftCardRevert.issueSnap.get('buyerName') as string | null) ?? null;

            if (giftCardRevert.mode === 'balance') {
                // Saldo persistente (Fase B, prompt §14): se restaura EXACTO
                // a `balanceBeforeCents` — nunca `actual + applied` — para
                // dejar la intención explícita y nunca esconder una
                // inconsistencia detrás de una suma que "da lo mismo".
                const wasFullyRedeemed = giftCardRevert.balanceAfterCents === 0;
                // balanceRevision (ajuste sobre Fase B, plan §16.21): SIEMPRE
                // avanza (`balanceRevisionAtCancel + 1`), nunca retrocede a un
                // valor anterior — si retrocediera, podría repetir un número
                // ya usado y dejaría de servir como testigo fiable.
                const balanceRevisionAfterRestore = giftCardRevert.balanceRevisionAtCancel + 1;
                tx.update(giftCardRevert.cardRef, {
                    status: 'ACTIVE',
                    balanceCents: giftCardRevert.balanceBeforeCents,
                    balanceRevision: balanceRevisionAfterRestore,
                    ...(wasFullyRedeemed
                        ? {
                              // Redención COMPLETA: reabre EL MISMO ciclo
                              // (prompt §15) — nunca crea uno nuevo.
                              activeCycleId: cycleId,
                              currentBuyerName: buyerName,
                              activatedAt: giftCardRevert.issueSnap.get('activatedAt'),
                              activatedBy: giftCardRevert.issueSnap.get('activatedBy'),
                              activatedByName: giftCardRevert.issueSnap.get('activatedByName'),
                          }
                        : {}),
                    updatedAt: FieldValue.serverTimestamp(),
                });
                tx.update(giftCardRevert.issueRef, {
                    status: 'active',
                    balanceCents: giftCardRevert.balanceBeforeCents,
                    balanceRevision: balanceRevisionAfterRestore,
                    ...(wasFullyRedeemed
                        ? { redeemedAt: null, saleId: null, redeemedAmountCents: null, forfeitedAmountCents: null, closedAt: null }
                        : {}),
                });
                tx.create(db.collection('giftCardMovements').doc(), {
                    giftCardId: giftcardPaymentEntry!.giftCardId,
                    codeSnapshot: giftcardPaymentEntry!.giftCardId,
                    amountCents: giftCardRevert.appliedCents,
                    balanceBeforeCents: giftCardRevert.balanceAfterCents, // el saldo justo ANTES de restaurar
                    balanceAfterCents: giftCardRevert.balanceBeforeCents, // el saldo YA restaurado
                    balanceRevisionBefore: giftCardRevert.balanceRevisionAtCancel,
                    balanceRevisionAfter: balanceRevisionAfterRestore,
                    cycleNumber,
                    cycleId,
                    type: 'BALANCE_RESTORED' as const,
                    createdAt: FieldValue.serverTimestamp(),
                    performedBy: request.auth!.uid,
                    performedByName: adminName,
                    buyerNameSnapshot: buyerName,
                    saleId,
                    reason: `Reversión por anulación de venta: ${cancelReason}`,
                });
            } else {
                // LEGACY: comportamiento EXACTO sin cambios.
                tx.update(giftCardRevert.cardRef, {
                    status: 'ACTIVE',
                    activeCycleId: cycleId,
                    currentBuyerName: buyerName,
                    activatedAt: giftCardRevert.issueSnap.get('activatedAt'),
                    activatedBy: giftCardRevert.issueSnap.get('activatedBy'),
                    activatedByName: giftCardRevert.issueSnap.get('activatedByName'),
                    updatedAt: FieldValue.serverTimestamp(),
                });
                tx.update(giftCardRevert.issueRef, {
                    status: 'active',
                    redeemedAt: null,
                    saleId: null,
                    redeemedAmountCents: null,
                    forfeitedAmountCents: null,
                    closedAt: null,
                });
                tx.create(db.collection('giftCardMovements').doc(), {
                    giftCardId: giftcardPaymentEntry!.giftCardId,
                    codeSnapshot: giftcardPaymentEntry!.giftCardId,
                    amountCents: giftCardRevert.appliedCents,
                    cycleNumber,
                    cycleId,
                    type: 'ADJUSTMENT' as const,
                    createdAt: FieldValue.serverTimestamp(),
                    performedBy: request.auth!.uid,
                    performedByName: adminName,
                    buyerNameSnapshot: buyerName,
                    saleId,
                    reason: `Reversión por anulación de venta: ${cancelReason}`,
                });
            }
        }

        if (summarySnap.exists) {
            // Los montos de la venta original ya se guardaron como enteros
            // seguros (mismo camino de `createSale`), pero se vuelven a
            // afirmar aquí porque son la base de una resta que se persiste.
            const saleTotalCents = assertSafeIntegerCents(
                saleSnap.get('totalCents') as number,
                'sale.totalCents',
            );
            const saleCashCents = assertSafeIntegerCents(
                saleSnap.get('cashCents') as number,
                'sale.cashCents',
            );
            const saleQrCents = assertSafeIntegerCents(
                saleSnap.get('qrCents') as number,
                'sale.qrCents',
            );
            // Ventas anteriores al ajuste no tienen `discountCents`: se
            // leen como sin rebaja. Se revierte lo PERSISTIDO en la venta,
            // nunca un recálculo con precios actuales.
            const saleDiscountCents = assertSafeIntegerCents(
                (saleSnap.get('discountCents') as number | undefined) ?? 0,
                'sale.discountCents',
            );
            // Venta Extra (prompt §18): el conteo de artículos revertido debe
            // ser simétrico al de `createSale` — incluye Products Y Extras.
            const totalItems = allItems.reduce((sum, item) => sum + item.quantity, 0);

            // Igual que en `createSale`: los campos `*Cents` se leen y se
            // restan aquí mismo en vez de `FieldValue.increment(-n)` — ver
            // `assertSafeIntegerCents`.
            const newTotalCents = assertSafeIntegerCents(
                ((summarySnap.get('totalCents') as number) ?? 0) - saleTotalCents,
                'dailySummaries.totalCents',
            );
            const newCashCents = assertSafeIntegerCents(
                ((summarySnap.get('cashCents') as number) ?? 0) - saleCashCents,
                'dailySummaries.cashCents',
            );
            const newQrCents = assertSafeIntegerCents(
                ((summarySnap.get('qrCents') as number) ?? 0) - saleQrCents,
                'dailySummaries.qrCents',
            );

            const update: Record<string, unknown> = {
                salesCount: FieldValue.increment(-1),
                itemsCount: FieldValue.increment(-totalItems),
                totalCents: newTotalCents,
                cashCents: newCashCents,
                qrCents: newQrCents,
                updatedAt: FieldValue.serverTimestamp(),
            };
            if (saleDiscountCents > 0) {
                update['discountCents'] = assertSafeIntegerCents(
                    ((summarySnap.get('discountCents') as number) ?? 0) - saleDiscountCents,
                    'dailySummaries.discountCents',
                );
            }

            if (giftCardRevert) {
                const newGiftCardCents = assertSafeIntegerCents(
                    ((summarySnap.get('giftCardCents') as number) ?? 0) - giftCardRevert.appliedCents,
                    'dailySummaries.giftCardCents',
                );
                const newGiftCardForfeitedCents = assertSafeIntegerCents(
                    ((summarySnap.get('giftCardForfeitedCents') as number) ?? 0) -
                        giftCardRevert.forfeitedCents,
                    'dailySummaries.giftCardForfeitedCents',
                );
                update['giftCardCents'] = newGiftCardCents;
                update['giftCardForfeitedCents'] = newGiftCardForfeitedCents;
            }
            // Solo Products (prompt §17): un Extra nunca estuvo en el mapa
            // `products.*` de `dailySummaries` (`createSale` nunca lo
            // escribió ahí), así que tampoco hay nada que revertir para él.
            for (const item of productItems) {
                const existing = summarySnap.get(`products.${item.productId}`) as
                    | { totalCents?: number }
                    | undefined;
                const newProductTotalCents = assertSafeIntegerCents(
                    (existing?.totalCents ?? 0) - item.subtotalCents,
                    `dailySummaries.products.${item.productId}.totalCents`,
                );
                update[`products.${item.productId}.qty`] = FieldValue.increment(-item.quantity);
                update[`products.${item.productId}.totalCents`] = newProductTotalCents;
            }
            // Reportes: revierte el agregado de Extras, simétrico al de
            // arriba (mismo motivo de reemplazo completo del mapa, nunca
            // dot-path, por el nombre libre del Extra).
            if (extraItems.length > 0) {
                const currentExtras = (summarySnap.get('extras') as ExtrasMap | undefined) ?? {};
                update['extras'] = subtractExtrasFromMap(currentExtras, extraItems);
            }
            tx.update(summaryRef, update);

            // `dailySellerSummaries` del vendedor ORIGINAL (nunca del admin
            // que anula) — revierte exactamente lo que esa venta sumó.
            applySellerSummaryDelta(tx, sellerSummaryRef, sellerSummarySnap, {
                dateKey,
                sellerId: originalSellerId,
                sellerName: originalSellerName,
                source: 'sales',
                cashDeltaCents: -saleCashCents,
                qrDeltaCents: -saleQrCents,
            });
        }
    });

    return { saleId, status: 'cancelled' as const };
});

/**
 * Verifica que `saleId`/`paymentIndex` admitan un voucher nuevo: la venta
 * existe, quien llama es su dueño (o admin), sigue `completed`, el pago en
 * ese índice es `qr`, y todavía no tiene `voucherStatus: 'uploaded'`.
 * Se llama DOS veces desde `attachVoucher` — antes de subir el archivo (para
 * no gastar una subida en algo que se va a rechazar) y otra vez dentro de la
 * transacción que escribe la metadata (por si algo cambió entre medio) —
 * así que vive en una sola función en vez de duplicar los cinco chequeos.
 */
function assertVoucherAttachable(
    saleSnap: FirebaseFirestore.DocumentSnapshot,
    paymentIndex: number,
    role: string,
    uid: string,
): Record<string, unknown>[] {
    if (!saleSnap.exists) {
        throw new HttpsError('not-found', 'Venta no encontrada.');
    }
    if (role !== 'admin' && saleSnap.get('sellerId') !== uid) {
        throw new HttpsError(
            'permission-denied',
            'Solo puedes adjuntar comprobantes de tus propias ventas.',
        );
    }
    if (saleSnap.get('status') !== 'completed') {
        throw new HttpsError(
            'failed-precondition',
            'No se puede adjuntar un comprobante a una venta anulada.',
        );
    }
    const payments = (saleSnap.get('payments') as Record<string, unknown>[]) ?? [];
    const payment = payments[paymentIndex];
    if (!payment || payment.method !== 'qr') {
        throw new HttpsError('failed-precondition', 'Ese pago no es un pago por QR.');
    }
    if (payment.voucherStatus === 'uploaded') {
        throw new HttpsError(
            'already-exists',
            'Este pago ya tiene un comprobante adjunto: no se puede reemplazar.',
        );
    }
    return payments;
}

/**
 * Adjunta el comprobante de un pago QR (plan §21, Fase 5). El voucher es
 * OPCIONAL: `createSale` nunca lo exige (decisión de negocio explícita que
 * prevalece sobre cualquier lectura anterior del plan) — `attachVoucher` solo
 * existe para asociar, cuando el vendedor lo tenga a mano, la evidencia de un
 * pago que la venta ya registró como completo.
 *
 * SUBE el archivo a Storage ella misma, vía Admin SDK (`storage.bucket()`),
 * en vez de que el cliente suba directo y esta Function solo valide la
 * metadata después. Cambio de diseño hecho en vivo durante la auditoría de
 * seguridad de la Fase 5: la versión anterior dependía de Storage Rules con
 * `firestore.get()` para verificar que `sales/{saleId}.sellerId` fuera quien
 * sube — esa función de Storage Rules (cross-service rules) compiló y
 * desplegó sin error, pero SIEMPRE denegó en este proyecto (probablemente
 * falta el binding de IAM `firebaserules.firestoreServiceAgent` que Firebase
 * normalmente auto-aprovisiona). Subir vía Admin SDK evita depender de esa
 * pieza de infraestructura por completo: la autorización real ocurre aquí,
 * ANTES de tocar Storage, sobre el propio documento de la venta — ni
 * siquiera existe una ventana en la que un archivo no autorizado pueda
 * llegar a `qr-vouchers/`. `sales` sigue con `allow write: if false` en las
 * Rules: esta Function solo toca el sub-objeto del voucher dentro de
 * `payments[]`, nunca `totalCents`, `items`, `sellerId` ni ningún otro campo.
 *
 * Inmutable por diseño (plan §15, Fase 5): si `voucherStatus` ya es
 * `'uploaded'`, se rechaza — un comprobante adjunto no se reemplaza ni se
 * borra. `qr-vouchers/` en Storage Rules ahora es `allow write: if false`
 * sin excepciones: el cliente NUNCA escribe ahí directo, solo esta Function
 * (Admin SDK), así que no hace falta ninguna condición de propiedad en la
 * Rule — ya no hay ninguna vía de escritura de cliente a la que aplicarla.
 */
export const attachVoucher = onCall<AttachVoucherData>({ region: REGION }, async (request) => {
    const staffSnap = await assertActive(request.auth);
    const role = staffSnap.get('role') as string;
    if (role !== 'admin' && role !== 'user') {
        throw new HttpsError('permission-denied', 'Rol no autorizado.');
    }
    const uid = request.auth!.uid;

    const saleId = requireDocId(request.data.saleId, 'saleId');

    const paymentIndex = request.data.paymentIndex;
    if (typeof paymentIndex !== 'number' || !Number.isInteger(paymentIndex) || paymentIndex < 0) {
        throw new HttpsError('invalid-argument', 'Índice de pago inválido.');
    }

    const contentType = request.data.contentType;
    const extension = VOUCHER_EXTENSION_BY_MIME[contentType as string];
    if (!extension) {
        throw new HttpsError('invalid-argument', 'Formato de imagen no admitido.');
    }

    const fileBase64 = request.data.fileBase64;
    if (typeof fileBase64 !== 'string' || !fileBase64) {
        throw new HttpsError('invalid-argument', 'Falta el archivo del comprobante.');
    }
    const buffer = Buffer.from(fileBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_VOUCHER_BYTES) {
        throw new HttpsError('invalid-argument', 'El comprobante debe pesar menos de 3 MB.');
    }

    const saleRef = db.doc(`sales/${saleId}`);

    // Autorización PRIMERO, sin tocar Storage todavía: evita gastar una
    // subida en un archivo que de todas formas se va a rechazar.
    const preCheckSnap = await saleRef.get();
    assertVoucherAttachable(preCheckSnap, paymentIndex, role, uid);

    // `firebaseStorageDownloadTokens` es el mecanismo que usa
    // `getDownloadURL()` del SDK de cliente — el Admin SDK no lo genera
    // solo, así que se agrega a mano para que "Ver comprobante" siga
    // funcionando exactamente igual que con una subida de cliente.
    const voucherPath = `qr-vouchers/${saleId}/${Date.now()}.${extension}`;
    const downloadToken = randomUUID();
    const bucket = storage.bucket();
    const file = bucket.file(voucherPath);
    await file.save(buffer, {
        contentType,
        metadata: { metadata: { firebaseStorageDownloadTokens: downloadToken } },
    });
    const voucherUrl =
        `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/` +
        `${encodeURIComponent(voucherPath)}?alt=media&token=${downloadToken}`;

    try {
        await db.runTransaction(async (tx) => {
            const saleSnap = await tx.get(saleRef);
            const payments = assertVoucherAttachable(saleSnap, paymentIndex, role, uid);

            // `FieldValue.serverTimestamp()` no se admite dentro de un
            // elemento de arreglo (Firestore lo rechaza en tiempo de
            // ejecución) — por eso `voucherUploadedAt` usa `Timestamp.now()`,
            // un valor normal, en vez del sentinel que sí funciona en campos
            // de nivel superior como `updatedAt`.
            const updatedPayments = payments.map((p, index) =>
                index === paymentIndex
                    ? {
                          ...p,
                          voucherStatus: 'uploaded',
                          voucherPath,
                          voucherUrl,
                          voucherUploadedAt: Timestamp.now(),
                          voucherUploadedBy: uid,
                      }
                    : p,
            );

            tx.update(saleRef, {
                payments: updatedPayments,
                updatedAt: FieldValue.serverTimestamp(),
            });
        });
    } catch (error) {
        // Carrera perdida entre el pre-check y este commit (rara a esta
        // escala, pero posible): el archivo recién subido queda huérfano.
        // A diferencia de una subida directa del cliente, el Admin SDK SÍ
        // puede limpiarlo — Storage Rules no le aplica a estas llamadas.
        await file.delete().catch(() => undefined);
        if (error instanceof HttpsError) throw error;
        throw new HttpsError('internal', 'No se pudo adjuntar el comprobante. Intenta nuevamente.');
    }

    return { saleId };
});
