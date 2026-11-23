import { Routes } from '@angular/router';

/**
 * `/ventas-a-cuenta` (nuevo módulo, plan §26, Fase B). Ambos roles entran —
 * admin y vendedor comparten listado y detalle (CLAUDE.md, tabla de roles;
 * prompt §5): el `authGuard` del padre (`app.routes.ts`) ya basta, sin
 * `adminGuard` ni un guard nuevo.
 */
export default [
    {
        path: '',
        loadComponent: () =>
            import('./components/account-sale-list/account-sale-list.component').then(
                (m) => m.AccountSaleListComponent,
            ),
    },
    // 'nueva' va ANTES de ':code' — si no, el router capturaría "nueva" como
    // si fuera un código AC (plan §26, Fase C, prompt §2/§39: la UI nunca
    // elige el código, pero una ruta mal ordenada confundiría la navegación).
    {
        path: 'nueva',
        loadComponent: () =>
            import('./components/account-sale-create/account-sale-create.component').then(
                (m) => m.AccountSaleCreateComponent,
            ),
    },
    {
        path: ':code',
        loadComponent: () =>
            import('./components/account-sale-detail/account-sale-detail.component').then(
                (m) => m.AccountSaleDetailComponent,
            ),
    },
] satisfies Routes;
