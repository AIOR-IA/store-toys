import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, of, throwError } from 'rxjs';
import { ToastService } from '@core/services';
import { AccountSale } from '../../account-sale.model';
import { AccountSalesService } from '../../account-sales.service';
import { ConfirmDeliverDialogComponent } from './confirm-deliver-dialog.component';

const paidSale: AccountSale = {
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
    paidCents: 150000,
    balanceCents: 0,
    status: 'PAID',
    createdAt: { toDate: () => new Date() } as any,
    createdBy: 'uid1',
    createdByName: 'Lenar',
    dateKey: '2026-11-22',
    monthKey: '2026-11',
    year: 2026,
    paidAt: { toDate: () => new Date() } as any,
    deliveredAt: null,
    deliveredBy: null,
    deliveredByName: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelledByName: null,
    cancelReason: null,
};

describe('ConfirmDeliverDialogComponent', () => {
    let fixture: ComponentFixture<ConfirmDeliverDialogComponent>;
    let component: ConfirmDeliverDialogComponent;
    let deliverAccountSale: jasmine.Spy;
    let deliveredSpy: jasmine.Spy;

    async function createComponent(sale: AccountSale | null = paidSale) {
        deliverAccountSale = jasmine.createSpy('deliverAccountSale').and.returnValue(of({ accountSaleId: 'AC000025', status: 'delivered' }));

        await TestBed.configureTestingModule({
            imports: [ConfirmDeliverDialogComponent, TranslateModule.forRoot()],
            providers: [
                provideNoopAnimations(),
                CurrencyPipe,
                { provide: AccountSalesService, useValue: { deliverAccountSale } },
                { provide: ToastService, useValue: { success: jasmine.createSpy(), error: jasmine.createSpy(), errorMessage: jasmine.createSpy() } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(ConfirmDeliverDialogComponent);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('visible', true);
        fixture.componentRef.setInput('accountSale', sale);
        deliveredSpy = jasmine.createSpy('delivered');
        component.delivered.subscribe(deliveredSpy);
        fixture.detectChanges();
    }

    it('F6. la confirmación muestra código y cliente', async () => {
        await createComponent();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('AC000025');
        expect(text).toContain('Juan Pérez');
    });

    it('F7/F8. la confirmación muestra los productos del snapshot, PRODUCT y EXTRA visibles', async () => {
        await createComponent();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('AUTO ROJO');
        expect(text).toContain('OSO DE FELPA');
        expect(text).toContain('app.accountSales.detail.typeProduct');
        expect(text).toContain('app.accountSales.detail.typeExtra');
    });

    it('F9/F10. confirm() llama deliverAccountSale (admin o vendedor, sin distinción en este diálogo — la autorización real es la Function)', async () => {
        await createComponent();
        await component.confirm();
        expect(deliverAccountSale).toHaveBeenCalledWith('AC000025');
        expect(deliveredSpy).toHaveBeenCalledTimes(1);
    });

    it('F11. doble click: `confirm()` reentrante mientras `submitting()` es true no llama dos veces', async () => {
        await createComponent();
        const subject = new Subject<{ accountSaleId: string; status: 'delivered' }>();
        deliverAccountSale.and.returnValue(subject.asObservable());

        const call1 = component.confirm();
        expect(component.submitting()).toBeTrue();
        const call2 = component.confirm(); // mientras submitting() sigue en true: debe retornar de inmediato

        subject.next({ accountSaleId: 'AC000025', status: 'delivered' });
        subject.complete();
        await Promise.all([call1, call2]);

        expect(deliverAccountSale).toHaveBeenCalledTimes(1);
    });

    it('F12/F13. éxito refresca status a DELIVERED mediante el evento `delivered` (el padre relee la cuenta)', async () => {
        await createComponent();
        await component.confirm();
        expect(deliveredSpy).toHaveBeenCalledTimes(1);
    });

    it('F14. la entrega no dispara ninguna escritura de stock desde el frontend (nunca se llama a ningún servicio de productos)', async () => {
        await createComponent();
        await component.confirm();
        // El único servicio invocado es AccountSalesService.deliverAccountSale — ningún otro mock
        // de productos existe en este TestBed, así que una escritura de stock lanzaría un error
        // de inyección si el componente intentara hacerla.
        expect(deliverAccountSale).toHaveBeenCalledTimes(1);
    });

    it('un error failed-precondition muestra el mensaje y NUNCA emite `delivered`', async () => {
        await createComponent();
        deliverAccountSale.and.returnValue(throwError(() => ({ code: 'failed-precondition', message: 'Solo se puede entregar una cuenta pagada por completo.' })));
        await component.confirm();
        expect(component.errorMessage()).toBe('Solo se puede entregar una cuenta pagada por completo.');
        expect(deliveredSpy).not.toHaveBeenCalled();
    });

    it('canConfirm() es falso si la cuenta no está PAID o tiene saldo pendiente', async () => {
        await createComponent({ ...paidSale, status: 'PENDING', balanceCents: 5000 });
        expect(component.canConfirm()).toBeFalse();
    });
});
