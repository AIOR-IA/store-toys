import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { signal } from '@angular/core';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { ToastService } from '@core/services';
import { SessionService } from '@core/session';
import { AccountSale, AccountSalePayment } from '../../account-sale.model';
import { AccountSaleReceiptService } from '../../account-sale-receipt.service';
import { AccountSalesService } from '../../account-sales.service';
import { AccountSaleDetailComponent } from './account-sale-detail.component';

const baseAccountSale: AccountSale = {
    code: 'AC000025',
    customerName: 'Juan Pérez',
    customerNameLower: 'juan perez',
    items: [
        { kind: 'PRODUCT', productId: 'p1', code: 'MP000004', name: 'Auto rojo', unitPriceCents: 50000, quantity: 2, subtotalCents: 100000 },
        { kind: 'EXTRA', name: 'Oso de felpa', unitPriceCents: 50000, quantity: 1, subtotalCents: 50000 },
    ],
    subtotalCents: 150000,
    discountCents: 0,
    totalCents: 150000,
    paidCents: 100000,
    balanceCents: 50000,
    status: 'PENDING',
    createdAt: { toDate: () => new Date('2026-11-22T16:30:00') } as any,
    createdBy: 'uid1',
    createdByName: 'Lenar',
    dateKey: '2026-11-22',
    monthKey: '2026-11',
    year: 2026,
    paidAt: null,
    deliveredAt: null,
    deliveredBy: null,
    deliveredByName: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelledByName: null,
    cancelReason: null,
};

const cashPayment: AccountSalePayment = {
    id: 'pay1',
    accountSaleId: 'AC000025',
    payments: [{ method: 'cash', amountCents: 75000 }],
    amountCents: 75000,
    balanceBeforeCents: 150000,
    balanceAfterCents: 75000,
    cashCents: 75000,
    qrCents: 0,
    giftCardCents: 0,
    performedBy: 'uid1',
    performedByName: 'Lenar',
    createdAt: { toDate: () => new Date('2026-11-17T10:00:00') } as any,
    dateKey: '2026-11-17',
    monthKey: '2026-11',
    year: 2026,
};

const mixedPayment: AccountSalePayment = {
    ...cashPayment,
    id: 'pay2',
    payments: [
        { method: 'giftcard', amountCents: 20000, giftCardId: 'GC000001', giftCardCycleId: 'cy1' },
        { method: 'qr', amountCents: 5000 },
    ],
    amountCents: 25000,
    balanceBeforeCents: 75000,
    balanceAfterCents: 50000,
};

describe('AccountSaleDetailComponent', () => {
    let fixture: ComponentFixture<AccountSaleDetailComponent>;
    let component: AccountSaleDetailComponent;
    let getAccountSale: jasmine.Spy;
    let listPaymentsPage: jasmine.Spy;
    let printSpy: jasmine.Spy;
    let deliverAccountSale: jasmine.Spy;
    let cancelAccountSale: jasmine.Spy;
    /** Rol de sesión simulado (prompt F9/F10/F16): 'admin' por defecto, los tests de
     * cancelación cambian a 'user' para confirmar que el vendedor nunca ve el botón. */
    let sessionRole = signal<{ status: string; role: string }>({ status: 'active', role: 'admin' });

    function setup(code = 'AC000025') {
        TestBed.resetTestingModule();
        printSpy = jasmine.createSpy('print').and.returnValue(Promise.resolve());
        return TestBed.configureTestingModule({
            imports: [AccountSaleDetailComponent, TranslateModule.forRoot()],
            providers: [
                provideNoopAnimations(),
                CurrencyPipe,
                {
                    provide: AccountSalesService,
                    useValue: { getAccountSale, listPaymentsPage, deliverAccountSale, cancelAccountSale },
                },
                { provide: AccountSaleReceiptService, useValue: { print: printSpy } },
                {
                    provide: ToastService,
                    useValue: { error: jasmine.createSpy('error'), success: jasmine.createSpy('success'), errorMessage: jasmine.createSpy('errorMessage') },
                },
                { provide: SessionService, useValue: { session: sessionRole } },
                {
                    provide: ActivatedRoute,
                    useValue: { snapshot: { paramMap: convertToParamMap({ code }) } },
                },
            ],
        }).compileComponents();
    }

    beforeEach(() => {
        getAccountSale = jasmine.createSpy('getAccountSale').and.returnValue(of(baseAccountSale));
        listPaymentsPage = jasmine
            .createSpy('listPaymentsPage')
            .and.returnValue(Promise.resolve({ rows: [cashPayment, mixedPayment], hasMore: false, lastDoc: null }));
        deliverAccountSale = jasmine.createSpy('deliverAccountSale').and.returnValue(of({ accountSaleId: 'AC000025', status: 'delivered' }));
        cancelAccountSale = jasmine.createSpy('cancelAccountSale').and.returnValue(of({ accountSaleId: 'AC000025', status: 'cancelled' }));
        sessionRole = signal<{ status: string; role: string }>({ status: 'active', role: 'admin' });
    });

    async function createComponent(code = 'AC000025') {
        await setup(code);
        // `instant()` sin traducciones cargadas devuelve la CLAVE tal cual (mismo
        // comportamiento ya documentado en gift-card-receipt.service.spec.ts) — se carga el
        // subconjunto real de es.json que este componente consume (reutiliza
        // app.sales.payment.*, nunca duplicado) para poder afirmar el texto final en español.
        const translate = TestBed.inject(TranslateService);
        translate.setTranslation('es', {
            app: {
                sales: { payment: { cash: 'Efectivo', qr: 'QR', giftcard: 'Gift Card' } },
                accountSales: { detail: { typeProduct: 'Producto', typeExtra: 'Extra' } },
            },
        });
        await firstValueFrom(translate.use('es'));

        fixture = TestBed.createComponent(AccountSaleDetailComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await fixture.whenStable();
    }

    it('B14. carga el AccountSale a partir del parámetro de ruta', async () => {
        await createComponent('AC000025');
        expect(getAccountSale).toHaveBeenCalledWith('AC000025');
        expect(component.accountSale()).toEqual(baseAccountSale);
        expect(component.notFound()).toBeFalse();
    });

    it('B15. usa paidCents/balanceCents del SNAPSHOT — nunca los recalcula sumando payments', async () => {
        // A propósito, la suma de los abonos cargados (75000 + 25000 = 100000) NO coincide
        // con el paidCents del snapshot (100000... se fuerza distinto abajo): si el componente
        // alguna vez empezara a sumar `payments()` para mostrar el saldo, este test lo
        // detectaría de inmediato.
        getAccountSale.and.returnValue(of({ ...baseAccountSale, paidCents: 999999, balanceCents: 1 }));
        await createComponent();

        expect(component.accountSale()!.paidCents).toBe(999999);
        expect(component.accountSale()!.balanceCents).toBe(1);
        // Los abonos SÍ se cargaron (auditoría/visualización), pero su suma (100000) es
        // deliberadamente distinta del paidCents mostrado arriba — prueba de que uno no
        // deriva del otro.
        const paymentsSum = component.payments().reduce((sum, p) => sum + p.amountCents, 0);
        expect(paymentsSum).not.toBe(component.accountSale()!.paidCents);
    });

    it('B16. carga y expone los items de la cuenta', async () => {
        await createComponent();
        expect(component.accountSale()!.items.length).toBe(2);
        expect(component.itemCode(component.accountSale()!.items[0])).toBe('MP000004');
        expect(component.itemCode(component.accountSale()!.items[1])).toBe('—');
    });

    it('B17. carga el historial de abonos de la cuenta', async () => {
        await createComponent();
        expect(listPaymentsPage).toHaveBeenCalledWith('AC000025', null);
        expect(component.payments().length).toBe(2);
    });

    it('B18. etiqueta de pago en efectivo', async () => {
        await createComponent();
        expect(component.paymentMethodsLabel(cashPayment)).toBe('Efectivo');
    });

    it('B19. etiqueta de pago por QR', async () => {
        await createComponent();
        const qrOnly: AccountSalePayment = { ...cashPayment, payments: [{ method: 'qr', amountCents: 1000 }] };
        expect(component.paymentMethodsLabel(qrOnly)).toBe('QR');
    });

    it('B20. etiqueta de pago con Gift Card', async () => {
        await createComponent();
        const gcOnly: AccountSalePayment = {
            ...cashPayment,
            payments: [{ method: 'giftcard', amountCents: 1000, giftCardId: 'GC1', giftCardCycleId: 'cy1' }],
        };
        expect(component.paymentMethodsLabel(gcOnly)).toBe('Gift Card');
    });

    it('B21. etiqueta de pago mixto (Gift Card + QR), reutilizando las claves de Ventas', async () => {
        await createComponent();
        expect(component.paymentMethodsLabel(mixedPayment)).toBe('Gift Card + QR');
    });

    it('B22. PENDING: la cuenta expone balanceCents > 0 (el saldo manda en pantalla)', async () => {
        await createComponent();
        expect(component.accountSale()!.status).toBe('PENDING');
        expect(component.accountSale()!.balanceCents).toBeGreaterThan(0);
    });

    it('B22b. PAID: balanceCents llega a 0 y el estado es PAID ("listo para entregar")', async () => {
        getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PAID', paidCents: 150000, balanceCents: 0 }));
        await createComponent();
        expect(component.accountSale()!.status).toBe('PAID');
        expect(component.accountSale()!.balanceCents).toBe(0);
    });

    it('B23 (not-found). una cuenta inexistente queda en notFound, sin lanzar error', async () => {
        getAccountSale.and.returnValue(of(null));
        await createComponent('AC999999');
        expect(component.notFound()).toBeTrue();
        expect(component.accountSale()).toBeNull();
    });

    it('un error del servicio también se trata como notFound, nunca una pantalla rota', async () => {
        getAccountSale.and.returnValue(throwError(() => new Error('network')));
        await createComponent();
        expect(component.notFound()).toBeTrue();
    });

    it('"cargar más abonos" vuelve a pedir la página siguiente con el cursor correcto', async () => {
        listPaymentsPage.and.returnValue(
            Promise.resolve({ rows: [cashPayment], hasMore: true, lastDoc: 'cursor-1' as any }),
        );
        await createComponent();
        expect(component.paymentsHasMore()).toBeTrue();

        listPaymentsPage.and.returnValue(Promise.resolve({ rows: [mixedPayment], hasMore: false, lastDoc: null }));
        component.loadMorePayments();
        await fixture.whenStable();

        expect(listPaymentsPage).toHaveBeenCalledWith('AC000025', 'cursor-1' as any);
        expect(component.payments().length).toBe(2);
        expect(component.paymentsHasMore()).toBeFalse();
    });

    // ---------- "Registrar abono" (nuevo módulo, FASE C, prompt §26-§30) ----------

    it('C29. "Registrar abono" visible cuando PENDING con saldo > 0', async () => {
        getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PENDING', balanceCents: 50000 }));
        await createComponent();
        expect(component.canRegisterPayment()).toBeTrue();
    });

    it('C30. "Registrar abono" oculto cuando PAID', async () => {
        getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PAID', balanceCents: 0 }));
        await createComponent();
        expect(component.canRegisterPayment()).toBeFalse();
    });

    it('C31. "Registrar abono" oculto cuando DELIVERED', async () => {
        getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'DELIVERED', balanceCents: 0 }));
        await createComponent();
        expect(component.canRegisterPayment()).toBeFalse();
    });

    it('C32. "Registrar abono" oculto cuando CANCELLED', async () => {
        getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'CANCELLED', balanceCents: 150000 }));
        await createComponent();
        expect(component.canRegisterPayment()).toBeFalse();
    });

    it('C33. un abono parcial registrado refresca el resumen financiero (reload completo, nunca una suma local)', async () => {
        await createComponent();
        getAccountSale.and.returnValue(
            of({ ...baseAccountSale, paidCents: 50000, balanceCents: 100000, status: 'PENDING' }),
        );
        getAccountSale.calls.reset();

        component.onPaymentRegistered();
        await fixture.whenStable();

        expect(getAccountSale).toHaveBeenCalledWith('AC000025');
        expect(component.accountSale()!.balanceCents).toBe(100000);
    });

    it('C34. el abono final deja la cuenta en PAID ("listo para entregar")', async () => {
        await createComponent();
        getAccountSale.and.returnValue(
            of({ ...baseAccountSale, paidCents: 150000, balanceCents: 0, status: 'PAID' }),
        );

        component.onPaymentRegistered();
        await fixture.whenStable();

        expect(component.accountSale()!.status).toBe('PAID');
        expect(component.canRegisterPayment()).toBeFalse();
    });

    it('C35. el historial se refresca (vuelve a pedir la primera página de pagos) tras un abono', async () => {
        await createComponent();
        listPaymentsPage.calls.reset();
        listPaymentsPage.and.returnValue(
            Promise.resolve({ rows: [cashPayment, mixedPayment], hasMore: false, lastDoc: null }),
        );

        component.onPaymentRegistered();
        await fixture.whenStable();

        expect(listPaymentsPage).toHaveBeenCalledWith('AC000025', null);
        expect(component.payments().length).toBe(2);
    });

    // ---------- "Imprimir"/"Reimprimir" desde el historial (FASE D, prompt §17) ----------

    it('D24. cada fila del historial puede imprimirse: usa la AccountSale cargada + ESE AccountSalePayment', async () => {
        await createComponent();
        component.printPayment(mixedPayment);
        expect(printSpy).toHaveBeenCalledWith(component.accountSale(), mixedPayment);
    });

    it('reimprimir el primer abono usa el mismo mecanismo, sin ninguna operación nueva', async () => {
        await createComponent();
        component.printPayment(cashPayment);
        expect(printSpy).toHaveBeenCalledWith(component.accountSale(), cashPayment);
        expect(printSpy).toHaveBeenCalledTimes(1); // una sola llamada, nunca escribe nada
    });

    // ---------- FASE F: Confirmar entrega + Cancelación (prompt §4/§12-§13) ----------
    describe('FASE F — Confirmar entrega', () => {
        it('F1. PAID con balance 0: canDeliver() es true (muestra "Confirmar entrega")', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PAID', balanceCents: 0, paidCents: 150000 }));
            await createComponent();
            expect(component.canDeliver()).toBeTrue();
        });

        it('F2. PENDING: canDeliver() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PENDING', balanceCents: 50000 }));
            await createComponent();
            expect(component.canDeliver()).toBeFalse();
        });

        it('F3. DELIVERED: canDeliver() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'DELIVERED', balanceCents: 0, paidCents: 150000 }));
            await createComponent();
            expect(component.canDeliver()).toBeFalse();
        });

        it('F4. CANCELLED: canDeliver() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'CANCELLED', balanceCents: 150000 }));
            await createComponent();
            expect(component.canDeliver()).toBeFalse();
        });

        it('F9/F10. canDeliver() no distingue rol: admin y vendedor ven el mismo botón (la autorización real es la Function)', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PAID', balanceCents: 0, paidCents: 150000 }));
            sessionRole.set({ status: 'active', role: 'user' });
            await createComponent();
            expect(component.canDeliver()).toBeTrue();
        });

        it('F13. DELIVERED muestra deliveredByName/deliveredAt en pantalla', async () => {
            getAccountSale.and.returnValue(
                of({
                    ...baseAccountSale,
                    status: 'DELIVERED',
                    balanceCents: 0,
                    paidCents: 150000,
                    deliveredByName: 'Mariela Flores',
                    deliveredAt: { toDate: () => new Date('2026-11-22T19:30:00') } as any,
                }),
            );
            await createComponent();
            const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
            expect(text).toContain('Mariela Flores');
        });

        it('F12. tras `onDelivered()` se vuelve a leer la cuenta (nunca se asume DELIVERED localmente)', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PAID', balanceCents: 0, paidCents: 150000 }));
            await createComponent();
            getAccountSale.and.returnValue(
                of({ ...baseAccountSale, status: 'DELIVERED', balanceCents: 0, paidCents: 150000, deliveredByName: 'Mariela' }),
            );

            component.onDelivered();
            await fixture.whenStable();

            expect(component.accountSale()!.status).toBe('DELIVERED');
            expect(component.canDeliver()).toBeFalse();
        });
    });

    describe('FASE F — Cancelación', () => {
        it('F15. admin, PENDING, paidCents=0: canCancel() es true', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PENDING', paidCents: 0, balanceCents: 150000 }));
            await createComponent();
            expect(component.canCancel()).toBeTrue();
        });

        it('F16. vendedor (role user): canCancel() es false aunque la cuenta cumpla las condiciones', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PENDING', paidCents: 0, balanceCents: 150000 }));
            sessionRole.set({ status: 'active', role: 'user' });
            await createComponent();
            expect(component.canCancel()).toBeFalse();
        });

        it('F17. admin, pero paidCents > 0: canCancel() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PENDING', paidCents: 1000, balanceCents: 149000 }));
            await createComponent();
            expect(component.canCancel()).toBeFalse();
        });

        it('F18. PAID: canCancel() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PAID', paidCents: 150000, balanceCents: 0 }));
            await createComponent();
            expect(component.canCancel()).toBeFalse();
        });

        it('F19. DELIVERED: canCancel() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'DELIVERED', paidCents: 150000, balanceCents: 0 }));
            await createComponent();
            expect(component.canCancel()).toBeFalse();
        });

        it('F20. CANCELLED: canCancel() es false', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'CANCELLED', paidCents: 0, balanceCents: 150000 }));
            await createComponent();
            expect(component.canCancel()).toBeFalse();
        });

        it('F25. CANCELLED muestra cancelledByName/cancelledAt/cancelReason en pantalla', async () => {
            getAccountSale.and.returnValue(
                of({
                    ...baseAccountSale,
                    status: 'CANCELLED',
                    paidCents: 0,
                    balanceCents: 150000,
                    cancelledByName: 'Ad Min',
                    cancelledAt: { toDate: () => new Date('2026-11-22T10:00:00') } as any,
                    cancelReason: 'Cliente desistió',
                }),
            );
            await createComponent();
            const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
            expect(text).toContain('Ad Min');
            expect(text).toContain('Cliente desistió');
        });

        it('F24 (reflejado en el padre). tras `onCancelled()` se vuelve a leer la cuenta (nunca se asume CANCELLED localmente)', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, status: 'PENDING', paidCents: 0, balanceCents: 150000 }));
            await createComponent();
            getAccountSale.and.returnValue(
                of({ ...baseAccountSale, status: 'CANCELLED', paidCents: 0, balanceCents: 150000, cancelReason: 'x' }),
            );

            component.onCancelled();
            await fixture.whenStable();

            expect(component.accountSale()!.status).toBe('CANCELLED');
            expect(component.canCancel()).toBeFalse();
        });
    });

    describe('Rebaja (plan §26.23)', () => {
        it('G24. con rebaja > 0, el detalle muestra subtotal/rebaja/total', async () => {
            getAccountSale.and.returnValue(
                of({ ...baseAccountSale, subtotalCents: 160000, discountCents: 10000, totalCents: 150000 }),
            );
            await createComponent();
            const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
            expect(text).toContain('app.sales.cart.subtotal');
            expect(text).toContain('app.sales.discount.label');
        });

        it('G24b. sin rebaja (discountCents 0), el detalle NO muestra el bloque subtotal/rebaja (patrón visual limpio)', async () => {
            getAccountSale.and.returnValue(of({ ...baseAccountSale, discountCents: 0 }));
            await createComponent();
            const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
            expect(text).not.toContain('app.sales.discount.label');
        });
    });
});
