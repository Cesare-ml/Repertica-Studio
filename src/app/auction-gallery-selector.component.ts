import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, type SimpleChanges } from '@angular/core';
import { api } from './api';
import { auctionGallerySelection, auctionImageDigest } from './auction-gallery';
import { translate, type AppLanguage } from './i18n';
import type { Artwork, GalleryImage } from './models';

export interface GalleryChoice { id:string; digest:string }
type Preview = { image:GalleryImage; data:string; digest:string; selected:boolean };

@Component({selector:'rp-auction-gallery-selector', standalone:true, imports:[CommonModule], template:`
  <div class="gallery-selector" *ngIf="artwork">
    <div class="gallery-tools">
      <p>{{ tr('Seleziona le fotografie aggiuntive da rendere pubbliche (massimo 20).') }}</p>
      <button *ngIf="items.length && items.length <= 20" type="button" [disabled]="disabled" (click)="selectAll(selectedCount !== items.length)">
        {{ tr(selectedCount === items.length ? 'Deseleziona tutte le fotografie' : 'Seleziona tutte le fotografie') }}
      </button>
    </div>
    <p *ngIf="loading">{{ tr('Caricamento anteprime…') }}</p>
    <p role="alert" *ngIf="error">{{ tr('Impossibile caricare tutte le anteprime. Riprova.') }}</p>
    <p *ngIf="!loading && !error && !items.length">{{ tr('Non ci sono fotografie aggiuntive nell’opera selezionata.') }}</p>
    <div class="photos"><label *ngFor="let item of items">
      <img [src]="item.data" [alt]="item.image.caption || item.image.kind">
      <span><input type="checkbox" [checked]="item.selected" [disabled]="disabled || (!item.selected && selectedCount >= 20)" (change)="toggle(item, $any($event.target).checked)">
      {{ item.image.caption || item.image.kind }}</span>
    </label></div>
  </div>`, styles:[`
    .gallery-selector { display: grid; gap: 10px; }
    .gallery-tools { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
    .gallery-tools button {
      padding: 6px 9px; border: 1px solid var(--auction-line, #dce5dc); border-radius: 7px;
      background: var(--auction-surface, #fff); color: var(--auction-accent, #264f3d); font-size: 13px;
    }
    p { margin: 0; color: var(--auction-muted, #566a5f); font-size: 13px; line-height: 1.55; }
    p[role="alert"] { color: var(--auction-danger, #8c3232); }
    .photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 135px), 1fr)); gap: 10px; }
    .photos label {
      display: grid; align-content: start; gap: 8px; padding: 6px; cursor: pointer;
      border: 1px solid var(--auction-line, #dce5dc); border-radius: 9px;
    }
    .photos label:has(input:checked) { border-color: #82a18e; background: var(--auction-soft, #f2f6f1); }
    .photos label:has(input:disabled) { cursor: not-allowed; }
    .photos img { width: 100%; aspect-ratio: 4 / 3; object-fit: contain; border-radius: 5px; background: #e8ede7; }
    .photos span { display: flex; align-items: flex-start; gap: 6px; overflow-wrap: anywhere; font-size: 12px; }
    .photos input { margin: 1px 0 0; accent-color: var(--auction-accent, #264f3d); }
  `]})
export class AuctionGallerySelectorComponent implements OnChanges {
  @Input() artwork:Artwork|null=null; @Input() language:AppLanguage='it'; @Input() disabled=false;
  @Output() choices = new EventEmitter<GalleryChoice[]>();
  @Output() ready = new EventEmitter<boolean>();
  items:Preview[]=[]; loading=false; error=false; private generation=0;
  tr(label:string):string{return translate(label,this.language)}
  get selectedCount():number{return this.items.filter(p=>p.selected).length}
  async ngOnChanges(changes:SimpleChanges):Promise<void>{
    if (!changes['artwork']) return;
    const generation=++this.generation, artwork=this.artwork;
    this.items=[];this.error=false;this.choices.emit([]);this.ready.emit(false);this.loading=!!artwork;
    if (!artwork) return;
    try {
      const photos=await api.listArtworkGallery(artwork.id), ids=auctionGallerySelection(artwork,photos);
      const items=await Promise.all(ids.map(async id=>{
        const data=await api.artworkGalleryImageData(id), digest=await auctionImageDigest(data);
        return {image:photos.find(p=>p.id===id)!,data,digest,selected:false};
      }));
      if(generation===this.generation) { this.items=items; this.ready.emit(true); }
    } catch { if(generation===this.generation)this.error=true; }
    finally {if(generation===this.generation)this.loading=false;}
  }
  toggle(item:Preview,checked:boolean):void {
    if(checked && this.selectedCount>=20)return;
    item.selected=checked;
    this.emitChoices();
  }
  selectAll(checked:boolean):void {
    if (this.disabled || this.items.length > 20) return;
    for (const item of this.items) item.selected = checked;
    this.emitChoices();
  }
  private emitChoices():void {
    this.choices.emit(this.items.filter(p=>p.selected).map(p=>({id:p.image.id,digest:p.digest})));
  }
}
