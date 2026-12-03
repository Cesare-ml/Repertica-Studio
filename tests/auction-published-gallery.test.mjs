import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePublishedGallery, galleryEditBody } from '../src/app/auction-published-gallery.ts';
import { saveAuctionChange, readAuctionChange } from '../src/app/auction-change-journal.ts';

const a='a'.repeat(64), b='b'.repeat(64), c='c'.repeat(64);
const response={auctionId:'auction-1',version:7,images:[a,b,c].map((imageId,position)=>({imageId,position,url:'/ignored'}))};
test('validated gallery permits an intentional cover change and removal',()=>{
  const original=parsePublishedGallery(response,'auction-1');
  assert.deepEqual(galleryEditBody(original,'auction-1',b,[a]),{expectedVersion:7,main:b,gallery:[a]});
  assert.throws(()=>galleryEditBody(original,'auction-1',a,[a]),/invalid_gallery/);
  assert.throws(()=>galleryEditBody(original,'auction-1',a,['d'.repeat(64)]),/invalid_gallery/);
  assert.throws(()=>galleryEditBody(original,'auction-2',b,[a]),/invalid_gallery/, 'an equally versioned different auction cannot use this gallery');
});
test('gallery parsing rejects malformed IDs, wrong order, duplicates and other auctions',()=>{
  assert.throws(()=>parsePublishedGallery(response,'other'),/invalid_response/);
  assert.throws(()=>parsePublishedGallery({...response,images:[{imageId:a,position:1}]},'auction-1'),/invalid_response/);
  assert.throws(()=>parsePublishedGallery({...response,images:[{imageId:a,position:0},{imageId:a,position:1}]},'auction-1'),/invalid_response/);
  assert.throws(()=>parsePublishedGallery({...response,images:[{imageId:'../wrong',position:0}]},'auction-1'),/invalid_response/);
});
test('gallery updates keep their idempotency key and payload across restart',()=>{
  let value='';
  const store={getItem:()=>value,setItem:(_key,v)=>{value=v;}};
  const change={tenantId:'artist-1',auctionId:'auction-1',kind:'gallery/edit',key:'abcdefghijklmnop',
    body:JSON.stringify(galleryEditBody(parsePublishedGallery(response,'auction-1'),'auction-1',b,[a]))};
  saveAuctionChange(store,change);
  assert.deepEqual(readAuctionChange(store),change);
});
