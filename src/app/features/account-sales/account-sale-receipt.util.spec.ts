import { AccountSale, AccountSalePayment } from './account-sale.model';
import { isFirstAccountSalePayment, previousPaidCents, totalPaidAfterCents } from './account-sale-receipt.util';

const sale = (totalCents: number): AccountSale => ({ totalCents } as AccountSale);
const payment = (balanceBeforeCents: number, balanceAfterCents: number): AccountSalePayment =>
    ({ balanceBeforeCents, balanceAfterCents }) as AccountSalePayment;

describe('account-sale-receipt.util (prompt Fase D §14/§23/§24)', () => {
    it('D1. detecta el PRIMER abono: balanceBeforeCents === totalCents', () => {
        expect(isFirstAccountSalePayment(sale(150000), payment(150000, 75000))).toBeTrue();
    });

    it('D1b. un abono posterior NO es el primero', () => {
        expect(isFirstAccountSalePayment(sale(150000), payment(75000, 50000))).toBeFalse();
    });

    it('D9. previousPaidCents reconstruido desde el snapshot, nunca desde el estado actual', () => {
        expect(previousPaidCents(sale(150000), payment(75000, 50000))).toBe(75000);
        expect(previousPaidCents(sale(150000), payment(150000, 75000))).toBe(0); // primer abono: nada pagado antes
    });

    it('D10. totalPaidAfterCents reconstruido desde el snapshot', () => {
        expect(totalPaidAfterCents(sale(150000), payment(150000, 75000))).toBe(75000);
        expect(totalPaidAfterCents(sale(150000), payment(75000, 50000))).toBe(100000);
        expect(totalPaidAfterCents(sale(150000), payment(50000, 0))).toBe(150000);
    });

    it('§24. escenario completo: tres abonos secuenciales reconstruidos de forma independiente', () => {
        const accountSale = sale(150000);

        const p1 = payment(150000, 75000); // primero: before=total, after=750
        expect(isFirstAccountSalePayment(accountSale, p1)).toBeTrue();
        expect(previousPaidCents(accountSale, p1)).toBe(0);
        expect(totalPaidAfterCents(accountSale, p1)).toBe(75000);

        const p2 = payment(75000, 50000); // segundo: before=750, after=500
        expect(isFirstAccountSalePayment(accountSale, p2)).toBeFalse();
        expect(previousPaidCents(accountSale, p2)).toBe(75000);
        expect(totalPaidAfterCents(accountSale, p2)).toBe(100000);

        const p3 = payment(50000, 0); // final: before=500, after=0 → PAGO COMPLETADO
        expect(isFirstAccountSalePayment(accountSale, p3)).toBeFalse();
        expect(previousPaidCents(accountSale, p3)).toBe(100000);
        expect(totalPaidAfterCents(accountSale, p3)).toBe(150000);
    });
});
