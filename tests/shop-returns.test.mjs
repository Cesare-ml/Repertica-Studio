import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SitePublisher } from '../src/app/site-publisher.ts';
import { readAftercare, validAfterAction, afterUnit } from '../src/app/shop-returns.ts';

const {siteId,events,nextCursor}=JSON.parse(readFileSync(new URL('./fixtures/shop-paid.json',import.meta.url)));
const order=events[0], {orderId,seq,createdAt}=order;
const key='1'.repeat(64);
const totals={orders:1,originals:1,prints:2,objects:1,subtotal:34100,shipping:2500,
  total:36600,fees:990,postage:1500,net:34110};
const entry={orderId,collectorId:null,sampleId:1,fee:990,postage:1500,recordedAt:createdAt+20};
const page={siteId,test:true,connected:true,shippingConnected:true,returnsConnected:true,before:0,events,cursor:nextCursor,
  hasMore:true,hasOlder:false,syncedAt:createdAt+50,reviews:{entries:[entry],totals,samples:1}};
const site={siteId,origin:'https://studio.example',session:'abc',rows:[],error:null};
const sku=order.lines[1].sku;
const read={op:'read'};
const before={version:1,siteId,orderId,seq,test:true,revision:0,shippingRevision:0,
  cancelled:false,refunded:0,dispatch:[],events:[]};
const shipped={...before,shippingRevision:3,dispatch:[{sku,units:[2],delivered:false}]};
const arrived={...before,shippingRevision:4,dispatch:[{sku,units:[2],delivered:true}]};
const action=(s,op,cents=0,unit=2)=>({op,seq,revision:s.revision,shippingRevision:s.shippingRevision,sku:unit?sku:'',unit,cents});
function append(s,{op,sku,unit,cents}) {
  return {...s,events:[...s.events,{op,sku,unit,cents,at:createdAt+s.revision}],
    revision:s.revision+1,cancelled:s.cancelled||op==='cancel',refunded:s.refunded+cents};
}
function commit(s,op,cents=0,unit=2){
  const a=action(s,op,cents,unit);
  assert.ok(validAfterAction(order,s,a),op);
  return readAftercare(append(s,a),order,siteId,a,s);
}

test('each paid print has a separate credit limit and needs inspection, full refund and explicit release',()=>{
  let s=commit(arrived,'refund',250);
  assert.equal(afterUnit(order,s,sku,2).balance,450);
  assert.equal(afterUnit(order,s,sku,1).balance,700);
  assert.equal(afterUnit(order,s,sku,2).status,'sold');
  for(const a of [action(s,'refund',451),action(s,'refund',0),action(s,'refund',1,3),action(s,'return',0,1),
    action(s,'lost'),action(s,'restock'),action(s,'cancel',order.total-s.refunded,0),
    {...action(s,'refund',1),shippingRevision:0},{...action(s,'refund',1),email:'private'}])
    assert.ok(!validAfterAction(order,s,a));
  s=commit(s,'return');
  s=commit(s,'intact');
  assert.ok(!validAfterAction(order,s,action(s,'restock')));
  s=commit(s,'refund',450);
  assert.equal(afterUnit(order,s,sku,2).status,'intact');
  s=commit(s,'restock');
  assert.equal(afterUnit(order,s,sku,2).status,'restock');
  assert.ok(!validAfterAction(order,s,action(s,'restock')));
  assert.equal(order.total-entry.postage-entry.fee-s.refunded,33410);
});

test('a loss can survive late delivery, and damage or retirement blocks restocking',()=>{
  const lost=commit(shipped,'lost');
  const late={...lost,dispatch:arrived.dispatch,shippingRevision:4};
  let s=readAftercare(late,order,siteId,read,lost);
  s=commit(s,'damaged');
  s=commit(s,'refund',700);
  assert.ok(!validAfterAction(order,s,action(s,'restock')));
  s=commit(s,'retire');
  assert.ok(!validAfterAction(order,s,action(s,'restock')));
  assert.ok(!validAfterAction(order,s,action(s,'intact')));
});

test('shipping refund and cancellation credit only the balance and keep each unit blocked',()=>{
  let s=commit(before,'refund',2000,0);
  assert.ok(!validAfterAction(order,s,action(s,'refund',501,0)));
  assert.ok(!validAfterAction(order,s,action(s,'cancel',order.total,0)));
  s=commit(s,'cancel',order.total-2000,0);
  assert.equal(s.refunded,order.total);
  assert.equal(s.cancelled,true);
  s=commit(s,'restock');
  assert.equal(afterUnit(order,s,sku,1).status,'intact');
  assert.ok(!validAfterAction(order,s,action(s,'refund',1)));
});

test('reject unexpected data, mismatched acknowledgements, rewritten history and impossible dispatch',()=>{
  const a=action(arrived,'refund',500);
  for (const change of [s=>s.refunded++,s=>s.test=false,s=>s.siteId='other',s=>s.seq++,
    s=>s.events[0].unit=1,s=>s.events[0].at--,s=>s.events[0].customer='private',s=>s.cancelled=true,
    s=>s.dispatch[0].delivered=false,s=>s.dispatch[0].units.push(2),s=>s.dispatch[0].units=[3],
    s=>s.dispatch[0].trackingCode='private',s=>s.shippingRevision++,s=>s.revision++]){
    const bad=structuredClone(append(arrived,a));
    change(bad);
    assert.throws(()=>readAftercare(bad,order,siteId,a,arrived),/return_invalid/);
  }
  const earlier=commit(arrived,'refund',100);
  assert.throws(()=>readAftercare(append(arrived,a),order,siteId,read,earlier),/return_invalid/);
});

function setup(t,dispatch,initial=page,confirm=async()=>true) {
  const context={signedIn:true,online:true,tester:true,language:'it',revision:1};
  const calls=[], prompts=[];
  const view=new SitePublisher(async req=>{
    if (req.action!=='orders'||req.command.op==='refresh') return {...site,shop:initial};
    calls.push(req.command);
    const reply=await dispatch(req.command);
    return {...site,shop:{...page,hasMore:false,syncedAt:null,...reply}};
  },()=>({...context}),()=>{},msg=>{prompts.push(msg);return confirm(msg);});
  t.after(()=>view.destroy());
  return {view,calls,prompts,context};
}

test('a dedicated key is cleared immediately and changes mention the paired site, copy and amount',async t=>{
  const {view,calls,prompts}=setup(t,c=>c.op==='returnsDisconnect'?{returnsConnected:false}:
    {aftercare:c.op==='returnsConnect'?arrived:append(arrived,c.request)},{...page,returnsConnected:false});
  await view.tick();
  const field={value:key};
  const pending=view.connectReturns(order,field);
  assert.equal(field.value,'');
  await pending;
  assert.equal(calls[0].op,'returnsConnect');
  assert.equal(view.shop.syncedAt,page.syncedAt);
  assert.ok(!JSON.stringify(view.shop).includes(key) && !Object.hasOwn(view.shop,'aftercare'));
  await view.returns(order,action(arrived,'refund',275));
  assert.equal(view.aftercare.refunded,275);
  assert.ok(prompts.every(p=>p.includes(site.origin) && !p.includes(key)));
  assert.match(prompts[1],/ED-3 · 2\/3/);
  assert.match(prompts[1],/2,75/);
  await view.disconnectReturns(order);
  assert.equal(view.aftercare,null);
  assert.equal(view.shop.shippingConnected,true);
  assert.equal(view.shop.reviews.totals.net,34110);
});

test('a cancellation blocks shipping and a new shipping revision invalidates refund actions',async t=>{
  const paid={version:1,siteId,orderId,seq,stage:'paid',revision:0,parcels:[],test:true};
  const {view,calls}=setup(t,c=>c.op==='shipment'?{shipment:paid}:
    {aftercare:c.request.op==='read'?before:append(before,c.request)});
  await view.tick();
  await view.shipment(order,read);
  await view.returns(order,read);
  await view.returns(order,action(before,'cancel',order.total,0));
  assert.equal(view.shipping,null);
  assert.ok(view.isCancelled(order));
  await view.shipment(order,read);
  assert.equal(calls.length,3);
  const other=setup(t,c=>c.op==='shipment'?{shipment:{...paid,stage:'preparing',revision:1}}:{aftercare:before});
  await other.view.tick();
  await other.view.returns(order,read);
  await other.view.shipment(order,read);
  assert.equal(other.view.aftercare,null);
});

test('uncertain refunds require a manual read and stale confirmations cannot follow sign-out',async t=>{
  const a=action(arrived,'refund',500);
  const {view,calls}=setup(t,c=>{if(c.request.op==='read') return {aftercare:arrived};throw 'network_unavailable';});
  await view.tick();
  await view.returns(order,read);
  await view.returns(order,a);
  assert.equal(view.aftercare,null);
  assert.equal(view.returnsError.code,'return_failed');
  await view.tick(true);
  await view.returns(order,a);
  assert.equal(calls.length,2);
  let finish;
  const other=setup(t,()=>({aftercare:arrived}),page,()=>new Promise(r=>{finish=r;}));
  await other.view.tick();
  await other.view.returns(order,read);
  const pending=other.view.returns(order,a);
  other.context.signedIn=false;
  other.view.sessionChanged();
  finish(true);
  await pending;
  assert.equal(other.calls.length,1);
  assert.equal(other.view.aftercare,null);
});
