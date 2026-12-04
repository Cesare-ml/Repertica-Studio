import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (url.includes('/src/app/') && url.endsWith('.ts')) {
      const source=readFileSync(new URL(url),'utf8');
      return {format:'module',shortCircuit:true,source:ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,experimentalDecorators:true}}).outputText};
    }
    return nextLoad(url,context);
  },
});
await import('@angular/compiler');
const {AuctionOnlineComponent}=await import('../src/app/auction-online.component.ts');
const {api}=await import('../src/app/api.ts');

test('a session change during gallery readback retains the original local journal',async()=>{
  const image='a'.repeat(64),pending={kind:'gallery/edit',tenantId:'tenant-a',auctionId:'auction-a',body:JSON.stringify({main:image,gallery:[]})};
  let release,seen; const started=new Promise(resolve=>seen=resolve), wait=new Promise(resolve=>release=resolve);
  const online={sessionRevision:1,tenantId:'tenant-a',canPublish:true,pendingChange:pending,status:{signedIn:true},cache:{tenantId:'tenant-a',auctions:[{auctionId:'auction-a',version:2}]},
    publishedGallery:async()=>{seen();await wait;return {version:2,images:[image]};},
    confirmChange:()=>{throw new Error('must_not_confirm');}};
  const component=new AuctionOnlineComponent(online);
  component.loadAuctions=async()=>{};
  const done=component.finishChange({status:200,error:null,version:2},'auction-a','gallery/edit',{revision:1,tenantId:'tenant-a'});
  const rejection=assert.rejects(done,/tenant_changed/);
  await started;online.sessionRevision=2;release();
  await rejection;
  assert.equal(online.pendingChange,pending);
});

test('gallery readback confirms an exact match including the English title',async()=>{
  const image='a'.repeat(64),pending={kind:'gallery/edit',tenantId:'tenant-a',auctionId:'auction-a',body:JSON.stringify({main:image,gallery:[],titleEn:'Artwork'})};
  let confirmed=0;
  const online={sessionRevision:1,tenantId:'tenant-a',canPublish:true,pendingChange:pending,status:{signedIn:true},
    cache:{tenantId:'tenant-a',auctions:[{auctionId:'auction-a',version:2,titleEn:'Artwork'}]},
    publishedGallery:async()=>({version:2,images:[image]}),confirmChange:()=>{confirmed++;online.pendingChange=null;}};
  const component=new AuctionOnlineComponent(online);component.loadAuctions=async()=>{};
  await component.finishChange({status:200,error:null,version:2},'auction-a','gallery/edit',{revision:1,tenantId:'tenant-a'});
  assert.equal(confirmed,1);assert.equal(online.pendingChange,null);
});

test('unmatched English title or photos at the acknowledged version keep the local journal',async()=>{
  for (const mismatch of ['title','photo']) {
    const image='a'.repeat(64),pending={kind:'gallery/edit',tenantId:'tenant-a',auctionId:'auction-a',body:JSON.stringify({main:image,gallery:[],titleEn:'Artwork'})};
    const online={sessionRevision:1,tenantId:'tenant-a',canPublish:true,pendingChange:pending,status:{signedIn:true},
      cache:{tenantId:'tenant-a',auctions:[{auctionId:'auction-a',version:2,titleEn:mismatch==='title'?'Other':'Artwork'}]},
      publishedGallery:async()=>({version:2,images:[mismatch==='photo'?'b'.repeat(64):image]}),confirmChange:()=>{throw new Error('must_not_confirm');}};
    const component=new AuctionOnlineComponent(online);component.loadAuctions=async()=>{};
    await assert.rejects(component.finishChange({status:200,error:null,version:2},'auction-a','gallery/edit',{revision:1,tenantId:'tenant-a'}),/change_unconfirmed/);
    assert.equal(online.pendingChange,pending);
  }
});

test('newer concurrent edit resolves the acknowledged request and reports stale auction',async()=>{
  const image='a'.repeat(64),pending={kind:'gallery/edit',tenantId:'tenant-a',auctionId:'auction-a',body:JSON.stringify({main:image,gallery:[],titleEn:'Artwork'})};
  let confirmed=0;
  const online={sessionRevision:1,tenantId:'tenant-a',canPublish:true,pendingChange:pending,status:{signedIn:true},
    cache:{tenantId:'tenant-a',auctions:[{auctionId:'auction-a',version:3,titleEn:'Later'}]},
    publishedGallery:async()=>({version:3,images:['b'.repeat(64)]}),confirmChange:()=>{confirmed++;online.pendingChange=null;}};
  const component=new AuctionOnlineComponent(online);component.loadAuctions=async()=>{};
  await assert.rejects(component.finishChange({status:200,error:null,version:2},'auction-a','gallery/edit',{revision:1,tenantId:'tenant-a'}),/stale_auction/);
  assert.equal(confirmed,1);assert.equal(online.pendingChange,null);
});

test('archive replacement binds cover, extra images and gallery edit to the reviewed session',async()=>{
  const image='a'.repeat(64),cover='b'.repeat(64),extra='c'.repeat(64),binding='d'.repeat(64),calls=[];
  const artwork={id:'artwork-a',code:'A1',title:'Opera',title_en:'Artwork',image_path:'cover',updated_at:'today'};
  const auction={auctionId:'auction-a',tenantId:'tenant-a',version:3,title:'Opera',titleEn:'Old title',state:'upcoming',bidCount:0,cancelledBidCount:0};
  const original=api.listArtworkGallery,oldWindow=globalThis.window;
  api.listArtworkGallery=async()=>[{id:'photo-a',artwork_id:artwork.id,image_path:'photo'}];
  globalThis.window={confirm:()=>true};
  const context={nativeRevision:42,accountBinding:binding};
  const online={sessionRevision:1,tenantId:'tenant-a',canPublish:true,pendingChange:null,
    gallerySessionContext:async(...args)=>{calls.push(['session',...args]);return context;},
    uploadCover:async(...args)=>{calls.push(['cover',...args]);return cover;},
    uploadGallery:async(...args)=>{calls.push(['gallery',...args]);return [extra];},
    changeAuction:async(...args)=>{calls.push(['change',...args]);return {status:200,version:4,error:null};}};
  const component=new AuctionOnlineComponent(online);
  component.artworks=[artwork];component.galleryArtworkId=artwork.id;component.selected=auction;
  component.galleryChoices=[{id:'photo-a',digest:image}];component.gallerySelectionReady=true;component.archiveCoverDigest=image;
  component.finishChange=async(...args)=>{calls.push(['finish',...args]);};
  try { await component.syncArchiveArtwork(auction); }
  finally { api.listArtworkGallery=original;globalThis.window=oldWindow; }
  assert.equal(component.error,'');
  assert.deepEqual(calls.map(c=>c[0]),['session','cover','gallery','change','finish']);
  assert.equal(calls[1][4],context);assert.equal(calls[2][5],context);
  assert.deepEqual(calls[3].slice(1),['auction-a','gallery/edit',{expectedVersion:3,main:cover,gallery:[extra],titleEn:'Artwork'},42,binding]);
  assert.deepEqual(calls[4][4],{revision:1,tenantId:'tenant-a'});
});

test('archive replacement stops before upload if the session changes during confirmation',async()=>{
  const image='a'.repeat(64),artwork={id:'artwork-a',code:'A1',title:'Opera',image_path:'cover',updated_at:'today'};
  const auction={auctionId:'auction-a',tenantId:'tenant-a',version:3,title:'Opera',state:'upcoming',bidCount:0,cancelledBidCount:0};
  const original=api.listArtworkGallery,oldWindow=globalThis.window;
  api.listArtworkGallery=async()=>[{id:'photo-a',artwork_id:artwork.id,image_path:'photo'}];
  const online={sessionRevision:1,tenantId:'tenant-a',canPublish:true,pendingChange:null,
    gallerySessionContext:async()=>({nativeRevision:42,accountBinding:'d'.repeat(64)}),
    uploadCover:async()=>{throw new Error('must_not_upload');}};
  globalThis.window={confirm:()=>{online.sessionRevision++;return true;}};
  const component=new AuctionOnlineComponent(online);component.artworks=[artwork];component.galleryArtworkId=artwork.id;component.selected=auction;
  component.galleryChoices=[{id:'photo-a',digest:image}];component.gallerySelectionReady=true;component.archiveCoverDigest=image;
  try { await component.syncArchiveArtwork(auction); }
  finally { api.listArtworkGallery=original;globalThis.window=oldWindow; }
  assert.notEqual(component.error,'');assert.equal(online.pendingChange,null);
});
