import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { euroToCents } from './auction-drafts';
import { translate, type AppLanguage } from './i18n';

type Entry = Record<string, unknown>;
export interface HistoricAuction { id:string; artwork_id:string|null; artwork_title:string|null; artwork_code:string|null; imported_at:string; data:Entry; }
export interface HistoricEntryEdit {auctionId:string;sourceId:string;input:Record<string,unknown>;}

@Component({
  selector:'rp-auction-history', standalone:true, imports:[CommonModule,FormsModule],
  styles:[`
    .history{border:1px solid #dfe5e1;border-radius:10px;background:#fff;padding:16px;display:grid;gap:10px}
    h3,h4,p{margin:0}.muted{color:#657b6e;font-size:12px}.record{border:1px solid #e1e8e3;border-radius:8px;padding:10px}
    summary{cursor:pointer;font-weight:600}details details{margin:10px 0}.body{display:grid;gap:10px;margin-top:10px}
    .facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}.fact{background:#f4f7f5;padding:8px;border-radius:6px}
    .fact b{display:block;font-size:11px;color:#657b6e}.table-scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}
    th,td{padding:6px;text-align:left;vertical-align:top;border-bottom:1px solid #e7ede9}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
    .notice{background:#fff8e8;border-radius:6px;padding:8px;color:#73520c}.error{color:#972d2d}
  `],
  template:`
  <section class="history" *ngIf="record as record" aria-labelledby="history-title">
    <h3 id="history-title">{{ tr('Dettagli asta') }}</h3>
    <p class="muted">{{ tr('Copia locale dal Gestionale Opere. Offerte e contatti sono visibili solo in questo archivio.') }}</p>
    <details class="record" open>
      <summary>{{ record.artwork_title || title(record) }} <span class="muted">{{ record.artwork_code || '' }} · {{ remoteStatus(record) }}</span></summary>
      <div class="body">
        <div class="facts">
          <div class="fact"><b>{{tr('Stato nel Gestionale')}}</b>{{ val(auction(record),'stato') }}</div>
          <div class="fact"><b>{{tr('Ultima verifica online')}}</b>{{ remoteStatus(record) }} <small>{{val(observation(record),'observed_at')}}</small></div>
          <div class="fact"><b>{{tr('Inizio registrato')}}</b>{{val(auction(record),'apertura_at')}}</div>
          <div class="fact"><b>{{tr('Fine registrata')}}</b>{{val(auction(record),'chiusura_at')}}</div>
          <div class="fact"><b>{{tr('Base asta')}}</b>{{ money(auction(record)['importo_partenza'],auction(record)['valuta']) }}</div>
          <div class="fact"><b>{{tr('Rilancio minimo')}}</b>{{ money(auction(record)['importo_incremento_minimo'],auction(record)['valuta']) }}</div>
          <div class="fact"><b>{{tr('Prezzo di riserva')}}</b>{{ money(auction(record)['prezzo_riserva'],auction(record)['valuta']) }}</div>
          <div class="fact"><b>{{tr('Costi di spedizione')}}</b>{{ money(auction(record)['costo_spedizione_italia'],auction(record)['valuta']) }}</div>
          <div class="fact"><b>{{tr('Stato pagamento')}}</b>{{ val(auction(record),'stato_pagamento') || '—' }}</div>
          <div class="fact"><b>{{tr('Contatto vincitore')}}</b>{{ val(auction(record),'stato_contatto_vincitore') || '—' }}</div>
          <div class="fact"><b>{{tr('Note interne')}}</b>{{ val(auction(record),'note_interne') || '—' }}</div>
          <div class="fact"><b>{{tr('Offerte importate')}}</b>{{ items(record,'bids').length }}</div>
          <div class="fact"><b>{{tr('Partecipanti importati')}}</b>{{ items(record,'participants').length }}</div>
        </div>
        <p class="notice" *ngIf="statusMismatch(record)">{{tr('Lo stato salvato nel Gestionale differisce dalla verifica online; entrambi sono conservati.')}}</p>
        <p class="muted">{{tr('La verifica online è una fotografia al momento dell’importazione, non un aggiornamento in tempo reale.')}}</p>
        <p class="muted">{{tr('Aggiudicazione e pagamento sono distinti: non è stata creata alcuna vendita.')}}</p>
        <details><summary>{{tr('Offerte')}} ({{items(record,'bids').length}})</summary>
          <div class="table-scroll"><table><thead><tr><th>{{tr('Data')}}</th><th>{{tr('Importo')}}</th><th>{{tr('Partecipante')}}</th><th>{{tr('Stato')}}</th><th></th></tr></thead>
          <tbody><tr *ngFor="let bid of items(record,'bids')"><td>{{ val(bid,'accepted_at_server') || val(bid,'data_creazione') }}</td>
            <td>{{money(bid['importo'],bid['valuta'])}}</td><td>{{participantLabel(record,bid['id_partecipante'])}}</td><td>{{val(bid,'stato')}}<span *ngIf="bid['invalidation_reason']"> · {{bid['invalidation_reason']}}</span></td><td><button type="button" (click)="editBid(record,bid)">{{tr('Modifica')}}</button></td></tr></tbody></table></div>
        </details>
        <details><summary>{{tr('Partecipanti')}} ({{items(record,'participants').length}})</summary>
          <div class="table-scroll"><table><thead><tr><th>{{tr('Nome')}}</th><th>Email</th><th>{{tr('Telefono')}}</th><th>{{tr('Stato')}}</th><th></th></tr></thead>
          <tbody><tr *ngFor="let person of items(record,'participants')"><td>{{val(person,'nome_dichiarato') || '—'}}</td><td>{{val(person,'email_normalizzata') || '—'}}</td><td>{{val(person,'telefono_dichiarato') || '—'}}</td><td>{{val(person,'stato')}}</td><td><button type="button" (click)="editParticipant(record,person)">{{tr('Modifica')}}</button></td></tr></tbody></table></div>
        </details>
        <div class="record body" *ngIf="editing as d">
          <strong>{{tr(d.kind==='bid'?'Modifica offerta locale':'Modifica partecipante locale')}}</strong>
          <p class="muted">{{tr('Questa modifica riguarda solo l’archivio locale e non cambia i dati online.')}}</p>
          <ng-container *ngIf="d.kind==='participant'"><label>{{tr('Nome')}} <input [(ngModel)]="d.name"></label><label>Email <input [(ngModel)]="d.email"></label><label>{{tr('Telefono')}} <input [(ngModel)]="d.phone"></label></ng-container>
          <ng-container *ngIf="d.kind==='bid'"><label>{{tr('Importo')}} (€) <input [(ngModel)]="d.amount" inputmode="decimal"></label><label>{{tr('Data e ora')}} (ISO 8601) <input [(ngModel)]="d.accepted"></label><label>{{tr('Motivo invalidazione')}} <input [(ngModel)]="d.reason"></label></ng-container>
          <label>{{tr('Stato')}} <input [(ngModel)]="d.status"></label><p class="error" *ngIf="editError">{{editError}}</p>
          <div><button type="button" (click)="editing=null">{{tr('Annulla')}}</button> <button type="button" (click)="saveEntry()">{{tr('Salva modifiche')}}</button></div>
        </div>
        <details><summary>{{tr('Eventi')}} ({{items(record,'events').length}})</summary>
          <div *ngFor="let event of items(record,'events')"><p>{{val(event,'sequence')}} · {{val(event,'occurred_at')}} · {{val(event,'event_type')}}</p><details><summary>{{tr('Dettagli')}}</summary><pre>{{event['payload'] | json}}</pre></details></div>
        </details>
      </div>
    </details>
  </section>`
})
export class AuctionHistoryComponent {
  @Input() language:AppLanguage='it';
  @Input() record:HistoricAuction|null=null;
  @Output() readonly saveCorrection=new EventEmitter<HistoricEntryEdit>();
  editing:{kind:'bid'|'participant';auctionId:string;id:string;name:string;email:string;phone:string;status:string;amount:string;accepted:string;reason:string}|null=null;
  editError='';
  editParticipant(record:HistoricAuction,p:Entry):void {this.editError='';this.editing={kind:'participant',auctionId:record.id,id:String(p['id']),name:this.val(p,'nome_dichiarato'),email:this.val(p,'email_normalizzata'),phone:this.val(p,'telefono_dichiarato'),status:this.val(p,'stato'),amount:'',accepted:'',reason:''};}
  editBid(record:HistoricAuction,b:Entry):void {this.editError='';this.editing={kind:'bid',auctionId:record.id,id:String(b['id']),name:'',email:'',phone:'',status:this.val(b,'stato'),amount:String(b['importo']??''),accepted:this.val(b,'accepted_at_server')||this.val(b,'data_creazione'),reason:this.val(b,'invalidation_reason')};}
  saveEntry():void {
    const d=this.editing;if(!d)return;
    let input:Record<string,unknown>;
    if(d.kind==='participant')input={kind:d.kind,name:d.name||null,email:d.email||null,phone:d.phone||null,status:d.status||null};
    else {const amount=euroToCents(d.amount);if(amount===null){this.editError=this.tr('Controlla gli importi inseriti.');return;}input={kind:d.kind,amount_cents:amount,accepted_at:d.accepted||null,status:d.status||null,invalid_reason:d.reason||null};}
    this.saveCorrection.emit({auctionId:d.auctionId,sourceId:d.id,input});this.editing=null;
  }
  tr(value:string):string { return translate(value,this.language); }
  object(value:unknown):Entry { return value && typeof value==='object' && !Array.isArray(value) ? value as Entry : {}; }
  auction(record:HistoricAuction):Entry {return this.object(record.data['auction']);}
  observation(record:HistoricAuction):Entry {return this.object(record.data['observation']);}
  items(record:HistoricAuction,key:string):Entry[] {const x=record.data[key];return Array.isArray(x)?x.filter(v=>v&&typeof v==='object'&&!Array.isArray(v)) as Entry[]:[];}
  val(obj:Entry,key:string):string {const v=obj[key];return v===undefined||v===null?'':String(v);}
  title(record:HistoricAuction):string {return this.val(this.auction(record),'titolo_pubblico') || this.tr('Opera');}
  remoteStatus(record:HistoricAuction):string {const o=this.observation(record);return o['unavailable']||!o['status']?this.tr('Non verificato'):this.tr(String(o['status'])==='closed'?'Chiusa':String(o['status']));}
  statusMismatch(record:HistoricAuction):boolean {const local=this.val(this.auction(record),'stato').toLowerCase(),remote=this.val(this.observation(record),'status').toLowerCase();return !!remote&&local!==remote;}
  participantLabel(record:HistoricAuction,id:unknown):string {const p=this.items(record,'participants').find(x=>x['id']===id);return p?this.val(p,'nome_dichiarato')||this.val(p,'email_normalizzata')||String(id??'—'):'—';}
  money(value:unknown,currency:unknown):string {const n=Number(value);if(value===null||value===undefined||!Number.isFinite(n))return '—';return n.toLocaleString('it-IT',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+(typeof currency==='string'?currency:'EUR');}
}
