import type { AfterCommand } from './shop-returns';
import type { ShippingCommand } from './shop-shipping';
import { readJournal, type ReviewJournal, type ReviewInput } from './shop-review';
import type { Artwork } from './models';

interface Publication { siteId:string; id:string; revision:number }
export type OrderArtwork = Pick<Artwork, 'id' | 'title' | 'fixed_price_cents' | 'status'>;
export interface ShopLine {
  sku:string;
  kind:'original'|'print'|'object';
  unit:number;
  qty:number;
  numbers:number[];
  unitPrices?:number[];
  netUnit?:number;
  originalListUnit?:number;
  editionSize?:number;
  studioOriginal?:Publication;
  studioSource?:Publication;
}
export interface ShopOrder {
  seq:number; createdAt:number; orderId:string; reference:string; currency:'EUR';
  subtotal:number; shipping:number; total:number; vatCents?:number; lines:ShopLine[];
}
export interface ShopPage {
  reviews?:ReviewJournal;
  shippingConnected?:boolean;
  returnsConnected?:boolean;
  connected:boolean; cursor:number; events:ShopOrder[]; hasOlder:boolean;
  hasMore:boolean; before:number; syncedAt:number|null;
}
export type OrderCommand = AfterCommand | ShippingCommand | {op:'record'; before:number; seq:number; orderId:string; input:ReviewInput} | {op:'connect'; key:string} | {op:'disconnect'} |
  {op:'refresh'} | {op:'page'; before:number};
export type LinkState = 'object'|'matched'|'unlinked'|'changed'|'unavailable';
type LocalRow = {
  artworkId:string; publicId:string; revision:number; visible:boolean; state:string;
  options:{includePrice:boolean; includeStatus:boolean}|null;
};
const integer = (n: number, min = 1, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(n) && n >= min && n <= max;
const keys = (value:object, fields:string[]) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(k=>Object.hasOwn(value,k));
const digits = /^[a-f0-9]{32}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const timestamp = (t:number) => integer(t,1,8_640_000_000_000_000);
function validRef(ref:Publication|undefined,site:string): ref is Publication {
  return !!ref && keys(ref,['siteId','revision','id']) && ref.siteId===site &&
    typeof ref.id==='string' && digits.test(ref.id) && integer(ref.revision);
}
function validLine(line:ShopLine,site:string): boolean {
  const common = ['kind','sku','unit','qty','numbers'];
  if (!line || !integer(line.unit,1,99_999_999) || !integer(line.qty,1,999) ||
      typeof line.sku!=='string' || !Array.isArray(line.numbers)) return false;
  if (line.kind==='original' && Object.hasOwn(line,'netUnit')) {
    if(!integer(line.netUnit!,1,line.unit)) return false;
    common.push('netUnit');
  }
  if (line.kind==='original' && Object.hasOwn(line,'originalListUnit')) {
    if(!integer(line.originalListUnit!,(line.netUnit??line.unit)+1,99_999_999)) return false;
    common.push('originalListUnit');
  }
  if (line.kind==='original') return keys(line,[...common,'studioOriginal']) &&
    validRef(line.studioOriginal,site) && line.sku==='ART-'+line.studioOriginal.id &&
    line.qty===1 && !line.numbers.length;
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(line.sku) || line.sku.startsWith('ART-')) return false;
  if (line.kind==='object') return keys(line,common) && !line.numbers.length;
  if (Object.hasOwn(line,'unitPrices')) {
    if (!Array.isArray(line.unitPrices) || line.unitPrices.length!==line.qty || line.unitPrices[0]!==line.unit ||
        !line.unitPrices.every(n=>integer(n,1,99_999_999))) return false;
    common.push('unitPrices');
  }
  return line.kind==='print' && keys(line,[...common,'studioSource','editionSize']) &&
    validRef(line.studioSource,site) && integer(line.editionSize!,1,999) &&
    line.numbers.length===line.qty && line.numbers.every((n,i,a)=>
      integer(n,1,line.editionSize) && (!i || n>a[i-1]));
}

// The native module validates the HTTP page and persists the redacted records.
// Check the separate, newest-first local projection before rendering in a WebView.
export function readShopPage(raw:unknown,site:string): ShopPage {
  const page=raw as ShopPage & {siteId:string; test:true};
  const reject = ():never => { throw new Error('shop_invalid'); };
  const hasReviews = !!page && Object.hasOwn(page,'reviews');
  const fields = ['siteId','test','connected','events','cursor','before','hasMore','hasOlder','syncedAt'];
  if (hasReviews) fields.push('reviews');
  if (page && Object.hasOwn(page,'shippingConnected')) {
    if (typeof page.shippingConnected!=='boolean' || !hasReviews) return reject();
    fields.push('shippingConnected');
  }
  if (page && Object.hasOwn(page,'returnsConnected')) {
    if (typeof page.returnsConnected!=='boolean' || !hasReviews) return reject();
    fields.push('returnsConnected');
  }
  if (!keys(page,fields) ||
      page.test!==true || page.siteId!==site || page.connected!==true ||
      !integer(page.cursor,0) || !integer(page.before,0) ||
      (page.syncedAt!==null && !timestamp(page.syncedAt)) ||
      typeof page.hasOlder!=='boolean' || typeof page.hasMore!=='boolean' ||
      !Array.isArray(page.events) || page.events.length>20 ||
      (page.hasOlder && !page.events.length) ||
      (page.before===0 && (page.events[0]?.seq ?? 0)!==page.cursor)) return reject();
  const seen = new Set<string>();
  let previous = page.before || Infinity;
  for (const order of page.events) {
    if (!keys(order,['seq','createdAt','orderId','reference','currency','subtotal','shipping','total','lines',...(Object.hasOwn(order,'vatCents')?['vatCents']:[])]) ||
        (Object.hasOwn(order,'vatCents')&&!integer(order.vatCents!,0,order.total-1)) ||
        !integer(order.seq) || order.seq>=previous || order.seq>page.cursor || !timestamp(order.createdAt) ||
        typeof order.orderId!=='string' || !uuid.test(order.orderId) || seen.has(order.orderId) ||
        order.reference!=='TEST-'+order.orderId || order.currency!=='EUR' ||
        !integer(order.total,1,99_999_999) || !integer(order.shipping,0) || !integer(order.subtotal) ||
        order.shipping+order.subtotal!==order.total || !Array.isArray(order.lines) ||
        !order.lines.length || order.lines.length>30 || order.lines.some(l=>!validLine(l,site)||
          (l.kind==='original' && ((l.netUnit!==undefined)!==(order.vatCents!==undefined) ||
            l.unit-(l.netUnit??l.unit)>(order.vatCents??0)))) ||
        new Set(order.lines.map(l=>l.sku)).size!==order.lines.length ||
        order.lines.reduce((sum,l)=>sum+(l.unitPrices?.reduce((a,b)=>a+b,0)??l.unit*l.qty),0)!==order.subtotal) return reject();
    seen.add(order.orderId);
    previous=order.seq;
  }
  if (hasReviews) readJournal(page.reviews,page.events);
  return page;
}

// Display only. Exact identity is scoped to the paired site and active archive.
// A publication match does not authorize a sale, transfer or collector merge.
export function matchLine(line:ShopLine, site:string|null, rows:Iterable<LocalRow>,
    artworks:OrderArtwork[], currentSale?:(id:string)=>boolean): {state:LinkState;title:string|null} {
  const noMatch = {state:'unlinked',title:null} as const;
  if (line.kind==='object') return {state:'object',title:null};
  const ref = line.kind==='original' ? line.studioOriginal : line.studioSource;
  if (!site || !validRef(ref,site)) return noMatch;
  const found=Array.from(rows).filter(r=>r.publicId===ref.id);
  if (found.length!==1) return noMatch;
  const row=found[0];
  if (row.state!=='published' || !row.visible || ref.revision!==row.revision)
    return {state:'changed',title:null};
  const artwork=artworks.find(a=>a.id===row.artworkId);
  if (!artwork) return noMatch;
  const title=artwork.title;
  if (line.kind==='original') {
    if (artwork.status!=='available' || currentSale?.(artwork.id)) return {state:'unavailable',title};
    if (!row.options?.includePrice || !row.options.includeStatus || artwork.fixed_price_cents!==(line.originalListUnit??line.netUnit??line.unit))
      return {state:'changed',title};
  }
  return {state:'matched',title};
}
