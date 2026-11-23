import { Component, input } from '@angular/core';
import { TranslateModule } from '@ngx-translate/core';

@Component({
    selector: 'app-items-not-found',
    standalone: true,
    imports: [TranslateModule],
    templateUrl: './items-not-found.component.html',
    styleUrl: './items-not-found.component.scss',
})
export class ItemsNotFoundComponent {
    /** Clave de traducción a mostrar. Por defecto, el mensaje genérico de siempre —
     * cualquier llamador existente que no pase este input se ve exactamente igual. */
    message = input<string>('app.common.messages.notFound');
}
