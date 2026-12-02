import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CERTIFICATE_FORMATS, CERTIFICATE_TEMPLATES, DEFAULT_CERTIFICATE_LAYOUT, certificatePaper, isSquareFormat, normalizeLayout } from './certificate-layout';
import type { CertificateLayout, CertificateTemplate } from './certificate-layout';
import { CertificateSheetComponent } from './certificate-sheet.component';
import { translate } from './i18n';
import type { AppLanguage } from './i18n';
import type { Artwork, Certificate } from './models';

interface TemplateCard extends CertificateTemplate { layout: CertificateLayout; }
interface TemplateGroup { label: string; cards: TemplateCard[]; }
interface Frame { width: number; height: number; scale: number; }

const PIXELS_PER_MM = 96 / 25.4;

/** Choice of template, paper size and orientation, with a live preview of the certificate. */
@Component({
  selector: 'rp-certificate-designer',
  standalone: true,
  imports: [CommonModule, FormsModule, CertificateSheetComponent],
  styles: [`
    .cd{display:grid;grid-template-columns:minmax(250px,330px) minmax(0,1fr);gap:18px;align-items:stretch}
    .cd-side{display:flex;flex-direction:column;gap:14px;min-width:0;max-height:68vh;overflow:auto;padding-right:4px}
    .cd-label{display:block;font-size:11px;font-weight:700;color:#586b5e;margin-bottom:7px}
    .cd-templates{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px}
    .cd-card{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;padding:8px 4px;border:1px solid #dfe4dd;border-radius:10px;background:#fff;color:#33473b;cursor:pointer;min-width:0}
    .cd-card:hover{border-color:#a9bdae}
    .cd-card.active{border-color:#2f6b4a;box-shadow:0 0 0 2px #2f6b4a;background:#f1f7f2}
    .cd-card:focus-visible{outline:2px solid #3e6350;outline-offset:2px}
    .cd-thumb-box{height:86px;display:flex;align-items:center;justify-content:center}
    .cd-frame{display:block;position:relative;overflow:hidden;flex:none}
    .cd-thumb{box-shadow:0 1px 6px #0003;pointer-events:none}
    .cd-scale{display:block;position:absolute;left:0;top:0;transform-origin:0 0}
    .cd-name{font-size:10.5px;font-weight:700;line-height:1.25;text-align:center}
    .cd-description{margin:0;font-size:11px;line-height:1.5;color:#5f6e66}
    .cd-side select{width:100%;background:#fff;border:1px solid #dce2db;border-radius:9px;padding:10px 12px;color:#21392d;font-size:12px}
    .cd-segments{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    .cd-segments button{padding:9px;border:1px solid #d9ddd5;border-radius:9px;background:#fff;color:#4d5f56;font-size:12px;cursor:pointer}
    .cd-segments button.active{background:#263f3c;border-color:#263f3c;color:#fff}
    .cd-segments button:disabled{opacity:.45;cursor:not-allowed}
    .cd-note{margin:0;font-size:11px;line-height:1.5;color:#7a867f}
    .cd-stage{display:flex;max-height:68vh;overflow:auto;background:#e4e1da;border-radius:10px;padding:16px;min-width:0}
    .cd-page{margin:auto;box-shadow:0 6px 24px #0003}
    @media(max-width:900px){.cd{grid-template-columns:minmax(0,1fr)}.cd-side{max-height:none}}
  `],
  template: `
    <div class="cd">
      <div class="cd-side">
        <div *ngFor="let group of groups; trackBy: trackGroup">
          <span class="cd-label">{{ tr(group.label) }}</span>
          <div class="cd-templates">
            <button type="button" class="cd-card" *ngFor="let card of group.cards; trackBy: trackCard" [class.active]="card.id === view.template"
              [attr.aria-pressed]="card.id === view.template" [title]="tr(card.description)" (click)="choose({ template: card.id })">
              <span class="cd-thumb-box" aria-hidden="true">
                <span class="cd-frame cd-thumb" [style.width.px]="thumb.width" [style.height.px]="thumb.height">
                  <span class="cd-scale" [style.transform]="'scale(' + thumb.scale + ')'">
                    <rp-certificate-sheet [certificate]="certificate" [snapshot]="snapshot" [image]="image" [layout]="card.layout" [verification]="verification"></rp-certificate-sheet>
                  </span>
                </span>
              </span>
              <span class="cd-name">{{ tr(card.name) }}</span>
            </button>
          </div>
        </div>
        <p class="cd-description">{{ tr(description) }}</p>
        <label><span class="cd-label">{{ tr('Formato della carta') }}</span>
          <select [ngModel]="view.format" (ngModelChange)="choose({ format: $event })">
            <option *ngFor="let format of formats" [value]="format.id">{{ format.name }}</option>
          </select></label>
        <div>
          <span class="cd-label">{{ tr('Orientamento') }}</span>
          <div class="cd-segments">
            <button type="button" [class.active]="!square && view.orientation === 'portrait'" [attr.aria-pressed]="!square && view.orientation === 'portrait'" [disabled]="square" (click)="choose({ orientation: 'portrait' })">{{ tr('Verticale') }}</button>
            <button type="button" [class.active]="!square && view.orientation === 'landscape'" [attr.aria-pressed]="!square && view.orientation === 'landscape'" [disabled]="square" (click)="choose({ orientation: 'landscape' })">{{ tr('Orizzontale') }}</button>
          </div>
        </div>
        <p class="cd-note">{{ tr('La scelta cambia solo l’aspetto e resta su questo computer: dati, numero e impronta del certificato non cambiano.') }}</p>
        <p class="cd-note">{{ tr('Nella finestra di stampa scegli la stessa dimensione di carta, senza margini, e attiva la grafica di sfondo.') }}</p>
      </div>
      <div class="cd-stage">
        <div class="cd-frame cd-page" [style.width.px]="preview.width" [style.height.px]="preview.height">
          <div class="cd-scale" [style.transform]="'scale(' + preview.scale + ')'">
            <rp-certificate-sheet [certificate]="certificate" [snapshot]="snapshot" [image]="image" [layout]="view" [verification]="verification"></rp-certificate-sheet>
          </div>
        </div>
      </div>
    </div>`
})
export class CertificateDesignerComponent implements OnChanges {
  @Input({ required: true }) certificate!: Certificate;
  @Input({ required: true }) snapshot!: Artwork;
  @Input() image: string | null = null;
  @Input() verification: import('./models').SiteCertificate | null = null;
  @Input() layout: CertificateLayout = DEFAULT_CERTIFICATE_LAYOUT;
  @Input() language: AppLanguage = 'en';
  @Output() layoutChange = new EventEmitter<CertificateLayout>();

  readonly formats = CERTIFICATE_FORMATS;
  view: CertificateLayout = DEFAULT_CERTIFICATE_LAYOUT;
  groups: TemplateGroup[] = [];
  description = '';
  square = false;
  thumb: Frame = { width: 0, height: 0, scale: 0 };
  preview: Frame = { width: 0, height: 0, scale: 0 };

  tr(label: string): string { return translate(label, this.language); }

  ngOnChanges(): void {
    this.view = normalizeLayout(this.layout);
    this.square = isSquareFormat(this.view.format);
    this.description = CERTIFICATE_TEMPLATES.find(template => template.id === this.view.template)?.description ?? '';
    const cards = CERTIFICATE_TEMPLATES.map(template => ({ ...template, layout: { ...this.view, template: template.id } }));
    this.groups = [
      { label: 'Preziosi e vintage', cards: cards.filter(card => card.vintage) },
      { label: 'Essenziali e contemporanei', cards: cards.filter(card => !card.vintage) },
    ];
    this.thumb = this.frame(74, 84);
    this.preview = this.frame(540, Math.max(380, Math.round((globalThis.innerHeight || 860) * .68) - 40));
  }

  trackCard(_: number, card: TemplateCard): string { return card.id; }
  trackGroup(_: number, group: TemplateGroup): string { return group.label; }

  choose(change: Partial<CertificateLayout>): void {
    this.layoutChange.emit(normalizeLayout({ ...this.view, ...change }));
  }

  /** The sheet scaled to fit a box of the interface. */
  private frame(maxWidth: number, maxHeight: number): Frame {
    const paper = certificatePaper(this.view);
    const width = paper.width * PIXELS_PER_MM;
    const height = paper.height * PIXELS_PER_MM;
    const scale = Math.min(maxWidth / width, maxHeight / height);
    return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
  }
}
