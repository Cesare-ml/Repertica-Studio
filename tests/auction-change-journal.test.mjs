import { test } from 'node:test';
import assert from 'node:assert/strict';
import { archiveUncertainAuctionChange, readAuctionChange, saveAuctionChange, clearAuctionChange } from '../src/app/auction-change-journal.ts';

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

test('an uncertain declaration can be archived without inventing an outcome or losing its original request', () => {
  const data=new Map(), store={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
  const request={tenantId:'artist-a',auctionId:'test-1',kind:'fictional-test',key:'fictional-key-00001',
    body:JSON.stringify({expectedVersion:5,confirmedFictional:true})};
  saveAuctionChange(store,request);
  // A changed account or another request cannot be mistaken for the reviewed request.
  assert.throws(()=>archiveUncertainAuctionChange(store,{...request,tenantId:'artist-b'}),/change_pending/);
  assert.throws(()=>archiveUncertainAuctionChange(store,{...request,key:'fictional-key-00002'}),/change_pending/);
  assert.deepEqual(readAuctionChange(store),request);
  archiveUncertainAuctionChange(store,request);
  assert.equal(readAuctionChange(store),null);
  assert.deepEqual(JSON.parse(data.get('repertica-auction-change-abandoned-v1-'+request.key)),request);
  assert.equal(data.size,2,'no replacement request is sent or journaled');
});

test('storage failure keeps the uncertain request available for retry', () => {
  const data=new Map(),store={getItem:key=>data.get(key)??null,setItem:(key,value)=>{
    if(key.startsWith('repertica-auction-change-abandoned')) throw Error('storage_unavailable');
    data.set(key,value);
  }};
  const request={tenantId:'artist-a',auctionId:'test-1',kind:'fictional-test',key:'fictional-key-00001',body:'{"expectedVersion":5,"confirmedFictional":true}'};
  saveAuctionChange(store,request);
  assert.throws(()=>archiveUncertainAuctionChange(store,request),/storage_unavailable/);
  assert.deepEqual(readAuctionChange(store),request);
});
