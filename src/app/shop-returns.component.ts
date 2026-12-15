import { Component, Input, signal, type DoCheck } from '@angular/core';
import type { AppLanguage } from './i18n';
import type { ShopOrder } from './shop-orders';
import { parseCost, type ReviewEntry } from './shop-review';
import { shopReviewText } from './shop-review-text';
import { shippingText } from './shop-shipping-text';
import { afterUnit, validAfterAction, type AfterAction, type AfterOp } from './shop-returns';
import { returnText, type ReturnLabel } from './shop-returns-text';
import type { SitePublisher } from './site-publisher';

@Component({
  standalone:true,
  selector:'rp-shop-returns',
  template:`
    <div class="row">
      <strong>{{ t('title') }}</strong>
      @if (publisher.shop?.returnsConnected) {
        <button type="button" class="secondary returns-read" [disabled]="locked"
          (click)="send({op:'read'})">{{ t(state?'refresh':'read') }}</button>
      }
    </div>
    @if (problem; as error) { <p role="alert" class="alert">{{ error }}</p> }
    @if (!publisher.shop?.returnsConnected) {
      <label>{{ t('key') }}
        <input #key type="password" class="returns-key" spellcheck="false" autocomplete="new-password"
          autocapitalize="none" [disabled]="locked"
          (keydown.enter)="$event.preventDefault(); publisher.connectReturns(order,key)">
      </label>
      <button type="button" class="secondary connect-returns" [disabled]="locked"
        (click)="publisher.connectReturns(order,key)">{{ t('link') }}</button>
    } @else {
      @if (state; as s) {
        <p>{{ t('notice') }}</p>
        <dl aria-live="polite">
          <dt>{{ review('gross') }}</dt><dd>{{ money(order.total) }}</dd>
          <dt>{{ t('refunded') }}</dt><dd>{{ money(s.refunded) }}</dd>
          <dt>{{ review('postage') }}</dt><dd>{{ money(entry.postage) }}</dd>
          <dt>{{ review('fee') }}</dt><dd>{{ money(entry.fee) }}</dd>
          <dt>{{ t('net') }}</dt><dd class="returns-net">{{ money(order.total-s.refunded-entry.fee-entry.postage) }}</dd>
        </dl>
        <fieldset [disabled]="locked">
          <label>{{ t('line') }}
            <select class="returns-line" #product [value]="sku" (change)="choose(product.value)">
              @for (item of order.lines; track item.sku) {
                <option [value]="item.sku" [selected]="sku===item.sku">{{ kind(item.kind) }} · {{ item.sku }}</option>
              }
              @if (order.shipping) { <option value="" [selected]="!sku">{{ t('shipping') }}</option> }
            </select>
          </label>
          @if (line; as l) {
            @if (l.qty>1 || l.kind==='print') {
              <label>{{ t('unit') }}
                <select class="returns-unit" #copy [value]="unit" (change)="unit=+copy.value; amount=''">
                  @for (n of units; track n) {
                    <option [value]="n" [selected]="unit===n">{{ serial(l.sku,n) }}</option>
                  }
                </select>
              </label>
            }
          }
          @let piece = inspect(s);
          @if (sku) {
            <p class="phase" role="status">{{ status(piece.status) }}
              @if (piece.parcel) { · {{ kind(piece.parcel.delivered?'delivered':'shipped') }} }
            </p>
          }
          @if (piece.balance>0) {
            <label>{{ t('amount') }} (€) · {{ t('balance') }} {{ money(piece.balance) }}
              <input #value class="returns-amount" inputmode="decimal" autocomplete="off" maxlength="16"
                [value]="amount" (input)="amount=value.value" [attr.aria-invalid]="!!amount && !can('refund')">
            </label>
            <button type="button" class="primary returns-refund" [disabled]="!can('refund')"
              (click)="write('refund')">{{ t('refund') }}</button>
          }
          <div class="row">
            @for (op of actions; track op) {
              @if (can(op)) {
                @if (op==='restock' && line?.kind==='original') { <p>{{ t('inquiry') }}</p> }
                <button type="button" class="secondary returns-{{op}}" (click)="write(op)">{{ t(op) }}</button>
              }
            }
          </div>
        </fieldset>
        @if (can('cancel')) {
          <button type="button" class="secondary returns-cancel" [disabled]="locked"
            (click)="write('cancel')">{{ t('cancel') }} · {{ money(order.total-s.refunded) }}</button>
        }
        @if (s.events.length) {
          <details open>
            <summary>{{ t('history') }} ({{ s.events.length }})</summary>
            <ol>
              @for (e of s.events; track $index) {
                <li>
                  <strong>{{ eventName(e.op) }}</strong>
                  @if (e.sku) { · {{ e.sku }} · {{ serial(e.sku,e.unit) }} }
                  @else if (e.op==='refund') { · {{ t('shipping') }} }
                  @if (e.cents) { · {{ money(e.cents) }} }
                  <small>{{ date(e.at) }}</small>
                </li>
              }
            </ol>
          </details>
        }
      }
      @if (!publisher.privateShop) {
        <button type="button" class="secondary disconnect-returns" [disabled]="publisher.busy"
          (click)="publisher.disconnectReturns(order)">{{ t('unlink') }}</button>
      }
    }
  `,
  styles:[`
    :host{display:block; min-width:0; overflow-wrap:anywhere; border-top:1px solid #d8dfdb; margin-top:12px; padding-top:12px}
    .row{display:flex; flex-wrap:wrap; gap:7px; justify-content:space-between; align-items:center}
    p{margin:7px 0; color:#475d52}
    .phase{font-weight:650; color:#245043}
    dl{display:grid; grid-template-columns:minmax(0,1fr) minmax(0,max-content); gap:3px 10px}
    dd{margin:0; text-align:right; font-variant-numeric:tabular-nums}
    dt:last-of-type,dd:last-of-type{font-weight:650}
    fieldset{min-width:0; margin:10px 0; padding:0 12px 10px; background:#f4f8f4; border:1px solid #c6d7cb; border-radius:8px}
    label{display:grid; gap:4px; min-width:0; margin:9px 0; font-weight:500}
    input,select{width:100%; min-width:0; background:white; color:#21352b; padding:7px; font:inherit; box-sizing:border-box; border:1px solid #98aaa1; border-radius:6px}
    button{max-width:100%; white-space:normal; overflow-wrap:anywhere; margin-top:6px}
    .returns-cancel,.returns-retire{color:#823b21}
    .alert{color:#783c0e; background:#fff4e5; border-left:3px solid #b0622c; padding:8px}
    summary{cursor:pointer; font-weight:600; margin:12px 0}
    ol{padding-left:22px; max-height:245px; overflow-y:auto}
    li{padding:5px 0}
    small{display:block; color:#475d52}
    :focus-visible{outline:2px solid #286050; outline-offset:2px}
  `]
})
export class ShopReturnsComponent implements DoCheck {
  @Input({required:true}) publisher!:SitePublisher;
  @Input({required:true}) order!:ShopOrder;
  @Input({required:true}) entry!:ReviewEntry;
  @Input({required:true}) language!:AppLanguage;
  readonly actions=['return','lost','intact','damaged','retire','restock'] as const;
  private readonly pending=signal(false);
  private orderId='';
  private version='';
  sku='';
  units:number[]=[];
  unit=0;
  amount='';

  get locked(){return this.publisher.busy || this.pending() || !!this.publisher.shopError;}
  get line(){return this.order.lines.find(l=>l.sku===this.sku);}
  get state(){
    const s=this.publisher.aftercare;
    return s?.orderId===this.order.orderId && s.seq===this.order.seq ? s : null;
  }
  get problem(){
    const error=this.publisher.returnsError;
    return error?.orderId===this.order.orderId ? this.t(error.code as ReturnLabel) : null;
  }
  ngDoCheck(){
    if (this.orderId!==this.order.orderId) {
      this.orderId=this.order.orderId;
      this.choose(this.order.lines[0].sku);
    }
    const s=this.state;
    const version=s?[s.siteId,s.orderId,s.seq,s.revision,s.shippingRevision].join('/'):'';
    if (this.version!==version) this.amount='';
    this.version=version;
  }
  choose(sku:string){
    this.sku=sku;
    const line=this.line;
    this.units=!line?[]:line.kind==='print'?line.numbers:Array.from({length:line.qty},(_,i)=>i+1);
    this.unit=this.units[0]??0;
    this.amount='';
  }
  inspect(s:NonNullable<SitePublisher['aftercare']>){return afterUnit(this.order,s,this.sku,this.unit);}
  private command(op:AfterOp):AfterAction|null {
    const s=this.state;
    if (!s) return null;
    const cancel=op==='cancel';
    return {op,seq:s.seq,revision:s.revision,shippingRevision:s.shippingRevision,
      sku:cancel?'':this.sku,unit:cancel?0:this.unit,
      cents:cancel?this.order.total-s.refunded:op==='refund'?(parseCost(this.amount)??0):0};
  }
  can(op:AfterOp){
    const action=this.command(op);
    return !!action && validAfterAction(this.order,this.state,action);
  }
  write(op:AfterOp){
    const action=this.command(op);
    if (action) void this.send(action);
  }
  async send(a:AfterAction) {
    if (this.locked || !validAfterAction(this.order,this.state,a)) return;
    this.pending.set(true);
    try { await this.publisher.returns(this.order,a); }
    finally { this.pending.set(false); }
  }
  serial(sku:string,unit:number) {
    const size=this.order.lines.find(l=>l.sku===sku)?.editionSize;
    return size?unit+'/'+size:'#'+unit;
  }
  money(cents:number){return new Intl.NumberFormat(this.language,{style:'currency',currency:'EUR'}).format(cents/100);}
  date(ms:number){return new Intl.DateTimeFormat(this.language,{dateStyle:'medium',timeStyle:'short'}).format(ms);}
  t(k:ReturnLabel){return returnText(k,this.language);}
  review(k:'fee'|'postage'|'gross'){return shopReviewText(k,this.language);}
  kind(k:'original'|'print'|'object'|'delivered'|'shipped'){return shippingText(k,this.language);}
  eventName(op:AfterOp){return this.t(`e_${op}`);}
  status(k:'sold'|AfterOp){return k==='sold'?this.t(k):this.eventName(k);}
}
