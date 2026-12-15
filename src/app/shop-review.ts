import type { ShopOrder } from './shop-orders';

export interface ReviewInput {
  collectorId:string|null;
  sampleId:number|null;
  fee:number;
  postage:number;
  confirmed:boolean;
}
export interface ReviewEntry extends Omit<ReviewInput,'confirmed'> {
  orderId:string;
  recordedAt:number;
}
export interface ReviewTotals {
  orders:number;
  originals:number;
  prints:number;
  objects:number;
  subtotal:number;
  shipping:number;
  fees:number;
  postage:number;
  total:number;
  net:number;
  vatCents?:number;
}
export interface ReviewJournal {
  entries:ReviewEntry[];
  totals:ReviewTotals;
  samples:number;
}

const safe = (x:number, min=0, max=Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(x) && x>=min && x<=max;
const cost = (x:number) => safe(x,0,99_999_999);
const exact = (v:object,keys:string[]) => !!v && typeof v==='object' && !Array.isArray(v)
  && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
const totalsKeys = ['orders','originals','prints','objects','subtotal','shipping','fees','postage','total','net'] as const;

// Accept either decimal separator. Never round a third decimal or parse an exponent.
export function parseCost(value:string):number|null {
  if (typeof value!=='string') return null;
  const parts = /^(\d{1,6})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  return parts ? Number(parts[1])*100 + Number((parts[2]??'').padEnd(2,'0')) : null;
}

function recipient(input:ReviewInput|ReviewEntry, samples:number, create:boolean) {
  const {collectorId,sampleId}=input;
  if (collectorId===null) return sampleId!==null && safe(sampleId,create?0:1,samples);
  return sampleId===null && typeof collectorId==='string' && collectorId.length<=128
    && !!collectorId.trim() && !/\p{Cc}/u.test(collectorId);
}

export function reviewIssue(input:ReviewInput, samples:number):string|null {
  if (!input || input.confirmed!==true) return 'review_failed';
  if (!recipient(input,samples,true)) return 'review_collector';
  if (!cost(input.fee) || !cost(input.postage)) return 'review_cost';
  return null;
}

// Only the native sidecar supplies these summaries. They must never be
// accepted in a store payment or returned to the website.
export function readJournal(raw:unknown,events:ShopOrder[]):ReviewJournal {
  const data=raw as ReviewJournal;
  const reject=():never=>{throw Error('shop_invalid');};
  if (!exact(data,['entries','totals','samples']) || !Array.isArray(data.entries)
      || !exact(data.totals,[...totalsKeys,...(data.totals&&Object.hasOwn(data.totals,'vatCents')?['vatCents']:[])])) return reject();
  const {entries,totals:t,samples}=data;
  if (!totalsKeys.every(k=>k==='net'?Number.isSafeInteger(t.net):safe(t[k]))
      || !safe(samples,0,t.orders) || t.orders<entries.length || entries.length>events.length
      || !safe(t.subtotal+t.shipping) || !safe(t.fees+t.postage)
      || t.total!==t.subtotal+t.shipping || !safe(t.vatCents??0,0,t.total) || t.net!==t.total-t.fees-t.postage-(t.vatCents??0)
      || t.orders>t.originals+t.prints+t.objects ||
      (t.orders===0 && totalsKeys.some(k=>t[k]!==0))) return reject();
  const seen=new Set<string>();
  let vat=0;
  const page={subtotal:0,shipping:0,fees:0,postage:0,originals:0,prints:0,objects:0};
  for (const e of entries) {
    if (!exact(e,['orderId','collectorId','sampleId','fee','postage','recordedAt']) ||
        seen.has(e.orderId) || !recipient(e,samples,false) || !cost(e.fee) || !cost(e.postage) ||
        !safe(e.recordedAt,1,8_640_000_000_000_000)) return reject();
    const order=events.find(o=>o.orderId===e.orderId);
    if (!order) return reject();
    seen.add(e.orderId);
    vat+=order.vatCents??0;
    page.subtotal+=order.subtotal; page.shipping+=order.shipping;
    page.fees+=e.fee; page.postage+=e.postage;
    for (const line of order.lines) page[line.kind==='original'?'originals':line.kind==='print'?'prints':'objects']+=line.qty;
  }
  if(vat>(t.vatCents??0) || (entries.length===t.orders && vat!==(t.vatCents??0))) return reject();
  for (const k of Object.keys(page) as (keyof typeof page)[]) {
    if (page[k]>t[k] || (entries.length===t.orders && page[k]!==t[k])) return reject();
  }
  return data;
}
