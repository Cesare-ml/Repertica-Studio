import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAuctionDraft, preparePreview, publicArtworkFrom, reviewRows } from '../src/app/auction-preview.ts';

const now = Date.parse('2027-03-01T00:00:00.000Z');
const key = 'preview-0123456789';
const artwork = { id: 'local-private-id', title: 'Paesaggio', status: 'available',
  description: 'private notes', location: 'private address', image_path: 'media/private.jpg',
  collector_id: 'private-buyer', fixed_price_cents: 999 };
const draft = () => ({ ...newAuctionDraft(artwork), description: 'Olio su tela',
  startsAt: '2027-03-04T10:00:00.000Z', endsAt: '2027-03-06T10:00:00.000Z',
  startingAmount: 12000, minimumIncrementAmount: 1000, artistEmail: ' Studio@Example.test ', winnerMode: 'custom_email',
  winnerSubject: ' Hai vinto «{title}» ', winnerBody: 'Ciao {name},\r\nla tua offerta di {amount} ha vinto «{title}».\r\nIBAN IT60X0542811101000000123456\r\n' });
const prepare = d => preparePreview(d, 'tenant-test', key, now);

test('personal publication includes the chosen shared channel and rejects an unsafe site slug', () => {
  const local = preparePreview(draft(), 'tenant-test', key, now, undefined, { slug:'artist-site', alsoRepertica:false });
  assert.deepEqual(JSON.parse(local.body).personalSite, { site:'artist-site', alsoRepertica:false });
  const shared = preparePreview(draft(), 'tenant-test', key, now, undefined, { slug:'artist-site', alsoRepertica:true });
  assert.equal(JSON.parse(shared.body).personalSite.alsoRepertica, true);
  assert.throws(() => preparePreview(draft(), 'tenant-test', key, now, undefined, { slug:'evil.example/', alsoRepertica:true }), /invalid_personal_site/);
  assert.equal(JSON.parse(prepare(draft()).body).personalSite, undefined);
});

test('English title appears in review and in publication without replacing the canonical title', () => {
  const media = { mainImageId: 'a'.repeat(64), artwork: null, titleEn: ' Landscape ' };
  const prepared = preparePreview(draft(), 'tenant-test', key, now, media, { slug: 'artist-site', alsoRepertica: true });
  assert.deepEqual(JSON.parse(prepared.body).details, { title: 'Paesaggio', description: 'Olio su tela', titleEn: 'Landscape' });
  assert.deepEqual(reviewRows(draft(), now, null, media.titleEn).find(row => row.field === 'titleEn'),
    { field: 'titleEn', value: 'Landscape' });
  assert.throws(() => reviewRows(draft(), now, null, 'L\nandscape'), /invalid_english_title/);
  assert.equal(JSON.parse(preparePreview(draft(), 'tenant-test', key, now, { ...media, titleEn: null }).body).details.titleEn, undefined);
});

test('publication binds a local archive UUID and an optional verified-online reference',()=>{
  const id='185498c2-5d44-41cf-b4a3-4f652de9e1d7', d={...draft(),artworkId:id};
  const payload=JSON.parse(preparePreview(d,'tenant-test',key,now,undefined,undefined,{localId:id,onlineId:'42'}).body);
  assert.equal(payload.localArtworkId,id);assert.equal(payload.studioArtworkId,'42');
  assert.throws(()=>preparePreview(d,'tenant-test',key,now,undefined,undefined,{localId:'other',onlineId:null}),/archive_unavailable/);
  assert.throws(()=>preparePreview(d,'tenant-test',key,now,undefined,undefined,{localId:id,onlineId:'0'}),/archive_unavailable/);
});

test('offline draft selects exactly one available work and excludes private defaults', () => {
  assert.deepEqual(newAuctionDraft(artwork), { artworkId: artwork.id, title: artwork.title,
    description: '', startsAt: '', endsAt: '', startingAmount: null, minimumIncrementAmount: null, reserveAmount: null, currency: 'EUR',
    artistEmail: '', winnerMode: 'contact_privately', winnerSubject: '', winnerBody: '', paymentDays: 7, ifUnpaid: 'second_bidder' });
  for (const status of ['sold', 'reserved', 'archived']) {
    assert.throws(() => newAuctionDraft({ ...artwork, status }), /artwork_not_available/);
  }
});

test('request body is exactly the artist-v1 publication allowlist even with extra draft data', () => {
  const prepared = prepare({ ...artwork, ...draft(), accessToken: 'private-token' });
  assert.deepEqual(JSON.parse(prepared.body), {
    auction: { id: 'auc-' + key, tenantId: 'tenant-test', startsAt: Date.parse('2027-03-04T10:00:00.000Z'),
      endsAt: Date.parse('2027-03-06T10:00:00.000Z'), startingAmount: 12000, incrementAmount: 1000 },
    // No page address: the site derives it from the title.
    details: { title: 'Paesaggio', description: 'Olio su tela' },
    terms: { artistEmail: 'studio@example.test', winner: { mode: 'custom_email', subject: 'Hai vinto «{title}»',
      body: 'Ciao {name},\nla tua offerta di {amount} ha vinto «{title}».\nIBAN IT60X0542811101000000123456' },
      payment: { windowHours: 168, ifUnpaid: 'second_bidder' } } });
  assert.equal(prepared.auctionId, 'auc-' + key, 'the server id is derived from the key: every retry names the same auction');
  assert.equal(prepared.artworkId, artwork.id);
  assert.doesNotMatch(prepared.body, /private|artworkId|accessToken/);
});

test('frozen request can be serialized locally and replayed unchanged after edits or restart', () => {
  const d = draft();
  const prepared = prepare(d);
  const saved = JSON.stringify(prepared);
  d.title = 'Edited later';
  const recovered = JSON.parse(saved);
  assert.equal(recovered.body, prepared.body);
  assert.equal(recovered.idempotencyKey, key);
  assert.equal(JSON.parse(recovered.body).details.title, 'Paesaggio');
  assert.ok(Object.isFrozen(prepared));
});

test('invalid tenant, key and incomplete public fields are rejected', () => {
  assert.throws(() => preparePreview(draft(), 'a', key, now), /invalid_tenant/);
  assert.throws(() => preparePreview(draft(), 'tenant-test', 'short', now), /invalid_idempotency_key/);
  assert.throws(() => prepare({ ...draft(), artistEmail: '' }), /invalid_artist_email/);
  assert.throws(() => prepare({ ...draft(), artistEmail: 'a@example.test, b@example.test' }), /invalid_artist_email/);
  assert.throws(() => prepare({ ...draft(), winnerSubject: 'Hai\nvinto' }), /invalid_winner_subject/);
  assert.throws(() => prepare({ ...draft(), winnerSubject: 'Hi' }), /invalid_winner_subject/);
  assert.throws(() => prepare({ ...draft(), winnerBody: 'Troppo corto' }), /invalid_winner_body/);
  assert.throws(() => prepare({ ...draft(), winnerBody: 'x'.repeat(2501) }), /invalid_winner_body/);
  assert.throws(() => prepare({ ...draft(), winnerMode: 'bank_transfer' }), /invalid_terms/);
  assert.throws(() => prepare({ ...draft(), title: '  a  ' }), /invalid_title/);
  assert.throws(() => prepare({ ...draft(), description: 'x'.repeat(1501) }), /invalid_description/);
});

test('contacting the winner privately sends only the e-mail and the mode, never a kept template', () => {
  const body = JSON.parse(prepare({ ...draft(), winnerMode: 'contact_privately' }).body);
  assert.deepEqual(body.terms, { artistEmail: 'studio@example.test', winner: { mode: 'contact_privately' }, payment: { windowHours: 168, ifUnpaid: 'second_bidder' } });
});

test('payment terms and test mode retain the released behavior and reject incomplete values', () => {
  assert.deepEqual(JSON.parse(prepare({ ...draft(), paymentDays: 1, ifUnpaid: 'cancel_sale', test: true }).body).terms.payment,
    { windowHours: 24, ifUnpaid: 'cancel_sale' });
  assert.equal(JSON.parse(prepare({ ...draft(), test: true }).body).terms.test, true);
  assert.equal(JSON.parse(prepare({ ...draft(), test: false }).body).terms.test, undefined);
  for (const paymentDays of [0, 31, 2.5, -1, NaN, '7', null])
    assert.throws(() => prepare({ ...draft(), paymentDays }), /invalid_payment_days/);
  assert.throws(() => prepare({ ...draft(), ifUnpaid: 'refund' }), /invalid_if_unpaid/);
});

test('rejects ambiguous UTC timestamps, rollover dates, past starts and excessive duration', () => {
  for (const startsAt of ['2027-03-04T10:00:00', '2027-02-30T10:00:00.000Z', '2027-02-28T00:00:00.000Z']) {
    assert.throws(() => prepare({ ...draft(), startsAt }), /invalid_schedule/);
  }
  for (const endsAt of ['2027-03-04T10:00:00.000Z', '2027-03-11T10:00:00.001Z']) {
    assert.throws(() => prepare({ ...draft(), endsAt }), /invalid_schedule/);
  }
  assert.doesNotThrow(() => prepare({ ...draft(), endsAt: '2027-03-11T10:00:00.000Z' }));
});

test('amounts are explicit positive integer cents within the beta bounds', () => {
  for (const value of [null, 0, -1, 1.5, Infinity, 1_000_000_001]) {
    assert.throws(() => prepare({ ...draft(), startingAmount: value }), /invalid_amount/);
    assert.throws(() => prepare({ ...draft(), minimumIncrementAmount: value }), /invalid_amount/);
  }
  assert.doesNotThrow(() => prepare({ ...draft(), startingAmount: 1_000_000_000, minimumIncrementAmount: 1 }));
});

test('checks the encoded JSON size, not just the description character count', () => {
  assert.throws(() => prepare({ ...draft(), description: '\u0000'.repeat(1500) }), /payload_too_large/);
  assert.doesNotThrow(() => prepare({ ...draft(), description: '作品'.repeat(500) }));
});

test('the publication names the staged main image and only the public artwork details (Gestionale Opere)', () => {
  const archive = { ...artwork, year: ' 2024 ', technique: 'Olio', support: 'Tela', width_cm: 30.456, height_cm: 40, depth_cm: null };
  const details = publicArtworkFrom(archive);
  assert.deepEqual(details, { year: 2024, technique: 'Olio', support: 'Tela', widthCm: 30.46, heightCm: 40, depthCm: null });
  assert.deepEqual(publicArtworkFrom({ year: 'circa 1990', technique: 'x', support: '<b>', width_cm: -1 }),
    { year: null, technique: null, support: null, widthCm: null, heightCm: null, depthCm: null });
  const image = 'f'.repeat(64);
  const body = JSON.parse(preparePreview(draft(), 'tenant-test', key, now, { mainImageId: image, artwork: details }).body);
  assert.deepEqual(body.images, { main: image });
  assert.deepEqual(body.artwork, { year: 2024, technique: 'Olio', support: 'Tela', widthCm: 30.46, heightCm: 40 });
  assert.doesNotMatch(JSON.stringify(body), /private|media\/|collector|fixed_price/);
  assert.throws(() => preparePreview(draft(), 'tenant-test', key, now, { mainImageId: 'not-an-id', artwork: null }), /image_required/);
  assert.equal('artwork' in JSON.parse(preparePreview(draft(), 'tenant-test', key, now, { mainImageId: image, artwork: null }).body), false);
});

test('publication sends only selected staged gallery IDs, and rejects duplicate or excessive images', () => {
  const main='a'.repeat(64), gallery=['b'.repeat(64),'c'.repeat(64)];
  const media={mainImageId:main,galleryImageIds:gallery,artwork:null};
  assert.deepEqual(JSON.parse(preparePreview(draft(),'tenant-test',key,now,media).body).images,{main,gallery});
  assert.throws(()=>preparePreview(draft(),'tenant-test',key,now,{...media,galleryImageIds:[main]}),/image_required/);
  assert.throws(()=>preparePreview(draft(),'tenant-test',key,now,{...media,galleryImageIds:Array.from({length:21},(_,i)=>String(i).padStart(64,'0'))}),/image_required/);
});
