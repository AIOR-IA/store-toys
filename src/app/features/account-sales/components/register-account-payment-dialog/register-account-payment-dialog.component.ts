import { CommonModule } from '@angular/common';
import { Component, ViewChild, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputNumberModule } from 'primeng/inputnumber';
import { MoneyPipe } from '@shared/pipes';
import { ToastService } from '@core/services';
import { toCents } from '@core/utils';
import { describeAccountSalesError } from '../../account-sales-error.util';
import { AccountSalesService, RegisterAccountPaymentResult } from '../../account-sales.service';
import { AccountSale, AccountSalePayment } from '../../account-sale.model';
import { AccountSaleReceiptService } from '../../account-sale-receipt.service';
import { AccountPaymentControlsComponent } from '../account-payment-controls/account-payment-controls.component';

/**
 * "Registrar abono" desde el detalle (nuevo módulo, FASE C, prompt §26-§28):
 * diálogo porque el contexto (cuenta, saldo) ya existe en la pantalla que lo
 * abre — a diferencia de la creación, que necesita una pantalla propia
 * (prompt §27). Reutiliza `AccountPaymentControlsComponent` tal cual.
 *
 * Idempotencia (prompt §11/§31): `accountPaymentId` se genera UNA VEZ por
 * intención de abono y se reutiliza en cualquier reintento DENTRO de la
 * misma apertura del diálogo; cerrar el diálogo (éxito o cancelación) cierra
 * esa intención — reabrirlo pide uno nuevo.
 */
@Component({
    selector: 'app-register-account-payment-dialog',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, DialogModule, InputNumberModule, TranslateModule, MoneyPipe, AccountPaymentControlsComponent],
    templateUrl: './register-account-payment-dialog.component.html',
})
export class RegisterAccountPaymentDialogComponent {
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly receiptService = inject(AccountSaleReceiptService);
    private readonly toast = inject(ToastService);
    private readonly translate = inject(TranslateService);

    visible = input.required<boolean>();
    visibleChange = output<boolean>();
    accountSale = input<AccountSale | null>(null);
    registered = output<RegisterAccountPaymentResult>();

    @ViewChild('paymentControls') paymentControls?: AccountPaymentControlsComponent;

    amountBs = signal<number | null>(null);
    submitting = signal(false);
    submitAttempted = signal(false);
    errorMessage = signal<string | null>(null);
    /** Abono YA persistido, listo para imprimir (FASE D, prompt §19) — nunca antes del éxito real. */
    successfulPayment = signal<AccountSalePayment | null>(null);
    printing = signal(false);

    private paymentId: string | null = null;

    readonly amountCents = computed(() => toCents(this.amountBs() ?? 0));
    readonly amountValid = computed(() => {
        const sale = this.accountSale();
        const amount = this.amountCents();
        return !!sale && amount > 0 && amount <= sale.balanceCents;
    });
    readonly balanceAfterCents = computed(() => {
        const sale = this.accountSale();
        if (!sale) return 0;
        return Math.max(0, sale.balanceCents - this.amountCents());
    });
    readonly canSubmit = computed(
        () => !this.submitting() && this.amountValid() && !!this.paymentControls?.canConfirm(),
    );

    close(): void {
        this.visibleChange.emit(false);
        this.resetForm();
    }

    private resetForm(): void {
        this.amountBs.set(null);
        this.submitAttempted.set(false);
        this.errorMessage.set(null);
        this.successfulPayment.set(null);
        this.paymentId = null;
    }

    /** Nunca automático (prompt §18/§19): solo imprime si el usuario lo pide. */
    async printReceipt(): Promise<void> {
        const sale = this.accountSale();
        const payment = this.successfulPayment();
        if (!sale || !payment || this.printing()) return;
        this.printing.set(true);
        try {
            await this.receiptService.print(sale, payment);
        } catch {
            this.toast.error('app.common.errors.general');
        } finally {
            this.printing.set(false);
        }
    }

    async confirm(): Promise<void> {
        this.submitAttempted.set(true);
        const sale = this.accountSale();
        if (!sale || !this.canSubmit()) return;

        this.submitting.set(true);
        this.errorMessage.set(null);
        const paymentId = this.paymentId ?? this.accountSalesService.generateAccountPaymentId();
        this.paymentId = paymentId;
        const payments = this.paymentControls!.buildPayments();

        try {
            const result = await firstValueFrom(
                this.accountSalesService.registerAccountPayment({
                    accountPaymentId: paymentId,
                    accountSaleId: sale.code,
                    payments,
                }),
            );
            this.toast.success('app.accountSales.detail.paymentDialog.successTitle');
            this.registered.emit(result);

            // Recibo (prompt §19): se relee el abono YA PERSISTIDO — nunca se
            // reconstruye desde lo que el formulario tenía en memoria. El
            // diálogo NO se cierra solo: queda en un estado de éxito que
            // ofrece "Imprimir comprobante", a decisión del usuario.
            const freshPayment = await firstValueFrom(this.accountSalesService.getPayment(paymentId));
            if (freshPayment) {
                this.successfulPayment.set(freshPayment);
            } else {
                this.close();
            }
        } catch (error) {
            const described = describeAccountSalesError(error);
            if (described.safe) {
                this.errorMessage.set(described.text);
                this.toast.errorMessage(described.text);
            } else {
                this.errorMessage.set(this.translate.instant(described.text));
                this.toast.error(described.text);
            }
        } finally {
            this.submitting.set(false);
        }
    }
}
