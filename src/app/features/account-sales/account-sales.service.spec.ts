import { looksLikeAccountSaleCode } from './account-sales.service';

/**
 * Heurístico "¿esto parece un código AC?" (prompt §13-§14, B6 del harness de
 * Fase B) — mismo criterio que `looksLikeCode` de Productos, pero para el
 * formato propio de este módulo (`AC` + dígitos, nunca `MP…`/EAN).
 */
describe('looksLikeAccountSaleCode', () => {
    it('B6. reconoce un código AC completo (mayúsculas)', () => {
        expect(looksLikeAccountSaleCode('AC000025')).toBeTrue();
    });

    it('reconoce un código AC en minúsculas (tecleado) o corto', () => {
        expect(looksLikeAccountSaleCode('ac25')).toBeTrue();
        expect(looksLikeAccountSaleCode('Ac1')).toBeTrue();
    });

    it('B7. un nombre de cliente NO se confunde con un código', () => {
        expect(looksLikeAccountSaleCode('Juan')).toBeFalse();
        expect(looksLikeAccountSaleCode('Juan Pérez')).toBeFalse();
    });

    it('un término vacío o solo espacios no es un código', () => {
        expect(looksLikeAccountSaleCode('')).toBeFalse();
        expect(looksLikeAccountSaleCode('   ')).toBeFalse();
    });

    it('"AC" sin dígitos, o dígitos sin el prefijo "AC", no son códigos', () => {
        expect(looksLikeAccountSaleCode('AC')).toBeFalse();
        expect(looksLikeAccountSaleCode('000025')).toBeFalse();
    });

    it('un término con espacios nunca es un código, aunque contenga "AC"', () => {
        expect(looksLikeAccountSaleCode('AC 000025')).toBeFalse();
    });
});
