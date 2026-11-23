import { CommonModule } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { MoneyPipe } from '@shared/pipes';
import { ToastService } from '@core/services';
import { toCents } from '@core/utils';
import { GiftCardsService } from '../../../gift-cards/gift-cards.service';
import { GiftCard } from '../../../gift-cards/gift-card.model';
import { AccountPaymentInput } from '../../account-sales.service';
import { MoneyFlowResult, moneyFlowSummary } from '../../payment-flow.util';

type AbonoMethod = 'cash' | 'qr' | 'cashQr' | 'giftcard';
type GiftCardComplementMethod = 'cash' | 'qr';

/**
 * Controles de pago de UN abono, contra un MONTO OBJETIVO (nuevo módulo,
 * FASE C, prompt §14-§23): reimplementación PEQUEÑA y PROPIA de la
 * verificación de 3 estados que ya usa el POS — nunca una extracción de
 * `sales-pos.component.ts` (prompt §3). Reutiliza sí: `GiftCardsService.
 * lookupByCode()`, `toCents`/`fromCents`, `MoneyPipe`, y las claves de i18n
 * ya existentes bajo `app.sales.payment.*`/`app.sales.mixed.*`/
 * `app.sales.giftCard.*`/`app.sales.summary.*` (nunca duplicadas).
 *
 * Reutilizado tanto por la creación de una cuenta (primer abono) como por
 * "Registrar abono" desde el detalle — es la ÚNICA pieza compartida DENTRO
 * de este módulo nuevo, nunca con Ventas.
 */
@Component({
    selector: 'app-account-payment-controls',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, InputNumberModule, InputTextModule, TranslateModule, MoneyPipe],
    templateUrl: './account-payment-controls.component.html',
})
export class AccountPaymentControlsComponent {
    private readonly giftCardsService = inject(GiftCardsService);
    private readonly toast = inject(ToastService);

    /** Monto objetivo de ESTE abono, en centavos — nunca el total de la cuenta. */
    targetCents = input.required<number>();

    paymentMethod = signal<AbonoMethod>('cash');

    // --- Efectivo ---
    cashReceivedBs = signal<number | null>(null);
    readonly cashFlow = computed<MoneyFlowResult>(() =>
        moneyFlowSummary(toCents(this.cashReceivedBs() ?? 0), this.targetCents()),
    );

    // --- QR ---
    qrReceivedBs = signal<number | null>(null);
    readonly qrFlow = computed<MoneyFlowResult>(() =>
        moneyFlowSummary(toCents(this.qrReceivedBs() ?? 0), this.targetCents()),
    );

    // --- Efectivo + QR ---
    mixedQrBs = signal<number | null>(null);
    mixedCashReceivedBs = signal<number | null>(null);
    readonly mixedQrCents = computed(() => toCents(this.mixedQrBs() ?? 0));
    readonly mixedCashAppliedCents = computed(() => Math.max(0, this.targetCents() - this.mixedQrCents()));
    readonly mixedValid = computed(() => {
        const qr = this.mixedQrCents();
        return qr > 0 && qr < this.targetCents();
    });
    /**
     * Resumen de 3 estados del tramo en efectivo de «Efectivo + QR» (ajuste visual/UX,
     * mismo criterio que el POS de Ventas — `SalesPosComponent.paymentSummary()`, caso
     * `cashqr`): compara lo recibido en efectivo contra lo que ese tramo requiere
     * (`mixedCashAppliedCents`, = `targetCents - qr`). Reutiliza `moneyFlowSummary`, la MISMA
     * función pura que ya usan `cashFlow`/`qrFlow`/los complementos de Gift Card — nunca una
     * segunda implementación. Matemáticamente equivalente a comparar
     * `qrIngresado + efectivoRecibido` contra el monto objetivo completo.
     */
    readonly mixedCashFlow = computed<MoneyFlowResult>(() =>
        moneyFlowSummary(toCents(this.mixedCashReceivedBs() ?? 0), this.mixedCashAppliedCents()),
    );

    // --- Gift Card ---
    giftCardCodeInput = signal('');
    giftCardSearching = signal(false);
    giftCard = signal<GiftCard | null>(null);
    giftCardError = signal<string | null>(null);
    giftCardDifferenceMethod = signal<GiftCardComplementMethod>('cash');
    giftCardComplementCashReceivedBs = signal<number | null>(null);
    giftCardComplementQrBs = signal<number | null>(null);

    readonly giftCardBalanceCents = computed(() => this.giftCard()?.balanceCents ?? 0);
    readonly giftCardAppliedCents = computed(() => Math.min(this.giftCardBalanceCents(), this.targetCents()));
    readonly giftCardRemainingCents = computed(() => this.targetCents() - this.giftCardAppliedCents());
    readonly giftCardComplementCashFlow = computed<MoneyFlowResult>(() =>
        moneyFlowSummary(toCents(this.giftCardComplementCashReceivedBs() ?? 0), this.giftCardRemainingCents()),
    );
    readonly giftCardComplementQrFlow = computed<MoneyFlowResult>(() =>
        moneyFlowSummary(toCents(this.giftCardComplementQrBs() ?? 0), this.giftCardRemainingCents()),
    );

    readonly canConfirm = computed(() => {
        const target = this.targetCents();
        if (!(target > 0)) return false;

        switch (this.paymentMethod()) {
            case 'cash':
                return toCents(this.cashReceivedBs() ?? 0) >= target;
            case 'qr':
                return this.qrFlow().severity === 'success';
            case 'cashQr':
                // Corrección de inconsistencia (ajuste visual/UX): antes solo validaba el
                // monto de QR — nunca confirmaba que el efectivo tecleado alcance para cubrir
                // el tramo en efectivo. Ahora exige, igual que Efectivo puro/QR puro: QR en
                // rango válido Y el tramo en efectivo cubierto (`success` exacto o `info`
                // cambio — nunca `warning`, igual criterio que Ventas).
                return this.mixedValid() && this.mixedCashFlow().severity !== 'warning';
            case 'giftcard': {
                const gc = this.giftCard();
                if (!gc || gc.status !== 'ACTIVE') return false;
                if (this.giftCardRemainingCents() === 0) return true;
                return this.giftCardDifferenceMethod() === 'cash'
                    ? toCents(this.giftCardComplementCashReceivedBs() ?? 0) >= this.giftCardRemainingCents()
                    : this.giftCardComplementQrFlow().severity === 'success';
            }
        }
    });

    setPaymentMethod(method: AbonoMethod): void {
        this.paymentMethod.set(method);
        this.cashReceivedBs.set(null);
        this.qrReceivedBs.set(null);
        this.mixedQrBs.set(null);
        this.mixedCashReceivedBs.set(null);
        this.giftCardDifferenceMethod.set('cash');
        this.giftCardComplementCashReceivedBs.set(null);
        this.giftCardComplementQrBs.set(null);
        if (method !== 'giftcard') {
            this.giftCard.set(null);
            this.giftCardCodeInput.set('');
            this.giftCardError.set(null);
        }
    }

    setGiftCardDifferenceMethod(method: GiftCardComplementMethod): void {
        this.giftCardDifferenceMethod.set(method);
        this.giftCardComplementCashReceivedBs.set(null);
        this.giftCardComplementQrBs.set(null);
    }

    searchGiftCard(): void {
        const code = this.giftCardCodeInput().trim();
        if (!code) return;
        this.giftCardSearching.set(true);
        this.giftCardError.set(null);
        this.giftCardsService.lookupByCode(code).subscribe({
            next: (card) => {
                this.giftCardSearching.set(false);
                if (!card) {
                    this.giftCardError.set('app.sales.giftCard.codeNotFound');
                    return;
                }
                if (card.status !== 'ACTIVE') {
                    this.giftCardError.set('app.sales.giftCard.notActive');
                    return;
                }
                this.giftCard.set(card);
                this.giftCardComplementCashReceivedBs.set(null);
                this.giftCardComplementQrBs.set(null);
            },
            error: () => {
                this.giftCardSearching.set(false);
                this.toast.error('app.common.errors.general');
            },
        });
    }

    clearGiftCard(): void {
        this.giftCard.set(null);
        this.giftCardCodeInput.set('');
        this.giftCardError.set(null);
    }

    /** Construye `payments[]` tal cual lo espera `registerAccountPayment` — nunca llamar si `!canConfirm()`. */
    buildPayments(): AccountPaymentInput[] {
        const target = this.targetCents();

        switch (this.paymentMethod()) {
            case 'cash':
                return [{ method: 'cash', amountCents: target }];
            case 'qr':
                return [{ method: 'qr', amountCents: target }];
            case 'cashQr': {
                const qr = this.mixedQrCents();
                return [
                    { method: 'cash', amountCents: target - qr },
                    { method: 'qr', amountCents: qr },
                ];
            }
            case 'giftcard': {
                const gc = this.giftCard()!;
                const gcPayment: AccountPaymentInput = {
                    method: 'giftcard',
                    amountCents: this.giftCardAppliedCents(),
                    giftCardId: gc.cardCode,
                    giftCardCycleId: gc.activeCycleId!,
                };
                const remaining = this.giftCardRemainingCents();
                if (remaining === 0) return [gcPayment];
                const complement: AccountPaymentInput =
                    this.giftCardDifferenceMethod() === 'cash'
                        ? { method: 'cash', amountCents: remaining }
                        : { method: 'qr', amountCents: remaining };
                return [gcPayment, complement];
            }
        }
    }
}
