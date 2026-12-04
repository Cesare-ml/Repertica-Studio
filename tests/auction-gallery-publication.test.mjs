import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Node's type stripper cannot parse Angular decorators. Transpile this service in memory.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/auction-online.service.ts')) {
      const source=readFileSync(new URL(url),'utf8');
      return {format:'module', shortCircuit:true, source:ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,experimentalDecorators:true}}).outputText};
    }
    return nextLoad(url,context);
  },
});

await import('@angular/compiler');
const { AuctionOnlineService }=await import('../src/app/auction-online.service.ts');
const { newAuctionDraft }=await import('../src/app/auction-preview.ts');

test('publication uploads selected gallery with its bound session and submits staged images', async () => {
  const service=new AuctionOnlineService(), calls=[];
  const artwork={id:'185498c2-5d44-41cf-b4a3-4f652de9e1d7',title:'Opera',status:'available'};
  const draft={...newAuctionDraft(artwork),description:'Olio',startsAt:'2027-03-04T10:00:00.000Z',endsAt:'2027-03-06T10:00:00.000Z',startingAmount:12000,minimumIncrementAmount:1000,artistEmail:'studio@example.test'};
  service.status={available:true,signedIn:true,signingIn:false,expiresInSeconds:600,development:false};
  service.tenantId='tenant-a'; service.tenants=[{id:'tenant-a',canPublish:true,personalSite:null}];
  service.gallerySessionContext=async()=>({nativeRevision:42,accountBinding:'a'.repeat(64)});
  service.native={artworkIdentity:async()=>({localId:artwork.id,onlineId:null}),uploadArtworkImage:async()=>({status:201,imageId:'b'.repeat(64)}),
    uploadGalleryImage:async(...args)=>{calls.push(args);return {status:201,imageId:(calls.length===1?'c':'d').repeat(64)};}};
  service.send=async entry=>entry;
  const result=await service.publish(draft,'Opera',artwork,{destination:'auctions',siteSlug:null},[{id:'first',digest:'e'.repeat(64)},{id:'second',digest:'f'.repeat(64)}]);
  assert.deepEqual(calls.map(call=>call.slice(3)),[[42,'a'.repeat(64)],[42,'a'.repeat(64)]]);
  assert.deepEqual(JSON.parse(result.prepared.body).images,{main:'b'.repeat(64),gallery:['c'.repeat(64),'d'.repeat(64)]});
});

test('publication stops gallery upload and never sends the auction after a session change', async () => {
  const service=new AuctionOnlineService(), calls=[];
  const artwork={id:'185498c2-5d44-41cf-b4a3-4f652de9e1d7',title:'Opera',status:'available'};
  const draft={...newAuctionDraft(artwork),description:'Olio',startsAt:'2027-03-04T10:00:00.000Z',endsAt:'2027-03-06T10:00:00.000Z',startingAmount:12000,minimumIncrementAmount:1000,artistEmail:'studio@example.test'};
  service.status={available:true,signedIn:true,signingIn:false,expiresInSeconds:600,development:false};
  service.tenantId='tenant-a'; service.tenants=[{id:'tenant-a',canPublish:true,personalSite:null}];
  service.gallerySessionContext=async()=>({nativeRevision:42,accountBinding:'a'.repeat(64)});
  service.native={artworkIdentity:async()=>({localId:artwork.id,onlineId:null}),uploadArtworkImage:async()=>({status:201,imageId:'b'.repeat(64)}),
    uploadGalleryImage:async(...args)=>{calls.push(args);service.sessionRevision++;return {status:201,imageId:'c'.repeat(64)};}};
  service.send=async()=>{throw new Error('must_not_publish');};
  await assert.rejects(service.publish(draft,'Opera',artwork,{destination:'auctions',siteSlug:null},[{id:'first',digest:'e'.repeat(64)},{id:'second',digest:'f'.repeat(64)}]),/tenant_changed/);
  assert.equal(calls.length,1);
});
