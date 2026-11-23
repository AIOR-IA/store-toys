import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { QueryDocumentSnapshot } from '@angular/fire/firestore';
import { TranslateModule } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { CalendarModule } from 'primeng/calendar';
import { DropdownModule } from 'primeng/dropdown';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import {
    CardsPaginatorComponent,
    ItemsNotFoundComponent,
    SpinnerComponent,
    TitleBarComponent,
} from '@shared/components/ui';
import { MoneyPipe } from '@shared/pipes';
import { SessionService } from '@core/session';
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS, PageSize } from '@core/data';
import { ToastService } from '@core/services';
import { dateFromKey, dateToKey, todayKeyInZone } from '@core/utils/date.util';
import { firstValueFrom } from 'rxjs';
import { AccountSalesService } from '../../../account-sales/account-sales.service';
import { AccountSalePayment } from '../../../account-sales/account-sale.model';
import { SaleDetailDialogComponent } from '../sale-detail-dialog/sale-detail-dialog.component';
import { SalesService, SellerCashboxResult } from '../../sales.service';
import { Sale } from '../../sale.model';

/**
 * Fila de la sección "Abonos de Ventas a Cuenta" (ajuste posterior, prompt
 * §13): el documento `AccountSalePayment` NO guarda el nombre del cliente —
 * `customerName` se resuelve con 1 lectura extra de `accountSales/{code}` por
 * código DISTINTO de la página actual (deduplicado), nunca una por fila ni la
 * colección completa. `null` mientras resuelve o si la cuenta ya no existe.
 */
interface AccountSalePaymentRow {
    payment: AccountSalePayment;
    customerName: string | null;
}

/**
 * Historial de ventas (plan §15.5, alcance Fase 4): el vendedor SOLO ve las
 * suyas del día — ni siquiera puede elegir "ver todas", porque `sellerId` va
 * siempre forzado a su propio `uid`. El admin ve cualquier día y puede
 * filtrar por vendedor. Mismo esqueleto de paginación por cursores que
 * Productos/Usuarios (`hasLoadedOnce` fuera del bloque de carga).
 */
@Component({
    selector: 'app-sales-history',
    standalone: true,
    imports: [
        CommonModule,
        FormsModule,
        ButtonModule,
        CalendarModule,
        DropdownModule,
        TableModule,
        TagModule,
        TooltipModule,
        TranslateModule,
        MoneyPipe,
        TitleBarComponent,
        ItemsNotFoundComponent,
        SpinnerComponent,
        CardsPaginatorComponent,
        SaleDetailDialogComponent,
    ],
    templateUrl: './sales-history.component.html',
})
export class SalesHistoryComponent implements OnInit {
    private readonly salesService = inject(SalesService);
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly sessionService = inject(SessionService);
    private readonly toast = inject(ToastService);

    readonly pageSizeOptions: PageSize[] = PAGE_SIZE_OPTIONS;

    readonly isAdmin = computed(() => {
        const session = this.sessionService.session();
        return session.status === 'active' && session.role === 'admin';
    });
    private readonly currentUid = computed(() => {
        const session = this.sessionService.session();
        return session.status === 'active' ? session.uid : '';
    });

    selectedDate = signal<Date>(new Date());
    sellerId = signal<string | null>(null);
    sellers = signal<{ uid: string; name: string }[]>([]);
    pageSize = signal<PageSize>(DEFAULT_PAGE_SIZE);

    rows = signal<Sale[]>([]);
    total = signal(0);
    hasNext = signal(false);
    hasPrev = signal(false);
    loading = signal(false);
    hasLoadedOnce = signal(false);

    detailSale = signal<Sale | null>(null);

    /**
     * Caja (efectivo/QR) del `dateKey`/`sellerId` actual — SIEMPRE desde
     * `getSellerCashbox` (Function autoritativa en backend), NUNCA sumando
     * `rows()` (que está paginado): cambiar de página nunca cambia este
     * signal. `cashbox()` es `null` mientras carga o si falló, para no
     * mostrar nunca el valor del filtro anterior ni inventar un 0,00 Bs.
     */
    cashboxLoading = signal(false);
    cashboxError = signal(false);
    cashbox = signal<SellerCashboxResult | null>(null);

    /**
     * Abonos de Ventas a Cuenta del `dateKey`/`sellerId` actual (ajuste
     * posterior, sección "Abonos de Ventas a Cuenta" — prompt §13/§19/§20):
     * SECCIÓN SEPARADA de `rows()` (ventas normales) — nunca se mezclan en la
     * misma tabla. Paginación propia "cargar más", independiente de la de
     * Sales (§17).
     */
    accountSalePaymentRows = signal<AccountSalePaymentRow[]>([]);
    accountSalePaymentsLoading = signal(false);
    accountSalePaymentsHasMore = signal(false);
    private accountSalePaymentsCursor: QueryDocumentSnapshot<AccountSalePayment> | null = null;

    private pager = this.salesService.createPager(this.currentFilter(), this.pageSize());

    ngOnInit(): void {
        this.selectedDate.set(dateFromKey(todayKeyInZone('America/La_Paz')));
        if (this.isAdmin()) {
            this.salesService.listSellers().subscribe({
                next: (sellers) => this.sellers.set(sellers),
                error: () => undefined, // el filtro de vendedor es una comodidad, no bloquea el historial
            });
        }
        this.loadFirstPage();
        this.loadCashbox();
        this.loadAccountSalePayments();
    }

    private currentFilter() {
        return {
            dateKey: dateToKey(this.selectedDate()),
            sellerId: this.isAdmin() ? (this.sellerId() ?? undefined) : this.currentUid(),
        };
    }

    onDateChange(date: Date): void {
        this.selectedDate.set(date);
        this.loadFirstPage();
        this.loadCashbox();
        this.loadAccountSalePayments();
    }

    onSellerChange(uid: string | null): void {
        this.sellerId.set(uid);
        this.loadFirstPage();
        this.loadCashbox();
        this.loadAccountSalePayments();
    }

    onPageSizeChange(pageSize: number): void {
        this.pageSize.set(pageSize as PageSize);
        this.loadFirstPage();
    }

    goToFirstPage(): void {
        this.loadFirstPage();
    }

    onNextPage(): void {
        this.loading.set(true);
        this.pager
            .next()
            .then((result) => this.applyResult(result))
            .catch(() => this.onLoadError());
    }

    onPrevPage(): void {
        this.loading.set(true);
        this.pager
            .prev()
            .then((result) => this.applyResult(result))
            .catch(() => this.onLoadError());
    }

    openDetail(sale: Sale): void {
        this.detailSale.set(sale);
    }

    onSaleCancelled(): void {
        this.detailSale.set(null);
        this.loadFirstPage();
        this.loadCashbox();
    }

    /**
     * Adjuntar un voucher (Fase 5) actualiza la venta SIN recargar la
     * página completa (prompt §6): el diálogo ya volvió a leer el documento
     * fresco, así que aquí solo se propaga esa copia al detalle y a la fila
     * correspondiente del listado.
     */
    onSaleUpdated(sale: Sale): void {
        this.detailSale.set(sale);
        this.rows.update((rows) => rows.map((row) => (row.id === sale.id ? sale : row)));
    }

    hasVoucher(sale: Sale): boolean {
        return sale.payments.some((p) => p.method === 'qr' && p.voucherStatus === 'uploaded');
    }

    private loadFirstPage(): void {
        this.loading.set(true);
        this.pager = this.salesService.createPager(this.currentFilter(), this.pageSize());
        this.pager
            .first()
            .then((result) => this.applyResult(result))
            .catch(() => this.onLoadError());
    }

    private applyResult(result: {
        rows: Sale[];
        hasNext: boolean;
        hasPrev: boolean;
        total: number;
    }): void {
        this.rows.set(result.rows);
        this.hasNext.set(result.hasNext);
        this.hasPrev.set(result.hasPrev);
        this.total.set(result.total);
        this.loading.set(false);
        this.hasLoadedOnce.set(true);
    }

    private onLoadError(): void {
        this.loading.set(false);
        this.hasLoadedOnce.set(true);
        this.toast.error('app.common.errors.general');
    }

    /**
     * Carga la caja del `dateKey`/`sellerId` actual (mismo alcance que
     * `currentFilter()`, nunca de `rows()`). Independiente de `loading`/
     * `rows` de la tabla: un error acá nunca rompe el historial.
     */
    private loadCashbox(): void {
        this.cashboxLoading.set(true);
        this.cashboxError.set(false);
        this.cashbox.set(null);
        const filter = this.currentFilter();
        this.salesService.getSellerCashbox(filter.dateKey, filter.sellerId).subscribe({
            next: (result) => {
                this.cashbox.set(result);
                this.cashboxLoading.set(false);
            },
            error: () => {
                this.cashboxError.set(true);
                this.cashboxLoading.set(false);
            },
        });
    }

    /**
     * Primera página de abonos de Ventas a Cuenta del `dateKey`/`sellerId`
     * actual (mismo alcance que `currentFilter()`). Un error aquí nunca
     * bloquea el Historial de Ventas — es una sección secundaria.
     */
    private async loadAccountSalePayments(): Promise<void> {
        this.accountSalePaymentsLoading.set(true);
        this.accountSalePaymentsCursor = null;
        const filter = this.currentFilter();
        try {
            const page = await this.accountSalesService.listPaymentsByDate(filter.dateKey, filter.sellerId);
            const rows = await this.resolveCustomerNames(page.rows);
            this.accountSalePaymentRows.set(rows);
            this.accountSalePaymentsHasMore.set(page.hasMore);
            this.accountSalePaymentsCursor = page.lastDoc;
        } catch {
            this.accountSalePaymentRows.set([]);
            this.accountSalePaymentsHasMore.set(false);
        } finally {
            this.accountSalePaymentsLoading.set(false);
        }
    }

    /** "Cargar más" (prompt §17) — nunca reemplaza la página anterior, la extiende. */
    async loadMoreAccountSalePayments(): Promise<void> {
        if (!this.accountSalePaymentsCursor) return;
        this.accountSalePaymentsLoading.set(true);
        const filter = this.currentFilter();
        try {
            const page = await this.accountSalesService.listPaymentsByDate(
                filter.dateKey,
                filter.sellerId,
                this.accountSalePaymentsCursor,
            );
            const newRows = await this.resolveCustomerNames(page.rows);
            this.accountSalePaymentRows.update((rows) => [...rows, ...newRows]);
            this.accountSalePaymentsHasMore.set(page.hasMore);
            this.accountSalePaymentsCursor = page.lastDoc;
        } finally {
            this.accountSalePaymentsLoading.set(false);
        }
    }

    /**
     * Resuelve `customerName` para una página de abonos con 1 lectura por
     * código DISTINTO (deduplicado vía `Map`), nunca una por fila repetida
     * ni la colección `accountSales` completa.
     */
    private async resolveCustomerNames(payments: AccountSalePayment[]): Promise<AccountSalePaymentRow[]> {
        const distinctCodes = [...new Set(payments.map((p) => p.accountSaleId))];
        const entries = await Promise.all(
            distinctCodes.map(async (code) => {
                try {
                    const sale = await firstValueFrom(this.accountSalesService.getAccountSale(code));
                    return [code, sale?.customerName ?? null] as const;
                } catch {
                    return [code, null] as const;
                }
            }),
        );
        const nameByCode = new Map(entries);
        return payments.map((payment) => ({
            payment,
            customerName: nameByCode.get(payment.accountSaleId) ?? null,
        }));
    }
}
