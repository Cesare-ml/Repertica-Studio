import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAuctionChange, saveAuctionChange, clearAuctionChange, clearUnboundGalleryChange, requirePendingGalleryAccount } from '../src/app/auction-change-journal.ts';

test('a pending change survives restart with exactly the same action, body and key', () => {
  const data=new Map(), store={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
  const request={tenantId:'artist-a',auctionId:'auc-1',kind:'edit',key:'operation-key-00001',
    body:JSON.stringify({expectedVersion:3,description:'Testo pubblico'})};
  saveAuctionChange(store,request);
  assert.deepEqual(readAuctionChange(store),request);
  assert.throws(()=>saveAuctionChange(store,request),/change_pending/);
  clearAuctionChange(store);
  assert.equal(readAuctionChange(store),null);
  data.set('repertica-auction-change-v1',JSON.stringify({...request,auctionId:'../unsafe'}));
  assert.equal(readAuctionChange(store),null);
});

test('artwork association survives a restart with the identical key and opaque request', () => {
  const data=new Map(), store={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
  const request={tenantId:'artist-a',auctionId:'auc-1',kind:'artwork-reference',key:'reference-key-00001',
    body:JSON.stringify({expectedVersion:5,localArtworkId:'185498c2-5d44-41cf-b4a3-4f652de9e1d7',studioArtworkId:'42'})};
  saveAuctionChange(store,request);
  assert.deepEqual(readAuctionChange(store),request);
  assert.throws(()=>saveAuctionChange(store,request),/change_pending/);
  clearAuctionChange(store);
  assert.equal(readAuctionChange(store),null);
});

test('a fictional-test declaration preserves its confirmation and key after restart', () => {
  const data=new Map(), store={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
  const request={tenantId:'artist-a',auctionId:'test-1',kind:'fictional-test',key:'fictional-key-00001',
    body:JSON.stringify({expectedVersion:5,confirmedFictional:true})};
  saveAuctionChange(store,request);
  assert.deepEqual(readAuctionChange(store),request);
  clearAuctionChange(store);
  assert.equal(readAuctionChange(store),null);
});

test('public edits survive restart but another account cannot replay them', () => {
  for(const kind of ['gallery','gallery/edit','delivery','translation','visibility','close-without-award']) {
    const data=new Map(), store={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
    const request={tenantId:'artist-a',auctionId:'auc-1',kind,key:'gallery-key-00000001',body:'{}',accountBinding:'a'.repeat(64)};
    saveAuctionChange(store,request);
    const restored=readAuctionChange(store);
    assert.deepEqual(restored,request);
    assert.doesNotThrow(()=>requirePendingGalleryAccount(restored,'a'.repeat(64)));
    assert.throws(()=>requirePendingGalleryAccount(restored,'b'.repeat(64)),/account_binding_mismatch/);
    assert.deepEqual(readAuctionChange(store),request,'refusing another account must retain the original retry');
    assert.doesNotMatch(data.get('repertica-auction-change-v1'),/Bearer|access_token/);
  }
});

test('older gallery pending records are kept but cannot be replayed without an account binding', () => {
  for (const kind of ['gallery','gallery/edit','close-without-award']) {
    const data=new Map(), store={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
    const legacy={tenantId:'artist-a',auctionId:'auc-1',kind,key:'gallery-key-00000001',body:'{}'};
    const original=JSON.stringify(legacy); data.set('repertica-auction-change-v1',original);
    const restored=readAuctionChange(store);
    assert.deepEqual(restored,{...legacy,accountBinding:null});
    assert.throws(()=>requirePendingGalleryAccount(restored,'a'.repeat(64)),/account_binding_unavailable/);
    assert.throws(()=>saveAuctionChange(store,{...legacy,accountBinding:'a'.repeat(64)}),/change_pending/);
    assert.equal(data.get('repertica-auction-change-v1'),original,'legacy journal is not overwritten or discarded');
    assert.throws(()=>clearUnboundGalleryChange(store,{...restored,auctionId:'different'}),/change_unconfirmed/);
    assert.equal(data.get('repertica-auction-change-v1'),original);
    clearUnboundGalleryChange(store,restored);
    assert.equal(readAuctionChange(store),null,'only the explicitly reviewed local reminder is removed');
  }
});
