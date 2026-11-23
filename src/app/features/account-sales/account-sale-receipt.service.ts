import { CurrencyPipe } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { SettingsService } from '@core/services';
import { AppSettings } from '@core/models';
import { fromCents } from '@core/utils';
import { formatInStoreTimezone } from '@core/utils/date.util';
import { formatProductName } from '@shared/utils';
import { RECEIPT_LOGO_BASE64 } from '../sales/receipt-logo.const';
import { RECEIPT_ADDRESS_LINE, RECEIPT_WHATSAPP_LINE } from '../sales/receipt-header.const';
import { SaleItem } from '../sales/sale.model';
import { AccountSale, AccountSalePayment } from './account-sale.model';
import { formatCompactItemsLine } from './account-sale-items.util';
import { isFirstAccountSalePayment, previousPaidCents, totalPaidAfterCents } from './account-sale-receipt.util';

type PdfMake = {
    createPdf: (doc: unknown) => { print: () => void; download: (name: string) => void };
    addVirtualFileSystem: (vfs: unknown) => void;
};

/**
 * Comprobante PDF de UN abono de Venta a Cuenta (nuevo módulo, FASE D,
 * prompt §1-§3): generado SIEMPRE desde los snapshots ya persistidos de
 * `AccountSale` + `AccountSalePayment` — nunca releyendo `products`,
 * `giftCards` ni el estado ACTUAL de la propia cuenta (prompt §2, §9,
 * §25). Una reimpresión mañana, el mes que viene, o después de que la
 * cuenta avance a `PAID`/`DELIVERED`/`CANCELLED`, debe imprimir EXACTAMENTE
 * lo mismo.
 *
 * NO reutiliza `SaleReceiptService` (su `buildDocDefinition` es específico
 * de `Sale`) — SÍ reutiliza su infraestructura 100% genérica tal cual
 * (`RECEIPT_LOGO_BASE64`, `RECEIPT_ADDRESS_LINE`/`RECEIPT_WHATSAPP_LINE`,
 * el mismo patrón de `import()` dinámico de `pdfmake`, `CurrencyPipe`,
 * `formatInStoreTimezone`), sin tocar ni un carácter de `sale-receipt.service.ts`.
 *
 * Único por documento/pago: NO existe una entidad `receipt` nueva — el PDF
 * se construye al vuelo a partir de los dos documentos que ya existen.
 */
@Injectable({ providedIn: 'root' })
export class AccountSaleReceiptService {
    private readonly settingsService = inject(SettingsService);
    private readonly translate = inject(TranslateService);
    private readonly currencyPipe = inject(CurrencyPipe);

    async print(accountSale: AccountSale, payment: AccountSalePayment): Promise<void> {
        const settings = await firstValueFrom(this.settingsService.getSettings());
        const [pdfMakeMod, vfsFontsMod] = await Promise.all([
            import('pdfmake/build/pdfmake'),
            import('pdfmake/build/vfs_fonts'),
        ]);
        const pdfMake = (pdfMakeMod as { default?: PdfMake }).default as PdfMake;
        const vfs = (vfsFontsMod as { default?: unknown }).default ?? vfsFontsMod;
        pdfMake.addVirtualFileSystem(vfs);

        pdfMake.createPdf(this.buildDocDefinition(accountSale, payment, settings)).print();
    }

    private money(cents: number): string {
        return this.currencyPipe.transform(fromCents(cents), 'BOB', 'Bs', '1.2-2') ?? '';
    }

    private t(key: string, params?: Record<string, unknown>): string {
        return this.translate.instant(`app.accountSales.receipt.${key}`, params);
    }

    private row(label: string, amount: string, bold = false): unknown {
        return {
            columns: [
                { text: label, width: '*', bold },
                { text: amount, width: 'auto', alignment: 'right', bold },
            ],
        };
    }

    /**
     * Desglose de `payment.payments[]` — mismo patrón que
     * `SaleReceiptService.buildPaymentRows` (prompt §10/§11/§27), pero
     * reescrito aquí mismo: `AccountSalePayment` no es un `Sale`, y esta
     * fase pide explícitamente NO reutilizar esa clase directo. El saldo de
     * Gift Card antes/después viene SIEMPRE del snapshot del propio pago
     * (`giftCardBalanceBeforeCents`/`AfterCents`), nunca de una relectura de
     * `giftCards` (prompt §11, §25 — nunca inventar lo que no se persistió:
     * el efectivo recibido/cambio NO se guarda, así que el efectivo
     * SIEMPRE se imprime como `amountCents` aplicado, nunca como "recibido").
     */
    private buildPaymentRows(payment: AccountSalePayment): unknown[] {
        return payment.payments.flatMap((p) => {
            const label = this.translate.instant(`app.sales.payment.${p.method}`);
            const rows: unknown[] = [
                {
                    columns: [
                        { text: label, width: '*' },
                        { text: this.money(p.amountCents), width: 'auto', alignment: 'right' },
                    ],
                },
            ];
            if (p.method === 'giftcard' && p.giftCardCode) {
                rows.push({
                    text: `${this.translate.instant('app.sales.receipt.columns.code')}: ${p.giftCardCode}`,
                    fontSize: 8,
                    color: 'gray',
                    margin: [0, 0, 0, 2] as [number, number, number, number],
                });
                if (p.giftCardBalanceBeforeCents != null && p.giftCardBalanceAfterCents != null) {
                    const afterText =
                        p.giftCardBalanceAfterCents === 0
                            ? this.translate.instant('app.sales.giftCard.exhaustedLabel')
                            : `${this.translate.instant('app.sales.giftCard.balanceAfterLabel')}: ${this.money(p.giftCardBalanceAfterCents)}`;
                    const beforeLabel = this.translate.instant('app.sales.giftCard.balanceBeforeLabel');
                    rows.push({
                        text: `${beforeLabel}: ${this.money(p.giftCardBalanceBeforeCents)} · ${afterText}`,
                        fontSize: 8,
                        color: 'gray',
                        margin: [0, 0, 0, 2] as [number, number, number, number],
                    });
                }
            }
            return rows;
        });
    }

    /**
     * Tabla completa de items — SOLO para el primer abono (prompt §7/§8):
     * constancia de "estos son exactamente los productos que dejamos
     * apartados". Un EXTRA nunca inventa código: reutiliza el mismo badge
     * "EXTRA" que ya usa `SaleReceiptService` (`app.sales.extra.badge`).
     */
    private buildItemsTable(items: SaleItem[]): unknown {
        return {
            margin: [0, 10, 0, 10],
            table: {
                headerRows: 1,
                widths: ['auto', '*', 'auto', 'auto', 'auto'],
                body: [
                    [
                        { text: this.translate.instant('app.sales.receipt.columns.code'), bold: true },
                        { text: this.translate.instant('app.sales.receipt.columns.product'), bold: true },
                        { text: this.translate.instant('app.sales.receipt.columns.quantity'), bold: true, alignment: 'center' },
                        { text: this.translate.instant('app.sales.receipt.columns.unitPrice'), bold: true, alignment: 'right' },
                        { text: this.translate.instant('app.sales.receipt.columns.subtotal'), bold: true, alignment: 'right' },
                    ],
                    ...items.map((item) => [
                        item.kind === 'EXTRA' ? this.translate.instant('app.sales.extra.badge') : item.code,
                        formatProductName(item.name),
                        { text: String(item.quantity), alignment: 'center' },
                        { text: this.money(item.unitPriceCents), alignment: 'right' },
                        { text: this.money(item.subtotalCents), alignment: 'right' },
                    ]),
                ],
            },
            layout: 'lightHorizontalLines',
        };
    }

    private buildDocDefinition(accountSale: AccountSale, payment: AccountSalePayment, settings: AppSettings): unknown {
        const dateStr = formatInStoreTimezone(payment.createdAt, settings.timezone);
        const line = { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1 }] };

        const isFirst = isFirstAccountSalePayment(accountSale, payment);
        const previousPaid = previousPaidCents(accountSale, payment);
        const totalPaidAfter = totalPaidAfterCents(accountSale, payment);
        // Estado DE LA CUENTA EN EL MOMENTO DE ESTE PAGO — nunca
        // `accountSale.status` actual (prompt §9/§25: la cuenta puede haber
        // avanzado a PAID/DELIVERED/CANCELLED desde entonces; el recibo
        // histórico se deriva SOLO de `payment.balanceAfterCents`).
        const statusAfterKey = payment.balanceAfterCents > 0 ? 'PENDING' : 'PAID';

        const content: unknown[] = [
            {
                columns: [
                    { image: RECEIPT_LOGO_BASE64, width: 90 },
                    {
                        margin: [10, 0, 0, 0],
                        stack: [
                            { text: `${settings.storeName} — ${settings.storeTagline}`, bold: true, fontSize: 13 },
                            { text: RECEIPT_ADDRESS_LINE },
                            { text: RECEIPT_WHATSAPP_LINE },
                        ],
                    },
                ],
            },
            { ...line, margin: [0, 10, 0, 10] },
            {
                columns: [
                    { text: this.t('title'), bold: true },
                    { text: `${this.t('number')}: ${accountSale.code}`, alignment: 'right' },
                ],
            },
            {
                columns: [
                    { text: `${this.t('date')}: ${dateStr} (La Paz)` },
                    { text: `${this.t('client')}: ${accountSale.customerName}`, alignment: 'right' },
                ],
                margin: [0, 4, 0, 0],
            },
            {
                columns: [
                    { text: `${this.t('servedBy')}: ${payment.performedByName}` },
                    {
                        text: `${this.t('statusAfterLabel')}: ${this.translate.instant('app.accountSales.status.' + statusAfterKey)}`,
                        alignment: 'right',
                    },
                ],
                margin: [0, 4, 0, 10],
            },
            line,
        ];

        if (isFirst) {
            content.push(this.buildItemsTable(accountSale.items));
        } else {
            const compact = formatCompactItemsLine(accountSale.items);
            content.push({
                margin: [0, 10, 0, 10],
                text: `${this.t('itemsCompactLabel')}: ${compact.label}`,
                fontSize: 9,
            });
        }

        content.push(line);
        // Subtotal/Rebaja (plan §26.23, prompt §16): SOLO en el primer recibo y SOLO si
        // hubo rebaja — mismo patrón visual "más limpio" que `SaleReceiptService`
        // (`buildTotalsBlock`), que tampoco imprime la fila de rebaja cuando es 0. Los
        // posteriores no la repiten (prompt §17): sus balances ya usan `accountSale.totalCents`
        // (descontado), nunca `subtotalCents`.
        const showDiscountRows = isFirst && accountSale.discountCents > 0;
        content.push({
            margin: [0, 10, 0, 0],
            columns: [
                { text: '', width: '*' },
                {
                    width: 220,
                    stack: [
                        ...(showDiscountRows
                            ? [
                                  this.row(this.translate.instant('app.sales.cart.subtotal'), this.money(accountSale.subtotalCents)),
                                  this.row(this.translate.instant('app.sales.discount.label'), `-${this.money(accountSale.discountCents)}`),
                              ]
                            : []),
                        this.row(
                            isFirst ? this.t('totalPurchase') : this.t('previousPaid'),
                            this.money(isFirst ? accountSale.totalCents : previousPaid),
                        ),
                        this.row(this.t('paymentToday'), this.money(payment.amountCents)),
                        this.row(this.t('totalPaid'), this.money(totalPaidAfter), true),
                        this.row(this.t('balancePending'), this.money(payment.balanceAfterCents), true),
                    ],
                },
            ],
        });

        content.push({
            margin: [0, 10, 0, 0],
            columns: [
                { text: '', width: '*' },
                {
                    width: 200,
                    stack: [
                        { text: this.translate.instant('app.sales.payment.title'), bold: true },
                        ...this.buildPaymentRows(payment),
                    ],
                },
            ],
        });

        if (payment.balanceAfterCents > 0) {
            content.push({
                margin: [0, 10, 0, 0],
                text: this.t('pendingWarning'),
                bold: true,
                alignment: 'center',
            });
        } else {
            content.push({
                margin: [0, 10, 0, 0],
                stack: [
                    { text: this.t('completeTitle'), bold: true, alignment: 'center', fontSize: 11 },
                    { text: this.t('readyForDeliveryNote'), bold: true, alignment: 'center', fontSize: 10 },
                ],
            });
        }

        content.push({ ...line, margin: [0, 10, 0, 10] });
        content.push({ text: this.translate.instant('app.sales.receipt.footer'), alignment: 'center', italics: true });

        return {
            pageSize: 'LETTER',
            pageMargins: [40, 40, 40, 40],
            defaultStyle: { fontSize: 9 },
            content,
        };
    }
}
