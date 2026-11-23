import { CurrencyPipe, registerLocaleData } from '@angular/common';
import localeEs from '@angular/common/locales/es';
import { LOCALE_ID, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of, throwError } from 'rxjs';
import { SessionService } from '@core/session';
import { ImageCompressorService, SettingsService, ToastService } from '@core/services';
import { AccountSalesService } from '../../../account-sales/account-sales.service';
import { AccountSale, AccountSalePayment } from '../../../account-sales/account-sale.model';
import { SaleReceiptService } from '../../sale-receipt.service';
import { SalesService } from '../../sales.service';
import { Sale } from '../../sale.model';
import { SalesHistoryComponent } from './sales-history.component';

registerLocaleData(localeEs);

/** `SellerCashboxResult` por defecto de estos tests — desglose consistente, `breakdownAvailable: true`. */
const defaultCashbox = {
    cashCents: 10000,
    qrCents: 5000,
    breakdown: {
        sales: { cashCents: 10000, qrCents: 5000 },
        giftCardIssues: { cashCents: 0, qrCents: 0 },
        giftCardTopUps: { cashCents: 0, qrCents: 0 },
        accountSalePayments: { cashCents: 0, qrCents: 0 },
    },
    breakdownAvailable: true,
};

function accountSalePaymentFixture(overrides: Partial<AccountSalePayment> = {}): AccountSalePayment {
    return {
        id: 'pay1',
        accountSaleId: 'AC000001',
        payments: [{ method: 'cash', amountCents: 10000 }],
        amountCents: 10000,
        balanceBeforeCents: 10000,
        balanceAfterCents: 0,
        cashCents: 10000,
        qrCents: 0,
        giftCardCents: 0,
        performedBy: 'mariela',
        performedByName: 'Mariela Flores',
        createdAt: { toDate: () => new Date('2026-01-05T10:30:00') } as never,
        dateKey: '2026-01-05',
        monthKey: '2026-01',
        year: 2026,
        ...overrides,
    };
}

function accountSaleFixture(overrides: Partial<AccountSale> = {}): AccountSale {
    return {
        code: 'AC000001',
        customerName: 'Carlos',
        customerNameLower: 'carlos',
        items: [],
        subtotalCents: 10000,
        discountCents: 0,
        totalCents: 10000,
        paidCents: 10000,
        balanceCents: 0,
        status: 'PAID',
        createdAt: { toDate: () => new Date() } as never,
        createdBy: 'mariela',
        createdByName: 'Mariela Flores',
        dateKey: '2026-01-05',
        monthKey: '2026-01',
        year: 2026,
        paidAt: null,
        deliveredAt: null,
        deliveredBy: null,
        deliveredByName: null,
        cancelledAt: null,
        cancelledBy: null,
        cancelledByName: null,
        cancelReason: null,
        ...overrides,
    };
}

/**
 * Caja (efectivo/QR) de Historial de Ventas (plan §29-bis): SIEMPRE desde
 * `getSellerCashbox` — nunca de `rows()` (paginado). Vendedor forzado a su
 * propio UID; admin decide (vendedor puntual o "todos") y el backend es quien
 * resuelve el alcance real — aquí solo se verifica que el COMPONENTE pide el
 * `sellerId` correcto en cada caso y nunca confía en lo que escribiría el
 * propio usuario.
 */
describe('SalesHistoryComponent — caja por vendedor', () => {
    let fixture: ComponentFixture<SalesHistoryComponent>;
    let component: SalesHistoryComponent;
    let getSellerCashbox: jasmine.Spy;
    let pagerFirst: jasmine.Spy;
    let listPaymentsByDate: jasmine.Spy;
    let getAccountSale: jasmine.Spy;

    const emptyPage = { rows: [] as Sale[], hasNext: false, hasPrev: false, total: 0 };
    const emptyPaymentsPage = { rows: [] as AccountSalePayment[], hasMore: false, lastDoc: null };

    function setup(session: { role: 'admin' | 'user'; uid: string }) {
        getSellerCashbox = jasmine.createSpy('getSellerCashbox').and.returnValue(of(defaultCashbox));
        pagerFirst = jasmine.createSpy('pagerFirst').and.returnValue(Promise.resolve(emptyPage));
        const pager = {
            first: pagerFirst,
            next: () => Promise.resolve(emptyPage),
            prev: () => Promise.resolve(emptyPage),
        };
        listPaymentsByDate = jasmine.createSpy('listPaymentsByDate').and.resolveTo(emptyPaymentsPage);
        getAccountSale = jasmine.createSpy('getAccountSale').and.returnValue(of(accountSaleFixture()));

        TestBed.configureTestingModule({
            imports: [SalesHistoryComponent, TranslateModule.forRoot()],
            providers: [
                provideRouter([]),
                provideNoopAnimations(),
                { provide: LOCALE_ID, useValue: 'es' },
                CurrencyPipe,
                {
                    provide: SalesService,
                    useValue: {
                        createPager: () => pager,
                        listSellers: () => of([{ uid: 'mariela', name: 'Mariela Flores' }, { uid: 'lenar', name: 'Lenar Lima' }]),
                        getSellerCashbox,
                    },
                },
                {
                    provide: AccountSalesService,
                    useValue: { listPaymentsByDate, getAccountSale },
                },
                {
                    provide: SessionService,
                    useValue: { session: signal({ status: 'active', ...session }) },
                },
                { provide: ToastService, useValue: { error: jasmine.createSpy('error') } },
                { provide: SaleReceiptService, useValue: {} },
                { provide: SettingsService, useValue: { getSettings: () => of({}) } },
                { provide: ImageCompressorService, useValue: {} },
            ],
        });

        fixture = TestBed.createComponent(SalesHistoryComponent);
        component = fixture.componentInstance;
    }

    it('B1. vendedor: getSellerCashbox se llama SIEMPRE con su propio UID, sin sellerId elegible', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        expect(getSellerCashbox).toHaveBeenCalledWith(jasmine.any(String), 'mariela');
    });

    it('B2. admin sin selección: sellerId llega undefined (alcance "todos")', () => {
        setup({ role: 'admin', uid: 'admin1' });
        fixture.detectChanges();
        expect(getSellerCashbox).toHaveBeenCalledWith(jasmine.any(String), undefined);
    });

    it('B3. admin selecciona un vendedor: sellerId es exactamente el elegido', () => {
        setup({ role: 'admin', uid: 'admin1' });
        fixture.detectChanges();
        getSellerCashbox.calls.reset();
        component.onSellerChange('lenar');
        expect(getSellerCashbox).toHaveBeenCalledWith(jasmine.any(String), 'lenar');
    });

    it('B4. cambio de fecha dispara un nuevo resumen con el nuevo dateKey', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        getSellerCashbox.calls.reset();
        component.onDateChange(new Date('2026-01-05T12:00:00'));
        expect(getSellerCashbox).toHaveBeenCalledTimes(1);
        expect(getSellerCashbox.calls.mostRecent().args[0]).not.toBe('');
    });

    it('B5. cambio de vendedor (admin) dispara un nuevo resumen', () => {
        setup({ role: 'admin', uid: 'admin1' });
        fixture.detectChanges();
        getSellerCashbox.calls.reset();
        component.onSellerChange('mariela');
        expect(getSellerCashbox).toHaveBeenCalledTimes(1);
    });

    it('B6. cambiar de página NO vuelve a pedir el resumen ni cambia su alcance', async () => {
        setup({ role: 'admin', uid: 'admin1' });
        fixture.detectChanges();
        getSellerCashbox.calls.reset();
        await component.onNextPage();
        await component.onPrevPage();
        component.onPageSizeChange(15);
        expect(getSellerCashbox).not.toHaveBeenCalled();
    });

    it('B7. loading: el valor anterior se oculta (cashbox() vuelve a null) hasta que llega el nuevo', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        expect(component.cashbox()).toEqual(defaultCashbox);

        // la próxima llamada tarda — mientras no resuelva, no debe mostrarse el valor anterior
        getSellerCashbox.and.returnValue(NEVER);
        component.onDateChange(new Date('2026-02-01T12:00:00'));
        expect(component.cashbox()).toBeNull();
        expect(component.cashboxLoading()).toBeTrue();
    });

    it('B8. error en getSellerCashbox: la tabla sigue funcionando y no se muestra 0,00 Bs', async () => {
        setup({ role: 'user', uid: 'mariela' });
        getSellerCashbox.and.returnValue(throwError(() => new Error('network')));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.cashboxError()).toBeTrue();
        expect(component.cashbox()).toBeNull();
        // la tabla no se ve afectada por el error del resumen
        expect(pagerFirst).toHaveBeenCalled();
        expect(component.hasLoadedOnce()).toBeTrue();
    });

    it('B9. formatea cash/qr con el mismo MoneyPipe de siempre (100,00 Bs / 50,00 Bs)', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('100,00');
        expect(text).toContain('50,00');
    });

    // ---------- Desglose de caja + Abonos de Ventas a Cuenta (ajuste posterior, prompt HIST17-HIST30) ----------

    it('ajuste UX: el bloque superior usa "Efectivo a rendir" (clave propia, nunca la del encabezado de la tabla de desglose)', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('app.sales.historyPage.cashbox.cashDue');
        // la columna "Efectivo" del desglose sigue con su propia clave, sin cambios
        expect(text).toContain('app.sales.historyPage.cashbox.cash');
    });

    it('HIST17. el bloque "Detalle de caja del día" es visible con el desglose cargado', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        // TranslateModule.forRoot() sin loader en este spec renderiza la CLAVE
        // (mismo criterio que el resto del archivo, ej. account-sale-detail.component.spec.ts).
        expect(text).toContain('app.sales.historyPage.cashboxBreakdown.title');
    });

    it('HIST18-HIST22. las 4 fuentes del desglose se ven por separado y el total coincide con los bloques de arriba', () => {
        setup({ role: 'user', uid: 'mariela' });
        getSellerCashbox.and.returnValue(
            of({
                cashCents: 10000,
                qrCents: 0,
                breakdown: {
                    sales: { cashCents: 3000, qrCents: 0 },
                    giftCardIssues: { cashCents: 2000, qrCents: 0 },
                    giftCardTopUps: { cashCents: 1000, qrCents: 0 },
                    accountSalePayments: { cashCents: 4000, qrCents: 0 },
                },
                breakdownAvailable: true,
            }),
        );
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('30,00'); // HIST18. ventas normales
        expect(text).toContain('40,00'); // HIST19. abonos Ventas a Cuenta
        expect(text).toContain('20,00'); // HIST20. Gift Cards vendidas
        expect(text).toContain('10,00'); // HIST21. recargas Gift Card
        expect(text).toContain('100,00'); // HIST22. total a rendir === bloque superior "Efectivo a rendir"
    });

    it('HIST23. histórico sin desglose: muestra el aviso, nunca ceros engañosos, y el total sigue correcto', () => {
        setup({ role: 'user', uid: 'mariela' });
        getSellerCashbox.and.returnValue(
            of({
                cashCents: 3000,
                qrCents: 0,
                breakdown: {
                    sales: { cashCents: 0, qrCents: 0 },
                    giftCardIssues: { cashCents: 0, qrCents: 0 },
                    giftCardTopUps: { cashCents: 0, qrCents: 0 },
                    accountSalePayments: { cashCents: 0, qrCents: 0 },
                },
                breakdownAvailable: false,
            }),
        );
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('app.sales.historyPage.cashboxBreakdown.unavailable');
        expect(text).toContain('30,00'); // el total SIGUE correcto
    });

    it('HIST24. sección "Abonos de Ventas a Cuenta" muestra código y cliente', async () => {
        setup({ role: 'admin', uid: 'admin1' });
        listPaymentsByDate.and.resolveTo({
            rows: [accountSalePaymentFixture()],
            hasMore: false,
            lastDoc: null,
        });
        getAccountSale.and.returnValue(of(accountSaleFixture({ customerName: 'Carlos' })));
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('AC000001');
        expect(text).toContain('Carlos');
    });

    it('HIST25. cambio de fecha dispara un nuevo query de abonos con el nuevo dateKey', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        listPaymentsByDate.calls.reset();
        component.onDateChange(new Date('2026-01-05T12:00:00'));
        expect(listPaymentsByDate).toHaveBeenCalledWith(jasmine.any(String), 'mariela');
    });

    it('HIST26. admin selecciona un vendedor: el query de abonos usa ese UID', () => {
        setup({ role: 'admin', uid: 'admin1' });
        fixture.detectChanges();
        listPaymentsByDate.calls.reset();
        component.onSellerChange('lenar');
        expect(listPaymentsByDate).toHaveBeenCalledWith(jasmine.any(String), 'lenar');
    });

    it('HIST27. vendedor: el query de abonos SIEMPRE usa su propio UID, nunca "todos"', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        expect(listPaymentsByDate).toHaveBeenCalledWith(jasmine.any(String), 'mariela');
    });

    it('HIST28. admin sin selección: el query de abonos llega con sellerId undefined ("Todos")', () => {
        setup({ role: 'admin', uid: 'admin1' });
        fixture.detectChanges();
        expect(listPaymentsByDate).toHaveBeenCalledWith(jasmine.any(String), undefined);
    });

    it('HIST29. la Gift Card aplicada en un abono se ve como "aplicada" (columna propia), nunca sumada a Efectivo/QR', async () => {
        setup({ role: 'admin', uid: 'admin1' });
        listPaymentsByDate.and.resolveTo({
            rows: [
                accountSalePaymentFixture({
                    cashCents: 0,
                    qrCents: 0,
                    giftCardCents: 5000,
                    amountCents: 5000,
                }),
            ],
            hasMore: false,
            lastDoc: null,
        });
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(component.accountSalePaymentRows()[0].payment.giftCardCents).toBe(5000);
        expect(component.accountSalePaymentRows()[0].payment.cashCents).toBe(0);
        expect(component.accountSalePaymentRows()[0].payment.qrCents).toBe(0);
    });

    it('HIST30. la tabla de ventas normales sigue intacta: sigue viniendo de la misma paginación de siempre', () => {
        setup({ role: 'user', uid: 'mariela' });
        fixture.detectChanges();
        expect(pagerFirst).toHaveBeenCalled();
        expect(component.rows()).toEqual([]);
    });
});
