import { CommonModule } from '@angular/common';
import { Component, ViewChild, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DropdownModule } from 'primeng/dropdown';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { TableModule } from 'primeng/table';
import { TitleBarComponent } from '@shared/components/ui';
import { MoneyPipe } from '@shared/pipes';
import { ToastService } from '@core/services';
import { toCents } from '@core/utils';
import { formatProductName } from '@shared/utils';
import { ProductsService } from '../../../products/products.service';
import {
    AddExtraDialogComponent,
    AddedExtra,
} from '../../../sales/components/add-extra-dialog/add-extra-dialog.component';
import { SaleCartLine } from '../../../sales/sale.model';
import { SALE_DISCOUNT_OPTIONS_CENTS, isDiscountApplicable } from '../../../sales/sale-discount.const';
import { describeAccountSalesError } from '../../account-sales-error.util';
import { AccountSale, AccountSalePayment } from '../../account-sale.model';
import { AccountSaleReceiptService } from '../../account-sale-receipt.service';
import { AccountSalesService, CreateAccountSaleItemInput } from '../../account-sales.service';
import { AccountPaymentControlsComponent } from '../account-payment-controls/account-payment-controls.component';

const MAX_CUSTOMER_NAME_LENGTH = 120;
let localExtraSeq = 0;

/**
 * Nueva Venta a Cuenta (nuevo módulo, FASE C, prompt §1-§13): pantalla PROPIA
 * (`/ventas-a-cuenta/nueva`), NO un diálogo (prompt §2: el flujo necesita
 * cliente + carrito + Extras + total + primer abono, demasiado para un
 * diálogo chico) y NO una copia de `sales-pos.component.ts` (prompt §3) —
 * reutiliza solo piezas puntuales y seguras: `ProductsService.lookupByCode()`,
 * `AddExtraDialogComponent`, los tipos `SaleCartLine`/`SaleItem`,
 * `MoneyPipe`/`toCents`, y `AccountPaymentControlsComponent` (propio de este
 * módulo, nunca del POS).
 *
 * Orquesta `createAccountSale` → `registerAccountPayment` (Fase A, sin
 * cambios) con idempotencia real: `accountSaleRequestId`/`accountPaymentId`
 * se generan UNA VEZ por intención y se reutilizan en cualquier reintento
 * (prompt §9-§12) — nunca se regeneran mientras `createdAccountSale()` o el
 * propio componente sigan vivos. Si `createAccountSale` tuvo éxito pero
 * `registerAccountPayment` falla, la cuenta NUNCA se vuelve a crear: el
 * botón pasa a "Reintentar abono" sobre la MISMA cuenta y el MISMO
 * `accountPaymentId` (prompt §12).
 */
@Component({
    selector: 'app-account-sale-create',
    standalone: true,
    imports: [
        CommonModule,
        FormsModule,
        ButtonModule,
        InputTextModule,
        InputNumberModule,
        TableModule,
        DropdownModule,
        TranslateModule,
        MoneyPipe,
        TitleBarComponent,
        AddExtraDialogComponent,
        AccountPaymentControlsComponent,
    ],
    templateUrl: './account-sale-create.component.html',
})
export class AccountSaleCreateComponent {
    private readonly productsService = inject(ProductsService);
    private readonly accountSalesService = inject(AccountSalesService);
    private readonly receiptService = inject(AccountSaleReceiptService);
    private readonly toast = inject(ToastService);
    private readonly translate = inject(TranslateService);
    private readonly router = inject(Router);

    @ViewChild('paymentControls') paymentControls?: AccountPaymentControlsComponent;

    readonly formatProductName = formatProductName;
    readonly customerNameMaxLength = MAX_CUSTOMER_NAME_LENGTH;

    customerName = signal('');
    scanCode = signal('');
    cartLines = signal<SaleCartLine[]>([]);
    extraDialogVisible = signal(false);
    firstPaymentBs = signal<number | null>(null);
    /**
     * Rebaja fija opcional (plan §26.23) — SOLO se elige aquí, al crear; nunca editable
     * después (prompt §4). Mismas opciones/semántica que `SalesPosComponent` (reutiliza
     * `SALE_DISCOUNT_OPTIONS_CENTS`/`isDiscountApplicable` tal cual, nunca duplicadas).
     */
    discountCents = signal(0);

    submitting = signal(false);
    submitAttempted = signal(false);
    errorMessage = signal<string | null>(null);
    createdAccountSale = signal<{ code: string; totalCents: number } | null>(null);
    /**
     * Resultado FINAL (cuenta + abono, ambos ya persistidos) — solo se llena
     * cuando los dos pasos tuvieron éxito (prompt §20/§21: nunca antes,
     * nunca solo con la cuenta creada). Habilita "Imprimir comprobante" sin
     * imprimir nunca automáticamente (prompt §18) y pospone la navegación al
     * detalle hasta que el usuario decida.
     */
    successfulPayment = signal<{ accountSale: AccountSale; payment: AccountSalePayment } | null>(null);
    printing = signal(false);

    private requestId: string | null = null;
    private paymentId: string | null = null;

    /** Suma de items ANTES de la rebaja (prompt §3) — mismo nombre/semántica que en Ventas. */
    readonly subtotalCents = computed(() =>
        this.cartLines().reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0),
    );
    /** La rebaja realmente aplicada: 0 si la elegida dejó de caber en el subtotal actual
     * (el `effect` del constructor además la reinicia y avisa — nunca en silencio). */
    readonly appliedDiscountCents = computed(() =>
        isDiscountApplicable(this.discountCents(), this.subtotalCents()) ? this.discountCents() : 0,
    );
    /** Solo las rebajas permitidas; mismo criterio que `SalesPosComponent.discountOptions`. */
    readonly discountOptions = computed(() =>
        SALE_DISCOUNT_OPTIONS_CENTS.map((value) => ({
            value,
            disabled: !isDiscountApplicable(value, this.subtotalCents()),
        })),
    );
    /** Total FINAL de la cuenta (prompt §3): subtotal - rebaja. Nunca el subtotal crudo. */
    readonly totalCents = computed(() => this.subtotalCents() - this.appliedDiscountCents());
    readonly firstPaymentCents = computed(() => toCents(this.firstPaymentBs() ?? 0));
    readonly balanceAfterCents = computed(() => Math.max(0, this.totalCents() - this.firstPaymentCents()));

    readonly customerNameValid = computed(() => this.customerName().trim().length > 0);
    readonly cartValid = computed(() => this.cartLines().length > 0);
    readonly firstPaymentValid = computed(() => {
        const amount = this.firstPaymentCents();
        return amount > 0 && amount <= this.totalCents();
    });

    readonly canSubmit = computed(
        () =>
            !this.submitting() &&
            this.customerNameValid() &&
            this.cartValid() &&
            this.firstPaymentValid() &&
            !!this.paymentControls?.canConfirm(),
    );

    readonly confirmLabel = computed(() =>
        this.createdAccountSale() ? 'app.accountSales.create.retryPayment' : 'app.accountSales.create.confirm',
    );

    constructor() {
        // Si el carrito cambia y la rebaja elegida deja de aplicar al nuevo subtotal, se
        // reinicia a "Sin rebaja" y se avisa — mismo comportamiento que `SalesPosComponent`
        // (prompt §22), nunca una cuenta creada en silencio con otro total del que el
        // vendedor vio al elegir la rebaja.
        effect(() => {
            const discount = this.discountCents();
            if (discount > 0 && !isDiscountApplicable(discount, this.subtotalCents())) {
                untracked(() => this.discountCents.set(0));
                this.toast.info('app.sales.discount.resetByCart');
            }
        });
    }

    onDiscountChange(discountCents: number): void {
        this.discountCents.set(discountCents);
    }

    onScanCode(): void {
        const code = this.scanCode().trim();
        if (!code) return;
        this.scanCode.set('');

        this.productsService.lookupByCode(code).subscribe({
            next: (product) => {
                if (!product) {
                    this.toast.error('app.sales.messages.codeNotFound');
                    return;
                }
                if (!product.isActive) {
                    this.toast.errorMessage(
                        this.translate.instant('app.sales.messages.productInactive', { name: product.name }),
                    );
                    return;
                }
                this.mergeProductLine(product.id, product.code, product.name, product.priceCents, product.stock);
            },
            error: () => this.toast.error('app.common.errors.general'),
        });
    }

    private mergeProductLine(
        productId: string,
        code: string,
        name: string,
        unitPriceCents: number,
        stockReference: number,
    ): void {
        this.cartLines.update((lines) => {
            const idx = lines.findIndex((l) => l.kind === 'PRODUCT' && l.productId === productId);
            if (idx >= 0) {
                const copy = [...lines];
                copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
                return copy;
            }
            return [...lines, { kind: 'PRODUCT', productId, code, name, unitPriceCents, quantity: 1, stockReference }];
        });
    }

    incrementQty(line: SaleCartLine): void {
        this.cartLines.update((lines) => lines.map((l) => (l === line ? { ...l, quantity: l.quantity + 1 } : l)));
    }

    decrementQty(line: SaleCartLine): void {
        this.cartLines.update((lines) =>
            lines.map((l) => (l === line ? { ...l, quantity: l.quantity - 1 } : l)).filter((l) => l.quantity > 0),
        );
    }

    removeLine(line: SaleCartLine): void {
        this.cartLines.update((lines) => lines.filter((l) => l !== line));
    }

    openExtraDialog(): void {
        this.extraDialogVisible.set(true);
    }

    onExtraAdded(added: AddedExtra): void {
        this.cartLines.update((lines) => [
            ...lines,
            {
                kind: 'EXTRA',
                id: `local-${++localExtraSeq}`,
                name: added.name,
                unitPriceCents: added.unitPriceCents,
                quantity: added.quantity,
            },
        ]);
    }

    async confirm(): Promise<void> {
        this.submitAttempted.set(true);
        if (!this.canSubmit()) return;

        this.submitting.set(true);
        this.errorMessage.set(null);

        try {
            let sale = this.createdAccountSale();
            if (!sale) {
                const requestId = this.requestId ?? this.accountSalesService.generateAccountSaleRequestId();
                this.requestId = requestId;
                const result = await firstValueFrom(
                    this.accountSalesService.createAccountSale({
                        accountSaleRequestId: requestId,
                        customerName: this.customerName().trim(),
                        items: this.buildItemsPayload(),
                        discountCents: this.appliedDiscountCents(),
                    }),
                );
                sale = result;
                this.createdAccountSale.set(result);
            }

            const paymentId = this.paymentId ?? this.accountSalesService.generateAccountPaymentId();
            this.paymentId = paymentId;
            const payments = this.paymentControls!.buildPayments();

            await firstValueFrom(
                this.accountSalesService.registerAccountPayment({
                    accountPaymentId: paymentId,
                    accountSaleId: sale.code,
                    payments,
                }),
            );

            // Recibo (FASE D, prompt §18): se relee la cuenta Y el abono YA
            // PERSISTIDOS — nunca se reconstruye el recibo desde el carrito
            // local, que podría divergir de lo que el servidor realmente
            // guardó (precios recalculados, código generado, etc.).
            const [freshSale, freshPayment] = await Promise.all([
                firstValueFrom(this.accountSalesService.getAccountSale(sale.code)),
                firstValueFrom(this.accountSalesService.getPayment(paymentId)),
            ]);
            if (freshSale && freshPayment) {
                this.successfulPayment.set({ accountSale: freshSale, payment: freshPayment });
            }

            this.toast.success('app.accountSales.create.successTitle');
        } catch (error) {
            this.handleError(error);
        } finally {
            this.submitting.set(false);
        }
    }

    /** Nunca automático (prompt §18): solo imprime si el usuario lo pide, y solo tras éxito completo. */
    async printReceipt(): Promise<void> {
        const result = this.successfulPayment();
        if (!result || this.printing()) return;
        this.printing.set(true);
        try {
            await this.receiptService.print(result.accountSale, result.payment);
        } catch {
            this.toast.error('app.common.errors.general');
        } finally {
            this.printing.set(false);
        }
    }

    goToDetail(): void {
        const result = this.successfulPayment();
        if (!result) return;
        this.router.navigate(['/ventas-a-cuenta', result.accountSale.code]);
    }

    private buildItemsPayload(): CreateAccountSaleItemInput[] {
        return this.cartLines().map((line) =>
            line.kind === 'PRODUCT'
                ? { kind: 'PRODUCT', productId: line.productId, quantity: line.quantity }
                : { kind: 'EXTRA', name: line.name, unitPriceCents: line.unitPriceCents, quantity: line.quantity },
        );
    }

    private handleError(error: unknown): void {
        const described = describeAccountSalesError(error);
        if (described.safe) {
            this.errorMessage.set(described.text);
            this.toast.errorMessage(described.text);
        } else {
            this.errorMessage.set(this.translate.instant(described.text));
            this.toast.error(described.text);
        }
    }
}
