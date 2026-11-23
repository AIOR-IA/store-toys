import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { QueryDocumentSnapshot } from '@angular/fire/firestore';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { ItemsNotFoundComponent, SpinnerComponent, TitleBarComponent } from '@shared/components/ui';
import { MoneyPipe } from '@shared/pipes';
import { ToastService } from '@core/services';
import { SessionService } from '@core/session';
import { formatProductName } from '@shared/utils';
import { AccountSalesService } from '../../account-sales.service';
import { AccountSaleReceiptService } from '../../account-sale-receipt.service';
import { AccountSale, AccountSalePayment, AccountSaleStatus } from '../../account-sale.model';
import { SaleItem } from '../../../sales/sale.model';
import { RegisterAccountPaymentDialogComponent } from '../register-account-payment-dialog/register-account-payment-dialog.component';
import { ConfirmDeliverDialogComponent } from '../confirm-deliver-dialog/confirm-deliver-dialog.component';
import { ConfirmCancelAccountSaleDialogComponent } from '../confirm-cancel-account-sale-dialog/confirm-cancel-account-sale-dialog.component';

type AccountSaleTagSeverity = 'warning' | 'success' | 'info' | 'danger';

/**
 * Detalle de UNA Venta a Cuenta (nuevo módulo, FASE B, plan §26): pantalla
 * propia (`/ventas-a-cuenta/:code`), no un diálogo — a propósito, porque
 * acumulará acciones (abonos, entrega) en fases posteriores (prompt §18).
 *
 * Solo lectura: lee `AccountSale` + la primera página de
 * `AccountSalePayments` al entrar, sin guardar ninguna copia global — un
 * futuro registro de abonos podrá refrescar esta pantalla llamando a
 * `reload()` (prompt §27), sin necesitar ningún cambio aquí.
 *
 * `paidCents`/`balanceCents` SIEMPRE vienen del snapshot de `AccountSale`
 * (prompt §24) — el historial de abonos es solo auditoría/visualización,
 * nunca se suma en el cliente para recalcular esos dos números.
 */
@Component({
    selector: 'app-account-sale-detail',
    standalone: true,
    imports: [
        CommonModule,
        TableModule,
        TagModule,
        ButtonModule,
        TooltipModule,
        TranslateModule,
        MoneyPipe,
        TitleBarComponent,
        ItemsNotFoundComponent,
        SpinnerComponent,
        RegisterAccountPaymentDialogComponent,
        ConfirmDeliverDialogComponent,
        ConfirmCancelAccountSaleDialogComponent,
    ],
    templateUrl: './account-sale-detail.component.html',
})
export class AccountSaleDetailComponent implements OnInit {
    private readonly route = inject(ActivatedRoute);
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly receiptService = inject(AccountSaleReceiptService);
    private readonly toast = inject(ToastService);
    private readonly translate = inject(TranslateService);
    private readonly sessionService = inject(SessionService);

    loading = signal(true);
    notFound = signal(false);
    accountSale = signal<AccountSale | null>(null);

    paymentsLoading = signal(false);
    payments = signal<AccountSalePayment[]>([]);
    paymentsHasMore = signal(false);
    private lastPaymentDoc: QueryDocumentSnapshot<AccountSalePayment> | null = null;

    /** "Registrar abono" (prompt §26): solo PENDING con saldo > 0, admin y vendedor por igual. */
    registerPaymentVisible = signal(false);
    readonly canRegisterPayment = computed(() => {
        const sale = this.accountSale();
        return !!sale && sale.status === 'PENDING' && sale.balanceCents > 0;
    });

    openRegisterPayment(): void {
        if (!this.canRegisterPayment()) return;
        this.registerPaymentVisible.set(true);
    }

    onPaymentRegistered(): void {
        const sale = this.accountSale();
        if (sale) this.reload(sale.code);
    }

    /** Solo admin (prompt §12), igual criterio que `GiftCardDetailDialogComponent.isAdmin`. */
    readonly isAdmin = computed(() => {
        const session = this.sessionService.session();
        return session.status === 'active' && session.role === 'admin';
    });

    /** "Confirmar entrega" (prompt §4): admin y vendedor, solo PAID con saldo 0. */
    deliverDialogVisible = signal(false);
    readonly canDeliver = computed(() => {
        const sale = this.accountSale();
        return !!sale && sale.status === 'PAID' && sale.balanceCents === 0;
    });

    openDeliverDialog(): void {
        if (!this.canDeliver()) return;
        this.deliverDialogVisible.set(true);
    }

    onDelivered(): void {
        const sale = this.accountSale();
        if (sale) this.reload(sale.code);
    }

    /** "Cancelar venta a cuenta" (prompt §12-§13): solo admin, PENDING y paidCents === 0. */
    cancelDialogVisible = signal(false);
    readonly canCancel = computed(() => {
        const sale = this.accountSale();
        return this.isAdmin() && !!sale && sale.status === 'PENDING' && sale.paidCents === 0;
    });

    openCancelDialog(): void {
        if (!this.canCancel()) return;
        this.cancelDialogVisible.set(true);
    }

    onCancelled(): void {
        const sale = this.accountSale();
        if (sale) this.reload(sale.code);
    }

    ngOnInit(): void {
        const code = this.route.snapshot.paramMap.get('code') ?? '';
        this.reload(code);
    }

    /** Vuelve a leer el estado actual (prompt §27) — nunca confía en una copia vieja. */
    reload(code: string): void {
        this.loading.set(true);
        this.notFound.set(false);
        this.accountSalesService.getAccountSale(code).subscribe({
            next: (row) => {
                this.loading.set(false);
                if (!row) {
                    this.notFound.set(true);
                    return;
                }
                this.accountSale.set(row);
                this.payments.set([]);
                this.lastPaymentDoc = null;
                this.loadPayments(row.code);
            },
            error: () => {
                this.loading.set(false);
                this.notFound.set(true);
            },
        });
    }

    loadMorePayments(): void {
        const sale = this.accountSale();
        if (!sale) return;
        this.loadPayments(sale.code);
    }

    itemTypeLabel(item: SaleItem): string {
        return this.translate.instant(
            item.kind === 'EXTRA' ? 'app.accountSales.detail.typeExtra' : 'app.accountSales.detail.typeProduct',
        );
    }

    itemCode(item: SaleItem): string {
        return item.kind === 'PRODUCT' ? item.code : '—';
    }

    itemName(item: SaleItem): string {
        return formatProductName(item.name);
    }

    /** "Gift Card + Efectivo" — reutiliza las claves `app.sales.payment.*` ya existentes
     * (cash/qr/giftcard), nunca duplicadas: solo las une con "+" si el abono fue mixto. */
    paymentMethodsLabel(payment: AccountSalePayment): string {
        return payment.payments.map((p) => this.translate.instant(`app.sales.payment.${p.method}`)).join(' + ');
    }

    /**
     * "Imprimir"/"Reimprimir" desde el historial (FASE D, prompt §17): usa
     * la `AccountSale` ya cargada + ESE `AccountSalePayment` persistido —
     * nunca una operación nueva, nunca escribe Firestore, nunca toca
     * `createdAt`.
     */
    printPayment(payment: AccountSalePayment): void {
        const sale = this.accountSale();
        if (!sale) return;
        this.receiptService.print(sale, payment).catch(() => this.toast.error('app.common.errors.general'));
    }

    statusSeverity(status: AccountSaleStatus): AccountSaleTagSeverity {
        switch (status) {
            case 'PENDING':
                return 'warning';
            case 'PAID':
                return 'success';
            case 'DELIVERED':
                return 'info';
            case 'CANCELLED':
                return 'danger';
        }
    }

    private loadPayments(code: string): void {
        this.paymentsLoading.set(true);
        this.accountSalesService
            .listPaymentsPage(code, this.lastPaymentDoc)
            .then((result) => {
                this.payments.set([...this.payments(), ...result.rows]);
                this.paymentsHasMore.set(result.hasMore);
                this.lastPaymentDoc = result.lastDoc;
                this.paymentsLoading.set(false);
            })
            .catch(() => {
                this.paymentsLoading.set(false);
                this.toast.error('app.common.errors.general');
            });
    }
}
