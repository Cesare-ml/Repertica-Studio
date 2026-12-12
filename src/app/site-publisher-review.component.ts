import { CommonModule } from '@angular/common';
import { Component, Input, ViewChild, ElementRef, type AfterViewInit, type OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { api } from './api';
import type { Review, SitePublisher } from './site-publisher';

@Component({
  standalone: true,
  selector: 'rp-site-publisher-review',
  imports: [CommonModule, FormsModule],
  template: `
    <dialog #dialog aria-labelledby="site-review-title" (cancel)="$event.preventDefault(); close()">
      <p>{{ publisher.text('settings') }} · <strong>{{ publisher.origin }}</strong></p>
      <div class="work" *ngIf="review.artwork as artwork">
        <img *ngIf="thumbnail" [src]="thumbnail" alt="">
        <div>
          <h2 id="site-review-title">{{ artwork.title }}</h2>
          <span>{{ artwork.year }} {{ artwork.technique }} {{ artwork.support }}</span>
          <div>{{ measurements }}</div>
        </div>
      </div>
      <p role="alert" *ngIf="review.conflict">{{ publisher.text('conflict') }}</p>
      <p>{{ publisher.text('review') }}</p>
      <label *ngFor="let field of publisher.keys">
        <input type="checkbox" [(ngModel)]="review.options[field]" [disabled]="publisher.busy">
        {{ publisher.text(field) }}
        <strong *ngIf="field === 'includePrice'">{{ price || '—' }}</strong>
        <strong *ngIf="field === 'includeStatus'">{{ availability }}</strong>
      </label>
      <p *ngIf="review.options.includeDescription">{{ review.artwork.description }}</p>
      <div *ngIf="review.options.includeTranslations">
        <p *ngFor="let translation of translations">
          <strong>{{ translation.language }}</strong> {{ translation.title }}
          <span *ngIf="review.options.includeDescription">{{ translation.description }}</span>
        </p>
      </div>
      <div class="gallery" *ngIf="review.options.includeGallery">
        <figure *ngFor="let photo of photos">
          <img [src]="photo.url" alt=""><figcaption>{{ photo.caption }}</figcaption>
        </figure>
        <p *ngIf="loading" role="status">…</p>
        <p *ngIf="invalid" role="alert">{{ publisher.text('invalidWork') }}</p>
      </div>
      <fieldset class="collections" [disabled]="publisher.busy">
        <legend>{{ publisher.text('collectionTitle') }}</legend>
        <p id="collection-hint">{{ publisher.text('collectionHint') }}</p>
        <div class="membership" *ngFor="let name of review.collections; let i = index; trackBy: rowIndex">
          <input type="text" [(ngModel)]="review.collections[i]" autocomplete="off"
            list="public-collections" aria-describedby="collection-hint"
            [attr.aria-label]="publisher.text('collectionName') + ' ' + (i + 1)"
            [placeholder]="publisher.text('collectionName')" (focus)="suggest(name)" (ngModelChange)="suggest($event)">
          <button type="button" (click)="review.collections.splice(i, 1)"
            [attr.aria-label]="publisher.text('removeCollection') + ' ' + (i + 1)">{{ publisher.text('removeCollection') }}</button>
        </div>
        <datalist id="public-collections">
          <option *ngFor="let name of suggestions" [value]="name"></option>
        </datalist>
        <p role="alert" *ngIf="!publisher.collectionsValid">{{ publisher.text('invalidCollections') }}</p>
        <button type="button" (click)="review.collections.push('')" *ngIf="review.collections.length < 8"
          [disabled]="!publisher.collectionsValid">+ {{ publisher.text('addCollection') }}</button>
      </fieldset>
      <p>{{ publisher.text('privacy') }}</p>
      <p *ngIf="!review.artwork.image_path" role="alert">{{ publisher.text('missing') }}</p>
      <p *ngIf="publisher.error as problem" role="alert">{{ publisher.text(problem) }}</p>
      <footer>
        <button type="button" (click)="close()" [disabled]="publisher.busy">{{ publisher.text('cancel') }}</button>
        <button type="button" *ngIf="review.conflict" (click)="publisher.remove(review.artwork.id)" [disabled]="publisher.busy">{{ publisher.text('remove') }}</button>
        <button type="button" class="publish" (click)="publisher.save(review)"
          [disabled]="publisher.busy || !publisher.collectionsValid || !review.artwork.image_path || (review.options.includeGallery && (loading || invalid))">
          {{ publisher.text(review.update ? 'save' : 'publish') }}
        </button>
      </footer>
    </dialog>`,
  styles: [`
    dialog { width:min(560px,94vw); max-height:90vh; border:none; border-radius:16px; padding:24px 28px;
      color:#253d36; font-size:13px; line-height:1.55; overflow-wrap:anywhere; }
    dialog::backdrop { background:#12271d80 }
    .work,footer,label { display:flex; align-items:center; gap:10px }
    .work { margin:16px 0; padding:16px; background:#f6f6f2; border-radius:9px; gap:18px }
    h2 { font:500 24px Georgia,serif; margin:0 0 6px }
    img { max-width:90px; max-height:100px; object-fit:contain }
    figure { margin:0; width:90px; font-size:11px }
    .gallery { display:flex; flex-wrap:wrap; gap:8px }
    label { cursor:pointer; padding:6px 0 }
    input[type=checkbox] { accent-color:#28533d; width:16px; height:16px }
    .collections { min-width:0; margin:16px 0; padding:10px 14px 14px; border:1px solid #ccd8ce; border-radius:9px }
    .collections legend { padding:0 6px; font-weight:600 }
    .collections p { margin:0 0 10px }
    .collections button { font-size:12px; padding:8px 10px }
    .membership { display:flex; align-items:center; gap:8px; margin-bottom:10px }
    .membership input { min-width:0; flex:1; padding:8px; border:1px solid #bccbc0; border-radius:7px; font:inherit }
    footer { position:sticky; bottom:-24px; background:white; flex-wrap:wrap; justify-content:flex-end; padding:13px 0 }
    button { border:1px solid #ccd8ce; border-radius:9px; padding:10px 16px; font-weight:600; background:white; color:inherit }
    .publish { color:white; background:#28533d }
    [role=alert] { color:#8e3923 }
  `]
})
export class SitePublisherReviewComponent implements AfterViewInit, OnDestroy {
  @Input({required:true}) publisher!: SitePublisher;
  @Input({required:true}) review!: Review;
  @Input() measurements = '';
  @Input() price = '';
  @Input() availability = '';
  @Input() thumbnail?: string;
  @ViewChild('dialog', {static:true}) dialog!: ElementRef<HTMLDialogElement>;
  photos: {url:string; caption:string | null}[] = [];
  suggestions: string[] = [];
  rowIndex(index: number): number { return index; }
  suggest(value: string): void {
    const needle = value.toLowerCase();
    this.suggestions = [];
    for (const name of this.review.suggestions) {
      if (!this.review.collections.includes(name) && name.toLowerCase().includes(needle)) this.suggestions.push(name);
      if (this.suggestions.length === 64) break;
    }
  }
  invalid = false;
  loading = true;
  get translations() {
    const a = this.review.artwork;
    const others = (a.translations ?? []).filter(t => t.language !== 'en');
    return [...others, { language:'en', title:a.title_en, description:a.description_en }]
      .filter(t => t.title?.trim() || (this.review.options.includeDescription && t.description?.trim()))
      .sort((a,b) => a.language < b.language ? -1 : a.language > b.language ? 1 : 0).slice(0,20);
  }
  ngAfterViewInit(): void {
    this.dialog.nativeElement.showModal();
    void this.loadPhotos();
  }
  private async loadPhotos(): Promise<void> {
    try {
      const photos = await api.listArtworkGallery(this.review.artwork.id);
      for (const image of photos.slice(0,5)) {
        if (this.publisher.review !== this.review) return;
        const media = await api.mediaIdForPath(image.image_path);
        const url = media ? await api.mediaThumbnail(media) : await api.artworkGalleryImageData(image.id);
        if (!url) throw Error('no_preview');
        this.photos.push({url, caption:image.caption});
      }
    } catch { this.invalid = true; }
    finally { this.loading = false; }
  }
  close(): void {
    if (!this.publisher.busy && this.publisher.review === this.review) this.publisher.review = null;
  }
  ngOnDestroy(): void { this.dialog.nativeElement.close(); }
}
