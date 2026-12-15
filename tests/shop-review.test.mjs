import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseCost,reviewIssue} from '../src/app/shop-review.ts';
import {readShopPage} from '../src/app/shop-orders.ts';
import {SitePublisher} from '../src/app/site-publisher.ts';

const {siteId,events,nextCursor}=JSON.parse(readFileSync(new URL('./fixtures/shop-paid.json',import.meta.url)));
const order=events[0];
const input={collectorId:null,sampleId:0,fee:990,postage:1500,confirmed:true};
const entry={orderId:order.orderId,collectorId:null,sampleId:1,fee:990,postage:1500,recordedAt:1750000009000};
const totals={orders:1,originals:1,prints:2,objects:1,subtotal:34100,shipping:2500,total:36600,
  fees:990,postage:1500,net:34110};
const empty={entries:[],samples:0,totals:Object.fromEntries(Object.keys(totals).map(k=>[k,0]))};
const saved={entries:[entry],samples:1,totals};
const page={siteId,events,cursor:nextCursor,test:true,connected:true,before:0,hasOlder:false,hasMore:false,
  syncedAt:1750000001000,reviews:empty};
const site={siteId,origin:'https://art.example',session:'session',rows:[],error:null};

function setup(t,confirm=async()=>true,reply=()=>({...site,shop:{...page,syncedAt:null,reviews:saved}})) {
  const calls=[],context={signedIn:true,revision:1,language:'it',online:true,tester:true};
  const view=new SitePublisher(async req=>{
    if (req.action==='orders' && req.command.op==='record') { calls.push(req);return reply(req); }
    return {...site,shop:page};
  },()=>({...context}),()=>{},confirm);
  t.after(()=>view.destroy());
  return {view,calls,context};
}

test('manual costs are explicit, cent-exact, scoped to one collector and checked before confirmation',()=>{
  for (const [text,value] of [['0',0],['9,9',990],['15.20',1520],[' 0,08 ',8],['999999.99',99999999]])
    assert.equal(parseCost(text),value);
  for (const value of ['','0,','-1','2.123','1e2','1 00','1,234.56','1000000','€6']) assert.equal(parseCost(value),null);
  for (const fields of [{collectorId:'x'},{sampleId:1},{sampleId:null},{confirmed:false},{fee:-1},{postage:2.9}])
    assert.ok(reviewIssue({...input,...fields},0));
  assert.equal(reviewIssue({...input,collectorId:'known',sampleId:null},1),null);
  assert.equal(reviewIssue({...input,sampleId:1},1),null);
});

test('journal projection rejects extra contacts, inconsistent totals and foreign entries',()=>{
  const good={...page,reviews:saved};
  assert.equal(readShopPage(good,siteId).reviews.totals.net,34110);
  for(const mutate of [r=>r.entries[0].email='private',r=>r.entries[0].sampleId=2,r=>r.entries[0].collectorId='x',
      r=>r.entries[0].orderId='wrong',r=>r.entries.push(entry),r=>r.totals.net++,r=>r.totals.prints++,
      r=>r.totals.total=34100,r=>r.entries[0].fee++,r=>r.totals.postage--]) {
    const bad=structuredClone(good);
    mutate(bad.reviews);
    assert.throws(()=>readShopPage(bad,siteId),/shop_invalid/);
  }
});

test('confirm a sample once, transmit no sale amount or collector profile and keep the last remote read time',async t=>{
  const prompts=[];
  const {view,calls}=setup(t,async msg=>{prompts.push(msg);return true;});
  await view.tick();
  await view.recordOrder({...order},input);
  await view.recordOrder(order,{...input,confirmed:false});
  assert.equal(prompts.length,0);
  await view.recordOrder(order,{...input,total:1,customer:'private'});
  assert.ok(prompts[0].includes(site.origin) && prompts[0].includes(order.reference));
  assert.deepEqual(calls,[{action:'orders',session:site.session,
    command:{op:'record',orderId:order.orderId,seq:order.seq,before:0,input}}]);
  assert.equal(view.shop.syncedAt,page.syncedAt);
  assert.deepEqual(view.shop.reviews,saved);
  await view.recordOrder(order,input);
  assert.equal(calls.length,1);
});

test('cancel, offline, sign-out or two clicks during a prompt cannot create an extra test sale',async t=>{
  for(const action of ['cancel','offline','logout','double']){
    let finish;
    const {view,context,calls}=setup(t,()=>new Promise(resolve=>{finish=resolve;}));
    await view.tick();
    if (action==='offline') context.online=false;
    const pending=view.recordOrder(order,input);
    if(action==='logout'){context.signedIn=false;view.sessionChanged();}
    if(action==='double') await view.recordOrder(order,input);
    finish?.(action!=='cancel');
    await pending;
    assert.equal(calls.length,action==='double'?1:0);
    if(action==='offline') assert.equal(view.reviewError.code,'review_failed');
    if(action==='logout') assert.equal(view.shop,null);
  }
});

test('a failed or mismatched local result cannot display a successful test entry or disable publication',async t=>{
  for(const reply of [()=>{throw 'review_collector';},()=>({...site,shop:page}),()=>{throw 'review_conflict';}]) {
    const {view}=setup(t,undefined,reply);
    await view.tick();
    await view.recordOrder(order,input);
    assert.ok(['review_collector','review_conflict'].includes(view.reviewError.code));
    assert.equal(view.shop.reviews.totals.orders,0);
    assert.equal(view.origin,site.origin);
    assert.equal(view.shopError,null);
    assert.equal(view.busy,false);
  }
});
