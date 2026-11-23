import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CurrencyPipe } from '@angular/common';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ToastService } from '@core/services';
import { AccountSale } from '../../account-sale.model';
import {
    ACCOUNT_SALE_PAGE_SIZE_OPTIONS,
    AccountSalesService,
    DEFAULT_ACCOUNT_SALE_PAGE_SIZE,
} from '../../account-sales.service';
import { AccountSaleListComponent } from './account-sale-list.component';

const makeRow = (overrides: Partial<AccountSale> = {}): AccountSale =>
    ({
        code: 'AC000025',
        customerName: 'Juan Pérez',
        customerNameLower: 'juan perez',
        items: [
            { kind: 'PRODUCT', productId: 'p1', code: 'MP000001', name: 'Auto rojo', unitPriceCents: 10000, quantity: 2, subtotalCents: 20000 },
            { kind: 'PRODUCT', productId: 'p2', code: 'MP000002', name: 'Auto azul', unitPriceCents: 10000, quantity: 1, subtotalCents: 10000 },
            { kind: 'EXTRA', name: 'Oso de felpa', unitPriceCents: 30000, quantity: 1, subtotalCents: 30000 },
            { kind: 'EXTRA', name: 'Envoltorio', unitPriceCents: 500, quantity: 1, subtotalCents: 500 },
        ],
        subtotalCents: 60500,
        totalCents: 150000,
        paidCents: 100000,
        balanceCents: 50000,
        status: 'PENDING',
        createdAt: { toDate: () => new Date('2026-11-22T16:30:00') } as any,
        createdBy: 'uid1',
        createdByName: 'Lenar',
        dateKey: '2026-11-22',
        monthKey: '2026-11',
        year: 2026,
        paidAt: null,
        deliveredAt: null,
        deliveredBy: null,
        deliveredByName: null,
        cancelledAt: null,
        cancelledBy: null,
        cancelledByName: null,
        cancelReason: null,
        ...overrides,
    }) as AccountSale;

describe('AccountSaleListComponent', () => {
    let fixture: ComponentFixture<AccountSaleListComponent>;
    let component: AccountSaleListComponent;
    let lookupByCode: jasmine.Spy;
    let createPager: jasmine.Spy;

    const emptyPager = () => ({
        first: () => Promise.resolve({ rows: [], hasNext: false, hasPrev: false, total: 0 }),
        next: () => Promise.resolve({ rows: [], hasNext: false, hasPrev: false, total: 0 }),
        prev: () => Promise.resolve({ rows: [], hasNext: false, hasPrev: false, total: 0 }),
    });
    const pagerWith = (rows: AccountSale[]) => ({
        first: () => Promise.resolve({ rows, hasNext: false, hasPrev: false, total: rows.length }),
        next: () => Promise.resolve({ rows: [], hasNext: false, hasPrev: false, total: rows.length }),
        prev: () => Promise.resolve({ rows: [], hasNext: false, hasPrev: false, total: rows.length }),
    });

    beforeEach(async () => {
        lookupByCode = jasmine.createSpy('lookupByCode').and.returnValue(of(null));
        createPager = jasmine.createSpy('createPager').and.returnValue(emptyPager());

        await TestBed.configureTestingModule({
            imports: [AccountSaleListComponent, TranslateModule.forRoot()],
            providers: [
                provideRouter([]),
                provideNoopAnimations(),
                CurrencyPipe,
                {
                    provide: AccountSalesService,
                    useValue: { createPager, lookupByCode },
                },
                { provide: ToastService, useValue: { error: jasmine.createSpy('error') } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(AccountSaleListComponent);
        component = fixture.componentInstance;
    });

    it('B3. el tamaño de página por defecto es 7', () => {
        expect(component.pageSize()).toBe(7);
        expect(DEFAULT_ACCOUNT_SALE_PAGE_SIZE).toBe(7);
    });

    it('B4. las opciones de paginación son exactamente 5/7/10', () => {
        expect(component.pageSizeOptions).toEqual([5, 7, 10]);
        expect(ACCOUNT_SALE_PAGE_SIZE_OPTIONS).toEqual([5, 7, 10]);
    });

    it('B5. la paginación pasa por el paginador de cursores — nunca una lectura sin límite', async () => {
        fixture.detectChanges();
        await fixture.whenStable();
        // createPager() es la ÚNICA vía por la que el componente obtiene filas: el mock de
        // arriba jamás devuelve más de lo que su `pager.first()` entrega explícitamente, así
        // que una colección completa cargada de más haría que `createPager` se llamara con
        // información adicional o que el componente leyera otra cosa — ninguna de las dos pasa.
        expect(createPager).toHaveBeenCalledWith('all', '', 7);
    });

    it('B8. filtro PENDING: se propaga al pager y vuelve a la primera página', () => {
        fixture.detectChanges();
        createPager.calls.reset();
        component.onFilterChange('PENDING');
        expect(component.filter()).toBe('PENDING');
        expect(createPager).toHaveBeenCalledWith('PENDING', '', 7);
    });

    it('B9. filtro PAID', () => {
        fixture.detectChanges();
        component.onFilterChange('PAID');
        expect(component.filter()).toBe('PAID');
    });

    it('B10. filtro DELIVERED', () => {
        fixture.detectChanges();
        component.onFilterChange('DELIVERED');
        expect(component.filter()).toBe('DELIVERED');
    });

    it('B11. filtro CANCELLED', () => {
        fixture.detectChanges();
        component.onFilterChange('CANCELLED');
        expect(component.filter()).toBe('CANCELLED');
    });

    it('cambiar de filtro vuelve a la primera página y limpia la búsqueda puntual', () => {
        fixture.detectChanges();
        component.searchTerm.set('AC000025');
        component.singleResultMode.set(true);
        component.onFilterChange('PAID');
        expect(component.searchTerm()).toBe('');
        expect(component.singleResultMode()).toBeFalse();
    });

    it('B6. búsqueda por código AC: lookup directo, nunca el paginador', () => {
        const row = makeRow();
        lookupByCode.and.returnValue(of(row));
        fixture.detectChanges();
        createPager.calls.reset();

        component.onSearch('AC000025');

        expect(lookupByCode).toHaveBeenCalledWith('AC000025');
        expect(createPager).not.toHaveBeenCalled();
        expect(component.rows()).toEqual([row]);
        expect(component.singleResultMode()).toBeTrue();
    });

    it('B7. búsqueda por cliente (minúsculas): cae al paginador, nunca a lookupByCode', () => {
        fixture.detectChanges();
        lookupByCode.calls.reset();
        createPager.calls.reset();

        component.onSearch('juan');

        expect(lookupByCode).not.toHaveBeenCalled();
        expect(createPager).toHaveBeenCalledWith('all', 'juan', 7);
        expect(component.singleResultMode()).toBeFalse();
    });

    it('un código AC inexistente cae de vuelta al paginador normal (mismo criterio que Productos/Gift Cards)', () => {
        lookupByCode.and.returnValue(of(null));
        fixture.detectChanges();

        component.onSearch('AC999999');

        expect(component.singleResultMode()).toBeFalse();
    });

    it('B12. productos compactos: máximo 3 líneas, "+N más" para el resto', () => {
        const row = makeRow();
        expect(component.compactItemsLabel(row.items)).toBe('2x AUTO ROJO · 1x AUTO AZUL · 1x OSO DE FELPA');
        expect(component.extraItemsCount(row.items)).toBe(1);
    });

    it('B13. PRODUCT y EXTRA se muestran con el mismo formato ("Nx NOMBRE")', () => {
        const row = makeRow();
        const [productLine, , extraLine] = component.compactItemsLabel(row.items).split(' · ');
        expect(productLine).toBe('2x AUTO ROJO');
        expect(extraLine).toBe('1x OSO DE FELPA');
    });

    it('B24. estado vacío: sin búsqueda → mensaje de colección vacía', () => {
        fixture.detectChanges();
        expect(component.emptyStateMessage()).toBe('app.accountSales.empty');
    });

    it('B25. estado vacío de búsqueda: con término buscado → mensaje de "sin resultados"', () => {
        createPager.and.returnValue(emptyPager());
        fixture.detectChanges();

        component.onSearch('juan');

        expect(component.rows()).toEqual([]);
        expect(component.emptyStateMessage()).toBe('app.accountSales.emptySearch');
    });

    it('muestra filas cuando el pager las entrega', async () => {
        const row = makeRow();
        createPager.and.returnValue(pagerWith([row]));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.rows()).toEqual([row]);
        expect(component.emptyStateMessage()).toBe('app.accountSales.empty');
    });
});
