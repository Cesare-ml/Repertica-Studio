import type { ShopOrder, ShopLine } from './shop-orders';

// Use only the immutable, validated test order. Do not join today's artwork
// details or use the real certificate sequence for a preview.
function copies(line:ShopLine): number {
  if (line.kind==='original' && line.studioOriginal) return 1;
  if (line.kind==='print' && line.studioSource && line.editionSize) return line.numbers.length;
  return 0;
}

export function proofCount(order:ShopOrder, recordedOrderId:string): number {
  if (order.orderId!==recordedOrderId || order.reference!=='TEST-'+order.orderId) return 0;
  return order.lines.reduce((sum,line)=>sum+copies(line),0);
}

// One-based position in display order. Allocated numbers may have gaps.
// Scan at most 30 lines, even for a cart containing thousands of copies.
export function proofAt(order:ShopOrder, recordedOrderId:string, position:number) {
  if (!Number.isSafeInteger(position) || position<1 || position>proofCount(order,recordedOrderId)) return null;
  for (const line of order.lines) {
    const count=copies(line);
    if (position>count) {
      position-=count;
      continue;
    }
    const original=line.kind==='original';
    const work=original ? line.studioOriginal : line.studioSource;
    if (!work) return null;
    const number=original ? null : line.numbers[position-1];
    // Slashes cannot occur in a validated site ID, order ID or SKU.
    return {
      serial:[order.reference,work.siteId,line.sku,original?'O':'P'+number].join('/'),
      sku:line.sku, publicId:work.id, revision:work.revision,
      copy:number===null ? null : number+'/'+line.editionSize
    };
  }
  return null;
}
