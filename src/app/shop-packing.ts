import type { ShopOrder } from './shop-orders';
import type { ParcelItem } from './shop-shipping';

export type Plan = {items:ParcelItem[]}[];
export interface Allocation { quantities:string[][]; serials:number[][]; }

export function parcelLimit(order:ShopOrder) {
  return Math.min(20,order.lines.reduce((sum,line)=>sum+line.qty,0));
}

// Each editable row is a parcel. The final parcel receives the remainder.
// Keep the exact sequence of a previously confirmed split when reopening it.
export function startAllocation(order:ShopOrder,count:number,prior:Plan=[]):Allocation {
  if (!Number.isInteger(count) || count<1 || count>parcelLimit(order)) throw Error('ship_invalid');
  const keep=prior.length===count;
  const quantities=Array.from({length:count-1},()=>order.lines.map(()=>'0'));
  const serials=order.lines.map((line,i)=>{
    if (!keep) return line.numbers;
    const numbers:number[]=[];
    prior.forEach((parcel,p)=>{
      const item=parcel.items.find(v=>v.sku===line.sku);
      if (item) {
        numbers.push(...item.numbers);
        if (p<count-1) quantities[p][i]=String(item.qty);
      }
    });
    return numbers;
  });
  if (!keep) {
    // Start with one unit per editable parcel, preserving paid line order.
    let p=0;
    for (const [i,line] of order.lines.entries()) {
      for (let j=0;j<line.qty && p<count-1;j++) quantities[p++][i]='1';
    }
  }
  return {quantities,serials};
}

export function packAllocation(order:ShopOrder,draft:Allocation):Plan|null {
  const {quantities,serials}=draft;
  if (quantities.length>=parcelLimit(order) || quantities.some(row=>row.length!==order.lines.length)) return null;
  const result:Plan=Array.from({length:quantities.length+1},()=>({items:[]}));
  for(const [i,line] of order.lines.entries()) {
    let used=0;
    for (const [p,parcel] of result.entries()) {
      const text=p===quantities.length ? String(line.qty-used) : quantities[p][i];
      if (!/^(0|[1-9][0-9]{0,2})$/.test(text)) return null;
      const qty=Number(text);
      if (qty>line.qty-used) return null;
      if (qty) {
        const numbers=serials[i].slice(used,used+qty).sort((a,b)=>a-b);
        parcel.items.push({sku:line.sku,qty,numbers});
        used+=qty;
      }
    }
  }
  return result;
}
