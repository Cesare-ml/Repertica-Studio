import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBidSnapshot } from '../src/app/auction-bid-snapshot.ts';

test('local bid copy retains contacts and cancellations while refusing another profile or malformed data',()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/auctions-artist-v1/bids.json',import.meta.url),'utf8'));
  const snapshot={tenantId:'artist',auctionId:'auction',auctionVersion:3,checkedAt:'2026-11-28T12:00:00.000Z',bids:fixture.items};
  const saved=parseBidSnapshot(snapshot,'artist','auction');
  assert.equal(saved.bids[0].bidderEmail,'anna@example.test');
  assert.equal(saved.bids[3].state,'cancelled');
  assert.throws(()=>parseBidSnapshot(snapshot,'another','auction'));
  assert.throws(()=>parseBidSnapshot({...snapshot,bids:[fixture.items[0],fixture.items[0]]},'artist','auction'));
  assert.throws(()=>parseBidSnapshot({...snapshot,checkedAt:'yesterday'},'artist','auction'));
});
