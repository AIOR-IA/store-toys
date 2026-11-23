import { CommonModule } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import {
    CardsPaginatorComponent,
    FilterTabComponent,
    FilterTabOption,
    ItemsNotFoundComponent,
    SearchBarComponent,
    SpinnerComponent,
    TitleBarComponent,
} from '@shared/components/ui';
import { MoneyPipe } from '@shared/pipes';
import { ToastService } from '@core/services';
import { formatCompactItemsLine } from '../../account-sale-items.util';
import {
    ACCOUNT_SALE_PAGE_SIZE_OPTIONS,
    AccountSalePageSize,
    AccountSalesFilter,
    AccountSalesService,
    DEFAULT_ACCOUNT_SALE_PAGE_SIZE,
    looksLikeAccountSaleCode,
} from '../../account-sales.service';
import { AccountSale, AccountSaleStatus } from '../../account-sale.model';
import { SaleItem } from '../../../sales/sale.model';

/** Cuántas líneas se muestran antes de colapsar en "+N más" (prompt §7). */
const MAX_COMPACT_ITEMS = 3;

type AccountSaleTagSeverity = 'warning' | 'success' | 'info' | 'danger';

/**
 * Listado de Ventas a Cuenta (nuevo módulo, FASE B, plan §26): mismo
 * esqueleto de paginación por cursores que Productos/Gift Cards, con
 * búsqueda única (código AC O cliente, igual criterio que
 * `looksLikeCode`/`nameLower` de Productos — prompt §13).
 *
 * Toma el PATRÓN visual/técnico de `sales-history`/`gift-card-list` (filtro +
 * búsqueda + tabla + paginador), pero no es una copia: estados, saldo y
 * búsqueda son propios de este módulo (prompt §30).
 */
@Component({
    selector: 'app-account-sale-list',
    standalone: true,
    imports: [
        CommonModule,
        RouterLink,
        TableModule,
        TagModule,
        TooltipModule,
        ButtonModule,
        TranslateModule,
        MoneyPipe,
        TitleBarComponent,
        SearchBarComponent,
        FilterTabComponent,
        ItemsNotFoundComponent,
        SpinnerComponent,
        CardsPaginatorComponent,
    ],
    templateUrl: './account-sale-list.component.html',
})
export class AccountSaleListComponent implements OnInit {
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly toast = inject(ToastService);

    readonly filterOptions: FilterTabOption<AccountSalesFilter>[] = [
        { label: 'app.accountSales.filters.all', icon: 'fas fa-list', value: 'all' },
        { label: 'app.accountSales.filters.PENDING', icon: 'fas fa-clock', value: 'PENDING' },
        { label: 'app.accountSales.filters.PAID', icon: 'fas fa-circle-check', value: 'PAID' },
        { label: 'app.accountSales.filters.DELIVERED', icon: 'fas fa-box-open', value: 'DELIVERED' },
        { label: 'app.accountSales.filters.CANCELLED', icon: 'fas fa-ban', value: 'CANCELLED' },
    ];
    readonly pageSizeOptions: AccountSalePageSize[] = ACCOUNT_SALE_PAGE_SIZE_OPTIONS;

    filter = signal<AccountSalesFilter>('all');
    searchTerm = signal('');
    pageSize = signal<AccountSalePageSize>(DEFAULT_ACCOUNT_SALE_PAGE_SIZE);

    rows = signal<AccountSale[]>([]);
    total = signal(0);
    hasNext = signal(false);
    hasPrev = signal(false);
    loading = signal(false);
    hasLoadedOnce = signal(false);
    /** true cuando `rows` viene de un lookup exacto por código, no del paginador. */
    singleResultMode = signal(false);

    private pager = this.accountSalesService.createPager(this.filter(), this.searchTerm(), this.pageSize());

    ngOnInit(): void {
        this.loadFirstPage();
    }

    onFilterChange(filter: AccountSalesFilter): void {
        this.filter.set(filter);
        this.searchTerm.set('');
        this.singleResultMode.set(false);
        this.loadFirstPage();
    }

    onSearch(term: string): void {
        this.searchTerm.set(term);

        if (looksLikeAccountSaleCode(term)) {
            this.loading.set(true);
            this.accountSalesService.lookupByCode(term).subscribe({
                next: (row) => {
                    if (row) {
                        this.rows.set([row]);
                        this.total.set(1);
                        this.hasNext.set(false);
                        this.hasPrev.set(false);
                        this.singleResultMode.set(true);
                        this.loading.set(false);
                        this.hasLoadedOnce.set(true);
                    } else {
                        this.singleResultMode.set(false);
                        this.loadFirstPage();
                    }
                },
                error: () => this.onLoadError(),
            });
            return;
        }

        this.singleResultMode.set(false);
        this.loadFirstPage();
    }

    onPageSizeChange(pageSize: number): void {
        this.pageSize.set(pageSize as AccountSalePageSize);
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

    /** "2x AUTO ROJO · 1x OSO DE FELPA" (prompt §7-§8) — PRODUCT y EXTRA se tratan igual. */
    compactItemsLabel(items: SaleItem[]): string {
        return formatCompactItemsLine(items, MAX_COMPACT_ITEMS).label;
    }

    /** Cuántos items quedan fuera del resumen compacto (prompt §7: "+2 más"). */
    extraItemsCount(items: SaleItem[]): number {
        return formatCompactItemsLine(items, MAX_COMPACT_ITEMS).moreCount;
    }

    /** Lista completa, sin recortar — para el tooltip. */
    fullItemsLabel(items: SaleItem[]): string {
        return formatCompactItemsLine(items).label;
    }

    /** Clave del estado vacío a mostrar (prompt §17): distingue "colección vacía" de
     * "búsqueda sin resultados" — un código/nombre buscado deja `searchTerm` con texto
     * aunque el lookup haya caído de vuelta al paginador normal (§25 del harness). */
    emptyStateMessage(): string {
        return this.singleResultMode() || this.searchTerm()
            ? 'app.accountSales.emptySearch'
            : 'app.accountSales.empty';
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

    private loadFirstPage(): void {
        this.loading.set(true);
        this.pager = this.accountSalesService.createPager(this.filter(), this.searchTerm(), this.pageSize());
        this.pager
            .first()
            .then((result) => this.applyResult(result))
            .catch(() => this.onLoadError());
    }

    private applyResult(result: {
        rows: AccountSale[];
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
}
