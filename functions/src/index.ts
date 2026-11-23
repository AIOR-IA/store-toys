/**
 * Cloud Functions de Mi Pimpollito.
 *
 * Región: southamerica-west1, la misma que Firestore (§5.4, §7.3).
 *
 * `@google-cloud/firestore` está declarado como dependencia directa en
 * `package.json`: desde `firebase-admin@13`, los SDKs de cada servicio
 * (Firestore, Storage, etc.) dejaron de venir incluidos — hay que instalar
 * explícitamente el de cada servicio que se use, o el contenedor falla al
 * arrancar con `Cannot find module '@google-cloud/firestore'`.
 */

// FASE 2 — Users
export { createUser, setUserActive, setUserRole, updateUserAuth } from './users';

// FASE 3 — utilidad de bootstrap: resincroniza el custom claim propio con
// Firestore (necesaria porque el primer admin se siembra a mano, sin pasar
// por createUser/setUserRole — las únicas Functions que hoy escriben el
// claim). Ver el comentario en functions/src/users.ts.
export { syncMyRoleClaim } from './users';

// FASE 4 — Ventas: createSale, cancelSale
// FASE 5 — Voucher QR: attachVoucher (voucher OPCIONAL — ver comentario en sales.ts)
// FASE 6 — createSale ahora acepta el pago 'giftcard'; cancelSale bloquea la
// reversión si la tarjeta ya se reutilizó (ver comentario largo en sales.ts)
export { createSale, cancelSale, attachVoucher } from './sales';

// FASE 6 — Gift Cards: registro, activación/venta, pérdida-recuperación y
// baja definitiva de tarjetas físicas reutilizables (ver comentario largo en
// giftcards.ts). El canje como forma de pago vive en `createSale` (arriba),
// no aquí: es una sola transacción que coordina venta + gift card (plan §22).
export {
    registerGiftCard,
    registerGiftCardBatch,
    activateGiftCard,
    suspendGiftCard,
    reactivateGiftCard,
    cancelGiftCard,
    updateGiftCardAmount,
    replaceGiftCard,
    getGiftCardIssue,
    listGiftCardIssues,
    topUpGiftCard,
} from './giftcards';

// Historial de Ventas — caja (efectivo/QR) por vendedor/fecha, autoritativa
// en backend: nunca abre `giftCardIssues`/`giftCardTopUps` al cliente (ver
// comentario largo en sales-cashbox.ts).
export { getSellerCashbox } from './sales-cashbox';

// Ventas a Cuenta — nuevo módulo, FASE A (solo backend/modelo, sin UI
// todavía; ver el comentario largo en account-sales.ts y
// docs/architecture/mi-pimpollito-plan.md §26). Entidad completamente
// separada de `sales`: nunca crea una Sale al completar el pago.
export {
    createAccountSale,
    registerAccountPayment,
    cancelAccountSale,
    deliverAccountSale,
} from './account-sales';
