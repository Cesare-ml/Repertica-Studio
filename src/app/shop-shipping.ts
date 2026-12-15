import type { ShopOrder } from './shop-orders';

export interface ParcelItem { sku:string; qty:number; numbers:number[] }
export interface ParcelPlan { items:ParcelItem[] }
export interface Parcel extends ParcelPlan {
  id:number; carrier:string; trackingCode:string;
  shippedAt:number|null; deliveredAt:number|null;
}
export type ShippingStage='paid'|'preparing'|'packed'|'partial'|'shipped'|'delivered';
export interface ShippingState {
  version:1;test:true;siteId:string;orderId:string;seq:number;revision:number;
  stage:ShippingStage;parcels:Parcel[];
}
export type ShippingAction =
  | {op:'read'}
  | {op:'prepare';seq:number;revision:number}
  | {op:'pack';seq:number;revision:number;parcels:ParcelPlan[];checked:true}
  | {op:'ship';seq:number;revision:number;id:number;carrier:string;trackingCode:string}
  | {op:'deliver';seq:number;revision:number;id:number};
export type ShippingCommand =
  | {op:'shippingConnect';orderId:string;before:number;key:string}
  | {op:'shippingDisconnect';orderId:string;before:number}
  | {op:'shipment';orderId:string;before:number;request:ShippingAction};

const exact=(v:object,names:string[])=>!!v && typeof v==='object' && !Array.isArray(v)
  && Object.keys(v).length===names.length && names.every(k=>Object.hasOwn(v,k));
const int=(n:number,min=1,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
export function validTracking(carrier:string,trackingCode:string):boolean {
  return typeof carrier==='string' && carrier.trim()===carrier && carrier.length>0 &&
    [...carrier].length<=80 && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(carrier) &&
    typeof trackingCode==='string' && trackingCode.trim()===trackingCode &&
    /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/.test(trackingCode);
}

// Subtract from the immutable paid allocation. Edition numbers may have gaps.
export function validPlan(order:ShopOrder,parcels:ParcelPlan[]):boolean {
  if (!Array.isArray(parcels) || !int(parcels.length,1,20)) return false;
  const left=new Map(order.lines.map(line=>[line.sku,{
    qty:line.qty,numbers:new Set(line.numbers),print:line.kind==='print'
  }]));
  for (const parcel of parcels) {
    if (!exact(parcel,['items']) || !Array.isArray(parcel.items) || !int(parcel.items.length,1,left.size))
      return false;
    const seen=new Set<string>();
    for (const item of parcel.items) {
      if (!exact(item,['sku','qty','numbers']) || seen.has(item.sku)) return false;
      const remaining=left.get(item.sku);
      if (!remaining || !int(item.qty,1,remaining.qty) || !Array.isArray(item.numbers)
          || item.numbers.length!==(remaining.print?item.qty:0)) return false;
      let prev=0;
      for (const n of item.numbers) {
        if (n<=prev || !remaining.numbers.delete(n)) return false;
        prev=n;
      }
      remaining.qty-=item.qty;
      seen.add(item.sku);
    }
  }
  return [...left.values()].every(l=>l.qty===0 && l.numbers.size===0);
}

export function validAction(order:ShopOrder,state:ShippingState|null,action:ShippingAction):boolean {
  if (action.op==='read') return exact(action,['op']);
  if (!state || state.orderId!==order.orderId || action.seq!==order.seq || action.revision!==state.revision) return false;
  const keys=['op','seq','revision'];
  if (action.op==='prepare') return exact(action,keys) && state.stage==='paid';
  if (action.op==='pack') return exact(action,[...keys,'parcels','checked']) &&
    ['preparing','packed'].includes(state.stage) && action.checked===true && validPlan(order,action.parcels);
  const parcel=state.parcels.find(p=>p.id===action.id);
  if (!parcel) return false;
  if (action.op==='ship') return exact(action,[...keys,'id','carrier','trackingCode']) &&
    !parcel.shippedAt && validTracking(action.carrier,action.trackingCode) &&
    !state.parcels.some(p=>p.trackingCode.toUpperCase()===action.trackingCode.toUpperCase());
  return action.op==='deliver' && exact(action,[...keys,'id']) && !!parcel.shippedAt && !parcel.deliveredAt;
}

export function readShipping(raw:unknown,order:ShopOrder,siteId:string,action:ShippingAction):ShippingState {
  const s=raw as ShippingState;
  const reject=():never=>{throw Error('ship_invalid');};
  if (!exact(s,['version','test','siteId','orderId','seq','revision','stage','parcels']) ||
      s.version!==1 || s.test!==true || s.siteId!==siteId || s.orderId!==order.orderId ||
      s.seq!==order.seq || !int(s.revision,0) || !Array.isArray(s.parcels) || s.parcels.length>20 ||
      (action.op!=='read' && s.revision!==action.revision+1)) return reject();
  let sent=0,delivered=0;
  const codes=new Set<string>();
  for (const [i,p] of s.parcels.entries()) {
    if (!exact(p,['id','items','carrier','trackingCode','shippedAt','deliveredAt']) || p.id!==i+1)
      return reject();
    if (p.shippedAt===null) {
      if (p.trackingCode!=='' || p.carrier!=='' || p.deliveredAt!==null) return reject();
    } else {
      if (!int(p.shippedAt,order.createdAt,8_640_000_000_000_000) || !validTracking(p.carrier,p.trackingCode) ||
          codes.has(p.trackingCode.toUpperCase())) return reject();
      sent++;
      codes.add(p.trackingCode.toUpperCase());
      if (p.deliveredAt!==null) {
        if (!int(p.deliveredAt,p.shippedAt,8_640_000_000_000_000)) return reject();
        delivered++;
      }
    }
  }
  const count=s.parcels.length;
  const stage=s.revision===0?'paid':s.revision===1?'preparing':!sent?'packed':
    sent<count?'partial':delivered<count?'shipped':'delivered';
  if (s.stage!==stage || (s.revision<2 ? count!==0 :
      s.revision<2+sent+delivered || !validPlan(order,s.parcels.map(p=>({items:p.items}))))) return reject();
  if (action.op==='prepare' && stage!=='preparing') return reject();
  if (action.op==='pack' && (stage!=='packed' || count!==action.parcels.length ||
      action.parcels.some((a,i)=>a.items.length!==s.parcels[i].items.length || a.items.some(l=>{
        const b=s.parcels[i].items.find(r=>r.sku===l.sku);
        return !b || b.qty!==l.qty || l.numbers.join(',')!==b.numbers.join(',');
      })))) return reject();
  if (action.op==='ship') {
    const p=s.parcels[action.id-1];
    if (!p?.shippedAt || p.deliveredAt || p.carrier!==action.carrier || p.trackingCode!==action.trackingCode)
      return reject();
  }
  if (action.op==='deliver' && !s.parcels[action.id-1]?.deliveredAt) return reject();
  return s;
}
