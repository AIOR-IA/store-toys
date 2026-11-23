# Mi Pimpollito

## Proyecto

Sistema administrativo para juguetería (Oruro, Bolivia). Una sola tienda, 1–2 usuarios,
10–20 ventas/día (40–90 en Navidad), 500–1 000 productos.

## Fuente de verdad arquitectónica

**Antes de implementar una fase, leer `docs/architecture/mi-pimpollito-plan.md`.**

Ese documento contiene la arquitectura completa, el modelo de datos, las Security Rules, el
roadmap con criterios de aceptación y las 37 decisiones aprobadas. Este archivo es solo la
guía rápida. Si algo de aquí y algo de allí se contradicen, **manda el plan** — y hay que
corregir este archivo.

Si una decisión cambia: se cambia **primero en el plan**, luego en el código.

## Stack

Angular 18 (standalone, Signals + RxJS) · PrimeNG 17 · Tailwind · SCSS · FontAwesome
Firebase: Authentication · Cloud Firestore · Storage · Functions (solo lo privilegiado) · Hosting
`@angular/fire@^18` sobre `firebase@^10.7+` · dayjs (utc + timezone) · pdfmake · jsbarcode
`@ngx-translate/core@15` + `http-loader@8` — catálogo de textos, **solo español**

**No hay API REST propia ni NestJS.** El cliente habla directo con Firestore donde las Rules
pueden validarlo; lo demás pasa por Cloud Functions.

## Ambientes

> ⚠️ **Decisión temporal vigente desde 2026-09-12** (reemplaza la regla anterior de que
> "production queda bloqueado hasta que exista `mi-pimpollito`"): Google no deja crear el
> proyecto Firebase de PROD hasta dentro de ~30 días. Mientras tanto, **el build de
> producción de Angular también habla con el Firebase de DEV.** Detalle: plan §5.5.

| Build de Angular | Firebase real | Estado |
|---|---|---|
| `development` (`ng serve`, `ng build --configuration development`) | `mi-pimpollito-dev` | normal |
| `production` (`ng build`, `ng build --configuration production`) | `mi-pimpollito-dev` **(TEMPORAL)** | hasta que exista `mi-pimpollito` |
| — futuro — `production` | `mi-pimpollito` | cuando la cuenta permita crearlo |

**`mi-pimpollito` (PROD) no existe todavía** — límite de proyectos de la cuenta.

### DEV — configuración real (detalle en el plan, §5.4)

| | |
|---|---|
| Web App | Mi Pimpollito Web DEV |
| Authentication | **solo Email/Password**. Google Sign-In, email link y MFA **deshabilitados** |
| Firestore | Standard · `(default)` · **`southamerica-west1`** (Santiago) · production mode |
| Storage | bucket `mi-pimpollito-dev.firebasestorage.app` · **`US-CENTRAL1`** · Standard · production mode |
| Billing | **Blaze** + alerta de **USD 5** (es una alerta, **no un límite duro**) |
| CLI | `firebase-tools` 15.3.0 · login hecho · `projects:list` reconoce el proyecto |

- **Cloud Functions van en `southamerica-west1`**, la misma región que Firestore.
- El bucket está en `US-CENTRAL1` a propósito (cuota gratuita): por eso la **compresión de
  imágenes en el cliente no es negociable**.

### PROD — temporalmente apunta a DEV (detalle en el plan, §5.5 y §22.1)

- **`environment.production.ts` existe** y satisface `AppEnvironment`
  (`name: 'prod'`, `production: true`), pero su bloque `firebase` es —**a propósito y de
  forma temporal**— una copia exacta del de `environment.ts`: mismo `projectId`
  (`mi-pimpollito-dev`), mismo `authDomain`, mismo `storageBucket`. Lleva un comentario en
  mayúsculas en el propio archivo que no se puede pasar por alto.
- `angular.json` → `production` tiene `fileReplacements: environment.ts → environment.production.ts`.
  Esto es justo lo que faltaba: `ng build` (por defecto usa `production`) **ya compila**.
- `.firebaserc` sigue con **solo el alias `dev`** (+ `default: dev`). No se inventa un alias
  `prod` ni un segundo proyecto Firebase: solo existe uno.
- **El badge del topbar no se basa en `environment.name` ni en `environment.production`** —
  esos solo describen la configuración de Angular. Se basa en
  `environment.firebase.projectId === FIREBASE_DEV_PROJECT_ID`
  (`environment.model.ts`): por eso sigue viéndose **incluso en el build de producción**,
  mientras el Firebase real siga siendo DEV. El día que `environment.production.ts` tenga el
  `projectId` de `mi-pimpollito`, el badge desaparece solo, sin tocar el componente.
- **Cuando `mi-pimpollito` pueda crearse**, la lista completa de lo que cambia (nada de esto
  toca la arquitectura, solo datos y un alias):
  1. registrar su Web App;
  2. habilitar Authentication;
  3. crear Firestore;
  4. crear Storage;
  5. configurar Functions;
  6. copiar/desplegar Rules e índices;
  7. reemplazar el bloque `firebase` de `environment.production.ts` con los datos reales;
  8. añadir el alias `prod` en `.firebaserc`;
  9. validar y desplegar de forma independiente.

### Reglas de ambiente

- `ng serve` → **DEV** (`environment.ts` es la base, sin reemplazo).
- Ambos environments implementan `AppEnvironment`: **comentar un campo rompe la
  compilación** (verificado en los dos archivos). Nunca se comenta ni descomenta configuración.
- Un `firebase deploy` sin `-P` apunta a DEV — es el único proyecto que existe.
- **No mezclar ambientes.** El badge de Firebase se deriva del `projectId`, no del nombre de
  la configuración de Angular — ver arriba.

## Textos e i18n

**Mi Pimpollito conserva `ngx-translate` con `es.json` como catálogo central de textos,
aunque inicialmente solo exista idioma español.**

- Todo texto de la aplicación vive en `src/assets/i18n/es.json`. **No hardcodear strings
  en componentes ni plantillas.**
- Se consume con el **pipe**: `{{ 'app.users.title' | translate }}`. Cada componente
  standalone importa `TranslateModule`.
- **PROHIBIDO construir modelos dentro de `translate.get(...).subscribe(...)`.** Es el
  patrón heredado de SAHTOSO que dejaba el sidebar vacío en el arranque. Si un modelo necesita
  etiquetas (el menú, por ejemplo), guarda **claves** y la plantilla las resuelve con el pipe.
- Infraestructura en `core/config/translate.config.ts`, inyectada con `provideTranslation()`
  en `app.config.ts`. `defaultLanguage: 'es'` carga `es.json` solo: **no llamar
  `translate.use()` en el arranque**.
- **Solo español.** Sin selector de idiomas, sin detección del navegador, sin segundo archivo.
- La traducción de **PrimeNG es estática** (`core/config/primeng-es.config.ts`): es
  configuración de librería, no texto de la aplicación.
- Detalle y motivos: plan §4.5.

### Antes de añadir un texto nuevo

Aplica a título, subtítulo, etiqueta, botón, opción de menú, mensaje de validación,
mensaje de éxito/error, tooltip, placeholder, estado vacío, texto de diálogo, confirmación,
encabezado de tabla o campo de formulario:

1. Busca primero en `es.json` una clave ya existente que sirva. **Reutilízala.**
2. Si no existe, añade una clave nueva — nunca hardcodees el texto.
3. Organiza las claves por dominio bajo `app.*`, siguiendo lo ya establecido:
   `app.common.*`, `app.menu.*`, `app.users.*`. Fases futuras añaden
   `app.products.*`, `app.sales.*`, `app.giftCards.*`, etc. — un bloque por feature,
   igual que `app.users` hoy.
4. No dupliques una clave para un texto que ya existe en otro lado del catálogo.
5. No restaures claves antiguas de SAHTOSO/CLIRE salvo que sean genuinamente
   reutilizables para Mi Pimpollito (ver la poda de la Fase 0A/corrección de i18n).
6. No introduzcas otra librería de i18n.

## Roles

```ts
export type RoleUser = 'admin' | 'user';
```

| Rol | Ve en el menú | Puede |
|---|---|---|
| `admin` | Inicio · Ventas · Productos · Gift Cards · Usuarios · Reportes | todo |
| `user` | Inicio · Ventas · Productos · Gift Cards | vender · crear productos · emitir gift cards |

Un `user` **no** ve reportes, **no** cambia precios y **solo ve sus propias ventas del día**.

## Reglas de desarrollo

### Proceso

- **Respetar el roadmap por fases.** Una fase por sesión, en orden.
  **No implementar una fase futura por adelantado**, ni "de paso".
- Cerrar cada fase con sus criterios de aceptación verificados (están en el plan).
- **Las Security Rules se escriben junto a cada fase**, nunca al final.
- Los índices compuestos van en `firestore.indexes.json` y se despliegan con el código.
  Nunca se crean por consola: DEV y PROD no deben divergir.
- **Nunca pedir** contraseñas, tokens personales, claves privadas ni service account JSON.
  `firebase login` y `firebase init hosting:github` los ejecuta el desarrollador por navegador.

### Sesión y autorización

- **Una sola fuente de verdad de sesión:** `authState → switchMap → docData(users/{uid})`
  con `shareReplay({bufferSize:1, refCount:false})`, en `core/session/session.service.ts`.
- **Nunca leer `auth.currentUser`** fuera de `SessionService`.
- Los guards **devuelven el Observable** (`ready$.pipe(take(1), map(...))`). El router espera.
- **Prohibido:** `setTimeout`, `setInterval`, polling, `subscribe` anidados, `APP_INITIALIZER`
  bloqueante y `location.href`. Son la causa del bug de recarga en frío que hay que evitar.
- Tras cada fase, repetir la prueba: **`F5` en una ruta protegida no debe llevar al login.**
- `users/{uid}` — el ID del documento es el UID de Auth. El campo `uid` **no se almacena**
  (se hidrata con `idField`).
- `isActive` es obligatorio y se comprueba en **tres** capas: sesión, Rules y Functions.
- **La autorización real son las Rules y las Functions.** Esconder el menú no es seguridad;
  el guard tampoco.

### Datos

- **Paginación por cursores** siempre (`orderBy` + `limit` + `startAfter`, pila de cursores
  en memoria). Tamaños 5/10/15 (por defecto 10; `PAGE_SIZE_OPTIONS`/`DEFAULT_PAGE_SIZE` en `core/data`), sin salto de página. Total con `getCountFromServer()`.
- **Nunca `getDocs()` sin `limit()`**, ni en desarrollo ni para depurar.
- **No descargar colecciones completas.** No filtrar ni sumar en el cliente lo que se puede
  consultar o agregar en el servidor.
- **`onSnapshot` solo donde el tiempo real aporta**: hoy únicamente la cadena de sesión.
  Todo lo demás con `getDoc`/`getDocs`.
- Búsquedas por **prefijo** sobre campos normalizados (`nameLower`, `searchName`,
  `emailLower`) con `startAt`/`endAt`. Sin Algolia.
- **Dinero: enteros en centavos** (`priceCents`, `totalCents`, `amountCents`). Nunca
  decimales. `toCents()`/`fromCents()` en el borde del formulario y un `MoneyPipe` para mostrar.
- **Fechas:** `createdAt` con `serverTimestamp()`. `dateKey`/`monthKey`/`year` los calcula la
  Cloud Function en **`America/La_Paz`** (UTC−4: una venta de las 20:00 es del día anterior
  en UTC). Nunca con la hora del navegador.
- **Soft delete** con `isActive` en `users` y `products`; `delete` denegado en las Rules.
  Las ventas **nunca** se borran ni se editan: `status: 'cancelled'`.
- **Compatibilidad histórica:** cada `SaleItem` guarda snapshot de `code`, `name` y
  `unitPriceCents`; la venta guarda `sellerName`. Ningún reporte lee `products`.
- **Nunca imágenes en base64 en Firestore.** Todo archivo va a Storage
  (`products/`, `qr-vouchers/`, `users/`), comprimido en el cliente a WebP/JPEG.
- **Nunca contraseñas en Firestore.** Viven solo en Authentication.
- Un `withConverter` por colección. Nada de improvisar la forma de los datos en un componente.

### Productos y códigos

- `products/{autoId}` — el código de barras **no** es el ID del documento.
- Índice `barcodes/{code} → { productId, kind }`: el código es el ID, lo que garantiza
  unicidad y permite varios códigos por producto. Producto + índices en un `writeBatch`.
- **Imagen obligatoria**: la Rule exige `imagePath` no vacío.
- Códigos internos: `MP` + secuencial desde `counters/internalCode` (solo `seq + 1`).
  Simbología **Code 128**. Nunca inventar EAN-13.
- El vendedor **crea** productos y edita lo no sensible; **solo el admin** cambia
  `priceCents`, `code` e `isActive`.
- El formulario de producto debe ser **usable en un celular** (es la herramienta de carga
  del catálogo, con la cámara).

### Ventas

- **`sales` tiene `allow write: if false`.** Solo la Function `createSale` escribe, con
  `runTransaction` y `.create()` idempotente sobre un `saleId` pre-generado en el cliente.
  El servidor **recalcula, no confía**: valida `unitPriceCents` contra el producto.
- **`payments: Payment[]`**, nunca un único `paymentMethod`. Además
  `paymentMethods: PaymentMethod[]` (para consultar) y `cashCents`/`qrCents`/`giftCardCents`
  (para agregar). Invariante: `Σ payments[].amountCents === totalCents`.
- `PaymentMethod = 'cash' | 'qr' | 'giftcard'`. **No hay tarjeta de débito/crédito.**
- **Pagos mixtos — exactamente tres combinaciones** (plan §15.7; **modifica la decisión D4**,
  que antes no ofrecía Efectivo + QR): **Efectivo + QR**, **Gift Card + Efectivo** y
  **Gift Card + QR**. **Gift Card + Efectivo + QR está prohibido.** `createSale` admite 1 o 2
  pagos y rechaza métodos repetidos. En «Efectivo + QR» el vendedor teclea solo el monto QR y el
  efectivo aplicado es `total − QR`; el efectivo **recibido** y el **cambio** son solo de
  pantalla (`cambio = recibido − efectivo aplicado`), nunca se guardan ni son ingreso.
- **El QR puede estar en cualquier índice de `payments[]`** (el orden se guarda tal cual): el
  voucher se adjunta con el **índice real** del pago QR, nunca un `0` fijo.
- **Rebaja fija opcional** (plan §15.6): `discountCents ∈ {0, 500, 1000, 1500, 2000, 2500, 3000}`
  (máx. Bs 30 por venta, una vez sobre el subtotal, sin importe libre), validada en
  `createSale` (`functions/src/sale-discount.ts`). **No es un método de pago**: nunca va en
  `payments[]`. `totalCents` sigue siendo el total FINAL cobrado (`subtotalCents − discountCents`);
  ventas antiguas sin los campos se leen como sin rebaja. `dailySummaries.discountCents`
  acumula las rebajas; `totalCents` del resumen es neto.
- **Se permite vender sin stock** (`settings.allowSaleWithoutStock`, inicial `true`):
  el stock **puede quedar negativo**, y por eso la Rule valida `stock is int` pero **no**
  `stock >= 0`.
- **No hay devoluciones ni cambios.** La única corrección es `cancelSale` (solo admin), que
  devuelve stock y ajusta el resumen del día.
- Voucher QR: `voucherStatus: 'pending' | 'uploaded'`. Se adjunta después vía `attachVoucher`
  (la foto está en un celular y el POS es una laptop). El voucher es **inmutable**.
- El POS se diseña para **teclado y lector USB HID** (monitores no táctiles): un `<input>`
  visible y siempre enfocado que dispara con `Enter`.
- **Venta Extra** (nueva funcionalidad, plan §15.8): cada `SaleItem` tiene `kind: 'PRODUCT' |
  'EXTRA'` — un concepto vendido que NO es un `Product` registrado (chocolates, envoltura,
  servicios ocasionales). Un `EXTRA` **nunca** tiene `productId`/`code`, **nunca** existe en
  `products`/`barcodes`, **nunca** valida ni descuenta stock, y **no** crea ninguna colección
  `extras`: vive solo como snapshot dentro de `sales/{id}.items[]`, creado en el momento de
  vender. `createSale` acepta carritos de solo Products, solo Extras o mixtos; el precio de un
  Extra lo trae el cliente (no hay otra fuente), pero el **subtotal siempre se recalcula**
  server-side (`unitPriceCents × quantity`), nunca se confía en uno enviado por el cliente.
  Participa en `totalCents`/`dailySummaries` y en **todas** las formas de pago existentes
  exactamente igual que un Product (incluida Gift Card, sin ningún cambio a esa arquitectura);
  el ranking por producto (`dailySummaries.products.*`) **nunca** incluye un Extra. `cancelSale`
  revierte stock **solo** de los items `PRODUCT` de la venta — un Extra nunca tuvo stock que
  devolver. **Backward-safe:** un item sin `kind` (venta anterior a este ajuste) se trata como
  `'PRODUCT'`, tanto al leer (`saleConverter`) como en `cancelSale` — nunca se migra ningún
  documento existente.
- **⟳ Historial de Ventas — desglose de caja por origen (ajuste posterior, en revisión, plan
  §26.24).** El total de `EFECTIVO RECIBIDO`/`QR RECIBIDO` (`getSellerCashbox`) siempre fue
  correcto; el problema era que la tabla solo muestra `sales`, dejando sin explicar el dinero
  que viene de Gift Cards/Ventas a Cuenta. **Nunca se mezclan `sales` y
  `accountSales`/`accountSalePayments` en una tabla** — se agregan dos piezas separadas: un
  bloque "Detalle de Caja del Día" (desglosa el MISMO total en sus 4 fuentes) y una sección
  propia "Abonos de Ventas a Cuenta" (query directa y acotada, nunca mezclada con `sales`).
  `dailySellerSummaries` gana 8 campos aditivos —
  `{source}CashCents`/`{source}QrCents` para `source ∈ {sales, giftCardIssues,
  giftCardTopUps, accountSalePayments}` — escritos en la MISMA llamada a
  `applySellerSummaryDelta()` que ya actualizaba `cashCents`/`qrCents` (semántica de esos dos
  campos SIN CAMBIOS); los 5 call-sites reales (`createSale`, `cancelSale`,
  `activateGiftCard`, `topUpGiftCard`, `registerAccountPayment`) solo agregan `source: '...'`.
  **Sin backfill.** `getSellerCashbox` expone `breakdown` + `breakdownAvailable: boolean` —
  `false` únicamente cuando la suma del desglose no coincide con el total ya autoritativo
  (documento de vendedor anterior a este ajuste): nunca se muestra un desglose en 0,00 Bs
  engañoso, ni se oculta una discrepancia real. Para admin "Todos" (`dailySummaries` global)
  `breakdownAvailable` es siempre `true` — ahí el total siempre FUE la suma de esas 4 fuentes,
  desde la Fase F de Ventas a Cuenta. Gift Card aplicada en un abono se muestra como columna
  informativa en la sección de abonos, nunca sumada a `cashCents`/`qrCents`. Reportes no
  cambia. Detalle completo: plan §26.24.

### Gift Cards

- Tres colecciones: `giftCards` (el plástico, ID = código impreso normalizado) ·
  `giftCardIssues` (un CICLO de uso) · `giftCardMovements` (el libro mayor, admin-only).
  El estado completo (denominación, estado, comprador, ciclo) vive denormalizado en
  `giftCards`: consultar una tarjeta cuesta **1 lectura**, no 2.
- **Identidad ≠ monto (ajuste posterior, plan §16.13): el código NUNCA representa el valor.**
  `amountCents` es el monto CONFIGURADO ACTUAL — editable por **admin o vendedor**
  (`updateGiftCardAmount`, plan §16.17 — ajuste de permisos posterior; antes solo admin)
  **solo** mientras `AVAILABLE`; en cuanto se vende/activa queda CONGELADO en el ciclo
  (snapshot en `giftCardIssues.amountCents`, sin cambios) hasta que vuelva a `AVAILABLE`. Nunca
  es un ingreso: solo deja un movimiento `AMOUNT_CHANGED` de auditoría.
- **Reemplazo de plástico sin nuevo ingreso** (`replaceGiftCard`, admin-only, plan §16.13):
  tarjeta dañada/perdida (`ACTIVE`/`SUSPENDED`, o `CANCELLED` con `pendingReplacement`) →
  transfiere su valor ya pagado a un código nuevo generado por el sistema, atómico. El código
  viejo queda `CANCELLED` para siempre (`replacedByCode`); el nuevo nace `ACTIVE` directamente
  con `replacesCode` apuntando al viejo — NO es una venta, ingreso nuevo = Bs 0 siempre. Su
  ciclo (`origin: 'replacement'`) se excluye de los reportes por vendedor y nunca toca
  `dailySummaries`. Doble reemplazo rechazado server-side (`replacedByCode` no nulo).
- Estados del plástico: `AVAILABLE` → `ACTIVE` → (`SUSPENDED` ⇄ `ACTIVE` por pérdida/robo) →
  evento `REDEEMED` → `AVAILABLE` de nuevo. `CANCELLED` es terminal (solo admin, baja
  definitiva del plástico). El plástico es reutilizable: cada activación abre un **ciclo**
  nuevo (`cycleNumber`/`activeCycleId`) sin arrastrar el historial del dueño anterior.
- `cycleNumber`/`activeCycleId` es el mecanismo anti-carrera: toda redención cita el ciclo
  exacto que observó, y el servidor lo compara contra el vigente **dentro** de la
  transacción — una operación sobre un ciclo viejo, o dos redenciones simultáneas del mismo
  ciclo, se rechazan limpio (nunca doble gasto).
- **Emitir/activar una gift card NO es una venta.** No crea documento en `sales`. Es un
  pasivo. Es lo que hace imposible la doble contabilización.
- **⟳ Saldo persistente (Fase B implementada, plan §16.18/§16.21): ya NO es consumo total.**
  Si la compra es menor al saldo, el sobrante **queda en `balanceCents`** — la tarjeta sigue
  `ACTIVE`, el ciclo sigue abierto, nunca se crea un movimiento `FORFEITED` para una venta
  nueva (el tipo y los documentos `FORFEITED` históricos se conservan, nunca se reescriben).
  La tarjeta solo vuelve a `AVAILABLE` cuando el saldo llega EXACTAMENTE a `0`. `cancelSale`
  compara el saldo efectivo actual contra `giftCardBalanceAfterCents` de la venta — si no
  coincide (hubo otra compra o recarga de por medio), rechaza completo; si coincide, restaura
  `balanceCents` al valor exacto de `giftCardBalanceBeforeCents` y registra `BALANCE_RESTORED`.
  **El saldo solo no basta** (puede repetir un valor tras una recarga): `giftCards.balanceRevision`/
  `giftCardIssues.balanceRevision` es un contador que sube en cada operación de saldo y nunca
  retrocede — `cancelSale` exige `currentBalanceRevision === sale.giftCardBalanceRevisionAfter`
  como chequeo autoritativo de "nada pasó desde esta venta"; al restaurar, `balanceRevision`
  SIEMPRE avanza (`actual + 1`), nunca vuelve al valor de antes. Detalle: plan §16.21.
- Si la compra supera el valor de la tarjeta, la diferencia va en efectivo o QR: con la gift
  card, ese es el **único** pago mixto (no Gift Card + Efectivo + QR). Desde el Ajuste de Ventas
  obs. 2 existe además Efectivo + QR sin gift card (ver *Ventas*).
- No caducan, el plástico se reutiliza. Activan admin y vendedor; registrar plástico nuevo y
  cancelar definitivamente es solo del admin.
- **⟳ Ajuste posterior — saldo persistente, revoca "no se recargan" (plan §16.18, en curso,
  Fase A):** `giftCards`/`giftCardIssues` ganan `balanceCents` (saldo disponible AHORA),
  separado de `amountCents` (monto configurado/nominal del ciclo, que NUNCA se reutiliza como
  saldo). Invariantes: `AVAILABLE` → balance 0; `ACTIVE`/`SUSPENDED` → balance > 0 (se suspende
  sin perder saldo); `CANCELLED` puede conservar balance > 0 pendiente de `replaceGiftCard`.
  Una `ACTIVE` cuyo balance llega exactamente a 0 cierra su ciclo y vuelve a `AVAILABLE` (la
  próxima venta es una activación nueva, `cycleNumber++`); una **recarga** exige `ACTIVE` y
  nunca abre un ciclo nuevo. **SIN backfill masivo:** las 80 Gift Cards físicas ya impresas
  no se tocan en bloque — `resolveGiftCardBalance`/`resolveGiftCardIssueBalance` (mismo
  nombre en backend y frontend) resuelven el saldo EFECTIVO de una tarjeta legacy sin
  `balanceCents` por su `status` (nunca `?? 0` a ciegas: una `ACTIVE` legacy nunca redimida
  tiene saldo real = `amountCents`); cada tarjeta se "adopta" (escribe `balanceCents`
  explícito en card + issue) recién en su primera operación con el backend nuevo.
  **✅ Fase B implementada:** `createSale`/`cancelSale` ya trabajan con saldo persistente
  (ver el bullet de Ventas, "Saldo persistente", y plan §16.21).
  **✅ Fase C implementada:** `topUpGiftCard` (admin + vendedor, `assertStaffRole`) — solo
  `ACTIVE`; reutiliza el mismo modelo de pago cash/qr de `activateGiftCard`; nueva colección
  `giftCardTopUps/{topUpId}` (ID generado en el cliente, `tx.create()` falla limpio en un
  duplicado — mismo patrón de idempotencia que `sales/{saleId}`, la ÚNICA forma segura de
  evitar un doble cobro: ni `status` ni `balanceRevision` por sí solos detectan un reintento).
  **Mismo `topUpId` solo puede representar la MISMA operación:** el documento guarda el
  snapshot canónico (`cardCode`/`cashCents`/`qrCents`/`performedBy`) y un reintento se compara
  contra él — coincide exacto → devuelve el resultado guardado sin tocar nada; no coincide →
  `failed-precondition` genérico, nunca revela la operación original. Rules de
  `giftCardTopUps`: `allow read, write: if false` — cerrada por completo, ni lectura admin
  (sin consumidor real todavía); el Admin SDK de Functions nunca depende de esta Rule.
  `dailySummaries` ya tiene `giftCardTopUpsCents`/`giftCardTopUpsCashCents`/
  `giftCardTopUpsQrCents`. Sin cancelación de recarga (no existe un precedente de "anular una
  activación" en todo el sistema — sería definitiva, igual que vender/activar).
  **✅ Fase D implementada:** `replaceGiftCard` transfiere `resolveGiftCardBalance(source,
  sourceIssue)` (nunca `amountCents`) — el destino SIEMPRE nace con `balanceRevision = 0`
  (replacement siempre crea un ciclo/issue nuevo, confirmado por auditoría) y puede terminar
  con `balanceCents > amountCents` (recarga previa) sin problema; la fuente queda con
  `balanceCents = 0` y su propia `balanceRevision` avanza (el traspaso es una mutación).
  `resolveGiftCardBalance` quedó ENDURECIDO: `AVAILABLE` y `CANCELLED` sin `pendingReplacement`
  devuelven SIEMPRE `0`, sin mirar ningún `balanceCents` residual — el `status` manda sobre
  cualquier dato persistido. `cancelGiftCard`/`suspendGiftCard`/`reactivateGiftCard`
  confirmados seguros sin cambios de código (nunca tocan balance/revision).
  **✅ Fase E implementada (solo UI/UX, sin tocar Functions ni Rules):** POS usa el saldo
  resuelto (`resolveGiftCardBalance`) en vez de `amountCents` — el antiguo "sobrante perdido"
  se reemplaza por "saldo que queda en la tarjeta" / "tarjeta quedará sin saldo" (caso
  discreto del `0` exacto). El recibo de venta imprime el saldo antes/después desde el
  SNAPSHOT congelado de la venta (`giftCardBalanceBeforeCents`/`AfterCents`), con "Saldo
  agotado" en vez de "Saldo restante: Bs 0"; una venta legacy (sin esos campos) se imprime
  exactamente igual que siempre. "Recargar saldo" es un `PanelMode` más de
  `GiftCardDetailDialogComponent` (no un diálogo separado), admin + vendedor, solo ACTIVE,
  con el mismo modelo de pago cash/qr/cash+qr del POS; el `topUpId` se genera nuevo al abrir
  el panel y se REUTILIZA tal cual en un reintento con el mismo payload (timeout, doble
  clic) — cambiar el monto/método antes de reintentar genera uno nuevo, nunca se reenvía un
  payload distinto con un id viejo. El comprobante de recarga (`GiftCardReceiptService.
  printTopUp`) se construye íntegro desde la respuesta de `topUpGiftCard` + los pagos
  enviados, SIN releer `giftCardTopUps` (sigue cerrada). Listado y detalle distinguen
  "Saldo disponible" / "Monto configurado" / "Saldo pendiente de reemplazo" según el estado,
  nunca el mismo número con ambigüedad; el historial de movimientos imprime saldo
  antes→después para `TOP_UP`/`BALANCE_RESTORED`/`REDEEMED` parcial, y `balanceRevision`
  nunca se expone en pantalla. Reportes/recibos de recarga sigue pendiente (Fase F). Antes
  del rollout se resetea `sales`/`dailySummaries`/`qr-vouchers` (datos de prueba, plan
  §16.19) — nunca `giftCards`/`giftCardIssues`/`giftCardMovements`/`giftCardTopUps`. Detalle
  completo: plan §16.18-§16.24.
- **Código: manual O generado** (ajuste posterior a la Fase 6, admin-only en ambos). Manual:
  el código lo trae la imprenta, tecleado tal cual. Generado: el servidor decide
  `GC{secuencia global}` (mín. 6 dígitos, p. ej. `GC000001` — **ajuste posterior, plan §16.16:
  sin guion**, porque el lector USB HID ZKTeco ZKB209 transforma `-` en `'` al escanear un
  CODE128, lo que hacía que una tarjeta físicamente correcta nunca se encontrara; antes de eso,
  plan §16.13: ya NO codifica la denominación, reemplazando el `GC{denominación}-{secuencia}`
  original), atómico dentro de la transacción de `registerGiftCard`/`registerGiftCardBatch`
  (`codeMode`), con UN solo contador `giftCardCodeCounters/global` — la unicidad real siempre
  se verifica contra `giftCards/{code}` antes de aceptar un candidato. El mecanismo de
  normalización/lookup es agnóstico al formato (acepta cualquier string), pero eso no implica
  conservar datos: las Gift Cards de prueba con el formato viejo (`GC-{secuencia}`) se
  **eliminan por completo**, no se migran — no hay nada que conservar de ese lote (plan
  §16.16). El código (de cualquier origen) es el mismo durante todos los ciclos de la tarjeta.
  Detalle completo: plan §16.12-§16.13, §16.16.
- Todo cambio de estado nace con su movimiento **en la misma transacción**.
- `cancelSale` revierte una gift card **solo si el ciclo sigue intacto** desde la redención
  (nadie lo reactivó desde entonces); si ya se reutilizó, la anulación completa se rechaza
  — decisión tomada en vivo con el cliente en la Fase 6 (plan §16.7), porque revertir a
  ciegas podría pisar el ciclo de un comprador posterior.

### Reportes

- **Solo admin**, en guard **y** en Rules.
- Se leen de `dailySummaries/{dateKey}` (escrito por `createSale`/`cancelSale` en la misma
  transacción): un año son 365 lecturas por ID, no miles.
- El cierre de caja **compara** el resumen contra `sum()` sobre `sales` y avisa si difieren.
- Dos identidades que deben cuadrar en pantalla:
  `mercancía vendida == Σ pagos de las ventas` y
  `dinero recibido == (cash+qr de ventas) + (cash+qr de emisiones) + (cash+qr de recargas)`
  (recargas integradas en la Fase F, plan §18.6 — ver más abajo).
- Exportación solo a **PDF** (`pdfmake`, hoja carta). Sin Excel ni CSV.
- **PDF ejecutivo** (rediseño posterior a la Fase 7, plan §18.4): compacto, pocos KPIs grandes
  (`totalCents` — mercadería/Extras — e ingreso real cobrado), tres bloques por método de pago
  (Efectivo/QR/Gift Card, **solo montos**: una venta mixta nunca atribuye un Product/Extra a un
  método de pago individual, no hay esa relación guardada y repartirla sería inventar un dato),
  una sola tabla agregada de conceptos vendidos (`dailySummaries.products` + `dailySummaries.extras`,
  nunca por venta ni por unidad) y un cierre final compacto con la misma comprobación de
  consistencia de siempre. `dailySummaries.extras: Record<nombreNormalizado, {name,qty,totalCents}>`
  es simétrico a `products` pero agrupado por `trim().toLowerCase()` del nombre del Extra (que no
  tiene `productId`); lo escriben `createSale`/`cancelSale` en la misma transacción, nunca mezclado
  con `products`. Un resumen anterior a este ajuste no tiene el campo: se lee como `{}`
  (`dailySummaryConverter`), sin migrar nada. "Gift Cards vendidas/emitidas" (cantidad) excluye
  `origin === 'replacement'` (dos aggregate queries de servidor, nunca lectura de documentos,
  `ReportsService.getSoldIssuesCountInRange`). El inventario de Gift Cards traduce su estado con
  `status.toLowerCase()` (mismo patrón que el dashboard en pantalla) — el PDF anterior tenía un bug
  de case-sensitivity que imprimía la clave técnica sin traducir.
- **✅ Fase F implementada (plan §18.6):** las recargas de Gift Card (`dailySummaries.
  giftCardTopUpsCents`/`CashCents`/`QrCents`, ya escritos por `topUpGiftCard` desde la Fase C)
  entran a `receivedTotals`/`RangeTotals`/`mergeDailySummaries` igual que una activación —
  dinero nuevo, nunca mercadería. Pantalla y PDF ganan un bloque "Recargas de Gift Card"
  (monto recargado/cobrado en efectivo/cobrado en QR) y las filas Efectivo/QR ganan "De
  recargas Gift Card"; el "Resumen final"/cierre no gana fila nueva (ya las incluye por
  construcción). Sin cambios en Functions, Rules ni `giftCardTopUps` (sigue cerrada: todo sale
  de `dailySummaries`). **Auditado y dejado SIN cambios a propósito:** el desglose "por
  vendedor" (`SellerBreakdown`) no incluye recargas — no existe atribución por vendedor para
  una recarga sin abrir `giftCardTopUps` o agregar un campo nuevo en `topUpGiftCard`, ambos
  fuera de esta fase.
- **✅ Fase G (auditoría final, plan §18.6):** bug encontrado y corregido — "Pasivo
  pendiente" en pantalla sumaba el monto NOMINAL de las tarjetas ACTIVE/SUSPENDED en vez de
  su saldo real (`balanceCents`); el PDF nunca imprimía ese KPI, así que el reporte ejecutivo
  no estaba afectado. Resto de la auditoría (balanceCents/balanceRevision, idempotencia de
  recarga, dinero nuevo, Rules, legacy) sin hallazgos nuevos — ver el registro completo de la
  Fase G en el historial de la sesión. Datos reales de `mi-pimpollito-dev` re-confirmados por
  lectura (nunca escritura): 80 giftCards (78 AVAILABLE, 2 ACTIVE sin adoptar —
  GC000002/GC000003 — 0 SUSPENDED, 0 CANCELLED), 0 `giftCardTopUps` reales, 0 vouchers QR en
  Storage ligados a las 4 `sales` de prueba. Script de reset controlado:
  `scripts/reset-sales-test-data.js` (dry-run por defecto, `--apply` explícito, scope
  hardcodeado a `sales`+`dailySummaries`+sus vouchers QR demostrablemente relacionados,
  aborta si el proyecto detectado no es `mi-pimpollito-dev`) — todavía SIN ejecutar con
  `--apply`.

### Ventas a Cuenta (nuevo módulo, Fase A — backend/modelo, plan §26)

- **Entidad separada, nunca `sales`.** `accountSales/{code}` (ID del documento = el propio
  código visible, `AC000001`…, igual criterio que `giftCards/{cardCode}`) +
  `accountSalePayments/{accountPaymentId}` (abonos, top-level — mismo criterio que
  `giftCardMovements`, nunca subcolección) + `accountSaleCodeCounters/global` (contador
  técnico, cerrado) + `accountSaleRequests/{accountSaleRequestId}` (ledger de idempotencia de
  `createAccountSale`, cerrado). **Nunca se crea un documento en `sales` al completar el
  pago** — los abonos cash/QR son el único dinero real, y crear una `Sale` al final volvería
  a contabilizar lo que los abonos ya cobraron día por día (bloqueante de integración con
  Reportes, ver más abajo).
- **Stock: decremento inmediato, igual que una venta** (`Fase A`, decisión tomada tras
  auditoría — se descartó `reservedStock`/`availableStock` para no tocar el schema de
  `Product`). `createAccountSale` decrementa `stock` de los items `PRODUCT` con el mismo
  `FieldValue.increment(-qty)` que `createSale`; un Extra nunca lo toca. `cancelAccountSale`
  lo restaura. `deliverAccountSale` **nunca** vuelve a tocar stock (ya se reservó al crear).
- **Estados:** `PENDING` (`balanceCents > 0`) → `PAID` (`balanceCents === 0`, listo para
  entrega) → `DELIVERED` (entrega física confirmada) — y `CANCELLED`, terminal, solo
  alcanzable desde `PENDING`.
- **Cancelación — política de la primera versión:** `cancelAccountSale` (admin-only) solo
  acepta `status === 'PENDING'` **y** `paidCents === 0`. Si ya hay algún abono, se rechaza con
  `failed-precondition` — **no existe todavía política de reembolso/saldo a favor y no se
  inventa una**: no se revierte caja histórica, no se devuelve dinero automáticamente. Decisión
  explícita, no un `TODO`.
- **Inmutabilidad total tras crear la cuenta.** `items`/`quantities`/`priceCents`/
  `totalCents`/`discountCents` nunca se editan, ni siquiera con `paidCents === 0` — no existe
  `editAccountSale`. Si hubo un error: cancelar (solo posible sin abonos) y crear una cuenta
  nueva.
- **Rebaja fija opcional (ajuste posterior, plan §26.23) — igual semántica que la de Ventas**:
  `accountSale.discountCents` se elige **SOLO al crear** (`createAccountSale`), reutilizando
  tal cual `ALLOWED_DISCOUNT_CENTS`/`parseDiscountCents`/`applyDiscount` de
  `functions/src/sale-discount.ts` (el mismo módulo que ya usa `createSale`, nunca duplicado)
  y `SALE_DISCOUNT_OPTIONS_CENTS`/`isDiscountApplicable` de
  `src/app/features/sales/sale-discount.const.ts` en el frontend. `subtotalCents` = suma de
  items antes de rebaja; `totalCents = subtotalCents - discountCents`, **siempre recalculado
  en servidor** — el cliente nunca decide el total, ni siquiera cuando lo envía. `paidCents`/
  `balanceCents` operan SIEMPRE sobre `totalCents` ya descontado, nunca sobre `subtotalCents`.
  La rebaja forma parte de la firma de idempotencia de `createAccountSale`: mismo
  `accountSaleRequestId` + mismos items + rebaja DISTINTA → `failed-precondition` (es una
  intención distinta, nunca el mismo retry). **La rebaja nunca es dinero**: no toca
  `dailySummaries`/`dailySellerSummaries`/`getSellerCashbox`/`receivedTotals()` — solo abonos
  cash/QR reales entran a caja, exactamente igual que sin rebaja. Sin rebajas en Reportes como
  métrica nueva (decisión explícita de esta primera versión): solo vive en la propia
  `AccountSale` y en su recibo. UI: mismo selector/opciones que `SalesPosComponent` (no una
  lista independiente), en la pantalla de creación únicamente; el detalle y el primer recibo
  muestran Subtotal/Rebaja/Total solo cuando `discountCents > 0` (patrón visual limpio, igual
  que `SaleReceiptService`). `discountCents` es opcional/`?? 0` al leer
  (`account-sale.converter.ts`) — sin backfill para las cuentas que existan antes de este
  ajuste.
- **Items**: mismo discriminated union `kind: 'PRODUCT' | 'EXTRA'` de Ventas — snapshot
  congelado (`productId`/`code`/`name`/`unitPriceCents`/`quantity`/`subtotalCents` para
  PRODUCT; `name`/`unitPriceCents`/`quantity`/`subtotalCents` para EXTRA, sin stock). Un
  `AccountSale` histórico nunca cambia si después cambia `products`.
- **Formas de pago de un abono — exactamente las mismas seis combinaciones del POS**:
  Efectivo, QR, Efectivo + QR, Gift Card, Gift Card + Efectivo, Gift Card + QR. **Gift Card +
  Efectivo + QR prohibido.** Máximo 2 `payments[]`, un pago por método — misma validación de
  forma que `createSale`.
- **Sobre-pago, nunca.** El servidor rechaza (no recorta) cualquier abono cuya
  `Σ payments[].amountCents` supere `accountSale.balanceCents` leído dentro de la misma
  transacción. Gift Card aplica como máximo `min(saldo efectivo de la tarjeta, balanceCents
  de la cuenta)` — mismo `Math.min` que ya usa `createSale`.
- **Gift Card integrada de verdad, no una versión simplificada**: `registerAccountPayment`
  reutiliza `resolveGiftCardBalance`/`resolveGiftCardBalanceRevision` de
  `functions/src/giftcards.ts` (import directo, sin duplicar la lógica de saldo), valida
  `ACTIVE`/`activeCycleId`/ciclo vigente igual que `createSale`, actualiza
  `giftCards.balanceCents`/`balanceRevision` + `giftCardIssues.balanceCents`/`balanceRevision`
  en la MISMA transacción, y registra el movimiento `REDEEMED` — con un campo NUEVO y
  **aditivo** `accountSaleId` en el movimiento (nunca escribe el código AC en `saleId`, que
  sigue significando únicamente "venta real"; `saleId` queda `null` en estos movimientos).
- **Idempotencia fuerte en las dos escrituras de dinero/stock**, mismo patrón que
  `topUpGiftCard` (snapshot canónico de la intención, comparado byte a byte en un reintento):
  - `createAccountSale` exige `accountSaleRequestId` (generado en el cliente, igual mecanismo
    que `generateSaleId()`/`generateTopUpId()`); el ledger técnico
    `accountSaleRequests/{id}` guarda `customerName` + una firma determinística de los items
    ya fusionados. Mismo id + misma intención → devuelve la cuenta ya creada, sin volver a
    tocar stock ni generar un segundo código. Mismo id + payload distinto →
    `failed-precondition` genérico.
  - `registerAccountPayment` exige `accountPaymentId`; `accountSalePayments/{id}` guarda
    `accountSaleId` + una firma de `payments[]` + `performedBy`. Mismo id + misma intención →
    devuelve el resultado ya guardado (sin bajar el saldo ni redimir la gift card de nuevo).
    Mismo id + payload distinto → `failed-precondition`.
  - `cancelAccountSale`/`deliverAccountSale` no necesitan un id de idempotencia aparte: el
    propio chequeo de `status` (igual criterio que `cancelSale`) hace que un reintento tras un
    éxito se rechace sin duplicar el efecto.
- **Código `AC000001`…**: mismo mecanismo que el código GENERADO de Gift Cards
  (`accountSaleCodeCounters/global`, candidato verificado contra `accountSales/{code}` dentro
  de la MISMA transacción que crea la cuenta) — nunca `max(existing)+1` ni un contador de
  cliente.
- **Concurrencia**: `registerAccountPayment` corre dentro de `db.runTransaction`, leyendo
  `balanceCents` antes de cualquier escritura — dos abonos simultáneos nunca pueden dejar
  `paidCents > totalCents` ni `balanceCents < 0` (Firestore reintenta al que pierde la
  carrera con una lectura fresca, igual garantía que ya protege la redención de gift card en
  `createSale`).
- **(Estado original de la Fase A, superado por la Fase E más abajo)** en su momento el
  módulo nació **sin UI** y **sin integración con `dailySummaries`/`dailySellerSummaries`/
  Reportes** — bloqueante de release explícito, porque cada abono cash/QR es dinero nuevo
  real del día (mismo principio que ya aplicó la Fase F de recargas de Gift Card). La UI
  llegó en las Fases B-D y la integración financiera en la Fase E (ver más abajo): ambos
  bloqueantes ya están resueltos, aunque el módulo sigue sin Confirmar entrega/Cancelación
  desde UI y sin `deploy`. `products`/`giftCards`/`users`/`sales` no cambiaron de schema ni
  de comportamiento para este módulo — la única interacción es `products.stock` y el saldo
  de `giftCards`/`giftCardIssues`, siempre dentro de las Functions nuevas, con los
  mecanismos ya existentes; `dailySummaries`/`dailySellerSummaries` solo ganaron los campos
  aditivos de la Fase E.
- **Fase B (lectura/navegación) IMPLEMENTADA:** listado + búsqueda (código AC vía
  `lookupByCode`, cliente vía `customerNameLower`) + detalle de solo lectura, Rules relajadas
  a `allow get, list: if isStaff()` en `accountSales`/`accountSalePayments` (las técnicas
  siguen cerradas). Paginación propia 5/7/10, default 7 (`AccountSalePageSize`, nunca el
  `PageSize` global) — logrado generalizando `CursorPager<T, P>` con un segundo parámetro de
  tipo, sin afectar a ningún otro módulo que lo siga usando sin especificarlo.
- **Fase C (creación + abonos desde UI) IMPLEMENTADA:** pantalla propia `/ventas-a-cuenta/nueva`
  (nunca un diálogo, nunca una copia de `sales-pos.component.ts` — ver
  `AccountPaymentControlsComponent`, pieza nueva y pequeña, propia de este módulo, que
  reimplementa la verificación de 3 estados amarillo/verde/azul contra un MONTO OBJETIVO en
  vez del total de una venta). Decisiones clave:
  - **Cliente obligatorio** y **primer abono obligatorio `> 0`** en la UI normal, aunque el
    backend admita técnicamente `paidCents: 0` al crear — decisión de UX, no del modelo.
  - **`createAccountSale` + `registerAccountPayment` son DOS pasos de UI**, nunca uno: el
    componente orquesta ambos, con `accountSaleRequestId`/`accountPaymentId` generados UNA
    VEZ por intención (mismo mecanismo de siempre: `doc(collection(...)).id`) y reutilizados
    en cualquier reintento — nunca regenerados mientras la intención siga viva.
  - **Recuperación create OK / payment FAIL**: si el primer abono falla tras crear la cuenta,
    la cuenta NUNCA se vuelve a crear — el botón pasa a "Reintentar abono" sobre la MISMA
    cuenta y el MISMO `accountPaymentId`. Si el usuario abandona la pantalla, la cuenta queda
    `PENDING` con `paidCents: 0`, visible y operable desde el listado/detalle normal.
  - "Registrar abono" desde el detalle: visible solo `PENDING` con `balanceCents > 0`, admin y
    vendedor por igual.
- **Fase D (recibos de abonos) IMPLEMENTADA:** `AccountSaleReceiptService` (nuevo, NO
  reutiliza `SaleReceiptService` directo — su documento es específico de `Sale` — pero SÍ
  reutiliza su infraestructura 100% genérica: `RECEIPT_LOGO_BASE64`, `RECEIPT_ADDRESS_LINE`/
  `RECEIPT_WHATSAPP_LINE`, el mismo patrón de `import()` dinámico de `pdfmake`). Un recibo es
  por ABONO, nunca por "cuenta creada" — nunca existe un recibo sin un `AccountSalePayment`
  ya persistido. Decisiones de modelo:
  - **Snapshot histórico estricto**: el recibo se construye SOLO desde `AccountSale` +
    `AccountSalePayment` ya persistidos — nunca `products`/`giftCards` actuales, nunca
    `accountSale.paidCents`/`status` actual (que pueden haber avanzado desde entonces).
    `previousPaidCents`/`totalPaidAfterCents` se reconstruyen como
    `accountSale.totalCents - payment.balanceBeforeCents/AfterCents` — nunca sumando abonos
    anteriores. El estado mostrado ("Pendiente"/"Pagado") se deriva SOLO de
    `payment.balanceAfterCents`, nunca de `accountSale.status` (que podría ya ser
    `DELIVERED`/`CANCELLED` para cuando se reimprime).
  - **Primer abono detectado por invariante**, no por índice de UI:
    `payment.balanceBeforeCents === accountSale.totalCents` — válido porque
    `createAccountSale` siempre nace con `paidCents: 0` (Fase A) y `totalCents` nunca cambia
    después de crear la cuenta — ni siquiera con la rebaja (ajuste posterior, plan §26.23):
    la rebaja solo se elige AL crear, nunca después, así que el invariante sigue siendo
    válido tal cual. El primer recibo muestra la tabla completa de items; los
    posteriores, una línea compacta ("Productos apartados: ...", sin el límite de 3 que sí
    tiene el listado).
  - **Límite auditado y documentado, no inventado**: `AccountSalePayment` nunca persiste
    "efectivo recibido" ni "cambio" (solo `amountCents`, el monto APLICADO) — el recibo
    imprime siempre ese monto aplicado, nunca un recibido/cambio que no existe en el modelo.
    QR, por diseño, nunca permite un monto excedido, así que no tiene el mismo problema.
  - `PAID` nunca imprime "ENTREGADO": el recibo final dice "PAGO COMPLETADO" +
    "PRODUCTOS LISTOS PARA ENTREGA", nunca más que eso — `DELIVERED` sigue siendo una acción
    humana futura (Fase E).
  - La impresión **nunca es automática**: tras crear+primer abono, o tras un abono nuevo
    desde el detalle, la UI ofrece "Imprimir comprobante" sobre el documento YA PERSISTIDO
    (releído por ID, `AccountSalesService.getPayment()`) — el usuario decide. Reimprimir
    desde el historial reutiliza la `AccountSale` y el `AccountSalePayment` ya cargados, sin
    ninguna operación nueva ni escritura.
- **Fase E (integración financiera) IMPLEMENTADA (backend + Reportes; plan §26.21):** cada
  `registerAccountPayment` ahora actualiza `dailySummaries`/`dailySellerSummaries` **en la
  MISMA transacción** que crea el `AccountSalePayment`, redime la Gift Card y actualiza el
  saldo de la cuenta. Decisiones clave:
  - **Crear una cuenta (`createAccountSale`) nunca es ingreso**: no toca `dailySummaries` ni
    `dailySellerSummaries` — `totalCents` de una `AccountSale` es apartado, no dinero
    cobrado. El dinero real entra abono por abono.
  - **Solo cash/QR son dinero nuevo.** `dailySummaries` gana 4 campos aditivos, mismo
    criterio que `giftCardTopUps*Cents` (opcionales, `?? 0` al leer, SIN backfill):
    `accountSalePaymentsCents` (total aplicado = cash+qr+giftcard, para mostrar "total
    abonado"), `accountSalePaymentsCashCents`, `accountSalePaymentsQrCents`,
    `accountSalePaymentsGiftCardCents`. **"Dinero ingresado a caja" solo suma
    cash+qr** — `accountSalePaymentsGiftCardCents` nunca entra a `receivedTotals()`: la
    Gift Card aplicada en un abono ya se cobró al vender/recargar esa tarjeta, cobrarla de
    nuevo aquí sería doble contabilización.
  - **`dailySellerSummaries` se actualiza con `applySellerSummaryDelta()`** (sin nueva
    lógica) con `cashDeltaCents`/`qrDeltaCents` = los del abono — atribuido a **quien
    recibió el abono** (`performedBy`/`uid` de la llamada), nunca a
    `accountSale.createdBy`. La Gift Card aplicada nunca aumenta la caja del vendedor.
  - **`getSellerCashbox`** (`functions/src/sales-cashbox.ts`): el vendedor específico no
    necesitó ningún cambio (ya lee `dailySellerSummaries`, que `applySellerSummaryDelta`
    actualiza). El admin "Todos" (lectura agregada de `dailySummaries`) SÍ se extendió para
    sumar `accountSalePaymentsCashCents`/`QrCents`, igual criterio que ya tenía para
    `giftCardIssues*`/`giftCardTopUps*`.
  - **`receivedTotals()`** (`reports.service.ts`), única fórmula compartida entre la
    pantalla y el PDF de Reportes, ahora suma también
    `accountSalePaymentsCashCents`/`QrCents` (opcionales en la firma, igual que las
    recargas — `buildSellerBreakdown` los sigue sin atribuir por vendedor, decisión
    explícita idéntica a la ya tomada para las recargas en la Fase F: no hay una consulta
    de `accountSalePayments` por vendedor en este alcance). La pantalla gana una 4ª
    tarjeta "Abonos Ventas a Cuenta" (monto/cash/qr/Gift Card aplicada) y el PDF gana una
    sección propia + las filas "De abonos Ventas a Cuenta" en Efectivo/QR — **misma fuente
    (`RangeTotals`/`receivedTotals()`), nunca una fórmula duplicada en el PDF.**
  - **Idempotencia y concurrencia sin cambios de diseño**: el chequeo de
    `accountPaymentId` ya existente (Fase A) devuelve el resultado guardado ANTES de
    tocar `dailySummaries`/`dailySellerSummaries`, así que un reintento nunca duplica la
    caja; un abono rechazado por saldo insuficiente (incluida una carrera de dos abonos
    simultáneos) nunca llega a escribir el resumen.
  - **`cancelAccountSale`/`deliverAccountSale` nunca tocan summaries** — la política de
    cancelación de la Fase A ya exige `paidCents === 0` (sin abonos reales que revertir) y
    entregar es una acción física que no mueve dinero ni stock.
  - **Sin backfill**: un `dailySummaries` anterior a esta fase, o un día sin ningún abono,
    simplemente no tiene estos 4 campos — se leen como `0` en frontend
    (`daily-summary.converter.ts`) y backend (`?? 0` antes de cada suma).
  - Tests: `tests/functions/account-sales.harness.js` E1-E19 (transacción de
    `registerAccountPayment`/`createAccountSale`/`cancelAccountSale`/`deliverAccountSale`),
    `tests/functions/daily-seller-summary.harness.js` E20-E26 (`getSellerCashbox`),
    `reports.service.spec.ts` E27-E35 (`receivedTotals`/`mergeDailySummaries`),
    `reports-pdf.service.spec.ts` E36-E40 (PDF). **Sin Confirmar entrega ni Cancelación
    desde UI todavía** (fases futuras) — y sigue sin haber ningún `deploy`.
- **Fase F (Confirmar entrega + Cancelación desde UI) IMPLEMENTADA (plan §26.22):** el
  backend (`deliverAccountSale`/`cancelAccountSale`, Fase A) no necesitó ningún cambio — ya
  cumplía exactamente las reglas de esta fase. Solo se expuso en frontend:
  - **`PAID` ≠ `DELIVERED`**: pagar completamente nunca entrega automáticamente — es un paso
    humano separado, a propósito (pagar no implica haber retirado la mercancía).
    `ConfirmDeliverDialogComponent` (nuevo, `components/confirm-deliver-dialog/`) muestra
    código/cliente/productos (snapshot de `accountSale.items`, nunca `products` actuales)
    antes de llamar `deliverAccountSale`. Visible para **admin y vendedor** (acción de
    mostrador, no financiera) solo cuando `status === 'PAID' && balanceCents === 0`.
  - **Cancelación solo admin, solo `PENDING` con `paidCents === 0`** —
    `ConfirmCancelAccountSaleDialogComponent` (nuevo,
    `components/confirm-cancel-account-sale-dialog/`) pide un motivo obligatorio (trim, no
    vacío, tope de 300 caracteres — mismo `MAX_CANCEL_REASON_LENGTH` que el backend) y
    muestra los productos que se restaurarán al stock antes de confirmar. Sin reembolsos, sin
    saldo a favor, sin edición de cuenta: no implementados, a propósito.
  - **Carrera abono-vs-cancelación (prompt §27)**: la transacción de `cancelAccountSale`
    siempre relee `paidCents` real — un admin con la pantalla abierta en `paidCents === 0`
    que cancela después de que otro vendedor registró un abono recibe `failed-precondition`
    sin restaurar stock. El diálogo emite un evento `refresh` distinto de `cancelled` en ese
    caso: el padre relee la cuenta real, nunca asume éxito ni mantiene el estado viejo.
  - **`AccountSaleDetailComponent`** gana `isAdmin()` (mismo patrón que
    `GiftCardDetailDialogComponent`, vía `SessionService`), `canDeliver()`/`canCancel()`
    computados sobre el snapshot actual, y bloques de info para `DELIVERED`
    (`deliveredByName`/`deliveredAt`) y `CANCELLED` (`cancelledByName`/`cancelledAt`/
    `cancelReason`, con la advertencia "Estos productos NO deben entregarse"). Ambos botones
    desaparecen solo porque sus `computed()` ya no se cumplen — nunca una bandera manual.
  - **Nunca toca stock/dinero desde el frontend**: ambos diálogos llaman exactamente a
    `deliverAccountSale(code)`/`cancelAccountSale(code, reason)` — ninguna escritura directa
    a `products`/`dailySummaries`/`dailySellerSummaries` desde Angular.
  - **Recibos (Fase D) sin cambios**: un recibo histórico sigue imprimiendo "PAGO
    COMPLETADO"/"PRODUCTOS LISTOS PARA ENTREGA" aunque la cuenta ya esté `DELIVERED` — no se
    tocó `AccountSaleReceiptService`, ni se creó un recibo de entrega (fuera de alcance,
    solo se guardan `deliveredAt/By/ByName`).
  - Tests backend nuevos (brechas no cubiertas por A27-A35/E18-E19):
    `tests/functions/account-sales.harness.js` F28 (deliver sobre `DELIVERED` rechaza), F34
    (cancel sobre `PAID` rechaza), F35 (cancel sobre `DELIVERED` rechaza), F36-F37 (stock:
    PRODUCT se restaura, EXTRA nunca tuvo), F41-F42 (`dailySellerSummaries` intacto), F43
    (carrera abono-vs-cancelación). Tests frontend: specs propios de los dos diálogos nuevos
    + un bloque "FASE F" en `account-sale-detail.component.spec.ts` (visibilidad de botones
    por estado/rol, bloques de info, refresco tras evento). **Sin `deploy`.**

## Estado actual

- **Fase 0A COMPLETADA** (`master`). El fork de SAHTOSO quedó limpio: 398 archivos
  eliminados, identidad de Mi Pimpollito aplicada.
- **Corrección posterior a la Fase 0A:** `ngx-translate` y `es.json` se **conservan** por
  decisión del cliente — ver *Textos e i18n* arriba y plan §4.5.
- **Fase 0B COMPLETADA** (rama `phase-0b-firebase`, sin commit). El SDK de Firebase está
  conectado a `mi-pimpollito-dev`:
  - `@angular/fire@18.0.1` instalado; `firebase` fijado a `^10.14.1`.
  - `src/environments/environment.ts` con la config real de DEV, tipada por
    `environment.model.ts` (`AppEnvironment`). Sin restos de SAHTOSO/ABT.
  - `core/firebase/firebase.providers.ts` — `provideFirebase()` con App, Auth, Firestore,
    Storage y Functions (región `southamerica-west1`), inyectado en `app.config.ts`.
    **Nada lo consume todavía**: es infraestructura para la Fase 1.
  - `.firebaserc` (solo alias `dev`), `firebase.json`, `firestore.rules` y `storage.rules`
    **deny-by-default**, `firestore.indexes.json` vacío, `functions/` como esqueleto sin
    lógica de negocio. **Nada de esto se ha desplegado** (`firebase deploy`) — ver riesgos.
  - Badge **Firebase DEV** visible en el topbar, en desarrollo y en producción.
- **Corrección posterior a la Fase 0B (2026-09-12):** `environment.production.ts` **sí
  existe**, con `fileReplacements` en `angular.json`, pero **apunta temporalmente a
  `mi-pimpollito-dev`** — el proyecto PROD real (`mi-pimpollito`) tarda ~30 días más por el
  límite de proyectos de Google. Ver la sección *Ambientes* arriba, es la fuente de verdad.
- `login.component.html` y `login.component.scss` **siguen con el diseño aprobado, intacto**
  (verificado en navegador: byte-idéntico). El `.ts` ya tiene lógica real de autenticación.
- **Fase 1 IMPLEMENTADA (rama `phase-1-auth`, sin commit); verificación en vivo BLOQUEADA.**
  - `core/session/` (`session.model.ts`, `session.service.ts`, `session.guards.ts`) —
    `SessionService` con la cadena `authState → docData(users/{uid}) → session$`,
    `shareReplay(1)`, `distinctUntilChanged`, `ready$`; `login()`, `logout()`,
    `resetPassword()`. Guards `authGuard` y `guestGuard` (`roleGuard` se pospuso a Fase 2 por
    instrucción explícita: con un solo rol sembrado a mano, no hay nada que proteja todavía).
  - `login.component.ts`/`forgot-password.component.ts` conectados a Firebase real.
    `app.component`/`AppLayoutComponent`/`topbar` reaccionan a la sesión (splash, expulsión
    en caliente si `isActive` cambia a `false`, iniciales + logout real).
  - **`firestore.rules` con Rules reales de `users`, desplegadas a `mi-pimpollito-dev`**:
    un usuario autenticado lee únicamente su propio documento; `list`/`create`/`update`/
    `delete` denegados por completo desde el cliente en esta fase (más estricto que el
    §10.2 completo del plan — el resto llega en Fase 2, cuando exista la UI que lo necesite).
  - **⚠️ BLOQUEO ACTIVO — no es un bug de código:** Firebase Authentication rechaza toda
    llamada (`signInWithEmailAndPassword`, `sendPasswordResetEmail`) con
    `auth/api-key-not-valid`. Confirmado con `curl` directo contra
    `identitytoolkit.googleapis.com`, fuera de Angular. La misma key sí funciona contra
    Firestore. Diagnóstico y pasos de revisión en Google Cloud Console: plan §22.2.
    **Hasta que esto se resuelva, no se puede verificar en vivo ningún flujo de login real**
    (hard reload autenticado, logout, `isActive`, forgot password) — sí se verificó, con
    Firebase real, el redirect de `/` sin sesión, el mensaje de credenciales inválidas, y
    que las Rules deniegan una lectura sin sesión.
  - Dos bugs encontrados y corregidos durante la propia conexión (ver plan, registro de
    ejecución de la Fase 1): el campo de correo tenía un `maxLength(20)` heredado que
    bloqueaba cualquier email real, y la contraseña exigía mínimo 8 mientras el mensaje ya
    dibujado decía 6 (que es además el mínimo real de Firebase Auth) — ambos corregidos.
- **FASE 9 (adelantada) — DEMO online, sin implicar producción.** El cliente necesita ver la
  aplicación desde una URL real. **DEMO = Hosting DEV + backend DEV**: `https://mi-pimpollito-dev.web.app`,
  desplegado con `ng build --configuration production` + `firebase deploy --only hosting -P dev`.
  **PROD real: pendiente** (`mi-pimpollito` no existe). **FASE 8 (auditoría de seguridad y Emulator):
  pendiente** — desplegar la demo no la reemplaza ni aprueba un despliegue a producción. Los datos de
  DEV son de prueba. Procedimiento y cuentas de demostración: `docs/DEPLOYMENT.md`.
- **Qué existe hoy en `src/app`**: `layout/` completo, reactivo a la sesión ·
  `shared/` podado, con i18n restaurado · `core/{config,firebase,session,models,services/toast,utils}` ·
  `features/authentication` (login + forgot-password, con Firebase real) · `features/home`
  (**placeholder temporal**, sin cambios — Fase 2 lo reemplaza).
- **Pendientes heredados** que las fases siguientes deben cerrar:
  - Assets sin convertir a WebP: 6,3 MB en `src/assets/images` (Angular avisa `NG0913`).
    No hay conversor en el entorno; requiere además tocar 4 rutas del login aprobado.
  - `core/models/attachment.interface.ts` quedó sin consumidores (lo usará la Fase 3).
  - `src/assets/custom-color.png` y `custom-hue.png` quedaron sin referencia al retirar el
    parche del colorpicker de PrimeNG de `styles.scss`.
  - `functions/` no tiene `node_modules` instalado (no se ejecutó `npm install` ahí):
    esqueleto sin dependencias descargadas hasta que haga falta compilar de verdad (Fase 2).
- **Deshabilitar la auto-creación de cuentas** en Authentication → Settings → *User actions*
  quedó **verificado por el cliente** al describir la configuración de consola (registro
  público deshabilitado); no requiere acción de código.
- **Siguiente paso:** resolver el bloqueo de la API key (plan §22.2), sembrar el primer
  admin a mano (§7.1 abajo), y verificar en vivo lo que la Fase 1 no pudo probar. Después:
  **FASE 2** — Usuarios, roles, guards y sidebar.
- **Ventas a Cuenta — Fases A, B, C, D, E y F IMPLEMENTADAS, commiteadas (`230b1b8`),
  pusheadas a `origin/master` y DESPLEGADAS a `mi-pimpollito-dev` (Rules, Indexes, las 4
  Functions nuevas + `getSellerCashbox` actualizada, Hosting)** — smoke test de solo lectura
  verificado en vivo, todavía SIN ninguna `AccountSale` real creada.
  `functions/src/account-sales.ts` (`createAccountSale`, `registerAccountPayment` —
  integrado con `dailySummaries`/`dailySellerSummaries` desde la Fase E —, `cancelAccountSale`,
  `deliverAccountSale` — ambos sin cambios desde la Fase A, la Fase F solo los expuso en
  UI). Frontend completo en `src/app/features/account-sales/`: sidebar ("Ventas a cuenta",
  debajo de Usuarios), rutas `/ventas-a-cuenta` (listado), `/ventas-a-cuenta/nueva`
  (creación) y `/ventas-a-cuenta/:code` (detalle); listado con búsqueda por código/cliente y
  filtros por estado; creación con carrito (PRODUCT+EXTRA) + primer abono obligatorio;
  registro de abonos posteriores desde el detalle; recibos PDF por abono
  (`AccountSaleReceiptService`, inicial/posterior/final/reimpresión); Reportes (pantalla y
  PDF) con el bloque "Abonos Ventas a Cuenta" integrado a "Dinero ingresado a caja" (plan
  §26.21); **Confirmar entrega** (admin + vendedor, solo `PAID` con saldo 0) y **Cancelar**
  (solo admin, solo `PENDING` sin abonos) desde el detalle, cada uno con su diálogo de
  confirmación propio (plan §26.22). Harnesses/specs: `tests/functions/account-sales.harness.js`
  (A1-A35 + E1-E19 + F28/F34/F35/F36/F37/F41/F42/F43, backend) +
  `tests/functions/daily-seller-summary.harness.js` (E20-E26) + specs Angular
  B1-B27/C1-C38/D1-D28 + `reports.service.spec.ts` E27-E35 + `reports-pdf.service.spec.ts`
  E36-E40 + specs de `ConfirmDeliverDialogComponent`/`ConfirmCancelAccountSaleDialogComponent`
  + bloque "FASE F" en `account-sale-detail.component.spec.ts` (F1-F25). Ver la sección
  *Ventas a Cuenta* arriba y plan §26. **Sin reembolsos, sin saldo a favor, sin edición de
  cuenta** (decisiones de la primera versión, no pendientes).
- **Ajuste posterior — Rebaja/descuento en Ventas a Cuenta (plan §26.23), EN REVISIÓN, sin
  commit/push/deploy todavía (detectado antes de la primera `AccountSale` real en staging).**
  `createAccountSale` ahora acepta `discountCents` opcional, reutilizando tal cual
  `ALLOWED_DISCOUNT_CENTS`/`parseDiscountCents`/`applyDiscount` de
  `functions/src/sale-discount.ts` (el mismo módulo de `createSale`, sin tocarlo ni
  duplicarlo) — `totalCents = subtotalCents - discountCents` siempre recalculado en
  servidor, nunca confiado del cliente. Frontend: pantalla de creación gana el mismo
  selector/opciones que `SalesPosComponent` (`SALE_DISCOUNT_OPTIONS_CENTS`/
  `isDiscountApplicable`, sin lista propia); detalle y primer recibo muestran
  Subtotal/Rebaja/Total solo cuando `discountCents > 0`. La rebaja se congela al crear —
  nunca editable después — y nunca es dinero: no toca `dailySummaries`/
  `dailySellerSummaries`/`getSellerCashbox`/Reportes. Tests nuevos G1-G34 (backend 93 PASS
  total en `account-sales.harness.js`, frontend en los specs de creación/detalle/recibo/
  reports). Ver el detalle completo arriba (sección *Ventas a Cuenta*, bullet de rebaja) y
  plan §26.23. **Sin deploy todavía** — pendiente de revisión antes de un nuevo
  commit/push/deploy sobre lo ya desplegado en staging.

## Comandos

```bash
npm start                      # ng serve → DEV
npm run build:dev              # ng build --configuration development → DEV
npm run build                  # ng build (production) → TEMPORALMENTE también DEV
npm run test:functions         # compila Functions y corre createSale/cancelSale reales en memoria (sin Firebase)
npm test -- --watch=false --browsers=ChromeHeadless   # specs de Angular (Karma)
firebase use dev               # selecciona mi-pimpollito-dev (ya es el default)
firebase deploy --only hosting -P dev
firebase deploy --only firestore:rules,firestore:indexes,storage -P dev

# NO ejecutable hasta que exista mi-pimpollito (PROD real):
# firebase deploy -P prod
```
