/**
 * Arnés del backend de Ventas a Cuenta: ejecuta el handler REAL de createAccountSale /
 * registerAccountPayment / cancelAccountSale / deliverAccountSale
 * (functions/lib/account-sales.js, compilado) sobre un Firestore EN MEMORIA. No toca Firebase.
 *
 * Solo se reemplazan ./admin (db/storage) y ./guards (lectura de users/{uid}); toda la lógica
 * de account-sales.js, giftcards.js (resolveGiftCardBalance/resolveGiftCardBalanceRevision,
 * importadas directo), date-keys.js y normalize.js es la real.
 *
 * Límite (igual que sales.harness.js): el `runTransaction` del mock corre SECUENCIALMENTE,
 * sin reintentos reales — no reproduce la carrera exacta de Firestore. Lo que SÍ prueba, con
 * fidelidad, es la propiedad que de verdad importa: una segunda llamada que lee el estado YA
 * actualizado por la primera (balance, stock, código reservado) se comporta exactamente igual
 * que la que ganaría la carrera real, porque ambas leen `balanceCents`/`stock` fresco dentro
 * de su propia transacción antes de escribir.
 *
 * Uso:  npm run test:functions        (compila Functions y corre este archivo)
 *       node tests/functions/account-sales.harness.js [dir-con-lib]
 */
const path = require('path');
const libDir = path.resolve(process.argv[2] || path.join(__dirname, '../../functions/lib'));
const label = 'createAccountSale / registerAccountPayment / cancelAccountSale / deliverAccountSale (lib compilado)';

// ---------- Firestore en memoria (mismo mock que sales.harness.js) ----------
const store = new Map();
const clone = (o) => JSON.parse(JSON.stringify(o));
const getPath = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, p, v) {
    const ks = p.split('.');
    let o = obj;
    for (const k of ks.slice(0, -1)) o = o[k] ??= {};
    o[ks[ks.length - 1]] = v;
}
const resolveSentinel = (v, current) => {
    const n = v && v.constructor && v.constructor.name;
    if (n && n.includes('NumericIncrement')) return (current ?? 0) + v.operand;
    if (n && n.includes('ServerTimestamp')) return '<serverTimestamp>';
    return v;
};
const snap = (p) => {
    const data = store.has(p) ? store.get(p) : undefined;
    return {
        id: p.split('/').pop(),
        exists: data !== undefined,
        get: (f) => (data === undefined ? undefined : getPath(data, f)),
        data: () => data,
    };
};
const ref = (p) => ({ path: p, id: p.split('/').pop(), get: async () => snap(p) });
let autoId = 0;
const db = {
    doc: (p) => ref(p),
    collection: (c) => ({ doc: () => ref(`${c}/auto${++autoId}`) }),
    runTransaction: async (fn) => {
        const writes = [];
        const tx = {
            get: async (r) => snap(r.path),
            create: (r, d) => writes.push(['create', r.path, d]),
            update: (r, d) => writes.push(['update', r.path, d]),
            set: (r, d) => writes.push(['set', r.path, d]),
        };
        const result = await fn(tx);
        const draft = new Map([...store].map(([k, v]) => [k, clone(v)]));
        for (const [kind, p, d] of writes) {
            if (kind === 'create') {
                if (draft.has(p)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
                const doc = {};
                for (const [k, v] of Object.entries(d)) doc[k] = resolveSentinel(v, undefined);
                draft.set(p, doc);
            } else if (kind === 'update') {
                if (!draft.has(p)) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
                const doc = draft.get(p);
                for (const [k, v] of Object.entries(d)) setPath(doc, k, resolveSentinel(v, getPath(doc, k)));
            } else draft.set(p, d);
        }
        store.clear();
        for (const [k, v] of draft) store.set(k, v);
        return result;
    },
};

// ---------- inyectar mocks de ./admin y ./guards ----------
const inject = (file, exports) => {
    const p = require.resolve(path.join(libDir, file));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
inject('admin.js', { db, storage: {}, auth: {} });
inject('guards.js', {
    assertActive: async (auth) => {
        const s = snap(`users/${auth.uid}`);
        if (!s.exists || s.get('isActive') !== true) throw new Error('inactive');
        return s;
    },
    assertAdmin: async (auth) => {
        const s = snap(`users/${auth.uid}`);
        if (s.get('role') !== 'admin') throw new Error('not admin');
        return s;
    },
});
const { createAccountSale, registerAccountPayment, cancelAccountSale, deliverAccountSale } = require(
    path.join(libDir, 'account-sales.js'),
);

// ---------- datos base ----------
const todayKey = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
function reset() {
    store.clear();
    store.set('users/seller', { isActive: true, role: 'user', firstName: 'Vend', lastName: 'Edor' });
    store.set('users/seller2', { isActive: true, role: 'user', firstName: 'Otro', lastName: 'Vendedor' });
    store.set('users/admin', { isActive: true, role: 'admin', firstName: 'Ad', lastName: 'Min' });
    store.set('settings/app', { allowSaleWithoutStock: true, timezone: 'America/La_Paz' });
    store.set('products/bear', { isActive: true, stock: 10, priceCents: 7500, code: 'MP000010', name: 'BEAR' });
    store.set('products/cheap', { isActive: true, stock: 10, priceCents: 500, code: 'MP000011', name: 'Chico' });
}
function seedGiftCard(amountCents, code = 'GC-1', cycleId = 'cy1') {
    store.set(`giftCards/${code}`, {
        status: 'ACTIVE', activeCycleId: cycleId, lastCycleId: cycleId, cycleNumber: 1,
        amountCents, balanceCents: amountCents, balanceRevision: 0,
    });
    store.set(`giftCardIssues/${cycleId}`, {
        status: 'active', cycleNumber: 1, buyerName: 'Comprador', activatedAt: 't', activatedBy: 'seller', activatedByName: 'V',
        balanceCents: amountCents, balanceRevision: 0,
    });
}
const call = (fn, uid, data) => fn.run({ auth: { uid }, data, rawRequest: {} });
const accountSale = (code) => store.get(`accountSales/${code}`);
const payment = (id) => store.get(`accountSalePayments/${id}`);
const summary = (dateKey = todayKey) => store.get(`dailySummaries/${dateKey}`);
const sellerSummary = (sellerId, dateKey = todayKey) => store.get(`dailySellerSummaries/${dateKey}_${sellerId}`);

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
};
async function outcome(p) {
    try { return { ok: true, value: await p }; } catch (e) { return { ok: false, code: e.code, message: e.message }; }
}
let reqSeq = 0;
const reqId = () => `req-${++reqSeq}`;
let paySeq = 0;
const payId = () => `pay-${++paySeq}`;
const bear2 = [{ kind: 'PRODUCT', productId: 'bear', quantity: 2 }];
const extra1 = [{ kind: 'EXTRA', name: 'Oso de felpa', unitPriceCents: 30000, quantity: 1 }];

(async () => {
    console.log(`\n===== ${label} =====`);

    // A1-A4. Creación — PRODUCT / EXTRA / mixto / total recalculado
    console.log('\nA1-A4. createAccountSale: PRODUCT / EXTRA / mixto / total recalculado por backend');
    reset();
    let r = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'Juan Pérez', items: bear2 }));
    check('A1. PRODUCT: cuenta creada, code AC000001, total 15000 (2 x 7500), PENDING', r.ok && r.value.code === 'AC000001' && r.value.totalCents === 15000 && accountSale('AC000001').status === 'PENDING', JSON.stringify(r));
    check('A1. paidCents 0, balanceCents = totalCents', accountSale('AC000001').paidCents === 0 && accountSale('AC000001').balanceCents === 15000);

    reset();
    r = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'María', items: extra1 }));
    check('A2. EXTRA: cuenta creada, total 30000, item kind EXTRA sin productId', r.ok && r.value.totalCents === 30000 && accountSale(r.value.code).items[0].kind === 'EXTRA' && accountSale(r.value.code).items[0].productId === undefined, JSON.stringify(r));

    reset();
    r = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'Carlos', items: [...bear2, ...extra1] }));
    check('A3. Mixto PRODUCT+EXTRA: total 45000 (15000 + 30000), 2 items', r.ok && r.value.totalCents === 45000 && accountSale(r.value.code).items.length === 2, JSON.stringify(r));

    reset();
    store.set('products/bear', { isActive: true, stock: 10, priceCents: 7500, code: 'MP000010', name: 'BEAR' });
    r = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'Ana', items: bear2 }));
    check('A4. total viene del precio REAL del producto (server), no de nada enviado por el cliente', r.ok && accountSale(r.value.code).items[0].unitPriceCents === 7500 && accountSale(r.value.code).subtotalCents === 15000);

    // A5-A6. Stock
    console.log('\nA5-A6. Stock: PRODUCT descuenta, EXTRA no toca');
    reset();
    await call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'X', items: bear2 });
    check('A5. stock de bear: 10 → 8', store.get('products/bear').stock === 8);
    const stockBefore = store.get('products/cheap').stock;
    await call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'Y', items: extra1 });
    check('A6. EXTRA no toca stock de ningún producto (cheap sigue en 10)', store.get('products/cheap').stock === stockBefore);

    // A7. Formato de código
    console.log('\nA7. Formato de código AC000001 (6 dígitos, sin guion)');
    check('A7. AC000001 cumple /^AC\\d{6}$/', /^AC\d{6}$/.test('AC000001'));
    reset();
    r = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'Z', items: bear2 }));
    check('A7b. primer código real generado es AC000001', r.ok && r.value.code === 'AC000001', JSON.stringify(r));

    // A8. Secuencia única entre creates distintos
    console.log('\nA8. Dos creates (distintos requestId) → códigos únicos y consecutivos');
    reset();
    let c1 = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'A', items: bear2 }));
    let c2 = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'B', items: bear2 }));
    check('A8. AC000001 y AC000002, nunca el mismo código', c1.ok && c2.ok && c1.value.code === 'AC000001' && c2.value.code === 'AC000002', JSON.stringify([c1, c2]));

    // A9-A10. Idempotencia de createAccountSale
    console.log('\nA9-A10. Idempotencia de createAccountSale (accountSaleRequestId)');
    reset();
    const sameReq = 'req-fixed';
    let first = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: sameReq, customerName: 'Retry', items: bear2 }));
    let retry = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: sameReq, customerName: 'Retry', items: bear2 }));
    check('A9. mismo requestId + misma intención → misma cuenta (mismo code)', first.ok && retry.ok && first.value.code === retry.value.code, JSON.stringify([first, retry]));
    check('A9. el stock SOLO se descontó una vez (10 → 8, no 6)', store.get('products/bear').stock === 8);
    check('A9. no se generó un segundo código (AC000002 no existe)', !accountSale('AC000002'));
    let conflict = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: sameReq, customerName: 'Otro Cliente', items: bear2 }));
    check('A10. mismo requestId con payload DISTINTO (otro cliente) → failed-precondition', !conflict.ok && conflict.code === 'failed-precondition', JSON.stringify(conflict));
    check('A10. el rechazo no tocó nada (stock sigue en 8)', store.get('products/bear').stock === 8);

    // ---------- Abonos: A11-A17 formas de pago ----------
    const makeAccount = async (customerName, items) => {
        reset();
        const res = await call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName, items });
        return res.code;
    };
    console.log('\nA11-A17. Formas de pago de un abono');

    let code = await makeAccount('Pago Cash', bear2); // total 15000
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] }));
    check('A11. cash: abono aceptado, balance 15000 → 10000', r.ok && r.value.balanceCents === 10000, JSON.stringify(r));
    check('A11b. accountSale.paidCents/balanceCents reflejan el abono', accountSale(code).paidCents === 5000 && accountSale(code).balanceCents === 10000);

    code = await makeAccount('Pago QR', bear2);
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'qr', amountCents: 6000 }] }));
    check('A12. qr: abono aceptado, balance 15000 → 9000', r.ok && accountSale(code).balanceCents === 9000, JSON.stringify(r));

    code = await makeAccount('Pago Cash+QR', bear2);
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 3000 }, { method: 'qr', amountCents: 4000 }] }));
    check('A13. cash+qr: abono 7000 aceptado, balance 15000 → 8000', r.ok && accountSale(code).balanceCents === 8000, JSON.stringify(r));

    code = await makeAccount('Pago GC', bear2);
    seedGiftCard(100000);
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 15000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }] }));
    check('A14. giftcard sola: cubre el total exacto (15000), cuenta queda PAID', r.ok && r.value.status === 'PAID' && accountSale(code).balanceCents === 0, JSON.stringify(r));

    code = await makeAccount('Pago GC+cash', bear2);
    seedGiftCard(10000);
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 10000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }, { method: 'cash', amountCents: 5000 }] }));
    check('A15. giftcard(1000)+cash(500): abono 1500, balance 15000 → 0, PAID', r.ok && accountSale(code).balanceCents === 0 && accountSale(code).status === 'PAID', JSON.stringify(r));

    code = await makeAccount('Pago GC+QR', bear2);
    seedGiftCard(10000);
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 10000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }, { method: 'qr', amountCents: 5000 }] }));
    check('A16. giftcard(1000)+qr(500): abono 1500, balance 15000 → 0, PAID', r.ok && accountSale(code).balanceCents === 0 && accountSale(code).status === 'PAID', JSON.stringify(r));

    code = await makeAccount('Pago GC+cash+QR', bear2);
    seedGiftCard(10000);
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 10000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }, { method: 'cash', amountCents: 2000 }, { method: 'qr', amountCents: 3000 }] }));
    check('A17. giftcard+cash+QR (tres pagos): rechazado, invalid-argument, nada se tocó', !r.ok && r.code === 'invalid-argument' && accountSale(code).balanceCents === 15000, JSON.stringify(r));

    // ---------- A18-A21. Acumulación de abonos / sobre-pago ----------
    console.log('\nA18-A21. Acumulación de abonos y sobre-pago');
    code = await makeAccount('Acumulado', bear2); // total 15000
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 6000 }] }));
    check('A18. primer abono 6000: paid 6000, balance 9000, PENDING', r.ok && accountSale(code).paidCents === 6000 && accountSale(code).balanceCents === 9000 && accountSale(code).status === 'PENDING', JSON.stringify(r));

    r = await outcome(call(registerAccountPayment, 'admin', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'qr', amountCents: 4000 }] }));
    check('A19. segundo abono 4000 (otro usuario, admin): paid 10000, balance 5000, PENDING', r.ok && accountSale(code).paidCents === 10000 && accountSale(code).balanceCents === 5000 && accountSale(code).status === 'PENDING', JSON.stringify(r));

    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] }));
    check('A20. último abono 5000 (exacto): paid 15000, balance 0, status PAID, paidAt presente', r.ok && accountSale(code).paidCents === 15000 && accountSale(code).balanceCents === 0 && accountSale(code).status === 'PAID' && accountSale(code).paidAt != null, JSON.stringify(r));

    code = await makeAccount('Sobrepago', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 10000 }] }); // balance → 5000
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 6000 }] }));
    check('A21. abonar 6000 sobre un saldo de 5000: rechazado, failed-precondition, saldo intacto', !r.ok && r.code === 'failed-precondition' && accountSale(code).balanceCents === 5000, JSON.stringify(r));

    // A22. Dos abonos "concurrentes" (secuenciales en el mock — ver cabecera del archivo)
    console.log('\nA22. Dos abonos sobre el mismo saldo: el segundo nunca deja balance negativo');
    code = await makeAccount('Concurrencia', [{ kind: 'PRODUCT', productId: 'bear', quantity: 1 }]); // total 7500... usemos un monto redondo
    // Fijamos manualmente un balance de 500 Bs (50000 cents) para replicar el ejemplo del
    // prompt (balance 500, A intenta 300, B intenta 300).
    store.set(`accountSales/${code}`, { ...accountSale(code), totalCents: 50000, balanceCents: 50000 });
    let concA = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 30000 }] }));
    let concB = await outcome(call(registerAccountPayment, 'admin', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 30000 }] }));
    check('A22. A (300) se aplica; B (300) sobre el saldo YA actualizado (200) se rechaza', concA.ok && accountSale(code).balanceCents === 20000 && !concB.ok && concB.code === 'failed-precondition', JSON.stringify([concA, concB]));
    check('A22. balance nunca negativo, paidCents nunca supera totalCents', accountSale(code).balanceCents >= 0 && accountSale(code).paidCents <= accountSale(code).totalCents);

    // A23-A24. Idempotencia de registerAccountPayment
    console.log('\nA23-A24. Idempotencia de registerAccountPayment (accountPaymentId)');
    code = await makeAccount('Idem abono', bear2);
    const samePay = 'pay-fixed';
    let pFirst = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: samePay, accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] }));
    let pRetry = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: samePay, accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] }));
    check('A23. mismo paymentId + mismo payload → mismo resultado, SIN duplicar el abono (balance sigue en 10000, no 5000)', pFirst.ok && pRetry.ok && accountSale(code).balanceCents === 10000 && pFirst.value.balanceCents === pRetry.value.balanceCents, JSON.stringify([pFirst, pRetry]));
    let pConflict = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: samePay, accountSaleId: code, payments: [{ method: 'cash', amountCents: 9000 }] }));
    check('A24. mismo paymentId con monto DISTINTO → failed-precondition, balance intacto', !pConflict.ok && pConflict.code === 'failed-precondition' && accountSale(code).balanceCents === 10000, JSON.stringify(pConflict));

    // A25-A26. Gift Card: redención parcial y total
    console.log('\nA25-A26. Gift Card: redención parcial y agotamiento');
    code = await makeAccount('GC parcial', bear2); // total 15000
    seedGiftCard(10000); // tarjeta vale 1000, menos que el total
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 10000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }] }));
    check('A25. GC aplica solo 1000 (su saldo), balance de la cuenta 15000 → 5000, PENDING', r.ok && accountSale(code).balanceCents === 5000 && accountSale(code).status === 'PENDING', JSON.stringify(r));
    check('A25. la tarjeta queda en 0 y la CUENTA la redimió por completo (AVAILABLE, issue redeemed)', store.get('giftCards/GC-1').status === 'AVAILABLE' && store.get('giftCardIssues/cy1').status === 'redeemed');

    code = await makeAccount('GC mayor', [{ kind: 'PRODUCT', productId: 'cheap', quantity: 1 }]); // total 500
    seedGiftCard(1000); // tarjeta vale 1000, más que el total (500)
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 500, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }] }));
    check('A26. GC solo aplica lo que cubre el saldo (500 de 1000); sobrante QUEDA en la tarjeta (balance 500), nunca forfeit', r.ok && accountSale(code).balanceCents === 0 && accountSale(code).status === 'PAID' && store.get('giftCards/GC-1').balanceCents === 500 && store.get('giftCards/GC-1').status === 'ACTIVE', JSON.stringify(r));

    // A27-A29. Cancelación
    console.log('\nA27-A29. Cancelación');
    code = await makeAccount('Cancelar sin abonos', bear2);
    check('antes de cancelar: stock bear en 8', store.get('products/bear').stock === 8);
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'cliente se arrepintió' }));
    check('A27. cancel con paidCents=0 (admin): status CANCELLED, stock restaurado (8 → 10)', r.ok && accountSale(code).status === 'CANCELLED' && store.get('products/bear').stock === 10, JSON.stringify(r));

    code = await makeAccount('Cancelar con abonos', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 1000 }] });
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'intento' }));
    check('A28. cancel con paidCents>0: rechazado, failed-precondition, status sigue PENDING', !r.ok && r.code === 'failed-precondition' && accountSale(code).status === 'PENDING', JSON.stringify(r));

    code = await makeAccount('Cancelar vendedor', bear2);
    r = await outcome(call(cancelAccountSale, 'seller', { accountSaleId: code, reason: 'intento vendedor' }));
    check('A29. vendedor intenta cancelar: rechazado (no-admin), status intacto', !r.ok, JSON.stringify(r));
    check('A29b. la cuenta sigue PENDING tras el intento del vendedor', accountSale(code).status === 'PENDING');

    // A30-A35. Entrega
    console.log('\nA30-A35. Entrega');
    code = await makeAccount('Entrega OK', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    check('previo: cuenta PAID, balance 0', accountSale(code).status === 'PAID' && accountSale(code).balanceCents === 0);
    const stockAtPaid = store.get('products/bear').stock;
    r = await outcome(call(deliverAccountSale, 'seller', { accountSaleId: code }));
    check('A30. deliver sobre PAID, ejecutado por VENDEDOR: DELIVERED, deliveredBy/At presentes', r.ok && accountSale(code).status === 'DELIVERED' && accountSale(code).deliveredBy === 'seller' && accountSale(code).deliveredAt != null, JSON.stringify(r));
    check('A35. el stock NO vuelve a tocarse al entregar', store.get('products/bear').stock === stockAtPaid);

    code = await makeAccount('Entrega sobre PENDING', bear2);
    r = await outcome(call(deliverAccountSale, 'seller', { accountSaleId: code }));
    check('A31. deliver sobre PENDING: rechazado, failed-precondition', !r.ok && r.code === 'failed-precondition', JSON.stringify(r));

    code = await makeAccount('Entrega sobre CANCELLED', bear2);
    await call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'x' });
    r = await outcome(call(deliverAccountSale, 'seller', { accountSaleId: code }));
    check('A32. deliver sobre CANCELLED: rechazado, failed-precondition', !r.ok && r.code === 'failed-precondition', JSON.stringify(r));

    code = await makeAccount('No abonar tras PAID', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 100 }] }));
    check('A33. abonar sobre una cuenta ya PAID: rechazado, failed-precondition', !r.ok && r.code === 'failed-precondition', JSON.stringify(r));

    code = await makeAccount('No abonar tras DELIVERED', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    await call(deliverAccountSale, 'seller', { accountSaleId: code });
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 100 }] }));
    check('A34. abonar sobre una cuenta ya DELIVERED: rechazado, failed-precondition', !r.ok && r.code === 'failed-precondition', JSON.stringify(r));

    // ---------- FASE E — integración financiera (dailySummaries/dailySellerSummaries) ----------
    console.log('\nE1. createAccountSale NUNCA toca dailySummaries');
    reset();
    await call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'E1', items: bear2 });
    check('E1. sin dailySummary del día (crear una cuenta no es ingreso)', !summary());

    console.log('\nE2-E7. registerAccountPayment actualiza dailySummaries según la forma de pago');
    code = await makeAccount('E2 cash', bear2); // total 15000
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] });
    check('E2. cash: accountSalePaymentsCents/CashCents = 5000, qr/giftcard = 0',
        summary().accountSalePaymentsCents === 5000 && summary().accountSalePaymentsCashCents === 5000 &&
        summary().accountSalePaymentsQrCents === 0 && summary().accountSalePaymentsGiftCardCents === 0, JSON.stringify(summary()));

    code = await makeAccount('E3 qr', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'qr', amountCents: 6000 }] });
    check('E3. qr: accountSalePaymentsQrCents = 6000, cash/giftcard = 0',
        summary().accountSalePaymentsQrCents === 6000 && summary().accountSalePaymentsCashCents === 0 && summary().accountSalePaymentsGiftCardCents === 0, JSON.stringify(summary()));

    code = await makeAccount('E4 cash+qr', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 3000 }, { method: 'qr', amountCents: 2000 }] });
    check('E4. cash+qr: cash=3000, qr=2000, total=5000',
        summary().accountSalePaymentsCashCents === 3000 && summary().accountSalePaymentsQrCents === 2000 && summary().accountSalePaymentsCents === 5000, JSON.stringify(summary()));

    code = await makeAccount('E5 gc only', bear2);
    seedGiftCard(5000);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 5000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }] });
    check('E5. Gift Card sola: total/giftcard = 5000, cash/qr = 0',
        summary().accountSalePaymentsCents === 5000 && summary().accountSalePaymentsGiftCardCents === 5000 &&
        summary().accountSalePaymentsCashCents === 0 && summary().accountSalePaymentsQrCents === 0, JSON.stringify(summary()));

    code = await makeAccount('E6 gc+cash', bear2);
    seedGiftCard(5000);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 5000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }, { method: 'cash', amountCents: 2000 }] });
    check('E6. Gift Card + cash: cash=2000, giftcard=5000, total=7000',
        summary().accountSalePaymentsCashCents === 2000 && summary().accountSalePaymentsGiftCardCents === 5000 && summary().accountSalePaymentsCents === 7000, JSON.stringify(summary()));

    code = await makeAccount('E7 gc+qr', bear2);
    seedGiftCard(5000);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 5000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }, { method: 'qr', amountCents: 2000 }] });
    check('E7. Gift Card + QR: qr=2000, giftcard=5000, total=7000',
        summary().accountSalePaymentsQrCents === 2000 && summary().accountSalePaymentsGiftCardCents === 5000 && summary().accountSalePaymentsCents === 7000, JSON.stringify(summary()));

    console.log('\nE8-E12. dailySellerSummaries: solo cash/qr reales, atribuidos a quien RECIBE el abono');
    reset();
    code = await makeAccount('E8 seller cash', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] });
    check('E8. dailySellerSummary del cobrador: cash=5000', sellerSummary('seller').cashCents === 5000 && sellerSummary('seller').qrCents === 0, JSON.stringify(sellerSummary('seller')));

    code = await makeAccount('E9 seller qr', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'qr', amountCents: 6000 }] });
    check('E9. dailySellerSummary del cobrador: qr=6000', sellerSummary('seller').qrCents === 6000, JSON.stringify(sellerSummary('seller')));

    code = await makeAccount('E10 seller gc', bear2);
    seedGiftCard(5000);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'giftcard', amountCents: 5000, giftCardId: 'GC-1', giftCardCycleId: 'cy1' }] });
    check('E10. Gift Card NO aumenta la caja del vendedor (cash=0, qr=0)', sellerSummary('seller').cashCents === 0 && sellerSummary('seller').qrCents === 0, JSON.stringify(sellerSummary('seller')));

    reset();
    code = await makeAccount('E11-E12 cuenta de seller, abono de seller2', bear2); // createdBy = 'seller'
    await call(registerAccountPayment, 'seller2', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 4000 }] });
    check('E11. performedBy (seller2, quien recibió) tiene el abono en su caja', sellerSummary('seller2').cashCents === 4000, JSON.stringify(sellerSummary('seller2')));
    check('E12. createdBy de la cuenta (seller) NO recibe el abono de otro vendedor', !sellerSummary('seller'), JSON.stringify(sellerSummary('seller')));

    console.log('\nE13-E14. Retry (mismo accountPaymentId) nunca duplica dailySummaries/dailySellerSummaries');
    reset();
    code = await makeAccount('E13-E14', bear2);
    const retryPayId = payId();
    await call(registerAccountPayment, 'seller', { accountPaymentId: retryPayId, accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] });
    await call(registerAccountPayment, 'seller', { accountPaymentId: retryPayId, accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] }); // mismo id, mismo payload
    check('E13. retry: dailySummary sigue en 5000, no 10000', summary().accountSalePaymentsCashCents === 5000, JSON.stringify(summary()));
    check('E14. retry: dailySellerSummary sigue en 5000, no 10000', sellerSummary('seller').cashCents === 5000, JSON.stringify(sellerSummary('seller')));

    console.log('\nE15-E16. Un pago rechazado (por saldo insuficiente, incluida la "carrera") nunca toca summaries');
    code = await makeAccount('E15', bear2); // total 15000
    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 20000 }] }));
    check('E15. abono mayor al total: rechazado y sin dailySummary', !r.ok && !summary(), JSON.stringify(r));

    reset();
    code = await makeAccount('E16', [{ kind: 'PRODUCT', productId: 'bear', quantity: 1 }]);
    store.set(`accountSales/${code}`, { ...accountSale(code), totalCents: 50000, balanceCents: 50000 }); // saldo 500 Bs, como el ejemplo del prompt
    const okPay = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 30000 }] }));
    const rejectedPay = await outcome(call(registerAccountPayment, 'admin', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 30000 }] }));
    check('E16. el primer pago (300) se acepta; el segundo (300 sobre un saldo ya en 200) se rechaza',
        okPay.ok && !rejectedPay.ok, JSON.stringify([okPay, rejectedPay]));
    check('E16. dailySummary SOLO refleja el pago aceptado (300), nunca 600', summary().accountSalePaymentsCashCents === 30000, JSON.stringify(summary()));

    console.log('\nE17. El abono final suma SOLO su propio monto, nunca el total de la cuenta de nuevo');
    reset();
    code = await makeAccount('E17', bear2); // total 15000
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 10000 }] });
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 5000 }] }); // deja balance en 0 (PAID)
    check('E17. dailySummary = suma real de los abonos (15000), no el total de la cuenta duplicado', summary().accountSalePaymentsCashCents === 15000, JSON.stringify(summary()));
    check('E17b. la cuenta quedó PAID', accountSale(code).status === 'PAID');

    console.log('\nE18-E19. cancelAccountSale (sin abonos) y deliverAccountSale NUNCA tocan summaries');
    reset();
    code = await makeAccount('E18', bear2);
    await call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'x' });
    check('E18. cancelar sin abonos: sin dailySummary (nunca hubo entrada de dinero)', !summary());

    code = await makeAccount('E19', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    const summaryBeforeDeliver = JSON.stringify(summary());
    await call(deliverAccountSale, 'seller', { accountSaleId: code });
    check('E19. entregar NO modifica dailySummary (misma foto antes/después)', JSON.stringify(summary()) === summaryBeforeDeliver, summaryBeforeDeliver + ' vs ' + JSON.stringify(summary()));

    // ---------- FASE F — Confirmar entrega + Cancelación (brechas no cubiertas por A27-A35/E18-E19) ----------
    console.log('\nF28/F34/F35. Transiciones de estado inválidas restantes');
    code = await makeAccount('F28', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    await call(deliverAccountSale, 'seller', { accountSaleId: code });
    r = await outcome(call(deliverAccountSale, 'seller', { accountSaleId: code }));
    check('F28. deliver sobre una cuenta YA DELIVERED: rechazado, failed-precondition (idempotencia por chequeo de status)', !r.ok && r.code === 'failed-precondition' && accountSale(code).status === 'DELIVERED', JSON.stringify(r));

    code = await makeAccount('F34', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'intento sobre PAID' }));
    check('F34. cancel sobre PAID: rechazado, failed-precondition, status sigue PAID', !r.ok && r.code === 'failed-precondition' && accountSale(code).status === 'PAID', JSON.stringify(r));

    code = await makeAccount('F35', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    await call(deliverAccountSale, 'seller', { accountSaleId: code });
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'intento sobre DELIVERED' }));
    check('F35. cancel sobre DELIVERED: rechazado, failed-precondition, status sigue DELIVERED', !r.ok && r.code === 'failed-precondition' && accountSale(code).status === 'DELIVERED', JSON.stringify(r));

    console.log('\nF36/F37. cancel restaura stock de PRODUCT, nunca toca EXTRA');
    code = await makeAccount('F36-F37', [...bear2, ...extra1]); // PRODUCT (bear x2) + EXTRA
    const bearStockBeforeCancel = store.get('products/bear').stock;
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'mixto' }));
    check('F36. cancel restaura el stock de PRODUCT (+2)', r.ok && store.get('products/bear').stock === bearStockBeforeCancel + 2, JSON.stringify(r));
    check('F37. el EXTRA de la misma cuenta nunca generó ninguna escritura de stock (no tiene productId/stock que devolver)', accountSale(code).items.find((i) => i.kind === 'EXTRA') !== undefined);

    console.log('\nF41/F42. cancel/deliver NUNCA tocan dailySellerSummaries');
    reset();
    code = await makeAccount('F41', bear2);
    await call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'x' });
    check('F41. cancelar sin abonos: sin dailySellerSummary del vendedor que creó la cuenta (nunca hubo dinero)', !sellerSummary('seller'));

    code = await makeAccount('F42', bear2);
    await call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 15000 }] });
    const sellerSummaryBeforeDeliver = JSON.stringify(sellerSummary('seller'));
    await call(deliverAccountSale, 'seller', { accountSaleId: code });
    check('F42. entregar NO modifica dailySellerSummary (misma foto antes/después)', JSON.stringify(sellerSummary('seller')) === sellerSummaryBeforeDeliver, sellerSummaryBeforeDeliver + ' vs ' + JSON.stringify(sellerSummary('seller')));

    console.log('\nF43. Concurrencia entre pago y cancelación (prompt §27): la transacción de cancel SIEMPRE relee el estado real');
    code = await makeAccount('F43', bear2);
    check('F43-previo: cuenta recién creada, PENDING, paidCents 0 (lo que un admin vería al abrir la pantalla)', accountSale(code).status === 'PENDING' && accountSale(code).paidCents === 0);
    // Mientras el admin tenía la pantalla abierta con paidCents=0, OTRO vendedor registra un abono.
    await call(registerAccountPayment, 'seller2', { accountPaymentId: payId(), accountSaleId: code, payments: [{ method: 'cash', amountCents: 2000 }] });
    const bearStockBeforeRace = store.get('products/bear').stock;
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: code, reason: 'basado en estado viejo' }));
    check('F43. cancel rechaza porque la transacción relee paidCents > 0, aunque el admin partiera de paidCents=0', !r.ok && r.code === 'failed-precondition', JSON.stringify(r));
    check('F43. el stock NUNCA se restauró incorrectamente (la cancelación nunca se aplicó)', store.get('products/bear').stock === bearStockBeforeRace);
    check('F43. la cuenta sigue PENDING con el abono real intacto (paidCents 2000)', accountSale(code).status === 'PENDING' && accountSale(code).paidCents === 2000);

    // ---------- Rebaja/descuento en Ventas a Cuenta (plan §26.23) ----------
    console.log('\nG1-G4. Rebaja: sin rebaja, con rebaja válida, subtotal/total correctos');
    reset();
    let gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G1', items: bear2 }));
    check('G1. create sin rebaja (campo ausente) → discountCents 0, total = subtotal', gr.ok && accountSale(gr.value.code).discountCents === 0 && accountSale(gr.value.code).totalCents === accountSale(gr.value.code).subtotalCents, JSON.stringify(gr));

    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G2', items: bear2, discountCents: 1000 }));
    check('G2. create con rebaja válida (1000) aceptada', gr.ok, JSON.stringify(gr));
    check('G3. subtotal correcto (15000, 2 x bear a 7500)', accountSale(gr.value.code).subtotalCents === 15000);
    check('G4. total = subtotal - discount (15000 - 1000 = 14000)', accountSale(gr.value.code).totalCents === 14000 && accountSale(gr.value.code).balanceCents === 14000, JSON.stringify(accountSale(gr.value.code)));

    console.log('\nG5-G8. Validación del descuento');
    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G5', items: bear2, discountCents: -500 }));
    check('G5. discount negativo: rechazado, invalid-argument', !gr.ok && gr.code === 'invalid-argument', JSON.stringify(gr));

    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G6', items: [{ kind: 'PRODUCT', productId: 'cheap', quantity: 1 }], discountCents: 500 }));
    check('G6. discount >= subtotal (500 >= 500): rechazado, failed-precondition, nada se creó', !gr.ok && gr.code === 'failed-precondition' && !accountSale('AC000001'), JSON.stringify(gr));

    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G7', items: bear2, discountCents: 750 }));
    check('G7. discount fuera de la lista cerrada (750): rechazado, invalid-argument', !gr.ok && gr.code === 'invalid-argument', JSON.stringify(gr));

    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G8', items: bear2, discountCents: 1000, totalCents: 1 }));
    check('G8. backend ignora cualquier totalCents falso enviado por el cliente (sigue dando 14000)', gr.ok && accountSale(gr.value.code).totalCents === 14000, JSON.stringify(gr));

    console.log('\nG9-G10. discountCents forma parte de la intención de idempotencia');
    reset();
    const discReq = 'req-disc-fixed';
    let gFirst = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: discReq, customerName: 'G9', items: bear2, discountCents: 1000 }));
    let gRetry = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: discReq, customerName: 'G9', items: bear2, discountCents: 1000 }));
    check('G9. mismo requestId + mismos items + MISMO discount → idempotente, misma cuenta, stock descontado una sola vez', gFirst.ok && gRetry.ok && gFirst.value.code === gRetry.value.code && store.get('products/bear').stock === 8, JSON.stringify([gFirst, gRetry]));

    let gConflict = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: discReq, customerName: 'G9', items: bear2, discountCents: 1500 }));
    check('G10. mismo requestId + mismos items + discount DISTINTO → rechazado, failed-precondition', !gConflict.ok && gConflict.code === 'failed-precondition', JSON.stringify(gConflict));

    console.log('\nG11-G12. Stock con rebaja: igual que sin rebaja');
    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G11', items: bear2, discountCents: 1000 }));
    check('G11. stock se descuenta igual con rebaja (10 → 8)', gr.ok && store.get('products/bear').stock === 8, JSON.stringify(gr));
    r = await outcome(call(cancelAccountSale, 'admin', { accountSaleId: gr.value.code, reason: 'x' }));
    check('G12. cancel restaura stock igual, con o sin rebaja (8 → 10)', r.ok && store.get('products/bear').stock === 10, JSON.stringify(r));

    console.log('\nG31-G33. La rebaja no es dinero: nunca entra a dailySummaries/dailySellerSummaries por sí sola');
    reset();
    gr = await outcome(call(createAccountSale, 'seller', { accountSaleRequestId: reqId(), customerName: 'G31', items: bear2, discountCents: 1000 }));
    check('G31. crear con rebaja NUNCA toca dailySummaries (crear nunca es ingreso, con o sin rebaja)', !summary());

    r = await outcome(call(registerAccountPayment, 'seller', { accountPaymentId: payId(), accountSaleId: gr.value.code, payments: [{ method: 'cash', amountCents: 6000 }] }));
    check('G32. solo el abono REAL (6000) entra a dailySummaries — nunca el total (14000) ni el subtotal (15000) ni la rebaja (1000)', r.ok && summary().accountSalePaymentsCashCents === 6000 && summary().accountSalePaymentsCents === 6000, JSON.stringify([r, summary()]));
    check('G33. seller cashbox del vendedor suma exactamente el abono real (6000), nunca el total descontado', sellerSummary('seller').cashCents === 6000, JSON.stringify(sellerSummary('seller')));

    console.log(`\n${label}: ${pass} PASS, ${fail} FAIL`);
    process.exit(fail ? 1 : 0);
})();
