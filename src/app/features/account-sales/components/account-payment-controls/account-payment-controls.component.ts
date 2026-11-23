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
import { MoneyFlowResult, MoneyFlowSeverity, moneyFlowSummary } from '../../payment-flow.util';

type AbonoMethod = 'cash' | 'qr' | 'cashQr' | 'giftcard';
type GiftCardComplementMethod = 'cash' | 'qr';

/**
 * Vista de resumen de UN tramo de pago — ajuste visual/UX para unificar el bloque grande
 * (mismo estándar que `SalesPosComponent.paymentSummary()`) entre las 4 formas de abono.
 * `amountCents` siempre tiene un valor (incluido `success`, donde vale el monto objetivo
 * completo) — nunca `null`, a diferencia del `MoneyFlowResult` crudo.
 */
interface PaymentFlowLine {
    labelKey: string;
    amountCents: number;
}
interface PaymentFlowView {
    severity: MoneyFlowSeverity;
    titleKey: string;
    amountCents: number;
    lines?: PaymentFlowLine[];
    noteKey?: string;
}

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
    /** Ajuste visual/UX: mismo bloque grande que Efectivo+QR, nunca una línea pequeña. */
    readonly cashFlowView = computed<PaymentFlowView>(() =>
        this.buildFlowView(this.cashFlow(), 'app.sales.summary.pendingLabel', 'app.sales.summary.changeLabel'),
    );

    // --- QR ---
    qrReceivedBs = signal<number | null>(null);
    readonly qrFlow = computed<MoneyFlowResult>(() =>
        moneyFlowSummary(toCents(this.qrReceivedBs() ?? 0), this.targetCents()),
    );
    /** Igual bloque grande; el estado `info` nunca dice "cambio" — un QR excedido es un
     * exceso informativo que BLOQUEA confirmar (mismo criterio que el POS: devolver
     * efectivo por un sobrepago QR mezclaría dos medios de pago). */
    readonly qrFlowView = computed<PaymentFlowView>(() =>
        this.buildFlowView(
            this.qrFlow(),
            'app.sales.summary.pendingLabel',
            'app.sales.summary.qrExcessLabel',
            undefined,
            'app.sales.summary.qrExcessNote',
        ),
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
    readonly mixedFlowView = computed<PaymentFlowView>(() =>
        this.buildFlowView(this.mixedCashFlow(), 'app.sales.summary.pendingCashLabel', 'app.sales.summary.changeLabel', [
            { labelKey: 'app.sales.mixed.cashApplied', amountCents: this.mixedCashAppliedCents() },
            { labelKey: 'app.sales.payment.qr', amountCents: this.mixedQrCents() },
        ]),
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
    /**
     * Ajuste visual/UX: UNA sola vista para los 4 estados de Gift Card (cubre todo —incluido
     * cuando el saldo es MAYOR al objetivo, nunca "cambio", simplemente se aplica el objetivo
     * completo—, cubre exacto, insuficiente sin complemento todavía, insuficiente con
     * complemento cash o QR) — mismo bloque grande, nunca una línea pequeña aparte. Delega en
     * `giftCardComplementCashFlow`/`QrFlow` (sin cambios de lógica) para los casos con
     * complemento; el estado "cubre todo" se arma aparte porque no depende de ningún
     * `MoneyFlowResult` (nunca hay "falta" ni "cambio" de Gift Card).
     */
    readonly giftCardFlowView = computed<PaymentFlowView | null>(() => {
        if (!this.giftCard()) return null;
        if (this.giftCardRemainingCents() === 0) {
            return {
                severity: 'success',
                titleKey: 'app.sales.summary.completeLabel',
                amountCents: this.targetCents(),
                lines: [
                    { labelKey: 'app.sales.giftCard.coveredLabel', amountCents: this.giftCardAppliedCents() },
                    {
                        labelKey: 'app.sales.giftCard.balanceAfterLabel',
                        amountCents: this.giftCardBalanceCents() - this.giftCardAppliedCents(),
                    },
                ],
            };
        }
        const lines: PaymentFlowLine[] = [
            { labelKey: 'app.sales.giftCard.coveredLabel', amountCents: this.giftCardAppliedCents() },
        ];
        return this.giftCardDifferenceMethod() === 'cash'
            ? this.buildFlowView(
                  this.giftCardComplementCashFlow(),
                  'app.sales.summary.pendingLabel',
                  'app.sales.summary.changeLabel',
                  lines,
              )
            : this.buildFlowView(
                  this.giftCardComplementQrFlow(),
                  'app.sales.summary.pendingLabel',
                  'app.sales.summary.qrExcessLabel',
                  lines,
                  'app.sales.summary.qrExcessNote',
              );
    });

    /**
     * Arma una `PaymentFlowView` a partir de un `MoneyFlowResult` crudo — único punto que
     * traduce severidad → título/monto para las 4 formas de pago (ajuste visual/UX): nunca se
     * duplica esta decisión en el template. `success` siempre muestra el monto OBJETIVO
     * completo (nunca el `diffCents`, que en ese caso es 0) — mismo criterio que
     * `SalesPosComponent.cashFlowSummary()`.
     */
    private buildFlowView(
        flow: MoneyFlowResult,
        pendingTitleKey: string,
        infoTitleKey: string,
        lines?: PaymentFlowLine[],
        infoNoteKey?: string,
    ): PaymentFlowView {
        if (flow.severity === 'warning') {
            return { severity: 'warning', titleKey: pendingTitleKey, amountCents: flow.diffCents, lines };
        }
        if (flow.severity === 'success') {
            return { severity: 'success', titleKey: 'app.sales.summary.completeLabel', amountCents: this.targetCents(), lines };
        }
        return { severity: 'info', titleKey: infoTitleKey, amountCents: flow.diffCents, lines, noteKey: infoNoteKey };
    }

    /** Clases del contenedor grande — mismas 3 combinaciones que el POS (`bg-*-soft border-*`). */
    flowContainerClass(view: PaymentFlowView): string {
        return (
            {
                warning: 'bg-warning-soft border-warning',
                success: 'bg-success-soft border-success',
                info: 'bg-info-soft border-info',
            } satisfies Record<MoneyFlowSeverity, string>
        )[view.severity];
    }

    /** Ícono + color de texto del contenedor grande — mismos íconos que el POS. */
    flowIconClass(view: PaymentFlowView): string {
        return (
            {
                warning: 'fas fa-triangle-exclamation text-warning-dark',
                success: 'fas fa-circle-check text-success-dark',
                info: 'fas fa-circle-info text-info-dark',
            } satisfies Record<MoneyFlowSeverity, string>
        )[view.severity];
    }

    /** Color de texto del título/monto/líneas auxiliares del contenedor grande. */
    flowTextClass(view: PaymentFlowView): string {
        return (
            { warning: 'text-warning-dark', success: 'text-success-dark', info: 'text-info-dark' } satisfies Record<
                MoneyFlowSeverity,
                string
            >
        )[view.severity];
    }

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
