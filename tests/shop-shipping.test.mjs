import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SitePublisher } from '../src/app/site-publisher.ts';
import { validAction,validTracking,validPlan,readShipping } from '../src/app/shop-shipping.ts';

const {siteId,events,nextCursor}=JSON.parse(readFileSync(new URL('./fixtures/shop-paid.json',import.meta.url)));
const order=events[0];
const {orderId,seq,createdAt}=order;
const totals={orders:1,originals:1,prints:2,objects:1,subtotal:34100,shipping:2500,
  total:36600,fees:990,postage:1500,net:34110};
const entry={orderId,collectorId:null,sampleId:1,fee:990,postage:1500,recordedAt:createdAt+20};
const page={siteId,test:true,connected:true,shippingConnected:true,before:0,events,cursor:nextCursor,
  hasMore:true,hasOlder:false,syncedAt:createdAt+50,reviews:{entries:[entry],totals,samples:1}};
const site={siteId,origin:'https://studio.example',session:'abc',rows:[],error:null};
const key='1'.repeat(64);
const read={op:'read'};
const prepare={op:'prepare',revision:0,seq};
const paid={version:1,siteId,orderId,seq,stage:'paid',revision:0,parcels:[],test:true};
const first={...paid,stage:'preparing',revision:1};
const item=(at,...numbers)=>({sku:order.lines[at].sku,qty:numbers.length||1,numbers});
const plan=[{items:[item(0),item(1,1)]},{items:[item(1,2),item(2)]}];
const pack={op:'pack',seq,revision:1,checked:true,parcels:plan};
const packed={...first,stage:'packed',revision:2,parcels:plan.map(({items},i)=>({
  items,id:i+1,carrier:'',trackingCode:'',shippedAt:null,deliveredAt:null
}))};
const ship={op:'ship',seq,revision:2,id:2,carrier:'Sample',trackingCode:'BOX-02'};
const partial=structuredClone(packed);
Object.assign(partial,{stage:'partial',revision:3});
Object.assign(partial.parcels[1],{carrier:ship.carrier,trackingCode:ship.trackingCode,shippedAt:createdAt+1000});

function setup(t,dispatch,confirm=async()=>true,initial=page) {
  const context={signedIn:true,online:true,tester:true,language:'it',revision:1};
  const calls=[];
  const view=new SitePublisher(async req=>{
    if (req.action!=='orders'||req.command.op==='refresh') return {...site,shop:initial};
    calls.push(req.command);
    const reply=await dispatch(req.command);
    return {...site,shop:{...page,hasMore:false,syncedAt:null,...reply}};
  },()=>({...context}),()=>{},confirm);
  t.after(()=>view.destroy());
  return {view,calls,context};
}

test('all pieces, including split print numbers, must appear once in a checked plan',()=>{
  assert.ok(validPlan(order,plan) && validAction(order,first,pack));
  for(const edit of [
    x=>x[1].items[0].numbers=[1],x=>x[0].items.pop(),x=>x[0].items[0].qty++,
    x=>x.push({items:[]}),x=>x[1].items[1].numbers=[0],x=>x[0].items[1].sku='extra',
    x=>x[1].items[0].email='contact',x=>x[0].items.push(item(0))
  ]) {
    const bad=structuredClone(plan);
    edit(bad);
    assert.equal(validPlan(order,bad),false);
  }
  assert.ok(!validAction(order,first,{...pack,checked:false}));
  assert.ok(!validAction(order,partial,{...pack,revision:3}));
  assert.ok(!validAction(order,partial,{...ship,revision:3,id:1,trackingCode:'box-02'}));
  assert.ok(!validAction(order,partial,{op:'deliver',seq,revision:3,id:1}));
  assert.ok(validAction(order,partial,{op:'deliver',seq,revision:3,id:2}));
  for (const code of ['',' bad','https://example.test','a\nb']) assert.ok(!validTracking('Test',code));
});

test('strict response validates progress, original order, paid serials and exact acknowledgments',()=>{
  for(const [action,reply] of [[read,paid],[prepare,first],[pack,packed],[ship,partial]])
    assert.deepEqual(readShipping(reply,order,siteId,action),reply);
  for(const edit of [
    x=>x.version++,x=>x.siteId='other',x=>x.seq++,x=>x.test=false,x=>x.customer='private',
    x=>x.parcels[1].carrier='Other',x=>x.parcels[1].shippedAt=createdAt-1,
    x=>x.stage='shipped',x=>x.parcels.reverse(),x=>x.parcels[0].items[1].numbers=[9],x=>x.revision++
  ]) {
    const bad=structuredClone(partial);
    edit(bad);
    assert.throws(()=>readShipping(bad,order,siteId,ship),/ship_invalid/);
  }
});

test('a dedicated key is confirmed against the linked site and never retained in a snapshot',async t=>{
  const prompts=[];
  const {view,calls}=setup(t,c=>c.op==='shippingDisconnect'?{shippingConnected:false}:{shipment:paid},
    async msg=>{prompts.push(msg);return true;},{...page,shippingConnected:false});
  await view.tick();
  const field={value:key};
  const pending=view.connectShipping(order,field);
  assert.equal(field.value,'');
  await pending;
  assert.equal(calls.length,1);
  assert.equal(calls[0].op,'shippingConnect');
  assert.ok(!prompts[0].includes(key)&&prompts[0].includes(site.origin));
  assert.equal(view.shipping.stage,'paid');
  assert.ok(!JSON.stringify(view.shop).includes(key));
  assert.ok(!Object.hasOwn(view.shop,'shipment'));
  assert.equal(view.shop.hasMore,true);
  assert.equal(view.shop.syncedAt,page.syncedAt);
  await view.disconnectShipping(order);
  assert.equal(view.shipping,null);
  assert.equal(view.shop.shippingConnected,false);
  assert.equal(view.shop.reviews.entries.length,1);
  assert.equal(view.origin,site.origin);
});

test('cancel and sign-out during a shipping confirmation do not write or leak old parcel data',async t=>{
  for(const logout of [true,false]) {
    let finish;
    const {view,calls,context}=setup(t,()=>({shipment:paid}),()=>new Promise(r=>{finish=r;}));
    await view.tick();
    await view.shipment(order,read);
    const pending=view.shipment(order,prepare);
    if (logout) {context.signedIn=false;view.sessionChanged();}
    finish(logout);
    await pending;
    assert.equal(calls.length,1);
    if (logout) assert.equal(view.shipping,null);
  }
});

test('ambiguous or stale dispatch cannot be retried until the operator reloads the site state',async t=>{
  for (const reason of ['ship_conflict','network_unavailable','ship_invalid']){
    let reads=0;
    const {view,calls}=setup(t,({request})=>{
      if (request.op==='read') return {shipment:reads++?partial:packed};
      throw reason;
    });
    await view.tick();
    await view.shipment(order,read);
    await view.shipment(order,ship);
    assert.equal(view.shipping,null);
    assert.ok(view.shippingError && !view.shopError && view.shop.connected);
    await view.tick(true);
    await view.shipment(order,ship);
    assert.equal(calls.length,2);
    await view.shipment(order,read);
    assert.equal(view.shipping.stage,'partial');
    assert.equal(view.shippingError,null);
    assert.equal(calls.length,3);
  }
});
