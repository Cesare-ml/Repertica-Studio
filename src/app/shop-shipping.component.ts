import { Component, Input, signal, type DoCheck } from '@angular/core';
import type { AppLanguage } from './i18n';
import type { SitePublisher } from './site-publisher';
import type { ShopOrder } from './shop-orders';
import { startAllocation, packAllocation, parcelLimit, type Allocation, type Plan } from './shop-packing';
import { validAction, validPlan, validTracking, type ShippingAction, type ParcelItem, type Parcel } from './shop-shipping';
import { shippingText, type ShippingLabel } from './shop-shipping-text';

@Component({
  standalone:true,
  selector:'rp-shop-shipping',
  template:`
    @if (state; as s) {
      <section>
        <div class="row">
          <strong>{{ t('title') }}</strong>
          <button type="button" class="secondary shipping-read" [disabled]="locked"
            (click)="run({op:'read'})">{{ t('refresh') }}</button>
        </div>
        <p class="phase" role="status">{{ t(s.stage) }}</p>
        <p>{{ t('notice') }}</p>
        @if (s.stage==='paid') {
          <button type="button" class="primary shipping-prepare" [disabled]="locked"
            (click)="run({op:'prepare',seq:s.seq,revision:s.revision})">{{ t('prepare') }}</button>
        } @else if (editing) {
          <fieldset [disabled]="locked">
            <label>{{ t('count') }}
              <select class="parcel-count" #select [value]="count" (change)="begin(+select.value)">
                @for (n of options; track n) { <option [value]="n" [selected]="n===count">{{ n }}</option> }
              </select>
            </label>
            @if (options.length>1) { <p>{{ t('allocation') }}</p> }
            @for (n of options.slice(0,count); track n; let i=$index) {
              <div class="box">
                <strong>{{ t('parcel') }} {{ n }} / {{ count }}</strong>
                @if (i<count-1) {
                  @for (line of order.lines; track line.sku; let j=$index) {
                    <label class="product">
                      <span>{{ t(line.kind) }} · {{ line.sku }} <b>(×{{ line.qty }})</b></span>
                      <input #qty class="quantity" inputmode="numeric" maxlength="3" autocomplete="off"
                        [value]="draft.quantities[i][j]" (input)="change(i,j,qty.value)">
                    </label>
                  }
                }
                @if (plan; as split) {
                  @for (item of split[i].items; track item.sku) {
                    <small>{{ describe(item) }}</small>
                  } @empty { <small>—</small> }
                }
              </div>
            }
            @if (!complete) { <p class="notice" role="alert">{{ t('checkQty') }}</p> }
            <div class="checks">
              @for (key of checks; track key) {
                <label class="check">
                  <input #box type="checkbox" [disabled]="!complete" [checked]="checked.has(key)"
                    (change)="box.checked ? checked.add(key) : checked.delete(key)">
                  <span>{{ t(key) }}</span>
                </label>
              }
            </div>
            <div class="row">
              <button type="button" class="primary shipping-pack" [disabled]="!ready" (click)="pack()">{{ t('pack') }}</button>
              @if (s.stage==='packed') {
                <button type="button" class="secondary" (click)="editing=false">{{ t('cancel') }}</button>
              }
            </div>
          </fieldset>
        } @else {
          @if (s.stage==='packed') {
            <button type="button" class="secondary repack" [disabled]="locked"
              (click)="begin(s.parcels.length)">{{ t('repack') }}</button>
          }
          @for (p of s.parcels; track parcelKey(p)) {
            <fieldset class="box parcel" [disabled]="locked">
              <legend>{{ t('parcel') }} {{ p.id }} / {{ s.parcels.length }}</legend>
              @for (item of p.items; track item.sku) { <small>{{ describe(item) }}</small> }
              @if (!p.shippedAt) {
                <label>{{ t('carrier') }}
                  <input #carrier class="carrier" type="text" maxlength="80" autocomplete="off"
                    (input)="updateTracking(p.id,carrier.value,code.value)">
                </label>
                <label>{{ t('tracking') }}
                  <input #code class="tracking" type="text" maxlength="80" autocomplete="off"
                    (input)="updateTracking(p.id,carrier.value,code.value)">
                </label>
                @if (carrier.value && code.value && !trackingValid(p.id)) {
                  <p class="notice" role="alert">{{ t('invalidTracking') }}</p>
                }
                <button type="button" class="primary shipping-ship" [disabled]="!trackingValid(p.id)"
                  (click)="dispatch(p.id,carrier.value,code.value)">{{ t('ship') }}</button>
              } @else {
                <div class="tracking-info">{{ p.carrier }} · {{ p.trackingCode }}</div>
                <small>{{ t('shipped') }} · {{ date(p.shippedAt) }}</small>
                @if (p.deliveredAt) {
                  <strong class="delivered">{{ t('delivered') }} · {{ date(p.deliveredAt) }}</strong>
                } @else {
                  <button type="button" class="secondary shipping-deliver"
                    (click)="run({op:'deliver',id:p.id,seq:s.seq,revision:s.revision})">{{ t('deliver') }}</button>
                }
              }
            </fieldset>
          }
        }
      </section>
    } @else {
      <button type="button" class="secondary shipping-read" [disabled]="locked"
        (click)="run({op:'read'})">{{ t('read') }}</button>
    }
  `,
  styles:[`
    :host {display:block; margin-top:12px; border-top:1px solid #d8dfdb; padding-top:12px; min-width:0; overflow-wrap:anywhere}
    p {margin:5px 0 10px; color:#475d52}
    .row {display:flex; gap:6px; align-items:center; justify-content:space-between; flex-wrap:wrap}
    .phase, .delivered {color:#225446; font-weight:650}
    fieldset {border:0; min-width:0; margin:0; padding:0}
    .box {padding:10px; margin:11px 0; border:1px solid #c7d7cd; border-radius:8px; background:#f5f8f4}
    legend {font-weight:650; padding:0 6px}
    small {display:block; font-size:12px; margin:4px 0}
    label {display:grid; gap:3px; font-weight:500; margin:7px 0; min-width:0}
    .product {grid-template-columns:1fr 4em; gap:6px; align-items:center}
    input, select {font:inherit; min-height:36px; box-sizing:border-box; width:100%; min-width:0; padding:6px; background:white; color:#21352b; border:1px solid #98aaa1; border-radius:5px}
    .check {display:flex; gap:7px; align-items:start}
    .check input {width:16px; height:16px; min-height:0; margin:2px 0; flex-shrink:0}
    .checks {margin:13px 0}
    button {max-width:100%; white-space:normal; overflow-wrap:anywhere}
    button:focus-visible, input:focus-visible, select:focus-visible {outline:2px solid #286050; outline-offset:2px}
    .tracking-info {margin-top:10px; user-select:text; font-weight:600}
    .shipping-deliver {margin-top:6px}
    .notice {background:#fff4e5; color:#783c0e; border-left:3px solid #b0622c; padding:8px}
  `]
})
export class ShopShippingComponent implements DoCheck {
  @Input({required:true}) publisher!:SitePublisher;
  @Input({required:true}) order!:ShopOrder;
  @Input({required:true}) language!:AppLanguage;

  editing=false;
  options:number[]=[];
  count=1;
  draft:Allocation={quantities:[],serials:[]};
  plan:Plan|null=null;
  complete=false;
  checks:ShippingLabel[]=[];
  checked=new Set<ShippingLabel>();
  private readonly pending=signal(false);
  private parcelKeys:string[]=[];
  private version='';
  private tracking=new Map<number,{carrier:string;code:string}>();

  get locked() { return this.pending() || this.publisher.busy; }
  get state() {
    const s=this.publisher.shipping;
    return s?.orderId===this.order.orderId && s.seq===this.order.seq ? s : null;
  }
  get ready() { return this.complete && this.checks.every(key=>this.checked.has(key)); }

  ngDoCheck():void {
    const s=this.state;
    const version=s ? [s.siteId,s.orderId,s.seq,s.revision].join('/') : '';
    if (version===this.version) return;
    this.version=version;
    this.editing=false;
    this.checked.clear();
    // Drop a tracking draft when a refresh changes that parcel's contents.
    // Preserve pending entries across dispatch of a different parcel.
    const keys=s?.parcels.map(p=>this.parcelKey(p)) ?? [];
    for (const id of this.tracking.keys()) {
      if (!keys[id-1] || keys[id-1]!==this.parcelKeys[id-1] || s?.parcels[id-1]?.shippedAt)
        this.tracking.delete(id);
    }
    this.parcelKeys=keys;
    if (s?.stage==='preparing') this.begin(1);
  }

  begin(count:number) {
    const state=this.state;
    if (!state || (state.stage!=='preparing' && state.stage!=='packed')) return;
    this.options=Array.from({length:parcelLimit(this.order)},(_,i)=>i+1);
    if (!this.options.includes(count)) return;
    this.count=count;
    this.editing=true;
    this.tracking.clear();
    this.draft=startAllocation(this.order,count,state.parcels);
    const hasArt=this.order.lines.some(line=>line.kind!=='object');
    this.checks=hasArt?['signatures','certificates']:[];
    if (this.order.lines.some(line=>line.kind==='print')) this.checks.push('numbers');
    this.checks.push('packaged');
    this.recalculate();
  }
  change(i:number,j:number,value:string) {
    this.draft.quantities[i][j]=value;
    this.recalculate();
  }
  private recalculate() {
    this.checked.clear();
    this.plan=packAllocation(this.order,this.draft);
    this.complete=!!this.plan && validPlan(this.order,this.plan);
  }
  pack() {
    const s=this.state;
    if (s && this.plan && this.ready && this.editing)
      void this.run({op:'pack',parcels:this.plan,checked:true,seq:s.seq,revision:s.revision});
  }
  describe(item:ParcelItem) {
    const line=this.order.lines.find(l=>l.sku===item.sku)!;
    const copies=item.numbers.map(n=>n+'/'+line.editionSize).join(', ');
    return item.qty+' × '+this.t(line.kind)+' · '+line.sku+(copies?' · '+copies:'');
  }
  parcelKey(p:Parcel) { return JSON.stringify([this.order.orderId,p.id,p.items]); }
  updateTracking(id:number,carrier:string,code:string) {
    this.tracking.set(id,{carrier:carrier.trim(),code:code.trim()});
  }
  trackingValid(id:number):boolean {
    const draft=this.tracking.get(id);
    return !!draft && validTracking(draft.carrier,draft.code) &&
      !this.state?.parcels.some(p=>p.trackingCode.toUpperCase()===draft.code.toUpperCase());
  }
  dispatch(id:number,carrier:string,code:string) {
    const s=this.state;
    this.updateTracking(id,carrier,code);
    if (s && this.trackingValid(id))
      void this.run({op:'ship',id,carrier:carrier.trim(),trackingCode:code.trim(),seq:s.seq,revision:s.revision});
  }
  async run(action:ShippingAction):Promise<void> {
    if (this.locked || !validAction(this.order,this.state,action)) return;
    this.pending.set(true);
    try { await this.publisher.shipment(this.order,action); }
    finally { this.pending.set(false); }
  }
  date(ms:number) {
    return new Intl.DateTimeFormat(this.language,{dateStyle:'medium',timeStyle:'short'}).format(ms);
  }
  t(key:ShippingLabel) { return shippingText(key,this.language); }
}
