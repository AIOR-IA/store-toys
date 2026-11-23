import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ToastService } from '@core/services';
import { GiftCard } from '../../../gift-cards/gift-card.model';
import { GiftCardsService } from '../../../gift-cards/gift-cards.service';
import { AccountPaymentControlsComponent } from './account-payment-controls.component';

const activeGiftCard = (balanceCents: number): GiftCard =>
    ({
        cardCode: 'GC000001',
        status: 'ACTIVE',
        activeCycleId: 'cy1',
        balanceCents,
    }) as unknown as GiftCard;

describe('AccountPaymentControlsComponent', () => {
    let fixture: ComponentFixture<AccountPaymentControlsComponent>;
    let component: AccountPaymentControlsComponent;
    let lookupByCode: jasmine.Spy;

    async function createComponent(targetCents: number) {
        lookupByCode = jasmine.createSpy('lookupByCode').and.returnValue(of(null));

        await TestBed.configureTestingModule({
            imports: [AccountPaymentControlsComponent, TranslateModule.forRoot()],
            providers: [
                provideNoopAnimations(),
                CurrencyPipe,
                { provide: GiftCardsService, useValue: { lookupByCode } },
                { provide: ToastService, useValue: { error: jasmine.createSpy('error') } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(AccountPaymentControlsComponent);
        fixture.componentRef.setInput('targetCents', targetCents);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    // ---------- Efectivo ----------
    it('C16. efectivo menor al objetivo: amarillo, falta pagar, NO confirma', async () => {
        await createComponent(30000);
        component.setPaymentMethod('cash');
        component.cashReceivedBs.set(250);
        expect(component.cashFlow().severity).toBe('warning');
        expect(component.cashFlow().diffCents).toBe(5000);
        expect(component.canConfirm()).toBeFalse();
    });

    it('C17. efectivo exacto: verde, confirma, payload = objetivo', async () => {
        await createComponent(30000);
        component.setPaymentMethod('cash');
        component.cashReceivedBs.set(300);
        expect(component.cashFlow().severity).toBe('success');
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([{ method: 'cash', amountCents: 30000 }]);
    });

    it('C18. efectivo mayor: azul/cambio, confirma, pero el payment persistido es el OBJETIVO, nunca lo recibido', async () => {
        await createComponent(30000);
        component.setPaymentMethod('cash');
        component.cashReceivedBs.set(350);
        expect(component.cashFlow().severity).toBe('info');
        expect(component.cashFlow().diffCents).toBe(5000); // cambio
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([{ method: 'cash', amountCents: 30000 }]);
    });

    // ---------- QR ----------
    it('C19. QR menor al objetivo: amarillo, NO confirma', async () => {
        await createComponent(30000);
        component.setPaymentMethod('qr');
        component.qrReceivedBs.set(250);
        expect(component.qrFlow().severity).toBe('warning');
        expect(component.canConfirm()).toBeFalse();
    });

    it('C20. QR exacto: verde, confirma, payload = objetivo', async () => {
        await createComponent(30000);
        component.setPaymentMethod('qr');
        component.qrReceivedBs.set(300);
        expect(component.qrFlow().severity).toBe('success');
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([{ method: 'qr', amountCents: 30000 }]);
    });

    it('C21. QR mayor (exceso): azul, BLOQUEADO — nunca se interpreta como cambio', async () => {
        await createComponent(30000);
        component.setPaymentMethod('qr');
        component.qrReceivedBs.set(350);
        expect(component.qrFlow().severity).toBe('info');
        expect(component.canConfirm()).toBeFalse();
    });

    // ---------- Efectivo + QR ----------
    it('C22. Efectivo + QR: QR 100 sobre objetivo 300 → efectivo aplicado 200, confirma, payload correcto', async () => {
        await createComponent(30000);
        component.setPaymentMethod('cashQr');
        component.mixedQrBs.set(100);
        component.mixedCashReceivedBs.set(200); // cubre exacto el tramo en efectivo (200)
        expect(component.mixedCashAppliedCents()).toBe(20000);
        expect(component.mixedValid()).toBeTrue();
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([
            { method: 'cash', amountCents: 20000 },
            { method: 'qr', amountCents: 10000 },
        ]);
    });

    // ---------- Efectivo + QR: resumen de 3 estados (ajuste visual/UX, mismo criterio que el POS) ----------
    it('G35. Efectivo + QR: falta cobrar → amarillo, bloqueado', async () => {
        await createComponent(2500); // objetivo Bs 25
        component.setPaymentMethod('cashQr');
        component.mixedQrBs.set(10); // QR Bs 10 → efectivo requerido Bs 15
        component.mixedCashReceivedBs.set(10); // recibido Bs 10 < 15
        expect(component.mixedCashFlow().severity).toBe('warning');
        expect(component.mixedCashFlow().diffCents).toBe(500); // falta Bs 5
        expect(component.canConfirm()).toBeFalse();
    });

    it('G36. Efectivo + QR: monto exacto → verde, confirma', async () => {
        await createComponent(2500);
        component.setPaymentMethod('cashQr');
        component.mixedQrBs.set(10);
        component.mixedCashReceivedBs.set(15); // exacto
        expect(component.mixedCashFlow().severity).toBe('success');
        expect(component.canConfirm()).toBeTrue();
    });

    it('G37. Efectivo + QR: hay cambio → azul, confirma igual que en Ventas', async () => {
        await createComponent(2500);
        component.setPaymentMethod('cashQr');
        component.mixedQrBs.set(10);
        component.mixedCashReceivedBs.set(30); // Bs 30 recibidos, requeridos Bs 15 → cambio Bs 15
        expect(component.mixedCashFlow().severity).toBe('info');
        expect(component.mixedCashFlow().diffCents).toBe(1500);
        expect(component.canConfirm()).toBeTrue();
        // El payload sigue enviando el monto APLICADO (1500), nunca lo recibido (3000).
        expect(component.buildPayments()).toEqual([
            { method: 'cash', amountCents: 1500 },
            { method: 'qr', amountCents: 1000 },
        ]);
    });

    it('Efectivo + QR: QR >= objetivo es inválido (no deja monto para efectivo)', async () => {
        await createComponent(30000);
        component.setPaymentMethod('cashQr');
        component.mixedQrBs.set(300);
        expect(component.mixedValid()).toBeFalse();
        expect(component.canConfirm()).toBeFalse();
    });

    // ---------- Gift Card ----------
    it('C23. Gift Card cubre el objetivo completo: sin complemento, confirma de inmediato', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of(activeGiftCard(30000)));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();

        expect(component.giftCardAppliedCents()).toBe(30000);
        expect(component.giftCardRemainingCents()).toBe(0);
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([
            { method: 'giftcard', amountCents: 30000, giftCardId: 'GC000001', giftCardCycleId: 'cy1' },
        ]);
    });

    it('C28. Gift Card con saldo MAYOR al objetivo: lo aplicado nunca supera el objetivo', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of(activeGiftCard(50000)));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();

        expect(component.giftCardAppliedCents()).toBe(30000); // nunca 50000
        expect(component.giftCardRemainingCents()).toBe(0);
        expect(component.canConfirm()).toBeTrue();
    });

    it('C24. Gift Card parcial + Efectivo: aplica el saldo disponible y exige el complemento exacto', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of(activeGiftCard(20000)));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();

        expect(component.giftCardAppliedCents()).toBe(20000);
        expect(component.giftCardRemainingCents()).toBe(10000);
        expect(component.canConfirm()).toBeFalse(); // falta el complemento

        component.setGiftCardDifferenceMethod('cash');
        component.giftCardComplementCashReceivedBs.set(100);
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([
            { method: 'giftcard', amountCents: 20000, giftCardId: 'GC000001', giftCardCycleId: 'cy1' },
            { method: 'cash', amountCents: 10000 },
        ]);
    });

    it('C25. Gift Card parcial + QR: el complemento QR debe calzar exacto', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of(activeGiftCard(20000)));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();
        component.setGiftCardDifferenceMethod('qr');

        component.giftCardComplementQrBs.set(50); // insuficiente (falta 50)
        expect(component.canConfirm()).toBeFalse();

        component.giftCardComplementQrBs.set(100); // exacto
        expect(component.canConfirm()).toBeTrue();
        expect(component.buildPayments()).toEqual([
            { method: 'giftcard', amountCents: 20000, giftCardId: 'GC000001', giftCardCycleId: 'cy1' },
            { method: 'qr', amountCents: 10000 },
        ]);
    });

    it('C26. Gift Card + Efectivo + QR es arquitectónicamente imposible: como máximo 2 pagos siempre', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of(activeGiftCard(20000)));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();
        component.setGiftCardDifferenceMethod('cash');
        component.giftCardComplementCashReceivedBs.set(100);
        expect(component.buildPayments().length).toBeLessThanOrEqual(2);

        component.setGiftCardDifferenceMethod('qr');
        component.giftCardComplementQrBs.set(100);
        expect(component.buildPayments().length).toBeLessThanOrEqual(2);
    });

    it('C27. payload: el pago giftcard trae giftCardId/giftCardCycleId, el complemento no', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of(activeGiftCard(20000)));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();
        component.setGiftCardDifferenceMethod('cash');
        component.giftCardComplementCashReceivedBs.set(100);

        const payments = component.buildPayments();
        expect(payments[0].method).toBe('giftcard');
        expect(payments[0].giftCardId).toBe('GC000001');
        expect(payments[0].giftCardCycleId).toBe('cy1');
        expect(payments[1].giftCardId).toBeUndefined();
    });

    it('una gift card no ACTIVE nunca permite confirmar', async () => {
        await createComponent(30000);
        lookupByCode.and.returnValue(of({ ...activeGiftCard(30000), status: 'SUSPENDED' } as unknown as GiftCard));
        component.setPaymentMethod('giftcard');
        component.giftCardCodeInput.set('GC000001');
        component.searchGiftCard();
        expect(component.giftCardError()).toBe('app.sales.giftCard.notActive');
        expect(component.canConfirm()).toBeFalse();
    });

    it('cambiar de método limpia los campos del método anterior', async () => {
        await createComponent(30000);
        component.setPaymentMethod('cash');
        component.cashReceivedBs.set(300);
        component.setPaymentMethod('qr');
        expect(component.cashReceivedBs()).toBeNull();
        expect(component.paymentMethod()).toBe('qr');
    });
});
