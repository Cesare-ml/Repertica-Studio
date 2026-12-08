import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AUCTION_CURRENCIES, advertisedAuctionCurrencies, formatAuctionAmount } from '../src/app/auction-currency.ts';
import { parseAuction } from '../src/app/auction-contract.ts';
import { loadDrafts, saveDraft } from '../src/app/auction-drafts.ts';
import { newAuctionDraft, preparePreview, reviewRows } from '../src/app/auction-preview.ts';
import { readAuctionCache, saveAuctionCache } from '../src/app/auction-cache.ts';
import { winnerMailDraft } from '../src/app/auction-winner-mail.ts';

const memory = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }; };
const fixture = JSON.parse(readFileSync(new URL('./fixtures/auctions-artist-v1/auction.json', import.meta.url), 'utf8'));
const record = fixture.auction ?? fixture;
const now = Date.parse('2027-03-01T00:00:00.000Z');

test('all supported currencies survive server parsing, the offline cache, and the winner email', () => {
  for (const currency of AUCTION_CURRENCIES) {
    const auction = parseAuction({ ...record, currency });
    const store = memory();
    saveAuctionCache(store, auction.tenantId, [auction], new Date('2027-03-01T00:00:00.000Z'));
    assert.equal(readAuctionCache(store).auctions[0].currency, currency);
    const mail = winnerMailDraft({ email: 'collector@example.test', name: 'Test', title: 'Opera', amountCents: 12345, currency });
    assert.ok(mail.body.includes(formatAuctionAmount(12345, currency, 'it')));
  }
  assert.throws(() => parseAuction({ ...record, currency: 'JPY' }), /invalid_response/);
});

test('only server-advertised currencies are offered and old servers retain the euro default', () => {
  assert.deepEqual(advertisedAuctionCurrencies(undefined), ['EUR']);
  assert.deepEqual(advertisedAuctionCurrencies(['GBP', 'JPY', 'USD']), ['EUR', 'USD', 'GBP']);
  assert.deepEqual(advertisedAuctionCurrencies(['GBP', null]), ['EUR']);
});

test('draft, review and frozen publication retain the exact currency without converting prices', () => {
  const draft = { ...newAuctionDraft({ id:'work', title:'Opera', status:'available' }),
    currency:'USD', startsAt:'2027-03-04T10:00:00.000Z', endsAt:'2027-03-06T10:00:00.000Z',
    startingAmount:12345, minimumIncrementAmount:500, artistEmail:'artist@example.test' };
  const store = memory();
  saveDraft(store, draft);
  const saved = loadDrafts(store)[0];
  assert.equal(saved.currency, 'USD');
  assert.equal(reviewRows(saved, now).find(row => row.field === 'currency').value, 'USD');
  const body = JSON.parse(preparePreview(saved, 'tenant-a', 'preview-0123456789', now).body);
  assert.equal(body.details.currency, 'USD');
  assert.equal(body.auction.startingAmount, 12345);
  assert.equal(body.auction.incrementAmount, 500);
  assert.equal(JSON.parse(preparePreview({ ...saved, currency:'EUR' }, 'tenant-a', 'preview-0123456789', now).body).details.currency, undefined);
  assert.throws(() => preparePreview({ ...saved, currency:'JPY' }, 'tenant-a', 'preview-0123456789', now), /invalid_auction_currency/);
});
