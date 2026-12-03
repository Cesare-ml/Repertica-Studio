import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, type SimpleChanges } from '@angular/core';
import { api } from './api';
import { auctionGallerySelection } from './auction-gallery';
import { translate, type AppLanguage } from './i18n';
import type { Artwork, GalleryImage } from './models';

export interface GalleryChoice { id:string; digest:string }
type Preview = { image:GalleryImage; data:string; digest:string; selected:boolean };

@Component({selector:'rp-auction-gallery-selector', standalone:true, imports:[CommonModule], template:`
  <div *ngIf="artwork">
    <p>{{ tr('Seleziona le fotografie aggiuntive da rendere pubbliche (massimo 20).') }}</p>
    <p *ngIf="loading">{{ tr('Caricamento anteprime…') }}</p>
    <p role="alert" *ngIf="error">{{ tr('Impossibile caricare tutte le anteprime. Riprova.') }}</p>
    <p *ngIf="!loading && !error && !items.length">{{ tr('Non ci sono fotografie aggiuntive nell’opera selezionata.') }}</p>
    <div class="photos"><label *ngFor="let item of items">
      <img [src]="item.data" [alt]="item.image.caption || item.image.kind">
      <span><input type="checkbox" [checked]="item.selected" [disabled]="disabled || (!item.selected && selectedCount >= 20)" (change)="toggle(item, $any($event.target).checked)">
      {{ item.image.caption || item.image.kind }}</span>
    </label></div>
  </div>`, styles:[`.photos{display:flex;flex-wrap:wrap;gap:12px}.photos label{display:grid;gap:4px;width:130px}.photos img{width:130px;height:110px;object-fit:contain;background:#f4f4f1}.photos span{overflow-wrap:anywhere}`]})
export class AuctionGallerySelectorComponent implements OnChanges {
  @Input() artwork:Artwork|null=null; @Input() language:AppLanguage='it'; @Input() disabled=false;
  @Output() choices = new EventEmitter<GalleryChoice[]>();
  items:Preview[]=[]; loading=false; error=false; private generation=0;
  tr(label:string):string{return translate(label,this.language)}
  get selectedCount():number{return this.items.filter(p=>p.selected).length}
  async ngOnChanges(changes:SimpleChanges):Promise<void>{
    if (!changes['artwork']) return;
    const generation=++this.generation, artwork=this.artwork;
    this.items=[];this.error=false;this.choices.emit([]);this.loading=!!artwork;
    if (!artwork) return;
    try {
      const photos=await api.listArtworkGallery(artwork.id), ids=auctionGallerySelection(artwork,photos);
      const items=await Promise.all(ids.map(async id=>{
        const data=await api.artworkGalleryImageData(id), base64=data.split(',')[1];
        if (!base64) throw new Error('preview_missing');
        const raw=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
        const hash=await crypto.subtle.digest('SHA-256',raw);
        const digest=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
        return {image:photos.find(p=>p.id===id)!,data,digest,selected:false};
      }));
      if(generation===this.generation)this.items=items;
    } catch { if(generation===this.generation)this.error=true; }
    finally {if(generation===this.generation)this.loading=false;}
  }
  toggle(item:Preview,checked:boolean):void {
    if(checked && this.selectedCount>=20)return;
    item.selected=checked;this.choices.emit(this.items.filter(p=>p.selected).map(p=>({id:p.image.id,digest:p.digest})));
  }
}
