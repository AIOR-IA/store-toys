import { CurrencyPipe } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { SettingsService } from '@core/services';
import { fromCents } from '@core/utils';
import { AccountSale, AccountSalePayment } from './account-sale.model';
import { AccountSaleReceiptService } from './account-sale-receipt.service';

/**
 * Recibo de Venta a Cuenta (nuevo módulo, FASE D). Mismo estilo de prueba
 * que `gift-card-receipt.service.spec.ts`/`sale-receipt.service.spec.ts`:
 * se intercepta `pdfmake.createPdf` y se inspecciona el documento como
 * texto, en vez de renderizar un PDF real. `TranslateModule.forRoot()` sin
 * loader no traduce — `instant(key)` devuelve la CLAVE tal cual, así que
 * las aserciones comprueban la clave i18n correcta (prueba que el recibo
 * depende del dato real, no de un texto fijo) + el monto exacto vía el
 * mismo `CurrencyPipe` que usa el servicio.
 */
describe('AccountSaleReceiptService', () => {
    let currencyPipe: CurrencyPipe;
    let service: AccountSaleReceiptService;

    const money = (cents: number) => currencyPipe.transform(fromCents(cents), 'BOB', 'Bs', '1.2-2') ?? '';

    const baseSale = (overrides: Partial<AccountSale> = {}): AccountSale =>
        ({
            code: 'AC000025',
            customerName: 'Juan Pérez',
            customerNameLower: 'juan perez',
            items: [
                { kind: 'PRODUCT', productId: 'p1', code: 'MP000004', name: 'Auto rojo', unitPriceCents: 30000, quantity: 2, subtotalCents: 60000 },
                { kind: 'PRODUCT', productId: 'p2', code: 'MP000001', name: 'Auto azul', unitPriceCents: 40000, quantity: 1, subtotalCents: 40000 },
                { kind: 'EXTRA', name: 'Oso de felpa', unitPriceCents: 50000, quantity: 1, subtotalCents: 50000 },
            ],
            subtotalCents: 150000,
            totalCents: 150000,
            paidCents: 0,
            balanceCents: 150000,
            status: 'PENDING',
            createdAt: { toDate: () => new Date('2026-11-22T16:00:00') } as any,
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

    const basePayment = (overrides: Partial<AccountSalePayment> = {}): AccountSalePayment =>
        ({
            id: 'pay1',
            accountSaleId: 'AC000025',
            payments: [{ method: 'cash', amountCents: 75000 }],
            amountCents: 75000,
            balanceBeforeCents: 150000, // primer abono por defecto
            balanceAfterCents: 75000,
            cashCents: 75000,
            qrCents: 0,
            giftCardCents: 0,
            performedBy: 'uid2',
            performedByName: 'Mariela Flores',
            createdAt: { toDate: () => new Date('2026-11-17T10:00:00') } as any,
            dateKey: '2026-11-17',
            monthKey: '2026-11',
            year: 2026,
            ...overrides,
        }) as AccountSalePayment;

    const run = async (accountSale: AccountSale, payment: AccountSalePayment): Promise<string> => {
        const pdfMakeMod = (await import('pdfmake/build/pdfmake')) as unknown as {
            default: { createPdf: (doc: unknown) => unknown };
        };
        let doc: unknown;
        const spy = spyOn(pdfMakeMod.default, 'createPdf').and.callFake(((d: unknown) => {
            doc = d;
            return { print: () => undefined };
        }) as never);
        await service.print(accountSale, payment);
        spy.calls.reset();
        return JSON.stringify(doc);
    };

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [TranslateModule.forRoot()],
            providers: [
                CurrencyPipe,
                {
                    provide: SettingsService,
                    useValue: {
                        getSettings: () =>
                            of({
                                storeName: 'Mi Pimpollito',
                                storeTagline: 'JUGUETERÍA',
                                storeDescription: 'Oruro, Bolivia',
                                address: 'Calle Falsa 123',
                                phone: '70000000',
                                timezone: 'America/La_Paz',
                            }),
                    },
                },
            ],
        });
        currencyPipe = TestBed.inject(CurrencyPipe);
        service = TestBed.inject(AccountSaleReceiptService);
    });

    // ---------- Primer abono: items completos ----------

    it('D2. el primer recibo incluye la tabla de items completa', async () => {
        const text = await run(baseSale(), basePayment());
        expect(text).toContain('app.sales.receipt.columns.code');
        expect(text).toContain('app.sales.receipt.columns.product');
    });

    it('D3. PRODUCT muestra su código real', async () => {
        const text = await run(baseSale(), basePayment());
        expect(text).toContain('MP000004');
        expect(text).toContain('MP000001');
    });

    it('D4. EXTRA funciona sin código, usando el badge compartido de Ventas', async () => {
        const text = await run(baseSale(), basePayment());
        expect(text).toContain('app.sales.extra.badge');
        expect(text).toContain('OSO DE FELPA');
    });

    it('D5. primer recibo: Total de la compra = totalCents', async () => {
        const text = await run(baseSale(), basePayment());
        expect(text).toContain('app.accountSales.receipt.totalPurchase');
        expect(text).toContain(money(150000));
    });

    it('D6. primer recibo: Abono realizado hoy = amountCents', async () => {
        const text = await run(baseSale(), basePayment());
        expect(text).toContain('app.accountSales.receipt.paymentToday');
        expect(text).toContain(money(75000));
    });

    it('D7. primer recibo: Saldo pendiente = balanceAfterCents', async () => {
        const text = await run(baseSale(), basePayment());
        expect(text).toContain('app.accountSales.receipt.balancePending');
        expect(text).toContain(money(75000));
    });

    // ---------- Abonos posteriores: formato compacto ----------

    it('D8. un abono posterior usa el formato compacto, SIN la tabla de items ni "Total de la compra"', async () => {
        const second = basePayment({ balanceBeforeCents: 75000, balanceAfterCents: 50000, amountCents: 25000 });
        const text = await run(baseSale(), second);
        expect(text).toContain('app.accountSales.receipt.itemsCompactLabel');
        expect(text).toContain('2x AUTO ROJO');
        expect(text).not.toContain('app.sales.receipt.columns.code');
        expect(text).not.toContain('app.accountSales.receipt.totalPurchase');
        expect(text).toContain('app.accountSales.receipt.previousPaid');
    });

    it('D9/D24 (vía §23). previousPaid y totalPaid se reconstruyen del snapshot, nunca de accountSale.paidCents actual', async () => {
        // accountSale.paidCents dice "0" (no avanzó desde la creación), pero el
        // recibo histórico de este SEGUNDO abono debe seguir mostrando 75000/100000.
        const staleSale = baseSale({ paidCents: 0, balanceCents: 150000 });
        const second = basePayment({ balanceBeforeCents: 75000, balanceAfterCents: 50000, amountCents: 25000 });
        const text = await run(staleSale, second);
        expect(text).toContain(money(75000)); // previousPaid
        expect(text).toContain(money(100000)); // totalPaidAfter
    });

    // ---------- Formas de pago ----------

    it('D11. Efectivo', async () => {
        const text = await run(baseSale(), basePayment({ payments: [{ method: 'cash', amountCents: 75000 }] }));
        expect(text).toContain('app.sales.payment.cash');
        expect(text).toContain(money(75000));
    });

    it('D12. QR', async () => {
        const text = await run(baseSale(), basePayment({ payments: [{ method: 'qr', amountCents: 75000 }] }));
        expect(text).toContain('app.sales.payment.qr');
    });

    it('D13. Efectivo + QR: cada componente por separado', async () => {
        const text = await run(
            baseSale(),
            basePayment({ payments: [{ method: 'cash', amountCents: 50000 }, { method: 'qr', amountCents: 25000 }] }),
        );
        expect(text).toContain('app.sales.payment.cash');
        expect(text).toContain('app.sales.payment.qr');
        expect(text).toContain(money(50000));
        expect(text).toContain(money(25000));
    });

    it('D14. Gift Card', async () => {
        const text = await run(
            baseSale(),
            basePayment({
                payments: [{ method: 'giftcard', amountCents: 75000, giftCardId: 'GC000001', giftCardCode: 'GC000001', giftCardCycleId: 'cy1' }],
            }),
        );
        expect(text).toContain('app.sales.payment.giftcard');
        expect(text).toContain('GC000001');
    });

    it('D15. Gift Card + Efectivo', async () => {
        const text = await run(
            baseSale(),
            basePayment({
                payments: [
                    { method: 'giftcard', amountCents: 50000, giftCardId: 'GC000001', giftCardCode: 'GC000001', giftCardCycleId: 'cy1' },
                    { method: 'cash', amountCents: 25000 },
                ],
            }),
        );
        expect(text).toContain('app.sales.payment.giftcard');
        expect(text).toContain('app.sales.payment.cash');
    });

    it('D16. Gift Card + QR', async () => {
        const text = await run(
            baseSale(),
            basePayment({
                payments: [
                    { method: 'giftcard', amountCents: 50000, giftCardId: 'GC000001', giftCardCode: 'GC000001', giftCardCycleId: 'cy1' },
                    { method: 'qr', amountCents: 25000 },
                ],
            }),
        );
        expect(text).toContain('app.sales.payment.giftcard');
        expect(text).toContain('app.sales.payment.qr');
    });

    it('D17. Gift Card muestra saldo antes/después desde el snapshot del propio pago', async () => {
        const text = await run(
            baseSale(),
            basePayment({
                payments: [
                    {
                        method: 'giftcard',
                        amountCents: 20000,
                        giftCardId: 'GC000001',
                        giftCardCode: 'GC000001',
                        giftCardCycleId: 'cy1',
                        giftCardBalanceBeforeCents: 50000,
                        giftCardBalanceAfterCents: 30000,
                    },
                ],
            }),
        );
        expect(text).toContain('app.sales.giftCard.balanceBeforeLabel');
        expect(text).toContain('app.sales.giftCard.balanceAfterLabel');
        expect(text).toContain(money(50000));
        expect(text).toContain(money(30000));
    });

    // ---------- Pendiente / completado ----------

    it('D18. balanceAfterCents > 0 → mensaje de pendiente, nunca "PAGO COMPLETADO"', async () => {
        const text = await run(baseSale(), basePayment({ balanceAfterCents: 75000 }));
        expect(text).toContain('app.accountSales.receipt.pendingWarning');
        expect(text).not.toContain('app.accountSales.receipt.completeTitle');
    });

    it('D19. balanceAfterCents === 0 → PAGO COMPLETADO', async () => {
        const final = basePayment({ balanceBeforeCents: 50000, balanceAfterCents: 0, amountCents: 50000 });
        const text = await run(baseSale(), final);
        expect(text).toContain('app.accountSales.receipt.completeTitle');
    });

    it('D20. final muestra "LISTO PARA ENTREGA"', async () => {
        const final = basePayment({ balanceBeforeCents: 50000, balanceAfterCents: 0, amountCents: 50000 });
        const text = await run(baseSale(), final);
        expect(text).toContain('app.accountSales.receipt.readyForDeliveryNote');
    });

    it('D21. el recibo final NUNCA dice "ENTREGADO"/DELIVERED — PAID no es DELIVERED', async () => {
        const final = basePayment({ balanceBeforeCents: 50000, balanceAfterCents: 0, amountCents: 50000 });
        const text = await run(baseSale({ status: 'DELIVERED' }), final); // incluso si la cuenta YA avanzó
        expect(text).not.toContain('DELIVERED');
        expect(text).not.toContain('app.accountSales.status.DELIVERED');
        expect(text).toContain('app.accountSales.status.PAID');
    });

    // ---------- Fecha histórica ----------

    it('D22. usa AccountSalePayment.createdAt — una reimpresión después sigue mostrando la fecha ORIGINAL', async () => {
        const text = await run(baseSale(), basePayment()); // createdAt = 17/11/2026
        expect(text).toContain('17/11/2026');
    });

    it('D23. reimprimir dos veces el MISMO pago produce EXACTAMENTE el mismo documento (sin mutar nada)', async () => {
        const sale = baseSale();
        const payment = basePayment();
        const docs: unknown[] = [];
        const pdfMakeMod = (await import('pdfmake/build/pdfmake')) as unknown as {
            default: { createPdf: (doc: unknown) => unknown };
        };
        spyOn(pdfMakeMod.default, 'createPdf').and.callFake(((d: unknown) => {
            docs.push(d);
            return { print: () => undefined };
        }) as never);

        await service.print(sale, payment);
        await service.print(sale, payment);

        expect(docs.length).toBe(2);
        expect(JSON.stringify(docs[0])).toBe(JSON.stringify(docs[1]));
    });

    // ---------- Límite auditado: efectivo recibido/cambio NO se persiste ----------

    it('D28. el efectivo se imprime como el monto APLICADO (amountCents) — nunca "recibido"/"cambio" inventados', async () => {
        // AccountSalePayment NO tiene ningún campo de "recibido"/"cambio" — el
        // servicio solo puede imprimir lo que persiste `amountCents`.
        const text = await run(baseSale(), basePayment({ payments: [{ method: 'cash', amountCents: 75000 }] }));
        expect(text).toContain(money(75000));
        expect(text).not.toContain('app.sales.payment.received');
        expect(text).not.toContain('app.sales.payment.change');
    });

    // ---------- Rebaja/descuento en Ventas a Cuenta (plan §26.23) ----------
    describe('Rebaja (prompt G25-G30)', () => {
        // Bs 285 subtotal, Bs 10 rebaja, Bs 275 total — mismo ejemplo del prompt.
        const discountedSale = (overrides: Partial<AccountSale> = {}) =>
            baseSale({ subtotalCents: 28500, discountCents: 1000, totalCents: 27500, balanceCents: 27500, ...overrides });

        it('G25/G26/G27. el primer recibo muestra subtotal, rebaja y el total YA descontado', async () => {
            const first = basePayment({ balanceBeforeCents: 27500, balanceAfterCents: 17500, amountCents: 10000 });
            const text = await run(discountedSale(), first);
            expect(text).toContain('app.sales.cart.subtotal');
            expect(text).toContain(money(28500)); // G25 subtotal
            expect(text).toContain('app.sales.discount.label');
            expect(text).toContain(money(1000)); // G26 rebaja
            expect(text).toContain('app.accountSales.receipt.totalPurchase');
            expect(text).toContain(money(27500)); // G27 total de la compra YA descontado
        });

        it('G28. el saldo del primer recibo usa el total descontado (27500), nunca el subtotal (28500)', async () => {
            const first = basePayment({ balanceBeforeCents: 27500, balanceAfterCents: 17500, amountCents: 10000 });
            const text = await run(discountedSale(), first);
            expect(text).toContain(money(17500)); // balance = 27500 - 10000
        });

        it('G29. un recibo SIN rebaja (discountCents 0) sigue sin mostrar las filas de subtotal/rebaja (regresión)', async () => {
            const text = await run(baseSale(), basePayment());
            expect(text).not.toContain('app.sales.discount.label');
        });

        it('G30. el recibo final: totalPaid === total descontado cuando el saldo llega a 0', async () => {
            const final = basePayment({ balanceBeforeCents: 17500, balanceAfterCents: 0, amountCents: 17500 });
            const text = await run(discountedSale({ paidCents: 27500 }), final);
            expect(text).toContain('app.accountSales.receipt.completeTitle');
            expect(text).toContain('app.accountSales.receipt.totalPaid');
            expect(text).toContain(money(27500)); // totalPaidAfter = totalCents(27500) - balanceAfter(0)
        });
    });
});
