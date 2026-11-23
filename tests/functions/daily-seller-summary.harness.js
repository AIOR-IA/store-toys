/**
 * Arnés de `dailySellerSummaries` (write-time aggregation, plan §29-ter):
 * ejecuta los handlers REALES de createSale/cancelSale/activateGiftCard/
 * topUpGiftCard/replaceGiftCard y la Function getSellerCashbox
 * (functions/lib/*.js, compilado) sobre un Firestore EN MEMORIA. No toca
 * Firebase — mismo arnés/mocks que sales.harness.js.
 *
 * Uso:  npm run test:functions        (compila Functions y corre este archivo)
 *       node tests/functions/daily-seller-summary.harness.js [dir-con-lib]
 */
const path = require('path');
const libDir = path.resolve(process.argv[2] || path.join(__dirname, '../../functions/lib'));
const label = 'dailySellerSummaries + getSellerCashbox (lib compilado)';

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
        if (!auth) throw Object.assign(new Error('unauthenticated'), { code: 'unauthenticated' });
        const s = snap(`users/${auth.uid}`);
        if (!s.exists || s.get('isActive') !== true) {
            throw Object.assign(new Error('inactive'), { code: 'permission-denied' });
        }
        return s;
    },
    assertAdmin: async (auth) => {
        const s = snap(`users/${auth.uid}`);
        if (s.get('role') !== 'admin') throw Object.assign(new Error('not admin'), { code: 'permission-denied' });
        return s;
    },
});
const { createSale, cancelSale } = require(path.join(libDir, 'sales.js'));
const { registerGiftCard, activateGiftCard, cancelGiftCard, replaceGiftCard, topUpGiftCard } = require(
    path.join(libDir, 'giftcards.js'),
);
const { getSellerCashbox } = require(path.join(libDir, 'sales-cashbox.js'));
const { createAccountSale, registerAccountPayment } = require(path.join(libDir, 'account-sales.js'));

// ---------- datos base ----------
const todayKey = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
function reset() {
    store.clear();
    store.set('users/mariela', { isActive: true, role: 'user', firstName: 'Mariela', lastName: 'Flores' });
    store.set('users/lenar', { isActive: true, role: 'user', firstName: 'Lenar', lastName: 'Lima' });
    store.set('users/admin', { isActive: true, role: 'admin', firstName: 'Ad', lastName: 'Min' });
    store.set('settings/app', { allowSaleWithoutStock: true, timezone: 'America/La_Paz' });
    store.set('products/bear', { isActive: true, stock: 10, priceCents: 7500, code: 'MP000010', name: 'BEAR' });
    store.set('products/cheap', { isActive: true, stock: 10, priceCents: 500, code: 'MP000011', name: 'Chico' });
    store.set('products/big', { isActive: true, stock: 10, priceCents: 97000, code: 'MP000012', name: 'Grande' });
}
function seedGiftCard(code, amountCents) {
    store.set(`giftCards/${code}`, { status: 'ACTIVE', activeCycleId: 'cy1', lastCycleId: 'cy1', cycleNumber: 1, amountCents });
    store.set('giftCardIssues/cy1', {
        status: 'active', cycleNumber: 1, buyerName: 'Comprador', activatedAt: 't', activatedBy: 'mariela', activatedByName: 'Mariela Flores',
    });
}

const call = (fn, uid, data) => fn.run({ auth: { uid }, data, rawRequest: {} });
async function outcome(p) {
    try {
        return { ok: true, value: await p };
    } catch (e) {
        return { ok: false, code: e.code, message: e.message };
    }
}
const sellerSummary = (sellerId, dateKey = todayKey) => store.get(`dailySellerSummaries/${dateKey}_${sellerId}`);
const summary = (dateKey = todayKey) => store.get(`dailySummaries/${dateKey}`);
const bear2 = [{ productId: 'bear', quantity: 2 }];
const bear2AS = [{ kind: 'PRODUCT', productId: 'bear', quantity: 2 }];
let reqSeq = 0;
const reqId = () => `req-${++reqSeq}`;
let paySeq = 0;
const payId = () => `pay-${++paySeq}`;

let pass = 0,
    fail = 0;
const check = (name, cond, extra = '') => {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
};

(async () => {
    console.log(`\n===== ${label} =====`);

    // ---- createSale ----
    reset();
    let r = await outcome(call(createSale, 'mariela', { saleId: 'S1', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] }));
    check('S1. venta cash 150 → seller summary cash +150 / qr 0', r.ok && sellerSummary('mariela').cashCents === 15000 && sellerSummary('mariela').qrCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    r = await outcome(call(createSale, 'mariela', { saleId: 'S2', items: bear2, payments: [{ method: 'qr', amountCents: 15000 }] }));
    check('S2. venta QR 150 → seller summary qr +150 / cash 0', r.ok && sellerSummary('mariela').qrCents === 15000 && sellerSummary('mariela').cashCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    r = await outcome(call(createSale, 'mariela', { saleId: 'S3', items: bear2, payments: [{ method: 'cash', amountCents: 9000 }, { method: 'qr', amountCents: 6000 }] }));
    check('S3. cash+QR 90/60 → seller summary cash 90 / qr 60', r.ok && sellerSummary('mariela').cashCents === 9000 && sellerSummary('mariela').qrCents === 6000, JSON.stringify(sellerSummary('mariela')));

    // El complemento cash/QR exige que el pago `giftcard` consuma el saldo
    // COMPLETO de la tarjeta (nunca una porción menor) cuando ese saldo es
    // menor al total — mismo criterio ya probado en sales.harness.js (caso
    // E2): GC con saldo 700, total 970 (producto 'big'), complemento 270.
    reset();
    seedGiftCard('GC1', 70000);
    r = await outcome(call(createSale, 'mariela', {
        saleId: 'S4', items: [{ productId: 'big', quantity: 1 }],
        payments: [{ method: 'giftcard', amountCents: 70000, giftCardId: 'GC1', giftCardCycleId: 'cy1' }, { method: 'cash', amountCents: 27000 }],
    }));
    check('S4. Gift Card 700 + cash 270: seller summary SOLO cash 270 (giftCardCents no cuenta)', r.ok && sellerSummary('mariela').cashCents === 27000 && sellerSummary('mariela').qrCents === 0, JSON.stringify(r.ok ? sellerSummary('mariela') : r));

    reset();
    seedGiftCard('GC1', 70000);
    r = await outcome(call(createSale, 'mariela', {
        saleId: 'S5', items: [{ productId: 'big', quantity: 1 }],
        payments: [{ method: 'giftcard', amountCents: 70000, giftCardId: 'GC1', giftCardCycleId: 'cy1' }, { method: 'qr', amountCents: 27000 }],
    }));
    check('S5. Gift Card 700 + QR 270: seller summary SOLO qr 270', r.ok && sellerSummary('mariela').qrCents === 27000 && sellerSummary('mariela').cashCents === 0, JSON.stringify(r.ok ? sellerSummary('mariela') : r));

    // ---- cancelSale ----
    reset();
    await call(createSale, 'mariela', { saleId: 'S6', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] });
    check('S6-previo. summary cash 150 antes de anular', sellerSummary('mariela').cashCents === 15000);
    r = await outcome(call(cancelSale, 'admin', { saleId: 'S6', reason: 'prueba' }));
    check('S6. cancelSale resta EXACTAMENTE la venta: cash vuelve a 0', r.ok && sellerSummary('mariela').cashCents === 0 && sellerSummary('mariela').qrCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    await call(createSale, 'mariela', { saleId: 'S7', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] });
    r = await outcome(call(cancelSale, 'admin', { saleId: 'S7', reason: 'cancela otro admin' }));
    check('S7. cancelación ejecutada por "admin" revierte el summary del vendedor ORIGINAL (mariela), nunca el de "admin"',
        r.ok && sellerSummary('mariela').cashCents === 0 && sellerSummary('admin') === undefined, JSON.stringify([sellerSummary('mariela'), sellerSummary('admin')]));

    // ---- activateGiftCard ----
    reset();
    store.set('giftCards/GCA', { status: 'AVAILABLE', amountCents: 10000, cycleNumber: 0, activeCycleId: null, currentBuyerName: null });
    r = await outcome(call(activateGiftCard, 'mariela', { code: 'GCA', payments: [{ method: 'cash', amountCents: 10000 }] }));
    check('S8. activación GC cash 100 → seller summary cash +100', r.ok && sellerSummary('mariela').cashCents === 10000 && sellerSummary('mariela').qrCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    store.set('giftCards/GCB', { status: 'AVAILABLE', amountCents: 10000, cycleNumber: 0, activeCycleId: null, currentBuyerName: null });
    r = await outcome(call(activateGiftCard, 'mariela', { code: 'GCB', payments: [{ method: 'qr', amountCents: 10000 }] }));
    check('S9. activación GC QR 100 → seller summary qr +100', r.ok && sellerSummary('mariela').qrCents === 10000 && sellerSummary('mariela').cashCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    store.set('giftCards/GCC', { status: 'AVAILABLE', amountCents: 10000, cycleNumber: 0, activeCycleId: null, currentBuyerName: null });
    r = await outcome(call(activateGiftCard, 'mariela', { code: 'GCC', payments: [{ method: 'cash', amountCents: 6000 }, { method: 'qr', amountCents: 4000 }] }));
    check('S10. activación GC cash+QR 60/40 → seller summary cash 60 / qr 40', r.ok && sellerSummary('mariela').cashCents === 6000 && sellerSummary('mariela').qrCents === 4000, JSON.stringify(sellerSummary('mariela')));

    // ---- replacement ----
    reset();
    store.set('giftCards/GCD', { status: 'AVAILABLE', amountCents: 5000, cycleNumber: 0, activeCycleId: null, currentBuyerName: null });
    await call(activateGiftCard, 'mariela', { code: 'GCD', payments: [{ method: 'cash', amountCents: 5000 }] });
    check('S11-previo. activación GCD: summary cash 50', sellerSummary('mariela').cashCents === 5000);
    await call(cancelGiftCard, 'admin', { code: 'GCD', reason: 'perdida' });
    r = await outcome(call(replaceGiftCard, 'admin', { code: 'GCD' }));
    check('S11. replacement: NO modifica ningún seller summary (mariela intacto en 50, admin nunca creado)',
        r.ok && sellerSummary('mariela').cashCents === 5000 && sellerSummary('admin') === undefined, JSON.stringify(r));

    // ---- topUpGiftCard ----
    reset();
    store.set('giftCards/GCE', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyE' });
    store.set('giftCardIssues/cyE', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    r = await outcome(call(topUpGiftCard, 'mariela', { topUpId: 'T1', code: 'GCE', payments: [{ method: 'cash', amountCents: 10000 }] }));
    check('S12. top-up cash 100 → seller summary cash +100', r.ok && sellerSummary('mariela').cashCents === 10000 && sellerSummary('mariela').qrCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    store.set('giftCards/GCF', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyF' });
    store.set('giftCardIssues/cyF', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    r = await outcome(call(topUpGiftCard, 'mariela', { topUpId: 'T2', code: 'GCF', payments: [{ method: 'qr', amountCents: 10000 }] }));
    check('S13. top-up QR 100 → seller summary qr +100', r.ok && sellerSummary('mariela').qrCents === 10000 && sellerSummary('mariela').cashCents === 0, JSON.stringify(sellerSummary('mariela')));

    reset();
    store.set('giftCards/GCG', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyG' });
    store.set('giftCardIssues/cyG', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    r = await outcome(call(topUpGiftCard, 'mariela', { topUpId: 'T3', code: 'GCG', payments: [{ method: 'cash', amountCents: 6000 }, { method: 'qr', amountCents: 4000 }] }));
    check('S14. top-up cash+QR 60/40 → seller summary cash 60 / qr 40', r.ok && sellerSummary('mariela').cashCents === 6000 && sellerSummary('mariela').qrCents === 4000, JSON.stringify(sellerSummary('mariela')));

    reset();
    store.set('giftCards/GCH', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyH' });
    store.set('giftCardIssues/cyH', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    await call(topUpGiftCard, 'mariela', { topUpId: 'T4', code: 'GCH', payments: [{ method: 'cash', amountCents: 10000 }] });
    r = await outcome(call(topUpGiftCard, 'mariela', { topUpId: 'T4', code: 'GCH', payments: [{ method: 'cash', amountCents: 10000 }] }));
    check('S15. reintento con el MISMO topUpId: NO duplica el summary (sigue en 100, no 200)', r.ok && sellerSummary('mariela').cashCents === 10000, JSON.stringify([r, sellerSummary('mariela')]));

    reset();
    store.set('giftCards/GCI', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyI' });
    store.set('giftCardIssues/cyI', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    await call(topUpGiftCard, 'mariela', { topUpId: 'T5', code: 'GCI', payments: [{ method: 'cash', amountCents: 10000 }] });
    r = await outcome(call(topUpGiftCard, 'mariela', { topUpId: 'T6', code: 'GCI', payments: [{ method: 'cash', amountCents: 10000 }] }));
    check('S16. DOS topUpId distintos SÍ suman dos veces (200)', r.ok && sellerSummary('mariela').cashCents === 20000, JSON.stringify(sellerSummary('mariela')));

    // ---- getSellerCashbox ----
    reset();
    await call(createSale, 'mariela', { saleId: 'S17', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] });
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('S17. getSellerCashbox (vendedor, 1 lectura) = su summary (150/0)', r.ok && r.value.cashCents === 15000 && r.value.qrCents === 0, JSON.stringify(r));

    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey, sellerId: 'lenar' }));
    check('S18. vendedor pidiendo otro UID → permission-denied', !r.ok && r.code === 'permission-denied', JSON.stringify(r));

    reset();
    await call(createSale, 'mariela', { saleId: 'S19a', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] });
    await call(createSale, 'lenar', { saleId: 'S19b', items: [{ productId: 'cheap', quantity: 10 }], payments: [{ method: 'cash', amountCents: 5000 }] });
    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey, sellerId: 'mariela' }));
    check('S19. admin consulta vendedor específico (mariela) → solo la suya (150)', r.ok && r.value.cashCents === 15000, JSON.stringify(r));

    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey }));
    check('S20. admin "Todos" (sin sellerId) → global de dailySummaries = 150 + 50 = 200',
        r.ok && r.value.cashCents === 20000, JSON.stringify(r));

    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: '2026-01-01' }));
    check('S21. día sin documento → 0/0', r.ok && r.value.cashCents === 0 && r.value.qrCents === 0, JSON.stringify(r));

    reset();
    for (let i = 0; i < 20; i++) {
        await call(createSale, 'mariela', { saleId: `S22-${i}`, items: [{ productId: 'cheap', quantity: 2 }], payments: [{ method: 'cash', amountCents: 1000 }] });
    }
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('S22. 20 operaciones (ninguna "página" posible: 1 sola lectura) → total de las 20 (200)', r.ok && r.value.cashCents === 20000, JSON.stringify(r));

    // ---------- FASE E — getSellerCashbox incluye abonos de Ventas a Cuenta ----------
    console.log('\nE20-E22. getSellerCashbox (vendedor específico) incluye cash/qr de Account Sales, nunca Gift Card aplicada');
    reset();
    let asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'E20', items: bear2AS });
    await call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'cash', amountCents: 5000 }] });
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('E20. cashbox de mariela incluye el abono cash (5000)', r.ok && r.value.cashCents === 5000 && r.value.qrCents === 0, JSON.stringify(r));

    reset();
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'E21', items: bear2AS });
    await call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'qr', amountCents: 6000 }] });
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('E21. cashbox de mariela incluye el abono QR (6000)', r.ok && r.value.qrCents === 6000, JSON.stringify(r));

    reset();
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'E22', items: bear2AS });
    store.set('giftCards/GCE22', { status: 'ACTIVE', activeCycleId: 'cyE22', lastCycleId: 'cyE22', cycleNumber: 1, amountCents: 5000, balanceCents: 5000, balanceRevision: 0 });
    store.set('giftCardIssues/cyE22', { status: 'active', cycleNumber: 1, balanceCents: 5000, balanceRevision: 0 });
    await call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'giftcard', amountCents: 5000, giftCardId: 'GCE22', giftCardCycleId: 'cyE22' }] });
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('E22. Gift Card aplicada en un abono NO aumenta la caja del vendedor (cash=0, qr=0)', r.ok && r.value.cashCents === 0 && r.value.qrCents === 0, JSON.stringify(r));

    console.log('\nE23-E24. getSellerCashbox admin "Todos" incluye accountSalePayments cash/QR (ejemplo del prompt §15)');
    reset();
    await call(createSale, 'mariela', { saleId: 'E23-sale', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] }); // ventas normales cash: 150 (bear2 = 2 x 7500)
    store.set('giftCards/GCE23', { status: 'AVAILABLE', amountCents: 10000, balanceCents: 0, balanceRevision: 0, cycleNumber: 0, activeCycleId: null });
    await call(activateGiftCard, 'mariela', { code: 'GCE23', payments: [{ method: 'cash', amountCents: 10000 }] }); // activación cash: 100
    store.set('giftCards/GCE23B', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyE23b' });
    store.set('giftCardIssues/cyE23b', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    await call(topUpGiftCard, 'mariela', { topUpId: 'tE23', code: 'GCE23B', payments: [{ method: 'cash', amountCents: 5000 }] }); // recarga cash: 50
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'E23', items: bear2AS }); // total 15000
    await call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'cash', amountCents: 10000 }] }); // abono cash: 100
    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey }));
    check('E23. admin "Todos": efectivo recibido = 150 + 100 + 50 + 100 = 400',
        r.ok && r.value.cashCents === 40000, JSON.stringify([r, summary()]));

    reset();
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'E24', items: bear2AS }); // total 15000
    await call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'qr', amountCents: 10000 }] });
    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey }));
    check('E24. admin "Todos": QR recibido incluye el abono (100)', r.ok && r.value.qrCents === 10000, JSON.stringify(r));

    console.log('\nE25-E26. Documentos sin los campos nuevos de Fase E siguen funcionando, sin error (0, nunca NaN/undefined)');
    reset();
    await call(createSale, 'mariela', { saleId: 'E25-sale', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] });
    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey }));
    check('E25. día SIN ningún abono a cuenta (campos accountSalePayments* ausentes): admin "Todos" sigue dando 150, sin error',
        r.ok && r.value.cashCents === 15000, JSON.stringify(r));

    reset();
    store.set(`dailySummaries/${todayKey}`, {
        dateKey: todayKey, monthKey: 'x', year: 2026, salesCount: 1, itemsCount: 2, totalCents: 15000, discountCents: 0,
        cashCents: 15000, qrCents: 0, giftCardCents: 0, giftCardsIssuedCents: 0, giftCardForfeitedCents: 0,
        giftCardIssuesCashCents: 0, giftCardIssuesQrCents: 0, products: {},
        // Documento histórico: SIN giftCardTopUps*/accountSalePayments* en absoluto.
    });
    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey }));
    check('E26. documento histórico (anterior a Fase C/E, sin ninguno de los campos nuevos) sigue funcionando: 150, sin error',
        r.ok && r.value.cashCents === 15000 && r.value.qrCents === 0, JSON.stringify(r));

    // ---------- Desglose de caja por origen (Historial de Ventas, ajuste posterior) ----------
    console.log('\nHIST1-HIST2. createSale/cancelSale actualizan y revierten el breakdown "sales"');
    reset();
    r = await outcome(call(createSale, 'mariela', { saleId: 'H1', items: bear2, payments: [{ method: 'cash', amountCents: 10000 }, { method: 'qr', amountCents: 5000 }] }));
    check('HIST1. createSale: breakdown sales cash/qr del vendedor = lo cobrado', r.ok && sellerSummary('mariela').salesCashCents === 10000 && sellerSummary('mariela').salesQrCents === 5000, JSON.stringify(sellerSummary('mariela')));

    r = await outcome(call(cancelSale, 'admin', { saleId: 'H1', reason: 'x' }));
    check('HIST2. cancelSale: resta el breakdown sales del vendedor ORIGINAL (mariela), nunca del admin que cancela', r.ok && sellerSummary('mariela').salesCashCents === 0 && sellerSummary('mariela').salesQrCents === 0 && !sellerSummary('admin'), JSON.stringify(sellerSummary('mariela')));

    console.log('\nHIST3/HIST4. activateGiftCard/topUpGiftCard actualizan su propio breakdown');
    reset();
    store.set('giftCards/GCH3', { status: 'AVAILABLE', amountCents: 10000, balanceCents: 0, balanceRevision: 0, cycleNumber: 0, activeCycleId: null });
    r = await outcome(call(activateGiftCard, 'mariela', { code: 'GCH3', payments: [{ method: 'cash', amountCents: 6000 }, { method: 'qr', amountCents: 4000 }] }));
    check('HIST3. activateGiftCard: breakdown giftCardIssues cash/qr', r.ok && sellerSummary('mariela').giftCardIssuesCashCents === 6000 && sellerSummary('mariela').giftCardIssuesQrCents === 4000, JSON.stringify(sellerSummary('mariela')));

    store.set('giftCards/GCH4', { status: 'ACTIVE', amountCents: 10000, balanceCents: 10000, balanceRevision: 0, cycleNumber: 1, activeCycleId: 'cyH4' });
    store.set('giftCardIssues/cyH4', { status: 'active', cycleNumber: 1, balanceCents: 10000, balanceRevision: 0 });
    r = await outcome(call(topUpGiftCard, 'mariela', { topUpId: 'tH4', code: 'GCH4', payments: [{ method: 'qr', amountCents: 3000 }] }));
    check('HIST4. topUpGiftCard: breakdown giftCardTopUps qr (cash sigue en lo de HIST3, sin mezclarse)', r.ok && sellerSummary('mariela').giftCardTopUpsQrCents === 3000 && sellerSummary('mariela').giftCardIssuesCashCents === 6000, JSON.stringify(sellerSummary('mariela')));

    console.log('\nHIST5-HIST7. registerAccountPayment: breakdown accountSalePayments cash/qr, Gift Card aplicada nunca lo aumenta');
    reset();
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'HIST5', items: bear2AS });
    r = await outcome(call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'cash', amountCents: 9000 }] }));
    check('HIST5. abono cash: breakdown accountSalePayments cash', r.ok && sellerSummary('mariela').accountSalePaymentsCashCents === 9000, JSON.stringify(sellerSummary('mariela')));

    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'HIST6', items: bear2AS });
    r = await outcome(call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'qr', amountCents: 7000 }] }));
    check('HIST6. abono QR: breakdown accountSalePayments qr', r.ok && sellerSummary('mariela').accountSalePaymentsQrCents === 7000, JSON.stringify(sellerSummary('mariela')));

    const cashBeforeGc = sellerSummary('mariela').cashCents;
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'HIST7', items: bear2AS });
    store.set('giftCards/GCH7', { status: 'ACTIVE', activeCycleId: 'cyH7', lastCycleId: 'cyH7', cycleNumber: 1, amountCents: 15000, balanceCents: 15000, balanceRevision: 0 });
    store.set('giftCardIssues/cyH7', { status: 'active', cycleNumber: 1, balanceCents: 15000, balanceRevision: 0 });
    r = await outcome(call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'giftcard', amountCents: 15000, giftCardId: 'GCH7', giftCardCycleId: 'cyH7' }] }));
    check('HIST7. abono SOLO Gift Card: NUNCA toca cashCents/qrCents ni accountSalePaymentsCash/QrCents del vendedor', r.ok && sellerSummary('mariela').cashCents === cashBeforeGc && sellerSummary('mariela').accountSalePaymentsCashCents === 9000 && sellerSummary('mariela').accountSalePaymentsQrCents === 7000, JSON.stringify(sellerSummary('mariela')));

    console.log('\nHIST8/HIST9. El TOTAL consolidado siempre coincide con la suma de las 4 fuentes del desglose');
    const finalSummary = sellerSummary('mariela');
    const breakdownCash = finalSummary.salesCashCents + finalSummary.giftCardIssuesCashCents + finalSummary.giftCardTopUpsCashCents + finalSummary.accountSalePaymentsCashCents;
    const breakdownQr = finalSummary.salesQrCents + finalSummary.giftCardIssuesQrCents + finalSummary.giftCardTopUpsQrCents + finalSummary.accountSalePaymentsQrCents;
    check('HIST8. cashCents total === suma de las 4 fuentes', finalSummary.cashCents === breakdownCash, JSON.stringify(finalSummary));
    check('HIST9. qrCents total === suma de las 4 fuentes', finalSummary.qrCents === breakdownQr, JSON.stringify(finalSummary));

    console.log('\nHIST10. Un reintento (mismo accountPaymentId) nunca duplica el desglose');
    reset();
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'HIST10', items: bear2AS });
    const fixedPayId = 'pay-hist10';
    await call(registerAccountPayment, 'mariela', { accountPaymentId: fixedPayId, accountSaleId: asRes.code, payments: [{ method: 'cash', amountCents: 8000 }] });
    await call(registerAccountPayment, 'mariela', { accountPaymentId: fixedPayId, accountSaleId: asRes.code, payments: [{ method: 'cash', amountCents: 8000 }] }); // mismo id + mismo payload
    check('HIST10. retry: accountSalePaymentsCashCents sigue en 8000, nunca 16000', sellerSummary('mariela').accountSalePaymentsCashCents === 8000, JSON.stringify(sellerSummary('mariela')));

    console.log('\nHIST11. Un documento histórico (sin los 8 campos de desglose) mantiene cash/qr total correctos');
    reset();
    store.set(`dailySellerSummaries/${todayKey}_mariela`, { dateKey: todayKey, sellerId: 'mariela', sellerName: 'Mariela Flores', cashCents: 12000, qrCents: 4000 });
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('HIST11. total correcto (12000/4000) aunque el desglose no exista en el documento', r.ok && r.value.cashCents === 12000 && r.value.qrCents === 4000, JSON.stringify(r));

    console.log('\nHIST12-HIST16. getSellerCashbox: breakdown por vendedor, admin "Todos", histórico y día vacío');
    reset();
    asRes = await call(createAccountSale, 'mariela', { accountSaleRequestId: reqId(), customerName: 'HIST13', items: bear2AS });
    await call(registerAccountPayment, 'mariela', { accountPaymentId: payId(), accountSaleId: asRes.code, payments: [{ method: 'cash', amountCents: 9000 }] });
    r = await outcome(call(getSellerCashbox, 'mariela', { dateKey: todayKey }));
    check('HIST12. seller: cashCents/qrCents totales correctos', r.ok && r.value.cashCents === 9000 && r.value.qrCents === 0, JSON.stringify(r));
    check('HIST13. seller: breakdown.accountSalePayments.cashCents correcto, breakdownAvailable true', r.ok && r.value.breakdown.accountSalePayments.cashCents === 9000 && r.value.breakdownAvailable === true, JSON.stringify(r));

    await call(createSale, 'admin', { saleId: 'HIST14-sale', items: bear2, payments: [{ method: 'cash', amountCents: 15000 }] });
    r = await outcome(call(getSellerCashbox, 'admin', { dateKey: todayKey }));
    check('HIST14. admin "Todos": breakdown.sales (15000) + breakdown.accountSalePayments (9000) = 24000, breakdownAvailable true', r.ok && r.value.cashCents === 24000 && r.value.breakdown.sales.cashCents === 15000 && r.value.breakdown.accountSalePayments.cashCents === 9000 && r.value.breakdownAvailable === true, JSON.stringify(r));

    store.set(`dailySellerSummaries/${todayKey}_lenar`, { dateKey: todayKey, sellerId: 'lenar', sellerName: 'Lenar Lima', cashCents: 3000, qrCents: 0 });
    r = await outcome(call(getSellerCashbox, 'lenar', { dateKey: todayKey }));
    check('HIST15. histórico sin desglose: breakdownAvailable false, breakdown en 0, total SIGUE correcto (3000)', r.ok && r.value.breakdownAvailable === false && r.value.cashCents === 3000 && r.value.breakdown.sales.cashCents === 0, JSON.stringify(r));

    r = await outcome(call(getSellerCashbox, 'lenar', { dateKey: '2020-01-01' }));
    check('HIST16. día vacío (sin documento): 0/0, breakdown todo en 0, breakdownAvailable true (0 === 0)', r.ok && r.value.cashCents === 0 && r.value.qrCents === 0 && r.value.breakdownAvailable === true, JSON.stringify(r));

    console.log(`\n${label}: ${pass} PASS, ${fail} FAIL`);
    if (fail > 0) process.exitCode = 1;
})();
