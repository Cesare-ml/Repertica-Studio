import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, Input, ViewChild } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import type { AuctionSummary } from './auction-contract';
import { translate, type AppLanguage } from './i18n';
import type { ArchiveState } from './studio-archive.service';
import { StudioArchiveService } from './studio-archive.service';

type Value = string | number | boolean | null;
type Side = 'local' | 'online';
type Field = { name: string; local: Value; online: Value };
type Review = {
  version: string;
  localTitle: string;
  onlineTitle: string;
  canKeepSeparate: boolean;
  fields: Field[];
};

const LABELS: Record<string, string> = {
  code: 'Codice archivio', title: 'Titolo', year: 'Anno', technique: 'Tecnica', support: 'Supporto',
  description: 'Descrizione', width: 'Larghezza', height: 'Altezza', depth: 'Profondità',
  signed: 'Firma', framed: 'Cornice', varnish: 'Vernice finale', title_en: 'Titolo in inglese',
  description_en: 'Descrizione in inglese', is_sculpture: 'Scultura', cover: 'Copertina',
};

@Component({
  selector: 'studio-archive-review', standalone: true, imports: [CommonModule],
  template: `
    <dialog #panel aria-labelledby="archive-review-title" (cancel)="cancel($event)">
      <header>
        <h2 id="archive-review-title">{{ tr('Confronta le schede') }}</h2>
        <p *ngIf="review as item"><strong>{{ item.localTitle }}</strong> · {{ item.onlineTitle }}</p>
      </header>
      <p *ngIf="auctionTitles.length" class="auction-note">
        <strong>{{ tr('Aste collegate') }}</strong> · {{ auctionTitles.join(' · ') }}
      </p>
      <p *ngIf="review">{{ tr('I valori scelti si applicano all’archivio. Le aste usano la propria pubblicazione.') }}</p>
      <p role="status" *ngIf="busy">{{ tr('Operazione in corso…') }}</p>
      <p role="alert" *ngIf="error">{{ error }}</p>
      <ng-container *ngIf="review as item">
        <fieldset *ngFor="let field of item.fields">
          <legend>{{ label(field.name) }}</legend>
          <label *ngFor="let side of sides" [class.chosen]="choices[field.name] === side">
            <input type="radio" [name]="'archive-field-' + field.name" [checked]="choices[field.name] === side"
              [disabled]="busy" (change)="choices[field.name] = side">
            <span><small>{{ tr(side === 'local' ? 'Sul computer' : 'Su Studio Online') }}</small>
              <span>{{ value(field, side) }}</span></span>
          </label>
        </fieldset>
        <section class="archive-preview" aria-labelledby="archive-result-title">
          <h3 id="archive-result-title">{{ tr('Scheda risultante') }}</h3>
          <p *ngIf="!item.fields.length">{{ item.localTitle }}</p>
          <dl *ngIf="item.fields.length">
            <ng-container *ngFor="let field of item.fields">
              <dt>{{ label(field.name) }}</dt>
              <dd>{{ choices[field.name] ? value(field, choices[field.name]) : tr('Da scegliere') }}</dd>
            </ng-container>
          </dl>
        </section>
      </ng-container>
      <footer>
        <button type="button" class="primary" *ngIf="review" [disabled]="busy || !complete" (click)="resolve(false)">{{ tr('Riunisci in una sola scheda') }}</button>
        <button type="button" class="secondary" *ngIf="review?.canKeepSeparate" [disabled]="busy" (click)="resolve(true)">{{ tr('Mantieni separate') }}</button>
        <button type="button" class="secondary" [disabled]="busy" (click)="close()">{{ tr('Chiudi') }}</button>
      </footer>
    </dialog>
  `,
  styles: [`
    dialog { width:min(45rem,calc(100vw - 2rem)); max-height:calc(100vh - 2rem); color:#243b35; background:#fffefa;
      border:1px solid #d5dad4; border-radius:14px; padding:1.35rem; box-shadow:0 12px 50px #12232138; }
    dialog::backdrop { background:rgb(24 30 28 / .48); }
    h2 { font:normal 1.65rem Georgia,serif; margin:0 0 .45rem; }
    h3 { margin:0 0 .45rem; }
    fieldset { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));
      border:0; margin:.8rem 0; padding:0; gap:.55rem; }
    legend { margin-bottom:.3rem; font-weight:600; }
    label { display:flex; align-items:start; gap:.45rem; min-width:0; padding:.55rem; border:1px solid #d5dad4; border-radius:6px; }
    label.chosen { background:#e9f1e9; border-color:#a1b7a8; }
    label span { min-width:0; overflow-wrap:anywhere; white-space:pre-wrap; }
    small { display:block; color:#53635b; }
    .auction-note { border-left:3px solid #769286; padding:.45rem .7rem; }
    .archive-preview { background:#eef2ec; border-radius:8px; padding:.65rem .8rem; }
    dl { display:grid; grid-template-columns:minmax(5rem,auto) minmax(0,1fr); gap:.3rem 1rem; margin:.4rem 0 0; }
    dd { margin:0; overflow-wrap:anywhere; white-space:pre-wrap; }
    footer { display:flex; gap:.5rem; flex-wrap:wrap; margin-top:.85rem; }
    button { font:inherit; border:1px solid #aebcb6; border-radius:7px; padding:.5rem .75rem; background:#fff; color:#263f3c; }
    button.primary { background:#294641; color:#fff; }
    button:disabled { opacity:.55; }
    [role=alert] { color:#8d2a22; }
  `]
})
export class StudioArchiveReviewComponent {
  @Input() language: AppLanguage = 'it';
  @Input() auctions: readonly AuctionSummary[] = [];
  @ViewChild('panel', { static: true }) panel!: ElementRef<HTMLDialogElement>;
  readonly sides = ['local', 'online'] as const;
  choices: Record<string, Side> = {};
  review: Review | null = null;
  onlineId = 0;
  busy = false;
  error = '';

  constructor(private readonly change: ChangeDetectorRef, private readonly archive: StudioArchiveService) {}

  tr(key: string): string { return translate(key, this.language); }
  label(key: string): string { return this.tr(LABELS[key] ?? key); }
  get complete(): boolean { return !!this.review && this.review.fields.every(field => !!this.choices[field.name]); }
  get auctionTitles(): string[] { return this.auctions.filter(auction => auction.studioArtworkId === this.onlineId).map(auction => auction.title); }

  value(field: Field, side: Side): string {
    const value = field[side];
    if (field.name === 'cover') return this.tr(value ? 'Foto presente' : 'Campo vuoto');
    if (value === null || value === '') return this.tr('Campo vuoto');
    return typeof value === 'boolean' ? this.tr(value ? 'Sì' : 'No') : String(value);
  }

  async open(onlineId: number): Promise<void> {
    if (this.busy || this.panel.nativeElement.open) return;
    this.onlineId = onlineId;
    this.review = null;
    this.choices = {};
    this.error = '';
    this.busy = true;
    this.panel.nativeElement.showModal();
    try {
      const review = await invoke<Review>('archive_review_details', { onlineId });
      for (const field of review.fields) {
        const present = this.sides.filter(side => field.name === 'cover' ? field[side] === true : field[side] !== null && field[side] !== '');
        if (present.length === 1) this.choices[field.name] = present[0];
      }
      this.review = review;
    } catch {
      this.error = this.tr('Il confronto è cambiato. Riaprilo quando l’archivio si aggiorna.');
      void this.archive.check(true);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }

  close(): void { if (!this.busy) this.panel.nativeElement.close(); }
  cancel(event: Event): void { if (this.busy) event.preventDefault(); }

  async resolve(keepSeparate: boolean): Promise<void> {
    if (this.busy || !this.review || (keepSeparate ? !this.review.canKeepSeparate : !this.complete)) return;
    this.busy = true;
    this.error = '';
    try {
      const onlineFields = Object.keys(this.choices).filter(field => this.choices[field] === 'online');
      const result = await invoke<ArchiveState>('archive_resolve_review', {
        onlineId: this.onlineId, version: this.review.version, keepSeparate, onlineFields,
      });
      this.panel.nativeElement.close();
      this.archive.accept(result);
    } catch {
      this.error = this.tr('Il confronto è cambiato. Riaprilo quando l’archivio si aggiorna.');
      void this.archive.check(true);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
}
