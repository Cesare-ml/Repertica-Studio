import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNativeConnection, nativeErrorCode, onlineAccountTakenText, parseStatus, parseTestCapability } from '../src/app/auction-native.ts';
import { createArtistV1Transport } from '../src/app/auction-http-transport.ts';
import { createAuctionManager } from '../src/app/auction-manager.ts';
import { dropPublication, loadPublications, newIdempotencyKey, recordPublication } from '../src/app/auction-publications.ts';
import { newAuctionDraft, preparePreview } from '../src/app/auction-preview.ts';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/auctions-artist-v1/${name}.json`, import.meta.url), 'utf8'));
const status = extra => ({ available: true, signedIn: true, expiresInSeconds: 600, development: false, signingIn: false, ...extra });

test('native identity rejects changed UUID or invalid Online mapping',async()=>{
  const id='185498c2-5d44-41cf-b4a3-4f652de9e1d7', calls=[];
  const connection=createNativeConnection(async (...args)=>{calls.push(args);return {localId:id,onlineId:'42'};});
  assert.deepEqual(await connection.artworkIdentity(id),{localId:id,onlineId:'42'});
  assert.deepEqual(calls,[['auction_artwork_identity',{artworkId:id}]]);
  await assert.rejects(createNativeConnection(async()=>({localId:id,onlineId:'evil'})).artworkIdentity(id),/archive_unavailable/);
  await assert.rejects(createNativeConnection(async()=>({localId:id,onlineId:null})).artworkIdentity('285498c2-5d44-41cf-b4a3-4f652de9e1d7'),/archive_unavailable/);
  await assert.rejects(createNativeConnection(async()=>({localId:'not-a-uuid',onlineId:null})).artworkIdentity('legacy-private-id'),/archive_unavailable/);
});

test('a native legacy-key alias reaches the publication without revealing the original local key',async()=>{
  const alias='185498c2-5d44-41cf-b4a3-4f652de9e1d7', legacyId='legacy-private-id';
  const connection=createNativeConnection(async(command,args)=>{
    assert.equal(command,'auction_artwork_identity');assert.equal(args.artworkId,legacyId);
    return {localId:alias,onlineId:null};
  });
  const identity=await connection.artworkIdentity(legacyId);
  const draft={...newAuctionDraft({id:legacyId,title:'Opera',status:'available'}), description:'Olio',
    startsAt:'2027-03-04T10:00:00.000Z',endsAt:'2027-03-06T10:00:00.000Z',startingAmount:12000,
    minimumIncrementAmount:1000,artistEmail:'studio@example.test',winnerMode:'contact_privately'};
  const body=preparePreview(draft,'tenant-a','preview-0123456789',Date.parse('2027-03-01T00:00:00.000Z'),undefined,undefined,identity).body;
  assert.equal(JSON.parse(body).localArtworkId,alias);
  assert.doesNotMatch(body,/legacy-private-id/);
});

test('a retried artwork association sends the same opaque body and idempotency key', async () => {
  const calls=[];
  const connection=createNativeConnection(async(command,args)=>{
    calls.push([command,args]);
    return {status:200,body:{auctionId:'lot-1',version:8,idempotentReplay:calls.length>1}};
  });
  const body=JSON.stringify({expectedVersion:7,localArtworkId:'185498c2-5d44-41cf-b4a3-4f652de9e1d7',studioArtworkId:'42'});
  const request={method:'POST',path:'/api/artist/auctions/lot-1/artwork-reference',headers:{'Idempotency-Key':'reference-key-00001'},body};
  await connection.port(request);
  await connection.port(request);
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[0][1].body,body);
  assert.equal(calls[0][1].idempotencyKey,'reference-key-00001');
  assert.doesNotMatch(JSON.stringify(calls),/legacy:17|Bearer/);
});

test('gallery requests carry the initiating native session binding without a bearer token', async () => {
  const calls=[];
  const connection=createNativeConnection(async (command,args)=>{calls.push([command,args]);return {status:200,body:{}};});
  await connection.port({method:'GET',path:'/api/artist/auctions/lot-1/gallery',headers:{},expectedSessionRevision:42,expectedAccountBinding:'a'.repeat(64)});
  await connection.port({method:'POST',path:'/api/artist/auctions/lot-1/gallery/edit',headers:{'Idempotency-Key':'gallery-key-00000001'},body:'{}',expectedSessionRevision:42,expectedAccountBinding:'a'.repeat(64)});
  assert.equal(calls[0][1].expectedSessionRevision,42);
  assert.equal(calls[1][1].expectedSessionRevision,42);
  assert.equal(calls[1][1].expectedAccountBinding,'a'.repeat(64));
  assert.equal(calls[1][1].idempotencyKey,'gallery-key-00000001');
  assert.doesNotMatch(JSON.stringify(calls),/Bearer|access_token/);
});

test('gallery upload carries the initiating native session binding', async () => {
  const calls=[];
  const connection=createNativeConnection(async (command,args)=>{calls.push([command,args]);return {status:201,body:{imageId:'uploaded-photo'}};});
  await connection.uploadGalleryImage('artwork-1','photo-1','d'.repeat(64),42,'a'.repeat(64));
  assert.deepEqual(calls, [['auction_upload_gallery_image', {artworkId:'artwork-1',imageId:'photo-1',expectedDigest:'d'.repeat(64),expectedSessionRevision:42,expectedAccountBinding:'a'.repeat(64)}]]);
  assert.doesNotMatch(JSON.stringify(calls),/Bearer|access_token/);
});

test('archive cover replacement carries the initiating native session binding', async () => {
  const calls=[];
  const connection=createNativeConnection(async (command,args)=>{calls.push([command,args]);return {status:201,body:{imageId:'uploaded-photo'}};});
  await connection.uploadArtworkImage('artwork-1','d'.repeat(64),{nativeRevision:42,accountBinding:'a'.repeat(64)});
  assert.deepEqual(calls, [['auction_upload_artwork_image', {artworkId:'artwork-1',expectedDigest:'d'.repeat(64),expectedSessionRevision:42,expectedAccountBinding:'a'.repeat(64)}]]);
  assert.doesNotMatch(JSON.stringify(calls),/Bearer|access_token/);
});

test('connection status is read strictly; unavailable means never signed in', () => {
  assert.deepEqual(parseStatus(status()), status());
  assert.equal(parseStatus(status({ available: false, signedIn: true })).signedIn, false);
  for (const bad of [null, [], status({ signedIn: 'yes' }), status({ expiresInSeconds: -1 }), status({ development: undefined })]) {
    assert.throws(() => parseStatus(bad), /invalid_response/);
  }
});

test('a missing native side degrades to "not available", never to signed in', async () => {
  const connection = createNativeConnection(async () => { throw new Error('ipc unavailable'); });
  assert.deepEqual(await connection.status(), { available: false, signedIn: false, expiresInSeconds: null, development: false, signingIn: false });
  await assert.rejects(connection.signIn(), /native_unavailable/);
  assert.equal(nativeErrorCode('auctions_not_available'), 'auctions_not_available');
  assert.equal(nativeErrorCode('Some <html> text'), 'native_unavailable');
});

test('a Repertica account held by another artist says whose it is', () => {
  const code = 'online_account_taken:Ada Rossi';
  assert.equal(nativeErrorCode(code), code);
  const tr = key => key;
  assert.match(onlineAccountTakenText(new Error(code), tr), /collegato all’artista: Ada Rossi\. Nel browser esci/);
  assert.match(onlineAccountTakenText('online_account_taken:', tr), /Il mio studio/);
  assert.equal(onlineAccountTakenText(new Error('oauth_denied'), tr), null);
  assert.equal(nativeErrorCode('online_account_taken:a\nb'), 'native_unavailable');
});

test('opening management passes no URL or credentials from the webview and reports browser errors', async () => {
  const calls = [];
  const connection = createNativeConnection(async (...args) => { calls.push(args); });
  await connection.openManagement();
  assert.deepEqual(calls, [['auction_open_management']]);
  const failing = createNativeConnection(async () => { throw 'browser_unavailable'; });
  await assert.rejects(failing.openManagement(), /browser_unavailable/);
});

test('sharing opens only an auction identifier and the Telegram link goes to the restricted native opener', async () => {
  const calls=[], connection=createNativeConnection(async (...args)=>{calls.push(args);});
  await connection.openSharing('auction-1');
  assert.deepEqual(calls[0],['auction_open_sharing',{auctionId:'auction-1'}]);
  await assert.rejects(connection.openSharing('../unsafe'),/invalid_auction/);
  await connection.openTelegram('https://t.me/ReperticaBot?start=abc');
  assert.deepEqual(calls[1],['auction_open_telegram',{url:'https://t.me/ReperticaBot?start=abc'}]);
});

test('test-auction permission is accepted only from a valid authenticated capability response', () => {
  assert.equal(parseTestCapability({ status:200, body:{ canTestAuctions:true } }), true);
  assert.equal(parseTestCapability({ status:200, body:{ canTestAuctions:false } }), false);
  assert.throws(() => parseTestCapability({ status:401, body:{} }), /sign_in_required/);
  for (const body of [null, {}, { canTestAuctions:'true' }, []])
    assert.throws(() => parseTestCapability({ status:200, body }), /test_auction_capability_unavailable/);
  assert.throws(() => parseTestCapability({ status:404, body:{ canTestAuctions:true } }), /test_auction_capability_unavailable/);
});

test('the port hands one artist-v1 operation to the native side, without any token', async () => {
  const calls = [];
  const connection = createNativeConnection(async (command, args) => {
    calls.push([command, args]);
    if (args.path.endsWith('/cancellation')) return { status: 201, body: fixture('cancel-201') };
    return { status: 200, body: { ...fixture('auctions'), hasMore: false } };
  });
  const transport = createArtistV1Transport(connection.port, () => 'synthetic-artist');
  assert.equal((await transport.listAuctions()).items.length, 1);
  const bidId = fixture('bids').items.find(b => b.state === 'valid' && !b.isLeading).bidId;
  await transport.cancelBid('synthetic-lot', bidId, { reason: 'obvious_test_or_troll', note: 'Offerente fittizio' }, 'cancel-0123456789abcdef');
  assert.deepEqual(calls[0], ['auction_api_request', { method: 'GET', path: '/api/artist/auctions?tenantId=synthetic-artist&page=1',
    body: null, idempotencyKey: null }]);
  assert.deepEqual(calls[1][1], { method: 'POST', path: `/api/artist/auctions/synthetic-lot/bids/${bidId}/cancellation`,
    body: JSON.stringify({ reason: 'obvious_test_or_troll', note: 'Offerente fittizio' }), idempotencyKey: 'cancel-0123456789abcdef' });
  assert.ok(calls.every(([command]) => command === 'auction_api_request'));
  assert.ok(!JSON.stringify(calls).includes('Bearer'), 'the webview never handles the access token');
  const broken = createNativeConnection(async () => ({ body: {} }));
  await assert.rejects(broken.port({ method: 'GET', path: '/api/artist/tenants', headers: {} }), /invalid_response/);
});

test('native refusal before sending (no session) asks to sign in; a native error is an uncertain outcome', async () => {
  const signedOut = createNativeConnection(async () => ({ status: 401, body: { error: 'sign_in_required' } }));
  const manager = createAuctionManager(createArtistV1Transport(signedOut.port, () => 't-1'), () => true);
  const prepared = { artworkId: 'a', auctionId: 'auc-pub-0123456789abcdef', idempotencyKey: 'pub-0123456789abcdef',
    body: JSON.stringify({ auction: { id: 'auc-pub-0123456789abcdef' }, details: { title: 'Opera' } }) };
  const out = await manager.publish(prepared);
  assert.equal(out.needsSignIn, true);
  assert.equal(out.operation.state, 'rejected');
  const lost = createNativeConnection(async () => { throw 'network_unavailable'; });
  const uncertain = await createAuctionManager(createArtistV1Transport(lost.port, () => 't-1'), () => true).publish(prepared);
  assert.equal(uncertain.operation.state, 'pending_confirmation');
});

function memory() { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; }

test('unconfirmed publications survive a restart with the same key and body, and only public fields', () => {
  const store = memory();
  const key = newIdempotencyKey();
  assert.match(key, /^pub-[0-9a-f]{36}$/);
  const draft = { ...newAuctionDraft({ id: 'art-1', title: 'Paesaggio', status: 'available' }), description: 'Olio',
    startsAt: '2027-03-04T10:00:00.000Z', endsAt: '2027-03-06T10:00:00.000Z', startingAmount: 12000, minimumIncrementAmount: 1000,
    artistEmail: 'studio@example.test', winnerMode: 'contact_privately' };
  const prepared = preparePreview(draft, 'tenant-a', key, Date.parse('2027-03-01T00:00:00.000Z'));
  const operation = { id: 'publish:' + key, kind: 'publish', target: prepared.auctionId, idempotencyKey: key, body: prepared.body,
    state: 'pending_confirmation', reason: null, attempts: 1 };
  recordPublication(store, { artworkId: 'art-1', tenantId: 'tenant-a', title: 'Paesaggio', prepared, operation });
  const [restored] = loadPublications(store);
  assert.equal(restored.prepared.body, prepared.body);
  assert.equal(restored.prepared.idempotencyKey, key);
  assert.doesNotMatch(store.m.get('repertica-auction-publications-v1'), /Bearer|token|bidderEmail/i);
  // Tampered or inconsistent entries are ignored rather than sent.
  const raw = JSON.parse(store.m.get('repertica-auction-publications-v1'));
  store.setItem('repertica-auction-publications-v1', JSON.stringify([{ ...raw[0], tenantId: 'other-tenant' },
    { ...raw[0], operation: { ...raw[0].operation, body: '{}' } }, raw[0]]));
  assert.equal(loadPublications(store).length, 1);
  assert.deepEqual(recordPublication(store, { ...restored, operation: { ...operation, state: 'confirmed' } }), [], 'confirmed entries leave the journal');
  recordPublication(store, restored);
  assert.deepEqual(dropPublication(store, key), []);
  store.setItem('repertica-auction-publications-v1', 'not json');
  assert.deepEqual(loadPublications(store), []);
});

test('the main image is uploaded by the native side; only a staged id comes back', async () => {
  const calls = [];
  const answers = [
    { status: 201, body: { imageId: 'c'.repeat(64), width: 2400, height: 1600 } },
    { status: 400, body: { error: 'invalid_image' } },
    { status: 201, body: { imageId: 'not-an-id' } },
  ];
  const connection = createNativeConnection(async (command, args) => { calls.push([command, args]); return answers.shift(); });
  assert.deepEqual(await connection.uploadArtworkImage('art-1'), { status: 201, imageId: 'c'.repeat(64), error: null });
  assert.deepEqual(calls[0], ['auction_upload_artwork_image', { artworkId: 'art-1' }], 'the webview never handles the image bytes or the token');
  const expectedDigest = 'a'.repeat(64);
  assert.deepEqual(await connection.uploadArtworkImage('art-1', expectedDigest), { status: 400, imageId: null, error: 'invalid_image' });
  assert.deepEqual(calls[1], ['auction_upload_artwork_image', { artworkId: 'art-1', expectedDigest }]);
  assert.equal((await connection.uploadArtworkImage('art-1')).imageId, null, 'a malformed id is never used');
  const failing = createNativeConnection(async () => { throw 'artwork_image_missing'; });
  await assert.rejects(failing.uploadArtworkImage('art-2'), error => error === 'artwork_image_missing');
});
