import type { ShopOrder } from './shop-orders';

type Physical='return'|'lost'|'intact'|'damaged'|'retire'|'restock';
export type AfterOp=Physical|'refund'|'cancel';
type Change={op:AfterOp;sku:string;unit:number;cents:number};
export type AfterAction={op:'read'}|(Change & {seq:number;revision:number;shippingRevision:number});
export type AfterCommand=
  | {op:'returnsConnect';key:string;orderId:string;before:number}
  | {op:'returnsDisconnect';orderId:string;before:number}
  | {op:'aftercare';orderId:string;before:number;request:AfterAction};
export interface AfterState {
  version:1;test:true;siteId:string;orderId:string;seq:number;
  revision:number;shippingRevision:number;cancelled:boolean;refunded:number;
  events:(Change & {at:number})[];
  dispatch:{sku:string;units:number[];delivered:boolean}[];
}

const exact=(v:object,names:string[])=>!!v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).length===names.length && names.every(k=>Object.hasOwn(v,k));
const int=(v:number,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const reject=():never=>{throw Error('return_invalid');};
const changeKeys=['op','sku','unit','cents'];

function price(order:ShopOrder,sku:string,unit:number):number {
  if (sku==='' && unit===0) return order.shipping;
  const l=order.lines.find(line=>line.sku===sku);
  if (!l || !int(unit,1) || !(l.kind==='print'?l.numbers.includes(unit):unit<=l.qty)) return reject();
  return l.unitPrices?.[l.numbers.indexOf(unit)] ?? l.unit;
}

// Unit identifiers come from the receipt. Print numbers can have gaps.
// Refunds, physical condition and shipping are independent histories.
type Condition='sold'|Physical;
export function afterUnit(order:ShopOrder,state:AfterState,sku:string,unit:number) {
  const amount=price(order,sku,unit);
  let status:Condition='sold',refunded=0;
  for (const e of state.events) {
    if (e.op==='cancel') {
      status='intact';
      refunded=amount;
    } else if (e.sku===sku && e.unit===unit) {
      if (e.op==='refund') refunded+=e.cents;
      else status=e.op;
    }
  }
  const parcel=state.dispatch.find(d=>d.sku===sku && d.units.includes(unit));
  return {amount,refunded,balance:amount-refunded,status,parcel};
}

function permitted(order:ShopOrder,s:AfterState,e:Change,history=false):boolean {
  if (!int(e.cents,0,order.total-s.refunded)) return false;
  if (e.op==='cancel') return !s.dispatch.length && !s.cancelled && e.sku==='' &&
    e.unit===0 && e.cents===order.total-s.refunded;
  const {balance,status,parcel}=afterUnit(order,s,e.sku,e.unit);
  if (e.op==='refund') return e.cents>0 && e.cents<=balance;
  if (e.cents!==0 || !e.sku) return false;
  switch(e.op) {
    case 'return': return status==='sold' && !!parcel?.delivered;
    // A previously missing shipment may since have been delivered.
    case 'lost': return status==='sold' && !!parcel && (history || !parcel.delivered);
    case 'intact': case 'damaged': return status==='return' || status==='lost';
    case 'retire': return ['intact','lost','damaged'].includes(status);
    case 'restock': return status==='intact' && balance===0;
    default: return false;
  }
}

export function validAfterAction(order:ShopOrder,s:AfterState|null,a:AfterAction):boolean {
  if (a.op==='read') return exact(a,['op']);
  if (!s || s.orderId!==order.orderId || a.seq!==order.seq || a.seq!==s.seq ||
      a.revision!==s.revision || a.shippingRevision!==s.shippingRevision || s.revision>=512 ||
      !exact(a,[...changeKeys,'seq','revision','shippingRevision'])) return false;
  try { return permitted(order,s,a); } catch { return false; }
}

const matches=(l:Change,r:Change)=>l.op===r.op && l.cents===r.cents && l.unit===r.unit && l.sku===r.sku;
export function readAftercare(raw:unknown,order:ShopOrder,site:string,a:AfterAction,previous?:AfterState|null):AfterState {
  const s=raw as AfterState;
  if (!exact(s,['version','test','siteId','orderId','seq','revision','shippingRevision','cancelled','refunded','events','dispatch']) ||
      s.version!==1 || s.test!==true || s.siteId!==site || s.orderId!==order.orderId || s.seq!==order.seq ||
      !int(s.shippingRevision) || !int(s.revision,0,512) || !Array.isArray(s.events) || s.revision!==s.events.length ||
      !Array.isArray(s.dispatch) || s.dispatch.length>600 || (s.dispatch.length && s.shippingRevision<3)) return reject();
  const seen=new Set<string>();
  for (const d of s.dispatch) {
    if (!exact(d,['sku','units','delivered']) || typeof d.delivered!=='boolean' || typeof d.sku!=='string' ||
        !d.sku || (d.delivered && s.shippingRevision<4) ||
        !Array.isArray(d.units) || !int(d.units.length,1,999)) return reject();
    for (const n of d.units) {
      if (!int(n,1,999)) return reject();
      const id=d.sku+'/'+n;
      if (!price(order,d.sku,n) || seen.has(id)) return reject();
      seen.add(id);
    }
  }
  const check:AfterState={...s,cancelled:false,refunded:0,events:[]};
  let at=order.createdAt;
  for (const e of s.events) {
    if (!exact(e,[...changeKeys,'at']) || !int(e.at,at,8_640_000_000_000_000) ||
        !permitted(order,check,e,true)) return reject();
    check.events.push(e);
    if (e.op==='cancel') check.cancelled=true;
    check.refunded+=e.cents;
    at=e.at;
  }
  if (s.cancelled!==check.cancelled || s.refunded!==check.refunded) return reject();
  if (previous?.orderId===s.orderId && (previous.shippingRevision>s.shippingRevision ||
      previous.revision>s.revision || !previous.events.every((e,i)=>
        matches(e,s.events[i]) && e.at===s.events[i].at))) return reject();
  if (previous?.orderId===s.orderId && previous.shippingRevision===s.shippingRevision &&
      (previous.dispatch.length!==s.dispatch.length || !previous.dispatch.every((d,i)=>
        d.sku===s.dispatch[i].sku && d.delivered===s.dispatch[i].delivered &&
        d.units.join(',')===s.dispatch[i].units.join(',')))) return reject();
  if (a.op!=='read' && (a.seq!==s.seq || !int(a.revision,0,511) || a.revision+1!==s.revision ||
      a.shippingRevision!==s.shippingRevision || !matches(s.events[s.revision-1],a) ||
      (a.op==='lost' && afterUnit(order,s,a.sku,a.unit).parcel?.delivered))) return reject();
  return s;
}
