import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ToastService } from '@core/services';
import { CursorPager, PageResult, PageSize } from '@core/data';
import { LABEL_SIZE_MM } from '@shared/constants';
import { ProductsService } from '../../products.service';
import { Product } from '../../product.model';
import {
    ProductLabelsSheetComponent,
    sanitizeQuantity,
} from './product-labels-sheet.component';

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
/** mismo factor que usa el componente para convertir mm → pt (pdfmake mide en pt). */
const MM_TO_PT = 2.834645669;
const LETTER_WIDTH_PT = 8.5 * 72;

const makeProduct = (n: number): Product =>
    ({
        id: `p${n}`,
        name: `Producto ${n}`,
        code: `MP${String(n).padStart(6, '0')}`,
        codeSource: 'internal',
        barcodeFormat: 'CODE128',
        // El producto 2 no tiene imagen real: no debe abrir el visor.
        imageUrl: n === 2 ? '' : PIXEL,
        isActive: true,
    }) as unknown as Product;

const CATALOG = Array.from({ length: 23 }, (_, i) => makeProduct(i + 1));

/** Paginador en memoria con el mismo contrato que `CursorPager` (sin Firestore). */
class FakePager {
    private index = 0;
    constructor(
        public pageSize: PageSize,
        private readonly items: Product[] = CATALOG,
    ) {}
    first = jasmine.createSpy('first').and.callFake(async () => {
        this.index = 0;
        return this.page();
    });
    next = jasmine.createSpy('next').and.callFake(async () => {
        this.index += 1;
        return this.page();
    });
    prev = jasmine.createSpy('prev').and.callFake(async () => {
        this.index = Math.max(0, this.index - 1);
        return this.page();
    });
    private page(): PageResult<Product> {
        const from = this.index * this.pageSize;
        return {
            rows: this.items.slice(from, from + this.pageSize),
            hasNext: from + this.pageSize < this.items.length,
            hasPrev: this.index > 0,
            total: this.items.length,
        };
    }
}

describe('sanitizeQuantity', () => {
    it('acota a enteros entre 1 y 999', () => {
        expect(sanitizeQuantity(5)).toBe(5);
        expect(sanitizeQuantity(null)).toBe(1);
        expect(sanitizeQuantity(NaN)).toBe(1);
        expect(sanitizeQuantity(0)).toBe(1);
        expect(sanitizeQuantity(-3)).toBe(1);
        expect(sanitizeQuantity(2.9)).toBe(2);
        expect(sanitizeQuantity(5000)).toBe(999);
    });
});

describe('ProductLabelsSheetComponent — paginación y selección global', () => {
    let component: ProductLabelsSheetComponent;
    let fixture: ComponentFixture<ProductLabelsSheetComponent>;
    let createPager: jasmine.Spy;
    let createCodePrefixPager: jasmine.Spy;
    let lookupByCode: jasmine.Spy;
    let pagers: FakePager[];

    const flush = () => new Promise((r) => setTimeout(r));
    const product = (n: number) => CATALOG[n - 1];

    beforeEach(async () => {
        pagers = [];
        createPager = jasmine
            .createSpy('createPager')
            .and.callFake((_f: string, term: string, size: PageSize) => {
                const t = term.trim().toLowerCase();
                const pager = new FakePager(
                    size,
                    CATALOG.filter((p) => p.name.toLowerCase().startsWith(t)),
                );
                pagers.push(pager);
                return pager as unknown as CursorPager<Product>;
            });

        createCodePrefixPager = jasmine
            .createSpy('createCodePrefixPager')
            .and.callFake((prefix: string, size: PageSize) => {
                const code = prefix.trim().toUpperCase();
                return new FakePager(
                    size,
                    CATALOG.filter((p) => p.code.startsWith(code)),
                );
            });
        lookupByCode = jasmine
            .createSpy('lookupByCode')
            .and.callFake((raw: string) =>
                of(CATALOG.find((p) => p.code === raw.trim().toUpperCase()) ?? null),
            );

        await TestBed.configureTestingModule({
            imports: [ProductLabelsSheetComponent, TranslateModule.forRoot()],
            providers: [
                provideHttpClient(),
                {
                    provide: ProductsService,
                    useValue: { createPager, createCodePrefixPager, lookupByCode },
                },
                { provide: ToastService, useValue: { error: jasmine.createSpy('error') } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(ProductLabelsSheetComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await flush();
        fixture.detectChanges();
    });

    it('primera carga: 10 por defecto, productos activos por nombre, una sola consulta', () => {
        // El pager de la propiedad + el que crea `loadFirstPage` en ngOnInit.
        const last = createPager.calls.mostRecent().args;
        expect(last).toEqual(['active', '', 10, 0]);
        expect(component.rows().length).toBe(10);
        expect(pagers[pagers.length - 1].first).toHaveBeenCalledTimes(1);
        expect(component.pageSizeOptions).toEqual([5, 10, 15]);
    });

    it('la selección y las cantidades sobreviven a cambiar de página', async () => {
        component.toggleSelected(product(1), true);
        component.setQuantity(product(1), 3);

        component.onNextPage();
        await flush();
        expect(component.rows()[0].id).toBe('p11');
        component.toggleSelected(product(12), true);
        component.setQuantity(product(12), 2);

        component.onPrevPage();
        await flush();
        expect(component.isSelected(product(1))).toBeTrue();
        expect(component.quantityOf(product(1))).toBe(3);

        component.setQuantity(product(1), 5);
        expect(component.quantityOf(product(1))).toBe(5);
        expect(component.selectedCount()).toBe(2);
        expect(component.labelsCount()).toBe(7);
    });

    it('cambiar el tamaño de página reinicia el cursor pero conserva la selección', async () => {
        component.toggleSelected(product(1), true);
        component.setQuantity(product(1), 4);

        component.onPageSizeChange(5);
        await flush();
        expect(component.rows().length).toBe(5);
        expect(createPager.calls.mostRecent().args[2]).toBe(5);

        component.onPageSizeChange(15);
        await flush();
        expect(component.rows().length).toBe(15);
        expect(component.isSelected(product(1))).toBeTrue();
        expect(component.quantityOf(product(1))).toBe(4);
    });

    it('desmarcar lo elimina de la selección global', () => {
        component.toggleSelected(product(1), true);
        component.toggleSelected(product(2), true);
        component.toggleSelected(product(1), false);

        expect(component.isSelected(product(1))).toBeFalse();
        expect(component.selectedCount()).toBe(1);
    });

    it('marcar de nuevo un producto ya seleccionado no pisa su cantidad', () => {
        component.toggleSelected(product(1), true);
        component.setQuantity(product(1), 6);
        component.toggleSelected(product(1), true);
        expect(component.quantityOf(product(1))).toBe(6);
    });

    it('cantidades inválidas se corrigen al mínimo o al máximo', () => {
        component.toggleSelected(product(1), true);
        component.setQuantity(product(1), null);
        expect(component.quantityOf(product(1))).toBe(1);
        component.setQuantity(product(1), -2);
        expect(component.quantityOf(product(1))).toBe(1);
        component.setQuantity(product(1), 1200);
        expect(component.quantityOf(product(1))).toBe(999);
    });

    it('Generar PDF usa la selección de TODAS las páginas, con sus cantidades', async () => {
        const pdfMakeMod = (await import('pdfmake/build/pdfmake')) as unknown as {
            default: { createPdf: (doc: unknown) => unknown };
        };
        let doc: { content: { table: { body: unknown[][] } }[] } | undefined;
        spyOn(pdfMakeMod.default, 'createPdf').and.callFake(((d: typeof doc) => {
            doc = d;
            return { download: () => undefined };
        }) as never);

        component.toggleSelected(product(1), true); // página 1
        component.setQuantity(product(1), 3);
        component.onNextPage();
        await flush();
        component.toggleSelected(product(12), true); // página 2
        component.setQuantity(product(12), 2);
        component.onNextPage();
        await flush();
        component.toggleSelected(product(21), true); // página 3, la visible

        await component.generatePdf();

        const names = doc!.content[0].table.body
            .flat()
            .map((cell) => (cell as { stack?: { text: string }[] }).stack?.[2]?.text)
            .filter((t): t is string => !!t);
        expect(names).toEqual([
            'PRODUCTO 1',
            'PRODUCTO 1',
            'PRODUCTO 1',
            'PRODUCTO 12',
            'PRODUCTO 12',
            'PRODUCTO 21',
        ]);
    });

    describe('búsqueda por código o nombre', () => {
        const el = () => fixture.nativeElement as HTMLElement;
        const input = () => el().querySelector('app-search-bar input') as HTMLInputElement;
        const ids = () => component.rows().map((p) => p.id);
        const settle = async () => {
            await flush();
            fixture.detectChanges();
            await flush();
            fixture.detectChanges();
        };
        const search = async (term: string) => {
            component.onSearch(term);
            await settle();
        };
        const type = (value: string) => {
            input().value = value;
            input().dispatchEvent(new Event('input'));
        };

        it('SEARCH1) sin búsqueda: listado normal paginado, sin lecturas por código', () => {
            expect(ids().length).toBe(10);
            expect(component.total()).toBe(23);
            expect(component.hasNext()).toBeTrue();
            expect(lookupByCode).not.toHaveBeenCalled();
        });

        it('SEARCH2/3) código exacto, también en minúscula y con espacios', async () => {
            for (const term of ['MP000021', '  mp000021 ']) {
                await search(term);
                expect(ids()).toEqual(['p21']);
                expect(component.total()).toBe(1);
                expect(component.hasNext()).toBeFalse();
            }
            expect(createCodePrefixPager).not.toHaveBeenCalled();
        });

        it('prefijo de código: resultados paginados', async () => {
            await search('mp0000');
            expect(component.total()).toBe(23);
            component.onNextPage();
            await settle();
            expect(ids()[0]).toBe('p11');

            component.onPageSizeChange(15);
            await settle();
            expect(ids().length).toBe(15);
            expect(component.searchTerm()).toBe('mp0000');
        });

        it('un término con forma de código sin coincidencias cae al nombre ("mp3")', async () => {
            await search('mp3');
            expect(createPager.calls.mostRecent().args[1]).toBe('mp3');
            expect(ids()).toEqual([]);
        });

        it('un producto inactivo encontrado por código no se ofrece', async () => {
            lookupByCode.and.returnValue(of({ ...product(21), isActive: false }));
            createCodePrefixPager.and.callFake(
                (_p: string, size: PageSize) => new FakePager(size, []),
            );
            await search('MP000021');
            expect(ids()).toEqual([]);
        });

        it('SEARCH4/5/6) nombre por prefijo, en minúscula y con espacios', async () => {
            for (const term of ['Producto 2', 'producto 2', '  producto 2  ']) {
                await search(term);
                expect(ids()).toEqual(['p2', 'p20', 'p21', 'p22', 'p23']);
            }
        });

        it('SEARCH7) sin resultados: mensaje propio y la selección se conserva', async () => {
            component.toggleSelected(product(1), true);
            await search('zzz');
            expect(el().textContent).toContain('app.products.labels.searchEmpty');
            expect(el().textContent).toContain('app.products.labels.generatePdf');
            expect(component.selectedCount()).toBe(1);
        });

        it('SEARCH8) "Buscar" vacío o borrar el input restaura el listado', async () => {
            await search('producto 2');
            await search('');
            expect(component.total()).toBe(23);

            type('producto 2');
            input().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
            await settle();
            expect(component.total()).toBe(5);
            type('');
            await settle();
            expect(component.searchTerm()).toBe('');
            expect(component.total()).toBe(23);
        });

        it('SEARCH9) Enter ejecuta la búsqueda', async () => {
            type('mp000021');
            input().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
            await settle();
            expect(ids()).toEqual(['p21']);
            expect(input().value).toBe('mp000021');
        });

        it('SEARCH10-20) la selección y las cantidades son globales', async () => {
            component.toggleSelected(product(1), true);
            component.setQuantity(product(1), 3);
            component.onNextPage();
            await settle();

            await search('MP000021');
            component.toggleSelected(product(21), true);
            component.setQuantity(product(21), 2);
            expect(component.quantityOf(product(1))).toBe(3);

            await search('');
            component.onNextPage();
            await settle();
            component.toggleSelected(product(12), true);
            expect(component.selectedCount()).toBe(3);
            expect(component.labelsCount()).toBe(6);

            await search('mp000001');
            expect(component.quantityOf(component.rows()[0])).toBe(3);
            const box = el().querySelector('p-checkbox input') as HTMLInputElement;
            expect(box.checked).toBeTrue();

            box.click();
            await settle();
            await search('');
            expect(component.isSelected(product(1))).toBeFalse();
            expect(component.selectedCount()).toBe(2);
            expect(component.labelsCount()).toBe(3);
        });

        it('SEARCH21-24) el PDF usa toda la selección aunque haya una búsqueda activa', async () => {
            const pdfMakeMod = (await import('pdfmake/build/pdfmake')) as unknown as {
                default: { createPdf: (doc: unknown) => unknown };
            };
            let doc: { content: { table: { body: unknown[][] } }[] } | undefined;
            spyOn(pdfMakeMod.default, 'createPdf').and.callFake(((d: typeof doc) => {
                doc = d;
                return { download: () => undefined };
            }) as never);

            component.toggleSelected(product(1), true);
            component.setQuantity(product(1), 2);
            component.onNextPage();
            await settle();
            component.toggleSelected(product(12), true);
            await search('mp000021');
            component.toggleSelected(product(21), true);
            await search('zzz');

            await component.generatePdf();

            const codes = doc!.content[0].table.body
                .flat()
                .map((cell) => (cell as { stack?: { text: string }[] }).stack?.[1]?.text)
                .filter((t): t is string => !!t);
            expect(codes).toEqual(['MP000001', 'MP000001', 'MP000012', 'MP000021']);
        });
    });

    describe('distribución en filas de 4 columnas (ajuste posterior)', () => {
        const run = async (quantity: number) => {
            const pdfMakeMod = (await import('pdfmake/build/pdfmake')) as unknown as {
                default: { createPdf: (doc: unknown) => unknown };
            };
            let doc:
                | {
                      pageSize: string;
                      pageMargins: [number, number, number, number];
                      content: {
                          table: { widths: number[]; body: unknown[][] };
                          layout: {
                              paddingLeft: (i: number) => number;
                              paddingRight: (i: number) => number;
                          };
                      }[];
                  }
                | undefined;
            const spy = spyOn(pdfMakeMod.default, 'createPdf').and.callFake(((
                d: typeof doc,
            ) => {
                doc = d;
                return { download: () => undefined };
            }) as never);

            component.toggleSelected(product(1), true);
            component.setQuantity(product(1), quantity);
            await component.generatePdf();
            spy.calls.reset();

            return doc!;
        };

        it('1 etiqueta → 1 fila con 4 columnas (padding con celdas vacías)', async () => {
            const doc = await run(1);
            expect(doc.content[0].table.widths.length).toBe(4);
            expect(doc.content[0].table.body.length).toBe(1);
            expect(doc.content[0].table.body[0].length).toBe(4);
        });

        it('3 etiquetas → 1 fila de 4 columnas, con 1 celda vacía de relleno', async () => {
            const doc = await run(3);
            expect(doc.content[0].table.body.length).toBe(1);
            expect(doc.content[0].table.body[0].length).toBe(4);
        });

        it('4 etiquetas → exactamente 1 fila completa', async () => {
            const doc = await run(4);
            expect(doc.content[0].table.body.length).toBe(1);
            expect(doc.content[0].table.body[0].length).toBe(4);
        });

        it('5 etiquetas → 4 + 1 (dos filas)', async () => {
            const doc = await run(5);
            expect(doc.content[0].table.body.length).toBe(2);
            expect(doc.content[0].table.body[0].length).toBe(4);
            expect(doc.content[0].table.body[1].length).toBe(4); // relleno hasta 4
        });

        it('8 etiquetas → 4 + 4 (dos filas completas)', async () => {
            const doc = await run(8);
            expect(doc.content[0].table.body.length).toBe(2);
        });

        it('10 etiquetas → 4 + 4 + 2 (tres filas)', async () => {
            const doc = await run(10);
            expect(doc.content[0].table.body.length).toBe(3);
        });

        it('12 etiquetas → 4 + 4 + 4 (tres filas completas)', async () => {
            const doc = await run(12);
            expect(doc.content[0].table.body.length).toBe(3);
        });

        it('13 etiquetas → 4 + 4 + 4 + 1 (cuatro filas)', async () => {
            const doc = await run(13);
            expect(doc.content[0].table.body.length).toBe(4);
        });
    });

    describe('centrado horizontal (ajuste posterior: margen izq. = margen der.)', () => {
        const run = async () => {
            const pdfMakeMod = (await import('pdfmake/build/pdfmake')) as unknown as {
                default: { createPdf: (doc: unknown) => unknown };
            };
            let doc:
                | {
                      pageSize: string;
                      pageMargins: [number, number, number, number];
                      content: {
                          table: { widths: number[]; body: unknown[][] };
                          layout: {
                              paddingLeft: (i: number) => number;
                              paddingRight: (i: number) => number;
                          };
                      }[];
                  }
                | undefined;
            spyOn(pdfMakeMod.default, 'createPdf').and.callFake(((d: typeof doc) => {
                doc = d;
                return { download: () => undefined };
            }) as never);

            component.toggleSelected(product(1), true);
            component.setQuantity(product(1), 4);
            await component.generatePdf();
            return doc!;
        };

        it('mantiene hoja Carta y las 4 columnas ya validadas', async () => {
            const doc = await run();
            expect(doc.pageSize).toBe('LETTER');
            expect(doc.content[0].table.widths.length).toBe(4);
        });

        it('NO cambió el ancho de columna: sigue siendo LABEL_SIZE_MM.width en puntos (barcode intacto)', async () => {
            const doc = await run();
            const expectedWidthPt = LABEL_SIZE_MM.width * MM_TO_PT;
            for (const width of doc.content[0].table.widths) {
                expect(width).toBeCloseTo(expectedWidthPt, 6);
            }
        });

        it('elimina el padding horizontal interno de la tabla (causa real del desplazamiento)', async () => {
            const doc = await run();
            const { layout } = doc.content[0];
            for (let i = 0; i < 4; i++) {
                expect(layout.paddingLeft(i)).toBe(0);
                expect(layout.paddingRight(i)).toBe(0);
            }
        });

        it('margen izquierdo y derecho quedan EXACTAMENTE iguales', async () => {
            const doc = await run();
            const [left, , right] = doc.pageMargins;
            expect(left).toBeCloseTo(right, 9);
        });

        it('margen vertical (arriba/abajo) permanece en 10mm, sin cambios', async () => {
            const doc = await run();
            const [, top, , bottom] = doc.pageMargins;
            expect(top).toBeCloseTo(10 * MM_TO_PT, 6);
            expect(bottom).toBeCloseTo(10 * MM_TO_PT, 6);
        });

        it('el bloque completo (4 columnas + márgenes) cabe exacto en el ancho de la hoja Carta, sin recorte', async () => {
            const doc = await run();
            const [left, , right] = doc.pageMargins;
            const tableWidth = doc.content[0].table.widths.reduce((a, b) => a + b, 0);
            expect(left + tableWidth + right).toBeCloseTo(LETTER_WIDTH_PT, 6);
        });
    });

    it('muestra el nombre en MAYÚSCULAS sin alterar el dato del producto', () => {
        const el = fixture.nativeElement as HTMLElement;
        const names = [...el.querySelectorAll('p-checkbox')].map((c) =>
            c.closest('div.flex')!.children[2].textContent!.trim(),
        );
        expect(names[0]).toBe('PRODUCTO 1');
        expect(component.rows()[0].name).toBe('Producto 1');
    });

    describe('visor de imagen', () => {
        // Un `app-product-image` por fila siempre (imagen real o placeholder):
        // a diferencia de `img.w-8`, la posición no se desalinea cuando una
        // fila sin imagen deja de ser un `<img>`.
        const thumb = (i: number) => {
            const host = (fixture.nativeElement as HTMLElement).querySelectorAll('app-product-image')[i];
            return (host.querySelector('img') ?? host.querySelector('div')) as HTMLElement;
        };

        it('click en la miniatura abre el visor con esa imagen, sin tocar checkbox ni cantidad', () => {
            component.toggleSelected(product(1), true);
            component.setQuantity(product(1), 3);
            fixture.detectChanges();

            thumb(0).click();
            fixture.detectChanges();

            expect(component.viewerSrc()).toBe(PIXEL);
            expect(component.isSelected(product(1))).toBeTrue();
            expect(component.quantityOf(product(1))).toBe(3);
            expect(component.selectedCount()).toBe(1);
        });

        it('click en la miniatura de un producto NO seleccionado no lo selecciona', () => {
            thumb(2).click();
            fixture.detectChanges();
            expect(component.viewerSrc()).toBe(PIXEL);
            expect(component.selectedCount()).toBe(0);
        });

        it('producto sin imagen real: no abre el visor', () => {
            thumb(1).click(); // producto 2
            fixture.detectChanges();
            expect(component.viewerSrc()).toBeNull();
        });

        it('N) producto sin imagen: placeholder con icono, sin <img>, sin romper la fila', () => {
            const hosts = (fixture.nativeElement as HTMLElement).querySelectorAll('app-product-image');
            expect(hosts.length).toBe(10); // una por fila, también en la que no tiene foto

            const placeholder = hosts[1]; // producto 2
            expect(placeholder.querySelector('img')).toBeNull();
            expect(placeholder.querySelector('i.fa-image')).not.toBeNull();

            expect(hosts[0].querySelector('img')).not.toBeNull(); // producto 1 sí tiene foto
        });

        it('cerrar el visor conserva selección, cantidad y página', async () => {
            component.toggleSelected(product(1), true);
            component.setQuantity(product(1), 3);
            component.onNextPage();
            await flush();
            fixture.detectChanges();

            thumb(0).click();
            fixture.detectChanges();
            expect(component.viewerSrc()).toBe(PIXEL);
            component.viewerSrc.set(null); // (closed) del visor
            fixture.detectChanges();

            expect(component.rows()[0].id).toBe('p11');
            expect(component.isSelected(product(1))).toBeTrue();
            expect(component.quantityOf(product(1))).toBe(3);
        });
    });
});
