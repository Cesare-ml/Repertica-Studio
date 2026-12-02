import { CommonModule } from '@angular/common';
import { Component, Input, OnChanges } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { translate, type AppLanguage } from './i18n';

type Entry=Record<string,unknown>;
interface Item { kind:string; source_id:string; artwork_title:string|null; collector_name:string|null; imported_at:string;
  data:Entry; original_pdf_available:boolean; public_verification:boolean; }

@Component({ selector:'rp-imported-business', standalone:true, imports:[CommonModule],
  styles:[`.history{margin:20px 0;padding:20px;border:1px solid #e6e6df;border-radius:15px;background:white}.history h3{margin:0 0 6px}.history p,.history small{color:#697970;font-size:12px}.record{border-top:1px solid #e6e6df;padding:13px 0}.record summary{cursor:pointer;font-weight:600}.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:12px 0}.fact{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.fact b{display:block;color:#687a6f;margin-bottom:3px}.actions{display:flex;flex-wrap:wrap;gap:8px}.actions button{border:1px solid #cfddd3;border-radius:8px;background:#fff;padding:8px 12px;cursor:pointer;color:#315e4c}`],
  template:`<section class="history" *ngIf="items.length || error">
    <h3>{{ tr(kind === 'sale' ? 'Movimenti importati dal Gestionale' : 'Certificati importati dal Gestionale') }}</h3>
    <p>{{ tr(kind === 'sale' ? 'Storico originale: vendite, donazioni e scambi restano distinti dagli incassi registrati in Studio.' : 'Documenti originali e collegamenti pubblici già emessi nel Gestionale.') }}</p>
    <p role="alert" *ngIf="error">{{ error }}</p>
    <details class="record" *ngFor="let item of items"><summary>{{ item.artwork_title || tr('Opera') }} · {{ kind === 'sale' ? val(object(item.data['sale']),'tipo_movimento') : val(object(item.data['certificate']),'numero_certificato') }}</summary>
      <div class="facts" *ngIf="kind === 'sale'"><div class="fact"><b>{{ tr('Collezionista') }}</b>{{ item.collector_name || '—' }}</div>
        <div class="fact"><b>{{ tr('Data') }}</b>{{ val(object(item.data['sale']),'data_ora_vendita') }}</div>
        <div class="fact"><b>{{ tr('Importo') }}</b>{{ val(object(item.data['sale']),'prezzo_vendita') }} EUR</div>
        <div class="fact"><b>{{ tr('Metodo di pagamento') }}</b>{{ val(object(item.data['sale']),'metodo_pagamento') }}</div>
        <div class="fact"><b>{{ tr('Tasse') }}</b>{{ val(object(item.data['sale']),'tasse') }} EUR</div>
        <div class="fact"><b>{{ tr('Costi di spedizione') }}</b>{{ val(object(item.data['sale']),'costi_spedizione') }} EUR</div>
        <div class="fact"><b>{{ tr('Canale di vendita') }}</b>{{ val(object(item.data['sale']),'canale_vendita') }}</div>
        <div class="fact"><b>{{ tr('Campagna') }}</b>{{ val(object(item.data['sale']),'campagna') }}</div>
        <div class="fact"><b>{{ tr('Note') }}</b>{{ val(object(item.data['sale']),'note') }}</div>
        <div class="fact"><b>{{ tr('Incassi importati') }}</b><span *ngIf="!count(item.data['receipts'])">—</span>
          <div *ngFor="let receipt of list(item.data['receipts'])">{{ val(receipt,'data_incasso') }} · {{ val(receipt,'importo') }} EUR · {{ val(receipt,'metodo_pagamento') }}<span *ngIf="receipt['note']"> · {{ val(receipt,'note') }}</span></div></div></div>
      <div class="facts" *ngIf="kind === 'certificate'"><div class="fact"><b>{{ tr('Stato') }}</b>{{ val(object(item.data['certificate']),'stato') }}</div>
        <div class="fact"><b>{{ tr('Data') }}</b>{{ val(object(item.data['certificate']),'data_emissione') }}</div>
        <div class="fact"><b>{{ tr('Codice di verifica') }}</b>{{ val(object(item.data['certificate']),'verification_code') }}</div></div>
      <div class="actions" *ngIf="kind === 'certificate'"><button type="button" *ngIf="item.original_pdf_available" (click)="open(item,false)">{{ tr('Apri PDF originale') }}</button>
        <button type="button" *ngIf="item.public_verification" (click)="open(item,true)">{{ tr('Verifica sul sito artista') }}</button></div>
    </details></section>` })
export class ImportedBusinessComponent implements OnChanges {
  @Input() kind:'sale'|'certificate'='sale'; @Input() language:AppLanguage='it';
  items:Item[]=[]; error='';
  tr(value:string):string { return translate(value,this.language); }
  object(v:unknown):Entry { return v && typeof v==='object' && !Array.isArray(v) ? v as Entry : {}; }
  val(v:Entry,key:string):string { const x=v[key]; return typeof x==='string' || typeof x==='number' ? String(x) : '—'; }
  count(v:unknown):number { return Array.isArray(v) ? v.length : 0; }
  list(v:unknown):Entry[] { return Array.isArray(v) ? v.map(x => this.object(x)) : []; }
  async ngOnChanges():Promise<void> { try { this.items=await invoke<Item[]>('imported_business_history',{kind:this.kind}); } catch { this.error=this.tr('Impossibile leggere i dati importati.'); } }
  async open(item:Item,publicLink:boolean):Promise<void> { try { await invoke('open_imported_certificate',{sourceId:item.source_id,public:publicLink}); } catch { this.error=this.tr('Impossibile aprire il certificato originale.'); } }
}
