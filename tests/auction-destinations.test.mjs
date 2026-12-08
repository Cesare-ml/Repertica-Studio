import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auctionDestination, destinationLabel, publicationChannel, newAuctionDraft, preparePreview, reviewRows } from '../src/app/auction-preview.ts';
import { loadDrafts, saveDraft } from '../src/app/auction-drafts.ts';
import { auctionPublicLinks, automaticAuctionLink } from '../src/app/auction-public-links.ts';

const now = Date.parse('2027-03-01T00:00:00.000Z');
const key = 'destination-0123456789';
const makeDraft = () => ({ ...newAuctionDraft({ id: 'art-1', title: 'Opera', status: 'available' }),
  description: 'Descrizione pubblica', artistEmail: 'artist@example.test', startsAt: '2027-03-04T10:00:00.000Z',
  endsAt: '2027-03-05T10:00:00.000Z', startingAmount: 12000, minimumIncrementAmount: 1000 });
const memory = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values }; };

test('receipt links follow the confirmed channels and preserve the personal site auction alias', () => {
  const confirmed = { slug: 'opera-2', test: false };
  assert.deepEqual(auctionPublicLinks(confirmed, 'it', false), [
    { channel: 'repertica', url: 'https://auctions.repertica.com/it/aste/opera-2' },
  ]);
  const personal = { ...confirmed, personalSite: { host: 'artist.example.test', alsoRepertica: false } };
  assert.deepEqual(auctionPublicLinks(personal, 'en', false), [
    { channel: 'personal', url: 'https://artist.example.test/en/auctions?auction=opera-2' },
  ]);
  const both = { ...personal, personalSite: { ...personal.personalSite, alsoRepertica: true } };
  assert.deepEqual(auctionPublicLinks(both, 'it', false), [
    { channel: 'personal', url: 'https://artist.example.test/it/aste?auction=opera-2' },
    { channel: 'repertica', url: 'https://auctions.repertica.com/it/aste/opera-2' },
  ]);
  assert.deepEqual(auctionPublicLinks({ ...both, test: true }, 'it', false), []);
  assert.deepEqual(auctionPublicLinks({ ...confirmed, slug: '../artist' }, 'it', false), []);
  assert.deepEqual(auctionPublicLinks({...confirmed,state:'awarded',publicVisibility:{public:false,removed:false}},'it',false),[]);
  assert.deepEqual(auctionPublicLinks({...confirmed,state:'not_awarded',publicVisibility:{public:false,removed:true}},'it',false),[]);
  assert.equal(automaticAuctionLink(confirmed,false),'https://auctions.repertica.com/a/opera-2');
  assert.equal(automaticAuctionLink(personal,false),null);
  assert.equal(auctionPublicLinks(confirmed, 'en', true)[0].url, '/en/auctions/opera-2');
  assert.equal(auctionPublicLinks(confirmed, 'fr', false)[0].url, 'https://auctions.repertica.com/fr/encheres/opera-2');
  assert.deepEqual(auctionPublicLinks(both, 'es', false), [
    {channel:'personal',url:'https://artist.example.test/en/auctions?auction=opera-2'},
    {channel:'repertica',url:'https://auctions.repertica.com/es/subastas/opera-2'}]);
});

test('the three explicit reviewed choices produce the right public channel and a single auction id', () => {
  const expected = new Map([
    ['personal', { site: 'artist-a', alsoRepertica: false }],
    ['auctions', undefined],
    ['both', { site: 'artist-a', alsoRepertica: true }],
  ]);
  for (const [destination, personalSite] of expected) {
    const channel = publicationChannel({ destination, siteSlug: 'artist-a' }, 'artist-a');
    const prepared = preparePreview({ ...makeDraft(), destination }, 'artist-tenant', key, now, undefined, channel);
    const body = JSON.parse(prepared.body);
    assert.deepEqual(body.personalSite, personalSite);
    assert.equal(body.auction.id, `auc-${key}`);
    assert.equal(prepared.body, JSON.parse(JSON.stringify(prepared)).body, 'a persisted retry keeps the original body');
    assert.ok(destinationLabel(destination).length);
    assert.equal(body.terms.payment.windowHours, 168);
  }
});

test('a stale, absent or ungranted personal capability cannot redirect a publication', () => {
  assert.throws(() => publicationChannel(null, null), /tenant_changed/);
  assert.throws(() => publicationChannel({ destination: 'personal', siteSlug: 'other' }, 'artist-a'), /tenant_changed/);
  assert.throws(() => publicationChannel({ destination: 'auctions', siteSlug: null }, 'artist-a'), /tenant_changed/);
  assert.throws(() => publicationChannel({ destination: 'both', siteSlug: null }, null), /personal_site_unavailable/);
  assert.throws(() => publicationChannel({ destination: 'other', siteSlug: 'artist-a' }, 'artist-a'), /invalid_destination/);
  assert.equal(publicationChannel({ destination: 'auctions', siteSlug: null }, null), undefined);
});

test('test auctions cannot be published through a personal-site channel', () => {
  const testDraft = { ...makeDraft(), test: true };
  for (const destination of ['personal', 'both']) {
    const channel = publicationChannel({ destination, siteSlug: 'artist-a' }, 'artist-a');
    assert.throws(() => preparePreview(testDraft, 'artist-tenant', key, now, undefined, channel), /test_personal_site_unavailable/);
  }
  const auctionsOnly = publicationChannel({ destination: 'auctions', siteSlug: 'artist-a' }, 'artist-a');
  assert.equal(JSON.parse(preparePreview(testDraft, 'artist-tenant', key, now, undefined, auctionsOnly).body).terms.test, true);
});

test('draft migration preserves earlier site choices, explicit choices and private test intent', () => {
  assert.equal(auctionDestination({}, true), 'personal');
  assert.equal(auctionDestination({ alsoRepertica: true }, true), 'both');
  assert.equal(auctionDestination({}, false), 'auctions');
  const store = memory();
  for (const destination of ['personal', 'auctions', 'both']) {
    saveDraft(store, { ...makeDraft(), destination, test: true, paymentDays: 12, ifUnpaid: 'cancel_sale' });
    const saved = loadDrafts(store)[0];
    assert.equal(auctionDestination(saved, true), destination);
    assert.equal(saved.test, true);
    assert.equal(saved.paymentDays, 12);
    assert.equal(saved.ifUnpaid, 'cancel_sale');
    assert.deepEqual(reviewRows(saved, now).filter(x => ['test', 'paymentDays', 'ifUnpaid'].includes(x.field)).map(x => x.value),
      ['12', 'cancel_sale', 'true']);
  }
  saveDraft(store, { ...makeDraft(), paymentDays: null });
  assert.equal(loadDrafts(store)[0].paymentDays, null);
});
