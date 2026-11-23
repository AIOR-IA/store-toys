import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { ToastService } from '@core/services';
import { AccountSale } from '../../account-sale.model';
import { AccountSalesService } from '../../account-sales.service';
import { ConfirmCancelAccountSaleDialogComponent } from './confirm-cancel-account-sale-dialog.component';

const pendingNoPayments: AccountSale = {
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
    paidCents: 0,
    balanceCents: 150000,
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

describe('ConfirmCancelAccountSaleDialogComponent', () => {
    let fixture: ComponentFixture<ConfirmCancelAccountSaleDialogComponent>;
    let component: ConfirmCancelAccountSaleDialogComponent;
    let cancelAccountSale: jasmine.Spy;
    let cancelledSpy: jasmine.Spy;
    let refreshSpy: jasmine.Spy;

    async function createComponent(sale: AccountSale | null = pendingNoPayments) {
        cancelAccountSale = jasmine.createSpy('cancelAccountSale').and.returnValue(of({ accountSaleId: 'AC000025', status: 'cancelled' }));

        await TestBed.configureTestingModule({
            imports: [ConfirmCancelAccountSaleDialogComponent, TranslateModule.forRoot()],
            providers: [
                provideNoopAnimations(),
                CurrencyPipe,
                { provide: AccountSalesService, useValue: { cancelAccountSale } },
                { provide: ToastService, useValue: { success: jasmine.createSpy(), error: jasmine.createSpy(), errorMessage: jasmine.createSpy() } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(ConfirmCancelAccountSaleDialogComponent);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('visible', true);
        fixture.componentRef.setInput('accountSale', sale);
        cancelledSpy = jasmine.createSpy('cancelled');
        refreshSpy = jasmine.createSpy('refresh');
        component.cancelled.subscribe(cancelledSpy);
        component.refresh.subscribe(refreshSpy);
        fixture.detectChanges();
    }

    it('F23. la confirmación muestra código, cliente, total y los productos reservados', async () => {
        await createComponent();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('AC000025');
        expect(text).toContain('Juan Pérez');
        expect(text).toContain('AUTO ROJO');
        expect(text).toContain('OSO DE FELPA');
    });

    it('F21. el motivo es obligatorio: confirm() sin motivo no llama a cancelAccountSale', async () => {
        await createComponent();
        await component.confirm();
        expect(cancelAccountSale).not.toHaveBeenCalled();
        expect(component.submitAttempted()).toBeTrue();
    });

    it('F22. el motivo se recorta (trim) antes de enviarlo', async () => {
        await createComponent();
        component.reason.set('  cliente desistió  ');
        await component.confirm();
        expect(cancelAccountSale).toHaveBeenCalledWith('AC000025', 'cliente desistió');
    });

    it('F24. éxito emite `cancelled` (el padre refresca status a CANCELLED)', async () => {
        await createComponent();
        component.reason.set('cliente desistió');
        await component.confirm();
        expect(cancelledSpy).toHaveBeenCalledTimes(1);
    });

    it('F26 (backend F43 reflejado en UI). un rechazo failed-precondition (carrera con un abono) muestra error y emite `refresh`, nunca `cancelled`', async () => {
        await createComponent();
        cancelAccountSale.and.returnValue(
            throwError(() => ({ code: 'failed-precondition', message: 'No se puede cancelar: esta cuenta ya tiene abonos registrados.' })),
        );
        component.reason.set('cliente desistió');
        await component.confirm();

        expect(component.errorMessage()).toBe('No se puede cancelar: esta cuenta ya tiene abonos registrados.');
        expect(cancelledSpy).not.toHaveBeenCalled();
        expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('canSubmit() es falso si la cuenta ya tiene abonos (paidCents > 0)', async () => {
        await createComponent({ ...pendingNoPayments, paidCents: 1000, balanceCents: 149000 });
        component.reason.set('motivo válido');
        expect(component.canSubmit()).toBeFalse();
    });

    it('canSubmit() es falso si la cuenta no está PENDING', async () => {
        await createComponent({ ...pendingNoPayments, status: 'PAID', balanceCents: 0 });
        component.reason.set('motivo válido');
        expect(component.canSubmit()).toBeFalse();
    });
});
