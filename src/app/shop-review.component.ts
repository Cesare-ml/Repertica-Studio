import { ShopReturnsComponent } from './shop-returns.component';
import { returnText } from './shop-returns-text';
import { ShopShippingComponent } from './shop-shipping.component';
import { shippingAccess, type ShippingLabel } from './shop-shipping-access';
import { Component, EventEmitter, Input, Output, signal } from '@angular/core';
import type { AppLanguage } from './i18n';
import type { Collector } from './models';
import type { OrderArtwork } from './shop-orders';
import type { SitePublisher } from './site-publisher';
import type { ShopOrder } from './shop-orders';
import { parseCost, type ReviewEntry, type ReviewInput, type ReviewJournal } from './shop-review';
import { shopReviewText, type ReviewLabel } from './shop-review-text';
import { ShopProofsComponent } from './shop-proofs.component';

@Component({
  standalone:true,
  selector:'rp-shop-review',
  imports:[ShopProofsComponent,ShopShippingComponent,ShopReturnsComponent],
  template:`
    @if (record; as entry) {
      <div class="saved">
        <strong role="status">{{ t('recorded') }}</strong>
        <div>{{ t('collector') }} · {{ name(entry) }}</div>
        <dl>
          <dt>{{ t('postage') }}</dt><dd>{{ money(entry.postage) }}</dd>
          <dt>{{ t('fee') }}</dt><dd>{{ money(entry.fee) }}</dd>
          <dt>{{ t('net') }} @if (publisher.shop?.returnsConnected!==undefined) { · {{ after('initial') }} }</dt><dd>{{ money(order.total-entry.postage-entry.fee-(order.vatCents??0)) }}</dd>
        </dl>
      </div>
      <rp-shop-proofs [order]="order" [entry]="entry" [language]="language" />
      @if (publisher.isCancelled(order)) {
        <p class="notice" role="status">{{ after('cancelled') }}</p>
      }
      @if (publisher.shop?.shippingConnected!==undefined) {
        @if (publisher.shop?.shippingConnected) {
          @if (!publisher.isCancelled(order)) {
            <rp-shop-shipping [publisher]="publisher" [order]="order" [language]="language" />
          }
          @if (!publisher.privateShop) {
            <button type="button" class="secondary disconnect-shipping" [disabled]="publisher.busy"
               (click)="publisher.disconnectShipping(order)">{{ shipText('unlink') }}</button>
          }
        } @else if (!publisher.isCancelled(order)) {
          <label>{{ shipText('key') }}
            <input #shippingKey type="password" class="shipping-key" autocomplete="new-password"
              autocapitalize="none" spellcheck="false" [disabled]="locked"
              (keydown.enter)="$event.preventDefault(); publisher.connectShipping(order,shippingKey)">
          </label>
          <button type="button" class="secondary connect-shipping" [disabled]="locked"
            (click)="publisher.connectShipping(order,shippingKey)">{{ shipText('link') }}</button>
        }
        @if (shippingProblem; as problem) { <p role="alert" class="notice">{{ problem }}</p> }
      }
      @if (publisher.shop?.returnsConnected!==undefined) {
        <rp-shop-returns [publisher]="publisher" [order]="order" [entry]="entry" [language]="language" />
      }
    } @else if (blocked) {
      <p class="notice" role="status">{{ t('review_changed') }}</p>
    } @else if (!editing) {
      <button type="button" class="secondary prepare" [disabled]="locked"
        (click)="editing=true; started.emit()">{{ t('open') }}</button>
    } @else {
      <fieldset [disabled]="locked">
        <legend>{{ t('journal') }}</legend>
        <p>{{ t('isolation') }}</p>
        <label>{{ t('collector') }}
          <select #choice class="recipient" [value]="kind" (change)="selectKind(choice.value)">
            <option value="">{{ t('choose') }}</option>
            <option value="new">{{ t('newSample') }}</option>
            @if (journal.samples) { <option value="sample">{{ t('reuse') }}</option> }
            @if (collectors.length) { <option value="archive">{{ t('archive') }}</option> }
          </select>
        </label>
        @if (kind==='sample') {
          <label>{{ t('sample') }} · 1–{{ journal.samples }}
            <input #sample class="sample" inputmode="numeric" autocomplete="off" maxlength="16"
              [value]="sampleText" [attr.aria-invalid]="!!sampleText && !recipient"
              (input)="sampleText=sample.value; checked=false">
          </label>
          @if (sampleText && !recipient) { <p class="notice" role="alert">{{ t('review_collector') }}</p> }
        } @else if (kind==='archive') {
          <label>{{ t('search') }}
            <input #filter type="search" autocomplete="off" [value]="query"
              (input)="query=filter.value; selected=''; checked=false">
          </label>
          @let choices = matches;
          <label>{{ t('archive') }}
            <select #picker class="existing" [value]="selected" (change)="selected=picker.value; checked=false">
              <option value="" [selected]="!selected">{{ t('choose') }}</option>
              @for (person of choices.slice(0,40); track person.id) {
                <option [value]="person.id" [selected]="selected===person.id">{{ person.name }} · {{ person.id.slice(0,8) }}</option>
              }
            </select>
          </label>
          @if (choices.length>40) { <p>{{ t('first') }}</p> }
          @if (!choices.length || (selected && !recipient)) { <p role="status">{{ t('missing') }}</p> }
        }
        <div class="costs">
          <label>{{ t('postage') }} (€)
            <input #postage class="postage" inputmode="decimal" autocomplete="off" maxlength="16"
              [value]="postageText" [attr.aria-invalid]="!!postageText && postageCents===null"
              (input)="postageText=postage.value; checked=false">
          </label>
          <label>{{ t('fee') }} (€)
            <input #fee class="fee" inputmode="decimal" autocomplete="off" maxlength="16"
              [value]="feeText" [attr.aria-invalid]="!!feeText && feeCents===null"
              (input)="feeText=fee.value; checked=false">
          </label>
        </div>
        @if ((postageText && postageCents===null) || (feeText && feeCents===null)) {
          <p class="notice" role="alert">{{ t('review_cost') }}</p>
        }
        <dl>
          @if(order.vatCents){<dt>IVA inclusa</dt><dd>{{money(order.vatCents)}}</dd>}
          <dt>{{ t('gross') }}</dt><dd>{{ money(order.total) }}</dd>
          <dt>{{ t('net') }}</dt><dd class="net" aria-live="polite">{{ net===null ? '—' : money(net) }}</dd>
        </dl>
        <label class="check">
          <input type="checkbox" #confirm [checked]="checked" (change)="checked=confirm.checked">
          <span>{{ t('checked') }}</span>
        </label>
        @if (error; as problem) { <p class="notice" role="alert">{{ problem }}</p> }
        <div class="buttons">
          <button type="button" class="primary record" [disabled]="!input || locked" (click)="save()">{{ t('save') }}</button>
          <button type="button" class="secondary" (click)="cancel()">{{ t('cancel') }}</button>
        </div>
      </fieldset>
    }
  `,
  styles:[`
    :host { display:block; margin-top:12px; min-width:0; overflow-wrap:anywhere }
    fieldset, .saved { min-width:0; margin:0; padding:12px; border:1px solid #c6d7cb; border-radius:8px; background:#f4f8f4 }
    legend { color:#244939; font-weight:650; padding:0 6px }
    p { margin:0 0 8px; color:#475d52 }
    label { display:grid; gap:4px; min-width:0; margin:9px 0; font-weight:500 }
    input, select { font:inherit; min-width:0; width:100%; padding:7px; box-sizing:border-box; border:1px solid #98aaa1; background:white; color:#21352b; border-radius:6px }
    .costs { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(136px,100%),1fr)); gap:0 12px }
    .costs label { align-content:end }
    .check { display:flex; align-items:flex-start; gap:8px; margin:12px 0 }
    .check input { width:16px; height:16px; flex-shrink:0; margin:3px 0 }
    button { max-width:100%; white-space:normal; overflow-wrap:anywhere }
    button:focus-visible, input:focus-visible, select:focus-visible { outline:2px solid #286050; outline-offset:2px }
    .buttons { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
    .notice { background:#fff4e5; color:#783c0e; padding:8px; border-left:3px solid #b0622c }
    dl { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,max-content); column-gap:8px; margin:8px 0 0 }
    dd { margin:0; text-align:right }
    dt:last-of-type, dd:last-of-type { font-weight:650 }
  `]
})
export class ShopReviewComponent {
  @Input({required:true}) publisher!:SitePublisher;
  @Input({required:true}) order!:ShopOrder;
  @Input({required:true}) journal!:ReviewJournal;
  @Input({required:true}) language!:AppLanguage;
  @Input({required:true}) collectors!:Collector[];
  @Input({required:true}) artworks!:OrderArtwork[];
  @Output() started = new EventEmitter<void>();

  editing=false;
  checked=false;
  kind='';
  sampleText='';
  selected='';
  query='';
  postageText='';
  feeText='';
  private readonly confirming=signal(false);
  private readonly prices = new Map<AppLanguage,Intl.NumberFormat>();

  after(k:'initial'|'cancelled'){return returnText(k,this.language);}
  get record() { return this.journal.entries.find(e=>e.orderId===this.order.orderId); }
  get locked() { return this.confirming() || this.publisher.busy || !!this.publisher.shopError; }
  get blocked() {
    return this.order.lines.some(line=>line.kind!=='object' &&
      this.publisher.orderArtwork(line,this.artworks).state!=='matched');
  }
  get matches(): Collector[] {
    const needle=this.query.trim().toLocaleLowerCase(this.language);
    const list:Collector[]=[];
    for (const person of this.collectors) {
      if (!needle || person.name.toLocaleLowerCase(this.language).includes(needle) ||
          person.id.toLowerCase().includes(needle)) list.push(person);
      if (list.length===41) break;
    }
    return list;
  }
  get recipient(): Pick<ReviewInput,'sampleId'|'collectorId'>|null {
    if (this.kind==='new') return {sampleId:0,collectorId:null};
    if (this.kind==='sample' && /^[1-9][0-9]*$/.test(this.sampleText)) {
      const id=Number(this.sampleText);
      if (Number.isSafeInteger(id) && id<=this.journal.samples) return {sampleId:id,collectorId:null};
    }
    if (this.kind==='archive' && this.selected && this.matches.slice(0,40).some(c=>c.id===this.selected))
      return {collectorId:this.selected,sampleId:null};
    return null;
  }
  get postageCents() { return parseCost(this.postageText); }
  get feeCents() { return parseCost(this.feeText); }
  get net() {
    const fee=this.feeCents, postage=this.postageCents;
    return fee===null || postage===null ? null : this.order.total-fee-postage-(this.order.vatCents??0);
  }
  get input(): ReviewInput|null {
    const recipient=this.recipient, postage=this.postageCents, fee=this.feeCents;
    if (!recipient || !this.checked || fee===null || postage===null) return null;
    return {...recipient,postage,fee,confirmed:true};
  }
  shipText(key:ShippingLabel) { return shippingAccess(key,this.language); }
  get shippingProblem():string|null {
    const issue=this.publisher.shippingError;
    if (!issue || issue.orderId!==this.order.orderId) return null;
    switch(issue.code) {
      case 'ship_key': case 'ship_conflict': case 'ship_invalid':return this.shipText(issue.code);
      default:return this.shipText('ship_failed');
    }
  }

  get error(): string|null {
    const issue=this.publisher.reviewError;
    if (!issue || issue.orderId!==this.order.orderId) return null;
    switch(issue.code) {
      case 'review_changed': case 'review_cost': case 'review_collector': case 'review_conflict':
        return this.t(issue.code);
      default: return this.t('review_failed');
    }
  }

  selectKind(kind:string): void {
    this.kind=kind;
    this.sampleText=this.selected=this.query='';
    this.checked=false;
  }
  cancel(): void {
    this.selectKind('');
    this.postageText=this.feeText='';
    this.editing=false;
  }
  async save():Promise<void> {
    const input=this.input;
    if (!input || !this.editing || this.locked || this.blocked || this.record) return;
    this.confirming.set(true);
    try {
      await this.publisher.recordOrder(this.order,input);
    } finally {
      this.confirming.set(false);
    }
  }
  t(key:ReviewLabel) { return shopReviewText(key,this.language); }
  name(entry:ReviewEntry):string {
    if (entry.sampleId!==null) return this.t('sample')+' · '+entry.sampleId;
    return this.collectors.find(c=>c.id===entry.collectorId)?.name || this.t('missing');
  }
  money(cents:number) {
    const formatter=this.prices.get(this.language) ??
      new Intl.NumberFormat(this.language,{style:'currency',currency:'EUR'});
    this.prices.set(this.language,formatter);
    return formatter.format(cents/100);
  }
}
