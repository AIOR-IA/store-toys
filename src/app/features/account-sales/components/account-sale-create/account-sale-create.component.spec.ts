import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { ToastService } from '@core/services';
import { Product } from '../../../products/product.model';
import { ProductsService } from '../../../products/products.service';
import { GiftCardsService } from '../../../gift-cards/gift-cards.service';
import { SALE_DISCOUNT_OPTIONS_CENTS } from '../../../sales/sale-discount.const';
import { AccountSale, AccountSalePayment } from '../../account-sale.model';
import { AccountSaleReceiptService } from '../../account-sale-receipt.service';
import { AccountSalesService } from '../../account-sales.service';
import { AccountSaleCreateComponent } from './account-sale-create.component';

const product = (overrides: Partial<Product> = {}): Product =>
    ({
        id: 'p1',
        name: 'Auto rojo',
        priceCents: 10000,
        stock: 10,
        code: 'MP000001',
        isActive: true,
        ...overrides,
    }) as Product;

const fullAccountSale = (code: string, totalCents: number): AccountSale =>
    ({
        code,
        customerName: 'Juan Pérez',
        customerNameLower: 'juan perez',
        items: [{ kind: 'PRODUCT', productId: 'p1', code: 'MP000001', name: 'Auto rojo', unitPriceCents: 10000, quantity: 1, subtotalCents: 10000 }],
        subtotalCents: totalCents,
        totalCents,
        paidCents: 0,
        balanceCents: totalCents,
        status: 'PENDING',
        createdAt: { toDate: () => new Date() } as any,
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
    }) as AccountSale;

const fullPayment = (id: string, accountSaleId: string): AccountSalePayment =>
    ({
        id,
        accountSaleId,
        payments: [{ method: 'cash', amountCents: 5000 }],
        amountCents: 5000,
        balanceBeforeCents: 10000,
        balanceAfterCents: 5000,
        cashCents: 5000,
        qrCents: 0,
        giftCardCents: 0,
        performedBy: 'uid1',
        performedByName: 'Lenar',
        createdAt: { toDate: () => new Date() } as any,
        dateKey: '2026-11-22',
        monthKey: '2026-11',
        year: 2026,
    }) as AccountSalePayment;

describe('AccountSaleCreateComponent', () => {
    let fixture: ComponentFixture<AccountSaleCreateComponent>;
    let component: AccountSaleCreateComponent;
    let lookupByCode: jasmine.Spy;
    let generateAccountSaleRequestId: jasmine.Spy;
    let generateAccountPaymentId: jasmine.Spy;
    let createAccountSale: jasmine.Spy;
    let registerAccountPayment: jasmine.Spy;
    let getAccountSale: jasmine.Spy;
    let getPayment: jasmine.Spy;
    let receiptPrint: jasmine.Spy;
    let router: Router;

    let requestIdSeq = 0;
    let paymentIdSeq = 0;

    async function createComponent() {
        requestIdSeq = 0;
        paymentIdSeq = 0;
        lookupByCode = jasmine.createSpy('lookupByCode').and.returnValue(of(product()));
        generateAccountSaleRequestId = jasmine
            .createSpy('generateAccountSaleRequestId')
            .and.callFake(() => `req-${++requestIdSeq}`);
        generateAccountPaymentId = jasmine
            .createSpy('generateAccountPaymentId')
            .and.callFake(() => `pay-${++paymentIdSeq}`);
        createAccountSale = jasmine
            .createSpy('createAccountSale')
            .and.returnValue(of({ code: 'AC000025', totalCents: 10000 }));
        registerAccountPayment = jasmine
            .createSpy('registerAccountPayment')
            .and.returnValue(of({ accountSaleId: 'AC000025', status: 'PENDING', paidCents: 5000, balanceCents: 5000, amountCents: 5000 }));
        getAccountSale = jasmine.createSpy('getAccountSale').and.callFake((code: string) => of(fullAccountSale(code, 10000)));
        getPayment = jasmine.createSpy('getPayment').and.callFake((id: string) => of(fullPayment(id, 'AC000025')));

        await TestBed.configureTestingModule({
            imports: [AccountSaleCreateComponent, TranslateModule.forRoot()],
            providers: [
                provideRouter([]),
                provideNoopAnimations(),
                CurrencyPipe,
                { provide: ProductsService, useValue: { lookupByCode } },
                { provide: GiftCardsService, useValue: { lookupByCode: jasmine.createSpy().and.returnValue(of(null)) } },
                {
                    provide: AccountSalesService,
                    useValue: {
                        generateAccountSaleRequestId,
                        generateAccountPaymentId,
                        createAccountSale,
                        registerAccountPayment,
                        getAccountSale,
                        getPayment,
                    },
                },
                { provide: AccountSaleReceiptService, useValue: { print: (receiptPrint = jasmine.createSpy('print').and.returnValue(Promise.resolve())) } },
                { provide: ToastService, useValue: { success: jasmine.createSpy(), error: jasmine.createSpy(), errorMessage: jasmine.createSpy(), info: jasmine.createSpy() } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(AccountSaleCreateComponent);
        component = fixture.componentInstance;
        router = TestBed.inject(Router);
        spyOn(router, 'navigate').and.returnValue(Promise.resolve(true));
        fixture.detectChanges();
    }

    /** Cliente + 1 producto (Bs 100) + primer abono exacto en efectivo (Bs 50) — listo para confirmar. */
    function setupValidState(firstPaymentBs = 50): void {
        component.customerName.set('Juan Pérez');
        component.scanCode.set('MP000001');
        component.onScanCode();
        component.firstPaymentBs.set(firstPaymentBs);
        fixture.detectChanges();
        component.paymentControls!.setPaymentMethod('cash');
        component.paymentControls!.cashReceivedBs.set(firstPaymentBs);
    }

    it('C1. cliente requerido: sin nombre, no se puede enviar', async () => {
        await createComponent();
        setupValidState();
        component.customerName.set('');
        expect(component.customerNameValid()).toBeFalse();
        expect(component.canSubmit()).toBeFalse();
    });

    it('C2. carrito requerido: sin productos/extras, no se puede enviar', async () => {
        await createComponent();
        component.customerName.set('Juan Pérez');
        expect(component.cartValid()).toBeFalse();
        expect(component.canSubmit()).toBeFalse();
    });

    it('C3. PRODUCT se agrega por código escaneado', async () => {
        await createComponent();
        component.scanCode.set('MP000001');
        component.onScanCode();
        expect(lookupByCode).toHaveBeenCalledWith('MP000001');
        expect(component.cartLines().length).toBe(1);
        expect(component.cartLines()[0]).toEqual(
            jasmine.objectContaining({ kind: 'PRODUCT', productId: 'p1', quantity: 1 }),
        );
    });

    it('C4. cantidad: incrementar y decrementar funcionan; decrementar a 0 quita la línea', async () => {
        await createComponent();
        component.scanCode.set('MP000001');
        component.onScanCode();
        const line = component.cartLines()[0];
        component.incrementQty(line);
        expect(component.cartLines()[0].quantity).toBe(2);
        component.decrementQty(component.cartLines()[0]);
        component.decrementQty(component.cartLines()[0]);
        expect(component.cartLines().length).toBe(0);
    });

    it('C5. eliminar item quita la línea del carrito', async () => {
        await createComponent();
        component.scanCode.set('MP000001');
        component.onScanCode();
        component.removeLine(component.cartLines()[0]);
        expect(component.cartLines().length).toBe(0);
    });

    it('C6. Extra se agrega vía AddExtraDialogComponent (onExtraAdded)', async () => {
        await createComponent();
        component.onExtraAdded({ name: 'Oso de felpa', unitPriceCents: 30000, quantity: 1 });
        expect(component.cartLines().length).toBe(1);
        expect(component.cartLines()[0]).toEqual(jasmine.objectContaining({ kind: 'EXTRA', name: 'Oso de felpa' }));
    });

    it('C7. PRODUCT + EXTRA coexisten en el mismo carrito', async () => {
        await createComponent();
        component.scanCode.set('MP000001');
        component.onScanCode();
        component.onExtraAdded({ name: 'Oso de felpa', unitPriceCents: 30000, quantity: 1 });
        expect(component.cartLines().length).toBe(2);
        expect(component.cartLines().map((l) => l.kind)).toEqual(['PRODUCT', 'EXTRA']);
    });

    it('C8. total correcto: suma PRODUCT + EXTRA', async () => {
        await createComponent();
        component.scanCode.set('MP000001'); // 10000 cents
        component.onScanCode();
        component.incrementQty(component.cartLines()[0]); // x2 => 20000
        component.onExtraAdded({ name: 'Oso de felpa', unitPriceCents: 30000, quantity: 1 }); // +30000
        expect(component.totalCents()).toBe(50000);
    });

    it('C9. primer abono requerido: vacío/0 bloquea el envío', async () => {
        await createComponent();
        component.customerName.set('Juan Pérez');
        component.scanCode.set('MP000001');
        component.onScanCode();
        expect(component.firstPaymentValid()).toBeFalse();
        expect(component.canSubmit()).toBeFalse();
    });

    it('C10. abono mayor al total de la cuenta queda bloqueado', async () => {
        await createComponent();
        component.customerName.set('Juan Pérez');
        component.scanCode.set('MP000001'); // total 10000 (Bs 100)
        component.onScanCode();
        component.firstPaymentBs.set(150); // Bs 150 > Bs 100
        expect(component.firstPaymentValid()).toBeFalse();
    });

    it('C11. create usa un accountSaleRequestId generado por el servicio', async () => {
        await createComponent();
        setupValidState();
        await component.confirm();
        expect(generateAccountSaleRequestId).toHaveBeenCalledTimes(1);
        expect(createAccountSale).toHaveBeenCalledWith(
            jasmine.objectContaining({ accountSaleRequestId: 'req-1', customerName: 'Juan Pérez' }),
        );
    });

    it('C12. un reintento tras un fallo de create conserva el MISMO accountSaleRequestId', async () => {
        await createComponent();
        createAccountSale.and.returnValue(throwError(() => ({ code: 'unavailable' })));
        setupValidState();

        await component.confirm();
        expect(createAccountSale).toHaveBeenCalledTimes(1);
        expect(generateAccountSaleRequestId).toHaveBeenCalledTimes(1);

        createAccountSale.and.returnValue(of({ code: 'AC000025', totalCents: 10000 }));
        await component.confirm();

        expect(generateAccountSaleRequestId).toHaveBeenCalledTimes(1); // nunca un segundo id
        expect(createAccountSale.calls.argsFor(0)[0].accountSaleRequestId).toBe('req-1');
        expect(createAccountSale.calls.argsFor(1)[0].accountSaleRequestId).toBe('req-1');
    });

    it('C13. el primer abono usa el CÓDIGO que devolvió el servidor; "Ver detalle" navega a ESE código', async () => {
        await createComponent();
        createAccountSale.and.returnValue(of({ code: 'AC999999', totalCents: 10000 }));
        setupValidState();

        await component.confirm();

        expect(registerAccountPayment).toHaveBeenCalledWith(
            jasmine.objectContaining({ accountSaleId: 'AC999999' }),
        );
        // La navegación NUNCA es automática (prompt Fase D §18): solo ocurre si el usuario pide "Ver detalle".
        expect(router.navigate).not.toHaveBeenCalled();
        component.goToDetail();
        expect(router.navigate).toHaveBeenCalledWith(['/ventas-a-cuenta', 'AC999999']);
    });

    it('C14. si el primer abono falla, la cuenta NUNCA se vuelve a crear en el reintento', async () => {
        await createComponent();
        registerAccountPayment.and.returnValue(throwError(() => ({ code: 'unavailable' })));
        setupValidState();

        await component.confirm();
        expect(createAccountSale).toHaveBeenCalledTimes(1);
        expect(component.createdAccountSale()).toEqual({ code: 'AC000025', totalCents: 10000 });

        registerAccountPayment.and.returnValue(
            of({ accountSaleId: 'AC000025', status: 'PENDING', paidCents: 5000, balanceCents: 5000, amountCents: 5000 }),
        );
        await component.confirm();

        expect(createAccountSale).toHaveBeenCalledTimes(1); // nunca una segunda vez
    });

    it('C15. el reintento del primer abono reutiliza el MISMO accountPaymentId', async () => {
        await createComponent();
        registerAccountPayment.and.returnValue(throwError(() => ({ code: 'unavailable' })));
        setupValidState();

        await component.confirm();
        expect(generateAccountPaymentId).toHaveBeenCalledTimes(1);

        registerAccountPayment.and.returnValue(
            of({ accountSaleId: 'AC000025', status: 'PENDING', paidCents: 5000, balanceCents: 5000, amountCents: 5000 }),
        );
        await component.confirm();

        expect(generateAccountPaymentId).toHaveBeenCalledTimes(1); // nunca un segundo id
        expect(registerAccountPayment.calls.argsFor(0)[0].accountPaymentId).toBe('pay-1');
        expect(registerAccountPayment.calls.argsFor(1)[0].accountPaymentId).toBe('pay-1');
    });

    it('D25. createAccountSale OK + registerAccountPayment FAIL → NUNCA se genera un recibo', async () => {
        await createComponent();
        registerAccountPayment.and.returnValue(throwError(() => ({ code: 'unavailable' })));
        setupValidState();

        await component.confirm();

        expect(component.createdAccountSale()).not.toBeNull(); // la cuenta SÍ existe
        expect(component.successfulPayment()).toBeNull(); // pero no hay recibo que ofrecer
        expect(receiptPrint).not.toHaveBeenCalled();
        expect(getAccountSale).not.toHaveBeenCalled(); // nunca se intenta releer para imprimir
        expect(getPayment).not.toHaveBeenCalled();
    });

    it('D18 (vía creación). el primer recibo solo se habilita tras el éxito COMPLETO (create + primer abono)', async () => {
        await createComponent();
        setupValidState();
        await component.confirm();

        expect(component.successfulPayment()).not.toBeNull();
        await component.printReceipt();
        expect(receiptPrint).toHaveBeenCalledTimes(1);
    });

    // ---------- Rebaja/descuento en Ventas a Cuenta (plan §26.23) ----------
    describe('Rebaja (prompt G13-G22)', () => {
        it('G13. el selector de rebaja está visible en la pantalla', async () => {
            await createComponent();
            const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
            expect(text).toContain('app.sales.discount.label');
        });

        it('G14. valor por defecto: Sin rebaja (discountCents 0)', async () => {
            await createComponent();
            expect(component.discountCents()).toBe(0);
            expect(component.appliedDiscountCents()).toBe(0);
        });

        it('G15. mismas opciones que Ventas (SALE_DISCOUNT_OPTIONS_CENTS, sin lista propia)', async () => {
            await createComponent();
            component.scanCode.set('MP000001');
            component.onScanCode();
            expect(component.discountOptions().map((o) => o.value)).toEqual([...SALE_DISCOUNT_OPTIONS_CENTS]);
        });

        it('G16/G17/G18. subtotal, rebaja aplicada y total descontado correctos', async () => {
            await createComponent();
            component.scanCode.set('MP000001'); // 10000 cents
            component.onScanCode();
            component.incrementQty(component.cartLines()[0]); // x2 => subtotal 20000

            component.onDiscountChange(1000);

            expect(component.subtotalCents()).toBe(20000); // G16
            expect(component.appliedDiscountCents()).toBe(1000); // G17
            expect(component.totalCents()).toBe(19000); // G18
        });

        it('G19. cambiar el carrito recalcula subtotal/total', async () => {
            await createComponent();
            component.scanCode.set('MP000001');
            component.onScanCode();
            component.incrementQty(component.cartLines()[0]); // subtotal 20000
            component.onDiscountChange(1000);
            expect(component.totalCents()).toBe(19000);

            component.incrementQty(component.cartLines()[0]); // subtotal 30000
            expect(component.subtotalCents()).toBe(30000);
            expect(component.totalCents()).toBe(29000); // la misma rebaja sigue aplicando
        });

        it('G20. una rebaja que deja de caber en el nuevo subtotal se resetea a 0 y avisa (mismo patrón que el POS)', async () => {
            await createComponent();
            component.scanCode.set('MP000001');
            component.onScanCode();
            component.incrementQty(component.cartLines()[0]); // subtotal 20000
            component.onDiscountChange(3000); // Bs 30, válida sobre 20000
            fixture.detectChanges();
            expect(component.appliedDiscountCents()).toBe(3000);

            component.decrementQty(component.cartLines()[0]); // subtotal 10000: 3000 ya no aplica (no < 10000? sí < 10000 en realidad)
            component.decrementQty(component.cartLines()[0]); // subtotal 0 (carrito vacío): la rebaja ya no puede caber
            fixture.detectChanges();

            expect(component.discountCents()).toBe(0);
            const toast = TestBed.inject(ToastService) as unknown as { info: jasmine.Spy };
            expect(toast.info).toHaveBeenCalledWith('app.sales.discount.resetByCart');
        });

        it('G21. el primer abono máximo usa el TOTAL descontado, nunca el subtotal', async () => {
            await createComponent();
            component.customerName.set('Juan Pérez');
            component.scanCode.set('MP000001');
            component.onScanCode();
            component.incrementQty(component.cartLines()[0]); // subtotal 20000
            component.onDiscountChange(1000); // total 19000

            component.firstPaymentBs.set(195); // Bs 195 > Bs 190 (total descontado)
            expect(component.firstPaymentValid()).toBeFalse();

            component.firstPaymentBs.set(190); // exacto al total descontado
            expect(component.firstPaymentValid()).toBeTrue();
        });

        it('G22. el payload de createAccountSale envía discountCents (la rebaja APLICADA, nunca la elegida si ya no cabe)', async () => {
            await createComponent();
            component.scanCode.set('MP000001');
            component.onScanCode();
            component.incrementQty(component.cartLines()[0]); // subtotal 20000
            component.onDiscountChange(1000);
            component.customerName.set('Juan Pérez');
            component.firstPaymentBs.set(190);
            fixture.detectChanges();
            component.paymentControls!.setPaymentMethod('cash');
            component.paymentControls!.cashReceivedBs.set(190);

            await component.confirm();

            expect(createAccountSale).toHaveBeenCalledWith(jasmine.objectContaining({ discountCents: 1000 }));
        });

        it('G22b. sin rebaja elegida, el payload envía discountCents: 0', async () => {
            await createComponent();
            setupValidState();
            await component.confirm();
            expect(createAccountSale).toHaveBeenCalledWith(jasmine.objectContaining({ discountCents: 0 }));
        });
    });
});
