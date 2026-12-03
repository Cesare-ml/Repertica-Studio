import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAuction } from '../src/app/auction-contract.ts';
import { readAuctionCache, saveAuctionCache, clearAuctionCache } from '../src/app/auction-cache.ts';

test('last auction summaries survive sign-out and reject invalid or mixed-tenant snapshots', () => {
  const data = new Map();
  const store = { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v) };
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/auctions-artist-v1/auction.json', import.meta.url), 'utf8'));
  const auction = parseAuction(fixture.auction ?? fixture);
  const saved = saveAuctionCache(store, auction.tenantId, [auction], new Date('2026-11-28T12:00:00.000Z'));
  assert.equal(saved.auctions[0].auctionId, auction.auctionId);
  assert.equal(readAuctionCache(store).checkedAt, '2026-11-28T12:00:00.000Z');
  assert.equal(readAuctionCache(store).auctions[0].artworkReferenceBound, null, 'older servers remain readable from cache');
  assert.throws(() => saveAuctionCache(store, 'other-profile', [auction]));
  assert.equal(readAuctionCache(store).tenantId, auction.tenantId);
  clearAuctionCache(store);
  assert.equal(readAuctionCache(store), null);
});
