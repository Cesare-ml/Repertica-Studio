import { CommonModule, DOCUMENT } from '@angular/common';
import { AfterViewChecked, ChangeDetectorRef, Component, ElementRef, Input, OnChanges, OnDestroy, SimpleChanges, ViewEncapsulation, inject } from '@angular/core';
import * as QRCode from 'qrcode';
import { translate } from './i18n';
import { DEFAULT_CERTIFICATE_LAYOUT, certificateCanvas, certificateInitials, certificatePaper, normalizeLayout } from './certificate-layout';
import type { CertificateLayout, CertificatePaper } from './certificate-layout';
import { certificateOrnament, certificateSeal } from './certificate-ornaments';
import { certificateFingerprint, certificateTexts, dimensionsText, formatIssueDate, localizedValue } from './certificate-text';
import type { CertificateTexts } from './certificate-text';
import type { Artwork, Certificate, SiteCertificate } from './models';

/** Keeps apart the gradients of the several sheets that can be on the page at once. */
let sheets = 0;

/**
 * The printed certificate of authenticity. The classic template on A4 has the same layout as the
 * Gestionale Opere (artist name and title at the top, large picture, details, declaration,
 * place/date/signature and verification box); the other templates and formats draw the same content.
 * It is drawn from the frozen snapshot of the issued certificate.
 */
@Component({
  selector: 'rp-certificate-sheet',
  standalone: true,
  imports: [CommonModule],
  encapsulation: ViewEncapsulation.None,
  styles: [`
    .cs-page{box-sizing:border-box;position:relative;width:210mm;height:297mm;background:#fffdf8;color:#25231f;overflow:hidden;contain:paint;text-align:left}
    .cs-canvas{position:absolute;left:0;top:0;width:210mm;height:296mm;transform-origin:0 0}
    .cs-decor{position:absolute;inset:0;overflow:hidden;pointer-events:none}
    .cs-sheet{box-sizing:border-box;position:absolute;inset:0;padding:15mm 17mm;font-family:'Palatino Linotype',Georgia,serif;display:flex;flex-direction:column;overflow:hidden}
    .cs-head{flex:none;display:flex;justify-content:space-between;align-items:flex-end;gap:8mm;border-bottom:1px solid #d8c9a6;padding-bottom:2mm}
    .cs-brand{font:24px Georgia,serif;overflow-wrap:anywhere}
    .cs-title{padding-bottom:1mm;text-align:right;font:12px/1.35 Arial,sans-serif;letter-spacing:1.5px;text-transform:uppercase;color:#9a762d;flex:none}
    .cs-title span{display:block}
    .cs-number{flex:none;margin:6mm 0;font:11px Arial,sans-serif;letter-spacing:1px}
    .cs-main{flex:1 1 0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
    .cs-image{flex:1 1 0;min-height:60mm;box-sizing:border-box;position:relative;border:1px solid #ddd5c4;background:#f6f1e8}
    .cs-pic{position:absolute;inset:4mm 6mm;display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);place-items:center}
    .cs-pic img{max-width:100%;max-height:100%;min-width:0;min-height:0;object-fit:contain}
    .cs-placeholder{color:#766;font:11px Arial,sans-serif}
    .cs-side{flex:none;display:flex;flex-direction:column}
    .cs-info{flex:none;display:grid;grid-template-columns:1fr 1fr;gap:8mm;margin-top:6mm}
    .cs-name{font:26px/1.1 'Palatino Linotype',Georgia,serif;overflow-wrap:anywhere}
    .cs-identity,.cs-meta{font:11px/1.65 Arial,sans-serif;overflow-wrap:anywhere}
    .cs-pair b,.cs-pair span{display:block}
    .cs-decl{flex:none;margin-top:5mm;font:11px/1.55 'Palatino Linotype',Georgia,serif}
    .cs-decl p{margin:0 0 3mm}
    .cs-notes{flex:none;margin:0;font:10px/1.5 Arial,sans-serif;color:#4a463e;white-space:pre-wrap;overflow-wrap:anywhere}
    .cs-foot{flex:none;margin-top:6mm;display:grid;grid-template-columns:1fr 1fr;gap:12mm;font:10px Arial,sans-serif}
    .cs-sign{border-top:1px solid #555;padding-top:3mm;margin-top:12mm}
    .cs-seal{display:none}
    .cs-verify{border-left:2px solid #a8873c;padding-left:5mm;overflow-wrap:anywhere}
    .cs-hash{color:#777;font-size:8px;margin-top:3mm;overflow-wrap:anywhere}
    .cs-verification-row{display:flex;align-items:flex-start;gap:3mm}.cs-qr{width:24mm;height:24mm;object-fit:contain;flex:none}.cs-verification-link{overflow-wrap:anywhere;font-size:8px}

    /* Horizontal sheets: picture on the left, text in a column on the right. */
    .cs-landscape .cs-sheet{padding:12mm 15mm}
    .cs-landscape .cs-number{margin:3.5mm 0}
    .cs-landscape .cs-main{flex-direction:row;gap:9mm}
    .cs-landscape .cs-image{min-height:0}
    .cs-landscape .cs-side{flex:0 0 45%;min-width:0;min-height:0;overflow:hidden}
    .cs-landscape .cs-info{grid-template-columns:1fr;gap:3mm;margin-top:0}
    .cs-landscape .cs-meta{display:grid;grid-template-columns:1fr 1fr;column-gap:5mm;align-content:start}
    .cs-landscape .cs-decl{margin-top:4mm}
    .cs-landscape .cs-foot{margin-top:auto;padding-top:4mm;gap:7mm}
    .cs-landscape .cs-sign{margin-top:10mm}

    /* Square sheets keep the upright order with a shorter picture. */
    .cs-square .cs-sheet{padding:13mm 16mm}
    .cs-square .cs-number{margin:4mm 0}
    .cs-square .cs-image{min-height:52mm}
    .cs-square .cs-info{margin-top:4mm}
    .cs-square .cs-meta{display:grid;grid-template-columns:1fr 1fr;column-gap:5mm;align-content:start}
    .cs-square .cs-decl{margin-top:3mm}
    .cs-square .cs-foot{margin-top:3mm}
    .cs-square .cs-sign{margin-top:9mm}

    @media print{
      .print-only .cs-page{margin:0;height:var(--cs-print-height,296mm)!important;break-inside:avoid;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .print-only .cs-page *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
    }
  `],
  styleUrls: ['./certificate-themes.css', './certificate-vintage.css'],
  template: `
    <article class="cs-page" *ngIf="texts as t" [ngClass]="['cs-t-' + view.template, 'cs-' + paper.shape]"
      [style.width.mm]="paper.width" [style.height.mm]="paper.height" [style.--cs-print-height]="(paper.height - 1) + 'mm'">
      <div class="cs-canvas">
        <div class="cs-decor" aria-hidden="true" [ngSwitch]="view.template">
          <div class="cs-ornament"></div>
          <ng-container *ngSwitchCase="'cornice'">
            <i class="cs-frame cs-frame-outer"></i><i class="cs-frame cs-frame-inner"></i>
            <svg *ngFor="let corner of corners" class="cs-corner" [ngClass]="'cs-corner-' + corner" viewBox="0 0 60 60">
              <path d="M3 57V14C3 8 8 3 14 3H57" fill="none" stroke="currentColor" stroke-width="1.4"/>
              <path d="M9 40C9 21 21 9 40 9M9 26c10 0 17-7 17-17M14 30c9-1 15-7 16-16" fill="none" stroke="currentColor" stroke-width=".9"/>
              <path d="M26 26c8 1 12 6 10 11-2 4-8 3-7-1M26 26c1 8 6 12 11 10" fill="none" stroke="currentColor" stroke-width=".9"/>
              <circle cx="15" cy="15" r="3.2" fill="currentColor"/>
            </svg>
          </ng-container>
          <ng-container *ngSwitchCase="'notte'">
            <i class="cs-frame cs-frame-outer"></i>
            <i *ngFor="let corner of corners" class="cs-diamond" [ngClass]="'cs-corner-' + corner"></i>
          </ng-container>
          <ng-container *ngSwitchCase="'deco'">
            <i class="cs-frame cs-frame-outer"></i><i class="cs-frame cs-frame-inner"></i>
            <svg *ngFor="let corner of corners" class="cs-corner" [ngClass]="'cs-corner-' + corner" viewBox="0 0 60 60">
              <path d="M0 0H20A20 20 0 0 1 0 20Z" fill="#1d1b16"/>
              <path d="M27 0A27 27 0 0 1 0 27M35 0A35 35 0 0 1 0 35" fill="none" stroke="#a67c2e" stroke-width="1.2"/>
              <path d="M44 0A44 44 0 0 1 0 44" fill="none" stroke="#1d1b16" stroke-width=".8"/>
              <path d="M0 0 41 17M0 0 31 31M0 0 17 41" fill="none" stroke="#a67c2e" stroke-width=".8"/>
              <path d="M0 0H9A9 9 0 0 1 0 9Z" fill="#c9a55a"/>
            </svg>
          </ng-container>
          <ng-container *ngSwitchCase="'atelier'">
            <div class="cs-band"><span class="cs-band-title"><span *ngFor="let line of t.titleLines">{{ line }}</span></span><span class="cs-band-mark">{{ initials }}</span></div>
          </ng-container>
          <ng-container *ngSwitchCase="'acquerello'">
            <i class="cs-wash cs-wash-a"></i><i class="cs-wash cs-wash-b"></i><i class="cs-wash cs-wash-c"></i><i class="cs-wash cs-wash-d"></i>
          </ng-container>
          <ng-container *ngSwitchCase="'editoriale'"><i class="cs-accent"></i></ng-container>
        </div>
        <div class="cs-sheet" data-fit>
          <header class="cs-head">
            <div class="cs-brand">{{ certificate.artist_name }}</div>
            <div class="cs-title"><span *ngFor="let line of t.titleLines">{{ line }}</span></div>
          </header>
          <div class="cs-number">{{ certificate.serial }}</div>
          <div class="cs-main" data-fit>
            <div class="cs-image"><div class="cs-pic">
              <img *ngIf="image; else missing" [src]="image" [alt]="snapshot.title">
              <ng-template #missing><span class="cs-placeholder">{{ t.labels.missingImage }}</span></ng-template>
            </div></div>
            <div class="cs-side" data-fit>
              <section class="cs-info">
                <div class="cs-work"><div class="cs-name">{{ snapshot.title }}</div><div class="cs-identity">{{ identity }}</div></div>
                <div class="cs-meta">
                  <div class="cs-pair"><b>{{ t.labels.artist }}</b><span>{{ certificate.artist_name }}</span></div>
                  <div class="cs-pair"><b>{{ t.labels.technique }}</b><span>{{ technique(t) }}</span></div>
                  <div class="cs-pair"><b>{{ t.labels.dimensions }}</b><span>{{ dimensions }}</span></div>
                  <div class="cs-pair" *ngIf="extra('materials') as value"><b>{{ translateExtra('Materiali') }}</b><span>{{ value }}</span></div>
                  <div class="cs-pair" *ngIf="extra('artwork_type') as value"><b>{{ translateExtra('Tipologia opera') }}</b><span>{{ value }}</span></div>
                  <div class="cs-pair" *ngIf="extra('signature_position') as value"><b>{{ translateExtra('Posizione della firma') }}</b><span>{{ value }}</span></div>
                  <div class="cs-pair" *ngIf="certificate.collector_name"><b>{{ t.labels.recipient }}</b><span>{{ certificate.collector_name }}</span></div>
                </div>
              </section>
              <div class="cs-decl"><p *ngFor="let paragraph of t.declarations">{{ paragraph }}</p></div>
              <p class="cs-notes" *ngIf="certificate.notes">{{ certificate.notes }}</p>
              <footer class="cs-foot">
                <div>{{ certificate.issued_place }}{{ certificate.issued_place && date ? ' · ' : '' }}{{ date }}<div class="cs-sign">{{ t.labels.signature }}</div></div>
                <div class="cs-seal" aria-hidden="true"><span class="cs-seal-art"></span><span class="cs-seal-initials">{{ initials }}</span></div>
                <div class="cs-verify"><b>{{ t.labels.verification }}</b><br>{{ certificate.serial }}<div class="cs-verification-row" *ngIf="verification as site"><img class="cs-qr" *ngIf="qr" [src]="qr" alt="QR"><div><b>{{ site.verificationCode }}</b><div class="cs-verification-link">{{ site.verificationUrl }}</div></div></div><div class="cs-hash" *ngIf="hash">SHA-256 {{ hash }}</div></div>
              </footer>
            </div>
          </div>
        </div>
      </div>
    </article>`
})
export class CertificateSheetComponent implements OnChanges, AfterViewChecked, OnDestroy {
  @Input({ required: true }) certificate!: Certificate;
  @Input({ required: true }) snapshot!: Artwork;
  /** Data URL of the artwork picture frozen in the certificate (null: a placeholder is printed). */
  @Input() image: string | null = null;
  @Input() verification: SiteCertificate | null = null;
  /** Graphic template, paper format and orientation. */
  @Input() layout: CertificateLayout = DEFAULT_CERTIFICATE_LAYOUT;
  /** The sheet that goes to the printer: it also declares the paper size of the print job. */
  @Input() forPrint = false;

  private readonly change = inject(ChangeDetectorRef);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly document = inject(DOCUMENT);
  private readonly uid = `cs${++sheets}`;
  private pageRule: HTMLStyleElement | null = null;
  private fitted = '';
  readonly corners = ['tl', 'tr', 'bl', 'br'];
  view: CertificateLayout = DEFAULT_CERTIFICATE_LAYOUT;
  paper: CertificatePaper = certificatePaper(DEFAULT_CERTIFICATE_LAYOUT);
  texts: CertificateTexts | null = null;
  date = '';
  identity = '';
  dimensions = '';
  initials = '';
  hash = '';
  qr = '';

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['layout'] || changes['forPrint']) {
      this.view = normalizeLayout(this.layout);
      this.paper = certificatePaper(this.view);
      this.declarePageSize();
    }
    if (!this.certificate || !this.snapshot) return;
    if (changes['certificate'] || changes['snapshot'] || changes['verification']) {
      const c = this.certificate;
      // The header and the artist line show the (stage) name; the declaration is signed with the full name.
      this.texts = certificateTexts(c.language, c.declarant_name || c.artist_name);
      this.date = formatIssueDate(c.issued_at, c.language);
      this.identity = [this.snapshot.year, this.snapshot.code].filter(Boolean).join(' · ');
      this.dimensions = dimensionsText(this.snapshot);
      this.initials = certificateInitials(c.artist_name);
      this.hash = this.verification?.contentHash ?? '';
      this.qr = '';
      this.fitted = '';
      const token = c.id;
      const url=this.verification?.verificationUrl ?? '';
      if(url) void QRCode.toDataURL(url,{errorCorrectionLevel:'M',margin:2,width:256}).then(value=>{
        if(this.certificate?.id===token && this.verification?.verificationUrl===url){this.qr=value;this.change.detectChanges();}
      }).catch(()=>undefined);
      if(!this.verification) void certificateFingerprint(c.serial, c.snapshot_json).then(hex => { if (this.certificate?.id === token && !this.verification) { this.hash = hex; this.change.detectChanges(); } });
    }
  }

  ngAfterViewChecked(): void { this.fit(); }

  ngOnDestroy(): void { this.pageRule?.remove(); }

  technique(t: CertificateTexts): string {
    const english = (text: string) => translate(text, 'en');
    const technique = localizedValue(this.snapshot.technique, this.certificate.language, english);
    const support = localizedValue(this.snapshot.support, this.certificate.language, english);
    return technique ? technique + (support ? t.labels.support + support : '') : support || '—';
  }
  extra(key:string):string {const value=(this.snapshot as unknown as Record<string,unknown>)[key];return typeof value==='string'?value:'';}
  translateExtra(key:string):string {return translate(key,this.certificate.language==='en'?'en':'it');}

  /** Vintage templates draw paper, frame and seal for the exact size of the canvas. */
  private decorate(canvas: HTMLElement, width: number, height: number): void {
    const ornament = canvas.querySelector('.cs-ornament');
    if (ornament) ornament.innerHTML = certificateOrnament(this.view.template, width, height, this.uid);
    const seal = canvas.querySelector('.cs-seal-art');
    if (seal) seal.innerHTML = certificateSeal(this.view.template, `${this.uid}-seal`);
  }

  private declarePageSize(): void {
    if (!this.forPrint) { this.pageRule?.remove(); this.pageRule = null; return; }
    if (!this.pageRule) {
      this.pageRule = this.document.createElement('style');
      this.document.head.appendChild(this.pageRule);
    }
    this.pageRule.textContent = `@media print{@page{size:${this.paper.width}mm ${this.paper.height}mm;margin:0}}`;
  }

  /**
   * Long notes, bilingual declarations and small papers must never be cut off: when the text does
   * not fit, the whole sheet is drawn on a larger canvas (that is, reduced) until it does.
   */
  private fit(): void {
    const canvas = this.host.nativeElement.querySelector<HTMLElement>('.cs-canvas');
    if (!canvas || !canvas.clientHeight) return;
    const signature = JSON.stringify([this.view, this.certificate.id, this.hash, this.qr]);
    if (signature === this.fitted) return;
    this.fitted = signature;
    const regions = Array.from(canvas.querySelectorAll<HTMLElement>('[data-fit]'));
    let size = certificateCanvas(this.paper);
    for (let step = 0; step <= 14; step++) {
      size = certificateCanvas(this.paper, 1 - step * 0.035);
      canvas.style.width = `${size.width}mm`;
      canvas.style.height = `${size.height}mm`;
      canvas.style.transform = `scale(${size.scale})`;
      if (regions.every(region => region.scrollHeight <= region.clientHeight + 1)) break;
    }
    this.decorate(canvas, size.width, size.height);
  }
}
