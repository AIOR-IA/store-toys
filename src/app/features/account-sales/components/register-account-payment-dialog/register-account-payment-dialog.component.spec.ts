import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { ToastService } from '@core/services';
import { GiftCardsService } from '../../../gift-cards/gift-cards.service';
import { AccountSale, AccountSalePayment } from '../../account-sale.model';
import { AccountSaleReceiptService } from '../../account-sale-receipt.service';
import { AccountSalesService } from '../../account-sales.service';
import { RegisterAccountPaymentDialogComponent } from './register-account-payment-dialog.component';

const sale: AccountSale = {
    code: 'AC000025',
    customerName: 'Juan Pérez',
    customerNameLower: 'juan perez',
    items: [],
    subtotalCents: 150000,
    discountCents: 0,
    totalCents: 150000,
    paidCents: 100000,
    balanceCents: 50000,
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
};

describe('RegisterAccountPaymentDialogComponent', () => {
    let fixture: ComponentFixture<RegisterAccountPaymentDialogComponent>;
    let component: RegisterAccountPaymentDialogComponent;
    let generateAccountPaymentId: jasmine.Spy;
    let registerAccountPayment: jasmine.Spy;
    let getPayment: jasmine.Spy;
    let printSpy: jasmine.Spy;
    let registeredSpy: jasmine.Spy;
    let paymentIdSeq = 0;

    const fullPayment = (id: string): AccountSalePayment =>
        ({
            id,
            accountSaleId: 'AC000025',
            payments: [{ method: 'cash', amountCents: 20000 }],
            amountCents: 20000,
            balanceBeforeCents: 50000,
            balanceAfterCents: 30000,
            cashCents: 20000,
            qrCents: 0,
            giftCardCents: 0,
            performedBy: 'uid1',
            performedByName: 'Lenar',
            createdAt: { toDate: () => new Date() } as any,
            dateKey: '2026-11-22',
            monthKey: '2026-11',
            year: 2026,
        }) as AccountSalePayment;

    async function createComponent() {
        paymentIdSeq = 0;
        generateAccountPaymentId = jasmine.createSpy('generateAccountPaymentId').and.callFake(() => `pay-${++paymentIdSeq}`);
        registerAccountPayment = jasmine
            .createSpy('registerAccountPayment')
            .and.returnValue(of({ accountSaleId: 'AC000025', status: 'PENDING', paidCents: 20000, balanceCents: 30000, amountCents: 20000 }));
        getPayment = jasmine.createSpy('getPayment').and.callFake((id: string) => of(fullPayment(id)));
        printSpy = jasmine.createSpy('print').and.returnValue(Promise.resolve());

        await TestBed.configureTestingModule({
            imports: [RegisterAccountPaymentDialogComponent, TranslateModule.forRoot()],
            providers: [
                provideNoopAnimations(),
                CurrencyPipe,
                { provide: GiftCardsService, useValue: { lookupByCode: jasmine.createSpy().and.returnValue(of(null)) } },
                { provide: AccountSalesService, useValue: { generateAccountPaymentId, registerAccountPayment, getPayment } },
                { provide: AccountSaleReceiptService, useValue: { print: printSpy } },
                { provide: ToastService, useValue: { success: jasmine.createSpy(), error: jasmine.createSpy(), errorMessage: jasmine.createSpy() } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(RegisterAccountPaymentDialogComponent);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('visible', true);
        fixture.componentRef.setInput('accountSale', sale);
        registeredSpy = jasmine.createSpy('registered');
        component.registered.subscribe(registeredSpy);
        fixture.detectChanges();
    }

    function setupValidAbono(amountBs = 200): void {
        component.amountBs.set(amountBs);
        fixture.detectChanges();
        component.paymentControls!.setPaymentMethod('cash');
        component.paymentControls!.cashReceivedBs.set(amountBs);
    }

    it('monto > saldo pendiente queda bloqueado', async () => {
        await createComponent();
        component.amountBs.set(600); // saldo es 500
        expect(component.amountValid()).toBeFalse();
    });

    it('C36. una intención nueva (primera llamada) genera un accountPaymentId nuevo', async () => {
        await createComponent();
        setupValidAbono();
        await component.confirm();
        expect(generateAccountPaymentId).toHaveBeenCalledTimes(1);
        expect(registerAccountPayment).toHaveBeenCalledWith(jasmine.objectContaining({ accountPaymentId: 'pay-1' }));
    });

    it('C37. un reintento DENTRO de la misma apertura del diálogo conserva el MISMO accountPaymentId', async () => {
        await createComponent();
        registerAccountPayment.and.returnValue(throwError(() => ({ code: 'unavailable' })));
        setupValidAbono();

        await component.confirm();
        expect(generateAccountPaymentId).toHaveBeenCalledTimes(1);

        registerAccountPayment.and.returnValue(
            of({ accountSaleId: 'AC000025', status: 'PENDING', paidCents: 20000, balanceCents: 30000, amountCents: 20000 }),
        );
        await component.confirm();

        expect(generateAccountPaymentId).toHaveBeenCalledTimes(1); // nunca un segundo id
        expect(registerAccountPayment.calls.argsFor(0)[0].accountPaymentId).toBe('pay-1');
        expect(registerAccountPayment.calls.argsFor(1)[0].accountPaymentId).toBe('pay-1');
    });

    it('reabrir el diálogo (nueva intención) después de un éxito + cierre pide un accountPaymentId NUEVO', async () => {
        await createComponent();
        setupValidAbono();
        await component.confirm(); // éxito → queda en el estado de éxito (NO se cierra solo)
        expect(component.successfulPayment()).not.toBeNull();
        component.close(); // el usuario cierra manualmente → resetForm()

        TestBed.resetTestingModule();
        await createComponent(); // simula reabrir: instancia nueva, mismo criterio
        setupValidAbono();
        await component.confirm();
        expect(generateAccountPaymentId).toHaveBeenCalledTimes(1); // de ESTA apertura, no acumulado con la anterior
    });

    it('C38. un intento fallido NUNCA emite `registered` — el detalle no refresca su historial con nada que no haya pasado', async () => {
        await createComponent();
        registerAccountPayment.and.returnValue(throwError(() => ({ code: 'failed-precondition', message: 'El monto abonado supera el saldo pendiente de la cuenta.' })));
        setupValidAbono();

        await component.confirm();

        expect(registeredSpy).not.toHaveBeenCalled();
        expect(component.errorMessage()).toBe('El monto abonado supera el saldo pendiente de la cuenta.');
    });

    it('un intento exitoso emite `registered` exactamente una vez y NO cierra el diálogo solo (prompt §19: ofrece imprimir primero)', async () => {
        await createComponent();
        setupValidAbono();
        await component.confirm();

        expect(registeredSpy).toHaveBeenCalledTimes(1);
        expect(component.successfulPayment()).not.toBeNull();
    });

    it('D26. tras un abono exitoso, "Imprimir comprobante" usa el AccountSalePayment YA PERSISTIDO (relectura por ID)', async () => {
        await createComponent();
        setupValidAbono();
        await component.confirm();

        await component.printReceipt();

        expect(getPayment).toHaveBeenCalledWith('pay-1');
        expect(printSpy).toHaveBeenCalledTimes(1);
        expect(printSpy.calls.mostRecent().args[0]).toBe(sale);
        expect(printSpy.calls.mostRecent().args[1].id).toBe('pay-1');
        expect(printSpy.calls.mostRecent().args[1].amountCents).toBe(20000);
    });

    it('D20/D27. el abono registrado permite imprimir inmediatamente, sin tener que buscarlo de nuevo', async () => {
        await createComponent();
        setupValidAbono();
        await component.confirm();

        expect(component.successfulPayment()?.id).toBe('pay-1');
    });
});
