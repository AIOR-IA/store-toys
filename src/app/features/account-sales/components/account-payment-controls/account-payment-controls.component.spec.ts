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

    // ---------- Unificación visual de las 4 formas de pago (ajuste UX, mismo bloque grande) ----------
    describe('Bloque grande unificado (prompt H1-H20)', () => {
        const bigBlockSelector = '.p-4.rounded-md.border-2';

        it('H1. Cash menor → vista amarilla con el monto faltante', async () => {
            await createComponent(2500);
            component.setPaymentMethod('cash');
            component.cashReceivedBs.set(5);
            const view = component.cashFlowView();
            expect(view.severity).toBe('warning');
            expect(view.titleKey).toBe('app.sales.summary.pendingLabel');
            expect(view.amountCents).toBe(2000);
        });

        it('H2. Cash exacto → vista verde con el monto OBJETIVO completo', async () => {
            await createComponent(2500);
            component.setPaymentMethod('cash');
            component.cashReceivedBs.set(25);
            const view = component.cashFlowView();
            expect(view.severity).toBe('success');
            expect(view.titleKey).toBe('app.sales.summary.completeLabel');
            expect(view.amountCents).toBe(2500);
        });

        it('H3. Cash mayor → vista azul con el cambio a entregar', async () => {
            await createComponent(2500);
            component.setPaymentMethod('cash');
            component.cashReceivedBs.set(30);
            const view = component.cashFlowView();
            expect(view.severity).toBe('info');
            expect(view.titleKey).toBe('app.sales.summary.changeLabel');
            expect(view.amountCents).toBe(500);
        });

        it('H4. QR menor → amarillo', async () => {
            await createComponent(2500);
            component.setPaymentMethod('qr');
            component.qrReceivedBs.set(10);
            const view = component.qrFlowView();
            expect(view.severity).toBe('warning');
            expect(view.amountCents).toBe(1500);
        });

        it('H5. QR exacto → verde', async () => {
            await createComponent(2500);
            component.setPaymentMethod('qr');
            component.qrReceivedBs.set(25);
            const view = component.qrFlowView();
            expect(view.severity).toBe('success');
            expect(view.amountCents).toBe(2500);
        });

        it('H6. QR mayor → azul "exceso", nunca "cambio", y sigue bloqueado', async () => {
            await createComponent(2500);
            component.setPaymentMethod('qr');
            component.qrReceivedBs.set(30);
            const view = component.qrFlowView();
            expect(view.severity).toBe('info');
            expect(view.titleKey).toBe('app.sales.summary.qrExcessLabel');
            expect(view.noteKey).toBe('app.sales.summary.qrExcessNote');
            expect(component.canConfirm()).toBeFalse();
        });

        it('H7/H8/H9. Cash+QR: amarillo/verde/azul (ya cubierto por G35-G37, reconfirmado vía la vista unificada)', async () => {
            await createComponent(2500);
            component.setPaymentMethod('cashQr');
            component.mixedQrBs.set(10);

            component.mixedCashReceivedBs.set(10);
            expect(component.mixedFlowView().severity).toBe('warning');

            component.mixedCashReceivedBs.set(15);
            expect(component.mixedFlowView().severity).toBe('success');
            expect(component.mixedFlowView().amountCents).toBe(2500);

            component.mixedCashReceivedBs.set(30);
            expect(component.mixedFlowView().severity).toBe('info');
            expect(component.mixedFlowView().amountCents).toBe(1500);
        });

        it('H10. Gift Card suficiente (exacta) → verde', async () => {
            await createComponent(2500);
            lookupByCode.and.returnValue(of(activeGiftCard(2500)));
            component.setPaymentMethod('giftcard');
            component.giftCardCodeInput.set('GC000001');
            component.searchGiftCard();

            const view = component.giftCardFlowView()!;
            expect(view.severity).toBe('success');
            expect(view.amountCents).toBe(2500);
            expect(view.lines).toEqual([
                { labelKey: 'app.sales.giftCard.coveredLabel', amountCents: 2500 },
                { labelKey: 'app.sales.giftCard.balanceAfterLabel', amountCents: 0 },
            ]);
        });

        it('H11. Gift Card con saldo MAYOR al objetivo → verde, NUNCA azul — sin "cambio" de Gift Card', async () => {
            await createComponent(2500);
            lookupByCode.and.returnValue(of(activeGiftCard(7000)));
            component.setPaymentMethod('giftcard');
            component.giftCardCodeInput.set('GC000001');
            component.searchGiftCard();

            const view = component.giftCardFlowView()!;
            expect(view.severity).toBe('success');
            expect(view.amountCents).toBe(2500); // el objetivo, nunca el saldo de la tarjeta
            expect(view.lines).toEqual([
                { labelKey: 'app.sales.giftCard.coveredLabel', amountCents: 2500 },
                { labelKey: 'app.sales.giftCard.balanceAfterLabel', amountCents: 4500 }, // 7000 - 2500
            ]);
        });

        it('H12. Gift Card insuficiente, sin complemento todavía → amarillo, con el monto ya cubierto como detalle', async () => {
            await createComponent(2500);
            lookupByCode.and.returnValue(of(activeGiftCard(1000)));
            component.setPaymentMethod('giftcard');
            component.giftCardCodeInput.set('GC000001');
            component.searchGiftCard();

            const view = component.giftCardFlowView()!;
            expect(view.severity).toBe('warning');
            expect(view.amountCents).toBe(1500); // falta 15
            expect(view.lines).toEqual([{ labelKey: 'app.sales.giftCard.coveredLabel', amountCents: 1000 }]);
        });

        it('H13/H14/H15. Gift Card + Efectivo: amarillo/verde/azul con la misma semántica que Cash', async () => {
            await createComponent(2500);
            lookupByCode.and.returnValue(of(activeGiftCard(1000)));
            component.setPaymentMethod('giftcard');
            component.giftCardCodeInput.set('GC000001');
            component.searchGiftCard();
            component.setGiftCardDifferenceMethod('cash');

            component.giftCardComplementCashReceivedBs.set(10);
            expect(component.giftCardFlowView()!.severity).toBe('warning');
            expect(component.giftCardFlowView()!.amountCents).toBe(500);

            component.giftCardComplementCashReceivedBs.set(15);
            expect(component.giftCardFlowView()!.severity).toBe('success');
            expect(component.canConfirm()).toBeTrue();

            component.giftCardComplementCashReceivedBs.set(30);
            expect(component.giftCardFlowView()!.severity).toBe('info');
            expect(component.giftCardFlowView()!.amountCents).toBe(1500);
            expect(component.canConfirm()).toBeTrue(); // cambio permitido, igual que Cash
        });

        it('H16/H17/H18. Gift Card + QR: amarillo/verde/azul-exceso-bloqueado, nunca "cambio"', async () => {
            await createComponent(2500);
            lookupByCode.and.returnValue(of(activeGiftCard(1000)));
            component.setPaymentMethod('giftcard');
            component.giftCardCodeInput.set('GC000001');
            component.searchGiftCard();
            component.setGiftCardDifferenceMethod('qr');

            component.giftCardComplementQrBs.set(10);
            expect(component.giftCardFlowView()!.severity).toBe('warning');

            component.giftCardComplementQrBs.set(15);
            expect(component.giftCardFlowView()!.severity).toBe('success');
            expect(component.canConfirm()).toBeTrue();

            component.giftCardComplementQrBs.set(20);
            const view = component.giftCardFlowView()!;
            expect(view.severity).toBe('info');
            expect(view.titleKey).toBe('app.sales.summary.qrExcessLabel');
            expect(component.canConfirm()).toBeFalse(); // excedido bloquea, igual que QR puro
        });

        it('H19. el bloque grande (mismas clases del POS) se renderiza en el DOM para Cash', async () => {
            await createComponent(2500);
            component.setPaymentMethod('cash');
            component.cashReceivedBs.set(25);
            fixture.detectChanges();
            const block = (fixture.nativeElement as HTMLElement).querySelector(bigBlockSelector);
            expect(block).not.toBeNull();
            expect(block!.querySelector('.text-2xl.font-bold')).not.toBeNull();
        });

        it('H20. el mismo bloque grande se renderiza para QR, Efectivo+QR y Gift Card — un único estándar visual', async () => {
            await createComponent(2500);

            component.setPaymentMethod('qr');
            component.qrReceivedBs.set(25);
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement).querySelector(bigBlockSelector)).not.toBeNull();

            component.setPaymentMethod('cashQr');
            component.mixedQrBs.set(10);
            component.mixedCashReceivedBs.set(15);
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement).querySelector(bigBlockSelector)).not.toBeNull();

            lookupByCode.and.returnValue(of(activeGiftCard(2500)));
            component.setPaymentMethod('giftcard');
            component.giftCardCodeInput.set('GC000001');
            component.searchGiftCard();
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement).querySelector(bigBlockSelector)).not.toBeNull();
        });
    });
});
