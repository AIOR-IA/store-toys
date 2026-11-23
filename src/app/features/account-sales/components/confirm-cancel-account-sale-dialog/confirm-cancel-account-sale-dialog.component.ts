import { CommonModule } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextareaModule } from 'primeng/inputtextarea';
import { ToastService } from '@core/services';
import { MoneyPipe } from '@shared/pipes';
import { formatProductName } from '@shared/utils';
import { describeAccountSalesError } from '../../account-sales-error.util';
import { AccountSalesService } from '../../account-sales.service';
import { AccountSale } from '../../account-sale.model';
import { SaleItem } from '../../../sales/sale.model';

/** Mismo tope que `MAX_CANCEL_REASON_LENGTH` en `functions/src/account-sales.ts` (prompt §16). */
const MAX_CANCEL_REASON_LENGTH = 300;

/**
 * "Cancelar venta a cuenta" (nuevo módulo, FASE F, prompt §12-§17): solo
 * admin (el botón que abre este diálogo ya lo exige, y el backend lo exige
 * de nuevo). Diálogo propio, no `ConfirmationService.confirm()`, por la
 * misma razón que la entrega: hay que mostrar los productos reservados y
 * pedir un motivo obligatorio, no solo un mensaje de una línea.
 *
 * El motivo se valida en el cliente (`trim`, no vacío, longitud razonable) y
 * de nuevo en `cancelAccountSale` — el backend sigue siendo la autoridad
 * real (prompt §16).
 */
@Component({
    selector: 'app-confirm-cancel-account-sale-dialog',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, DialogModule, InputTextareaModule, TranslateModule, MoneyPipe],
    templateUrl: './confirm-cancel-account-sale-dialog.component.html',
})
export class ConfirmCancelAccountSaleDialogComponent {
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly toast = inject(ToastService);
    private readonly translate = inject(TranslateService);

    visible = input.required<boolean>();
    visibleChange = output<boolean>();
    accountSale = input<AccountSale | null>(null);
    cancelled = output<void>();
    /** Emitido también cuando el backend rechaza (p. ej. carrera con un abono): el padre
     * siempre debe releer la cuenta real, nunca confiar en el estado que este diálogo tenía. */
    refresh = output<void>();

    readonly maxReasonLength = MAX_CANCEL_REASON_LENGTH;

    reason = signal('');
    submitting = signal(false);
    submitAttempted = signal(false);
    errorMessage = signal<string | null>(null);

    readonly canConfirmStatus = computed(() => {
        const sale = this.accountSale();
        return !!sale && sale.status === 'PENDING' && sale.paidCents === 0;
    });
    readonly reasonValid = computed(() => {
        const trimmed = this.reason().trim();
        return trimmed.length > 0 && trimmed.length <= MAX_CANCEL_REASON_LENGTH;
    });
    readonly canSubmit = computed(() => !this.submitting() && this.canConfirmStatus() && this.reasonValid());

    close(): void {
        if (this.submitting()) return;
        this.visibleChange.emit(false);
        this.resetForm();
    }

    private resetForm(): void {
        this.reason.set('');
        this.submitAttempted.set(false);
        this.errorMessage.set(null);
    }

    itemTypeLabel(item: SaleItem): string {
        return this.translate.instant(
            item.kind === 'EXTRA' ? 'app.accountSales.detail.typeExtra' : 'app.accountSales.detail.typeProduct',
        );
    }

    itemName(item: SaleItem): string {
        return formatProductName(item.name);
    }

    /**
     * Carrera entre abono y cancelación (prompt §14/§26/§27): si otro
     * vendedor registró un abono justo antes de este click, el backend
     * rechaza (ya no cumple `paidCents === 0`) — nunca restaura stock de
     * forma incorrecta. El padre refresca la cuenta tras el error, así que
     * la UI deja de mostrar el botón "Cancelar" en el siguiente render.
     */
    async confirm(): Promise<void> {
        this.submitAttempted.set(true);
        const sale = this.accountSale();
        if (!sale || !this.canSubmit()) return;

        this.submitting.set(true);
        this.errorMessage.set(null);
        try {
            await firstValueFrom(this.accountSalesService.cancelAccountSale(sale.code, this.reason().trim()));
            this.toast.success('app.accountSales.detail.cancelDialog.successTitle');
            this.cancelled.emit();
            this.visibleChange.emit(false);
            this.resetForm();
        } catch (error) {
            const described = describeAccountSalesError(error);
            if (described.safe) {
                this.errorMessage.set(described.text);
                this.toast.errorMessage(described.text);
            } else {
                this.errorMessage.set(this.translate.instant(described.text));
                this.toast.error(described.text);
            }
            // La cuenta pudo cambiar de estado justo antes de este rechazo
            // (prompt §27): el padre vuelve a leerla al recibir este evento,
            // nunca confiando en el estado viejo que este diálogo ya tenía.
            // El diálogo NO se cierra solo: el usuario ve el error primero.
            this.refresh.emit();
        } finally {
            this.submitting.set(false);
        }
    }
}
