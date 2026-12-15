import { Component, Input, type OnChanges } from '@angular/core';
import type { AppLanguage } from './i18n';
import type { ShopOrder } from './shop-orders';
import type { ReviewEntry } from './shop-review';
import { proofAt, proofCount } from './shop-proofs';

const labels = {
  title: ['Certificati di prova', 'Sample certificates', 'Certificados de prueba', 'Certificats de test', 'Testzertifikate'],
  sample: ['Facsimile', 'Sample', 'Ejemplo', 'Spécimen', 'Muster'],
  invalid: ['Senza valore di autenticazione', 'Not valid as proof of authenticity', 'Sin valor de autenticación',
    'Sans valeur d’authentification', 'Kein Echtheitsnachweis'],
  position: ['Certificato', 'Certificate', 'Certificado', 'Certificat', 'Zertifikat'],
  previous: ['Precedente', 'Previous', 'Anterior', 'Précédent', 'Zurück'],
  next: ['Successivo', 'Next', 'Siguiente', 'Suivant', 'Weiter'],
  original: ['Opera originale', 'Original work', 'Obra original', 'Œuvre originale', 'Originalwerk'],
  print: ['Stampa numerata', 'Numbered print', 'Estampa numerada', 'Estampe numérotée', 'Nummerierter Druck'],
  source: ['Opera di origine', 'Source artwork', 'Obra de origen', 'Œuvre source', 'Ursprungswerk'],
  work: ['Opera pubblicata', 'Published work', 'Obra publicada', 'Œuvre publiée', 'Veröffentlichtes Werk'],
  version: ['Versione', 'Version', 'Versión', 'Version', 'Version'],
  paid: ['Data dell’ordine', 'Order date', 'Fecha del pedido', 'Date de commande', 'Bestelldatum'],
  serial: ['Codice di prova', 'Sample code', 'Código de prueba', 'Code de test', 'Testcode']
} as const satisfies Record<string, readonly [string,string,string,string,string]>;

@Component({
  standalone:true,
  selector:'rp-shop-proofs',
  template:`
    @if (proof; as item) {
      <details>
        <summary>{{ t('title') }} · {{ count }}</summary>
        @if (count>1) {
          <div class="pager">
            <button type="button" [disabled]="position<=1" (click)="select(position-1)"
              [attr.aria-label]="t('previous')">←</button>
            <label>{{ t('position') }}
              <input #index type="number" min="1" [max]="count" step="1" inputmode="numeric"
                [value]="position" (change)="jump(index)" (keydown.enter)="$event.preventDefault(); jump(index)">
              / {{ count }}
            </label>
            <button type="button" [disabled]="position>=count" (click)="select(position+1)"
              [attr.aria-label]="t('next')">→</button>
          </div>
        }
        <div class="paper" aria-live="polite" aria-atomic="true">
          <strong>{{ t('sample') }}</strong>
          <small>{{ t('invalid') }}</small>
          <div class="heading">{{ t(item.copy ? 'print' : 'original') }}</div>
          @if (item.copy) {
            <div>{{ item.sku }}</div>
            <div class="number">{{ item.copy }}</div>
          }
          <dl>
            <dt>{{ t(item.copy ? 'source' : 'work') }} · {{ t('version') }} {{ item.revision }}</dt>
            <dd>{{ item.publicId }}</dd>
            <dt>{{ t('paid') }}</dt>
            <dd>{{ date }}</dd>
            <dt>{{ t('serial') }}</dt>
            <dd class="serial">{{ item.serial }}</dd>
          </dl>
        </div>
      </details>
    }`,
  styles:[`
    :host {display:block; min-width:0; overflow-wrap:anywhere; font-size:13px; line-height:1.5}
    details {margin-top:12px}
    summary {padding:10px 0; cursor:pointer; font-weight:600}
    summary:focus-visible, button:focus-visible, input:focus-visible {outline:2px solid #225446; outline-offset:2px}
    .pager, label {display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:6px}
    .pager {margin:0 0 12px}
    button, input {box-sizing:border-box; min-height:38px; width:38px; padding:3px; font:inherit;
      border:1px solid #aabbb0; border-radius:6px; color:#253d32; background:white; text-align:center}
    input {width:5.75em; min-width:0; max-width:100%; font-variant-numeric:tabular-nums}
    button {cursor:pointer; font-size:18px}
    button:disabled {opacity:.45; cursor:default}
    .paper {border:1px solid #baac90; outline:1px solid #ddd2bc; outline-offset:-6px; text-align:center;
      padding:20px 16px; background:#fdfaf2; color:#342d24}
    strong, small {display:block; color:#883f25}
    strong {font-size:18px; text-transform:uppercase; letter-spacing:.12em}
    small, dt {font-size:12px}
    .heading, .number {font:24px/1.12 Georgia,serif; margin:17px 0 4px}
    .number {font-size:30px; margin-top:4px}
    dl {padding-top:2px; margin:16px 0 0; border-top:1px solid #ddd2bc}
    dt {color:#675741; margin-top:10px}
    dd {margin:0}
    .serial {font:12px/1.45 monospace; user-select:text}
  `]
})
export class ShopProofsComponent implements OnChanges {
  @Input({required:true}) order!: ShopOrder;
  @Input({required:true}) entry!: ReviewEntry;
  @Input({required:true}) language!: AppLanguage;
  count=0;
  position=1;
  proof:ReturnType<typeof proofAt>=null;
  date='';
  private shownOrder='';

  ngOnChanges(): void {
    this.count=proofCount(this.order,this.entry.orderId);
    this.date=new Intl.DateTimeFormat(this.language,{dateStyle:'long'}).format(this.order.createdAt);
    const reset=this.shownOrder!==this.order.orderId || this.position>this.count;
    this.shownOrder=this.order.orderId;
    this.select(reset?1:this.position);
  }

  t(key:keyof typeof labels):string {
    return labels[key][({it:0,en:1,es:2,fr:3,de:4} as const)[this.language] ?? 1];
  }

  select(position:number):void {
    this.position=position;
    this.proof=proofAt(this.order,this.entry.orderId,position);
  }

  jump(input:HTMLInputElement):void {
    const n=input.valueAsNumber;
    if (Number.isSafeInteger(n) && n>=1 && n<=this.count) this.select(n);
    input.value=String(this.position);
  }
}
