import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SitePublisher, optionKeys } from '../src/app/site-publisher.ts';
import { readShopPage, matchLine } from '../src/app/shop-orders.ts';

const feed = JSON.parse(readFileSync(new URL('./fixtures/shop-paid.json',import.meta.url),'utf8'));
const {siteId,events} = feed;
const [original,print,object] = events[0].lines;
const options = Object.fromEntries(optionKeys.map(k => [k,true]));
const row = {artworkId:'work', publicId:original.studioOriginal.id, revision:1, visible:true, state:'published',options};
const link = {origin:'https://atelier.example',session:'abc',siteId,rows:[row],error:null};
const page = Object.freeze({siteId,test:true,events,cursor:feed.nextCursor,hasOlder:false,
  syncedAt:1750000001000,before:0,hasMore:false,connected:true});
const key = 'a'.repeat(64);
function setup(t, orders, confirm=async()=>true, saved=null) {
  const context = {signedIn:true,revision:1,tester:true,online:true,language:'it'};
  const calls=[];
  let time=1000;
  const view=new SitePublisher(async r=>{
    calls.push(r);
    if (r.action==='orders') return orders(r.command);
    return r.action==='status' ? Object.freeze({...link,shop:saved}) : link;
  },()=>({...context}),()=>{},confirm,()=>time);
  t.after(()=>view.destroy());
  return {view,calls,context,wait:()=>{time+=60000;}};
}

test('a mixed payment retains the original, numbered copies, object and shipping separately',()=>{
  const p=readShopPage(page,siteId);
  assert.equal(p.events[0].total,36600);
  assert.equal(p.events[0].shipping,2500);
  assert.deepEqual(p.events[0].lines.map(l=>l.qty),[1,2,1]);
  assert.deepEqual(print.numbers,[1,2]);
  assert.equal(print.editionSize,3);
  for (const mutate of [
    p=>p.test=false,p=>p.siteId='other',p=>p.cursor++,p=>p.events[0].total++,
    p=>p.events[0].recipient='private',p=>p.events[0].lines[1].numbers=[2,2],
    p=>p.events[0].lines[1].numbers=[1,4],p=>p.events[0].lines[0].studioOriginal.siteId='other',
    p=>p.events[0].lines[2].studioOriginal=original.studioOriginal,
    p=>p.events.push({...events[0],seq:1})
  ]) {
    const bad=structuredClone(page);
    mutate(bad);
    assert.throws(()=>readShopPage(bad,siteId),/shop_invalid/);
  }
});

test('a discounted original keeps the paid total and matches the published price before discounts and tax',()=>{
  const copy=structuredClone(page), event=copy.events[0], line=event.lines[0];
  const work={id:'work',title:'Copy',status:'available',fixed_price_cents:34000};
  line.originalListUnit=34000;
  assert.equal(readShopPage(copy,siteId).events[0].total,36600);
  assert.equal(matchLine(line,siteId,[row],[work]).state,'matched');
  assert.equal(matchLine(line,siteId,[row],[{...work,fixed_price_cents:32000}]).state,'changed');
  for (const bad of [0,32000,32000.5,100000000,'34000',null]) {
    line.originalListUnit=bad;
    assert.throws(()=>readShopPage(copy,siteId),/shop_invalid/);
  }
  line.netUnit=30000;
  event.vatCents=2000;
  line.originalListUnit=31000;
  assert.equal(readShopPage(copy,siteId).events[0].total,36600);
  event.lines[1].originalListUnit=31000;
  assert.throws(()=>readShopPage(copy,siteId),/shop_invalid/);
});

test('only a unique confirmed publication links a work, a print never transfers its source',()=>{
  const work=Object.freeze({id:'work',title:'Copy',status:'available',fixed_price_cents:32000});
  const local=[{...work,id:'different'},work];
  const match=(line,r=row,ws=local,sale)=>matchLine(line,siteId,[r],ws,sale);
  assert.deepEqual(match(original),{state:'matched',title:work.title});
  assert.equal(match(object).state,'object');
  assert.equal(match(original,row,[local[0]]).state,'unlinked');
  assert.equal(matchLine(original,siteId,[row,row],local).state,'unlinked');
  for(const r of [{revision:2},{visible:false},{state:'pending-publish'},{state:'conflict'}])
    assert.equal(match(original,{...row,...r}).state,'changed');
  assert.equal(match(original,row,[{...work,fixed_price_cents:999}]).state,'changed');
  assert.equal(match(original,{...row,options:{...options,includeStatus:false}}).state,'changed');
  assert.equal(match(original,row,local,id=>id==='work').state,'unavailable');
  assert.equal(match(original,row,[{...work,status:'sold'}]).state,'unavailable');
  assert.equal(match(print,row,[{...work,status:'sold'}],()=>true).state,'matched');
});

test('order key requires a verified session, explicit origin confirmation and is cleared immediately',async t=>{
  let yes=false;
  const prompts=[];
  const {view,calls,context}=setup(t,()=>({...link,shop:page}),async msg=>{prompts.push(msg);return yes;});
  context.tester=false;
  await view.tick();
  await view.connectOrders({value:key});
  assert.equal(calls.length,0);
  context.tester=true;
  await view.tick();
  await view.connectOrders({value:'invalid'});
  assert.equal(prompts.length,0);
  const field={value:key};
  const denied=view.connectOrders(field);
  assert.equal(field.value,'');
  await denied;
  assert.equal(calls.length,2);
  assert.ok(prompts[0].includes(link.origin) && !prompts[0].includes(key));
  yes=true;
  await view.connectOrders({value:key});
  assert.deepEqual(calls.at(-1),{action:'orders',session:link.session,command:{op:'connect',key}});
  assert.equal(view.shop.cursor,page.cursor);
  assert.ok(!JSON.stringify(view.shop).includes(key));
});

test('late confirmations and native replies are discarded across session changes',async t=>{
  for (const when of ['confirm','response']) {
    let resolve;
    const late=new Promise(r=>{resolve=r;});
    const {view,calls,context}=setup(t,()=>late,async()=>when==='confirm'?late:true);
    await view.tick();
    const pending=view.connectOrders({value:key});
    await new Promise(r=>setImmediate(r));
    context.signedIn=false;
    context.revision++;
    view.sessionChanged();
    resolve(when==='confirm'?true:{...link,shop:page});
    await pending;
    assert.equal(calls.filter(c=>c.action==='orders').length,when==='confirm'?0:1);
    assert.equal(view.shop,null);
    assert.equal(view.ready,false);
  }
});

test('publication drains first, reading history pauses polling and disconnect removes the view',async t=>{
  const latest={...page,hasMore:true,hasOlder:true};
  const {view,calls,wait}=setup(t,command=>{
    if (command.op==='disconnect') return link;
    if (command.op==='page' && command.before) return {...link,shop:{
      ...page,events:[],before:command.before,syncedAt:null}};
    return {...link,shop:latest};
  },undefined,latest);
  await view.tick();
  assert.deepEqual(calls.map(r=>r.action),['status','sync','orders']);
  assert.equal(calls.at(-1).command.op,'refresh');
  await view.tick();
  assert.equal(calls.at(-1).action,'sync');
  await view.orderPage(45);
  assert.equal(calls.length,4);
  await view.orderPage(page.cursor);
  assert.equal(view.shop.hasMore,true);
  assert.equal(view.shop.before,page.cursor);
  wait();
  await view.tick();
  assert.equal(calls.at(-1).action,'sync');
  await view.orderPage(0);
  await view.tick();
  assert.equal(calls.at(-1).command.op,'refresh');
  await view.disconnectOrders();
  assert.equal(view.shop,null);
  assert.equal(view.origin,link.origin);
  wait();
  await view.tick();
  assert.equal(calls.at(-1).action,'sync');
});

test('a revoked key or bad feed stops display without blocking publication, stale sessions invalidate both',async t=>{
  for (const failure of ['shop_key','shop_conflict','shop_invalid','session_changed']) {
    const {view,calls}=setup(t,()=>{
      if(failure==='shop_invalid') return {...link,shop:{...page,test:false}};
      if(failure==='session_changed') return {...link,session:'other',shop:page};
      throw failure;
    },undefined,page);
    await view.tick();
    if(failure==='session_changed') {
      assert.equal(view.ready,false);
      assert.equal(view.shop,null);
    } else {
      assert.equal(view.shopError,failure);
      assert.equal(view.shop.events.length,0);
      await view.tick();
      assert.equal(calls.at(-1).action,'sync');
      assert.equal(view.origin,link.origin);
    }
  }
});

test('bad local order storage never hides the publisher or the option to disconnect',async t=>{
  for (const saved of [{error:'storage_unavailable'},{...page,test:false}]) {
    const {view,calls}=setup(t,()=>link,undefined,saved);
    await view.tick();
    assert.equal(view.origin,link.origin);
    assert.equal(view.shopError,'storage_unavailable');
    assert.equal(view.shop.events.length,0);
    assert.equal(calls.at(-1).action,'sync');
    await view.disconnectOrders();
    assert.equal(view.shop,null);
    assert.equal(view.selected('work'),true);
  }
});
