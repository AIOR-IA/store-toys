import { MENU } from './menu.config';

/**
 * Ventas a Cuenta (nuevo módulo, FASE B, plan §26): visible para admin y
 * vendedor por igual (prompt §4), ubicado debajo de Usuarios y antes de
 * Reportes (prompt §4, orden esperado del sidebar). B1/B2 del harness de
 * Fase B.
 */
describe('menu.config — Ventas a Cuenta', () => {
    const entry = () => MENU.find((e) => e.routerLink[0] === '/ventas-a-cuenta');

    it('B1/B2. el módulo es visible para admin Y para vendedor (user)', () => {
        expect(entry()?.roles).toContain('admin');
        expect(entry()?.roles).toContain('user');
    });

    it('apunta a /ventas-a-cuenta con un icono de Font Awesome', () => {
        expect(entry()?.routerLink).toEqual(['/ventas-a-cuenta']);
        expect(entry()?.icon).toContain('fa-');
    });

    it('usa una clave de traducción (label), nunca texto plano hardcodeado', () => {
        expect(entry()?.label).toBe('app.menu.accountSales');
    });

    it('está ubicado DESPUÉS de Usuarios y ANTES de Reportes', () => {
        const usersIndex = MENU.findIndex((e) => e.routerLink[0] === '/usuarios');
        const accountSalesIndex = MENU.findIndex((e) => e.routerLink[0] === '/ventas-a-cuenta');
        const reportsIndex = MENU.findIndex((e) => e.routerLink[0] === '/reportes');

        expect(usersIndex).toBeGreaterThan(-1);
        expect(accountSalesIndex).toBeGreaterThan(usersIndex);
        expect(reportsIndex).toBeGreaterThan(accountSalesIndex);
    });
});
