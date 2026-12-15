import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startAllocation,packAllocation,parcelLimit} from '../src/app/shop-packing.ts';

const order=JSON.parse(readFileSync(new URL('./fixtures/shop-paid.json',import.meta.url))).events[0];

test('default parcel split covers all physical units and never creates extra copies',()=>{
  const single=packAllocation(order,startAllocation(order,1));
  assert.deepEqual(single[0].items,order.lines.map(({sku,qty,numbers})=>({sku,qty,numbers})));
  const split=startAllocation(order,2);
  assert.deepEqual(split.quantities,[['1','0','0']]);
  split.quantities[0][1]='1';
  const plan=packAllocation(order,split);
  assert.deepEqual(plan[0].items[1],{sku:'ED-3',qty:1,numbers:[1]});
  assert.deepEqual(plan[1].items,[{sku:'ED-3',qty:1,numbers:[2]},{sku:'3D',qty:1,numbers:[]}]);
  assert.equal(parcelLimit(order),4);
  assert.throws(()=>startAllocation(order,5));
  assert.equal(packAllocation(order,startAllocation(order,4)).every(p=>p.items.length===1),true);
});

test('reopening an arbitrary split preserves gaps and prior parcel numbers',()=>{
  const paid={...order,lines:[{...order.lines[1],qty:3,numbers:[1,3,6],editionSize:6}]};
  const prior=[{items:[{sku:'ED-3',qty:1,numbers:[6]}]},{items:[{sku:'ED-3',qty:2,numbers:[1,3]}]}];
  const draft=startAllocation(paid,2,prior);
  assert.deepEqual(packAllocation(paid,draft),prior);
  draft.quantities[0][0]='2';
  assert.deepEqual(packAllocation(paid,draft)[0].items[0].numbers,[1,6]);
  assert.deepEqual(paid.lines[0].numbers,[1,3,6]);
});

test('split bulk objects, reject impossible allocations and enforce the parcel limit',()=>{
  const paid={...order,lines:[{...order.lines[2],qty:999}]};
  const draft=startAllocation(paid,20);
  assert.throws(()=>startAllocation(paid,21));
  assert.equal(packAllocation(paid,draft)[19].items[0].qty,980);
  for(const text of ['999','1000','1.5','-1','01','1e1','']) {
    draft.quantities[0][0]=text;
    assert.equal(packAllocation(paid,draft),null);
  }
});
