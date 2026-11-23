import { CommonModule } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { ToastService } from '@core/services';
import { formatProductName } from '@shared/utils';
import { describeAccountSalesError } from '../../account-sales-error.util';
import { AccountSalesService } from '../../account-sales.service';
import { AccountSale } from '../../account-sale.model';
import { SaleItem } from '../../../sales/sale.model';

/**
 * "Confirmar entrega" (nuevo módulo, FASE F, prompt §4-§8): diálogo propio
 * (no `ConfirmationService.confirm()`, que solo admite un mensaje de texto) —
 * el prompt exige mostrar la LISTA de productos antes de confirmar, para que
 * el vendedor pueda verificarla visualmente. Usa el snapshot congelado de
 * `accountSale.items` (prompt §7): nunca consulta `products` actuales.
 *
 * Nunca automático (prompt §5): este diálogo es el único camino para que
 * `deliverAccountSale` se llame — pagar completamente (PAID) nunca entrega
 * por sí solo.
 */
@Component({
    selector: 'app-confirm-deliver-dialog',
    standalone: true,
    imports: [CommonModule, ButtonModule, DialogModule, TranslateModule],
    templateUrl: './confirm-deliver-dialog.component.html',
})
export class ConfirmDeliverDialogComponent {
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly toast = inject(ToastService);
    private readonly translate = inject(TranslateService);

    visible = input.required<boolean>();
    visibleChange = output<boolean>();
    accountSale = input<AccountSale | null>(null);
    delivered = output<void>();

    submitting = signal(false);
    errorMessage = signal<string | null>(null);

    readonly canConfirm = computed(() => {
        const sale = this.accountSale();
        return !!sale && sale.status === 'PAID' && sale.balanceCents === 0;
    });

    close(): void {
        if (this.submitting()) return;
        this.visibleChange.emit(false);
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
     * Doble click (prompt §11): deshabilitado mientras `submitting()`. Tras
     * el éxito, el padre refresca la cuenta — el status pasará a `DELIVERED`
     * y este diálogo ya no vuelve a mostrarse (el botón que lo abre exige
     * `status === 'PAID'`).
     */
    async confirm(): Promise<void> {
        const sale = this.accountSale();
        if (!sale || !this.canConfirm() || this.submitting()) return;

        this.submitting.set(true);
        this.errorMessage.set(null);
        try {
            await firstValueFrom(this.accountSalesService.deliverAccountSale(sale.code));
            this.toast.success('app.accountSales.detail.deliverDialog.successTitle');
            this.delivered.emit();
            this.visibleChange.emit(false);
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
