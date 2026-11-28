// Test auctions (Repertica-auctions docs/ARTIST_API_V1.md, "Aste di test"): the draft flag, what is sent, what the summary
// and the terms carry, and the removal of a test auction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAuctionDraft, preparePreview, reviewRows } from '../src/app/auction-preview.ts';
import { loadDrafts, saveDraft } from '../src/app/auction-drafts.ts';
import { parseAuction, parseTerms, parseRemoval } from '../src/app/auction-contract.ts';
import { createArtistV1Transport } from '../src/app/auction-http-transport.ts';
import { createAuctionManager } from '../src/app/auction-manager.ts';

const NOW = Date.parse('2027-03-01T00:00:00.000Z');
const draft = extra => ({ ...newAuctionDraft({ id: 'art-1', title: 'Paesaggio', status: 'available' }), description: 'Olio su tela',
  startsAt: '2027-03-04T10:00:00.000Z', endsAt: '2027-03-06T10:00:00.000Z', startingAmount: 12000, minimumIncrementAmount: 1000,
  artistEmail: 'studio@example.test', ...extra });
const termsOf = d => JSON.parse(preparePreview(d, 'tenant-test', 'pub-0123456789abcdef0123', NOW).body).terms;
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const summary = (extra = {}) => ({ auctionId: 'lot-1', tenantId: 'artist-a', slug: 'opera', title: 'Opera', state: 'upcoming', currency: 'EUR',
  startsAt: '2027-03-04T10:00:00.000Z', endsAt: '2027-03-04T11:00:00.000Z', maxEndsAt: '2027-03-05T11:00:00.000Z', startingAmount: 10000,
  minimumIncrementAmount: 1000, reserveAmount: null, reserveMet: false, currentAmount: null, leadingBidId: null, minimumNextBidAmount: 10000,
  bidCount: 0, cancelledBidCount: 0, winnerBidId: null, winningAmount: null, paymentRecorded: false, studioArtworkId: null, version: 1, ...extra });
const plain = value => JSON.parse(JSON.stringify(value));

test('a draft is a normal auction unless the artist marks it as a test: only then does "test" go to the server', () => {
  assert.equal('test' in termsOf(draft()), false, 'nothing about tests in a normal publication');
  assert.equal('test' in termsOf(draft({ test: false })), false);
  assert.equal(termsOf(draft({ test: true })).test, true);
  assert.equal(reviewRows(draft({ test: true }), NOW).some(r => r.field === 'test'), true);
  assert.equal(reviewRows(draft(), NOW).some(r => r.field === 'test'), false);
});

test('the test mark is kept in the local draft, and only as a boolean', () => {
  const store = memory();
  saveDraft(store, draft({ test: true }));
  assert.equal(loadDrafts(store)[0].test, true);
  saveDraft(store, draft());
  assert.equal('test' in loadDrafts(store)[0], false);
  store.setItem('repertica-auction-drafts-v1', JSON.stringify([{ ...draft({ test: 'yes' }), local: true, updatedAt: '2027-03-01T00:00:00.000Z' }]));
  assert.deepEqual(loadDrafts(store), [], 'a draft with a non-boolean mark is not trusted');
});

test('summary and terms: test is read as a boolean, false when the server does not send it', () => {
  assert.equal(parseAuction(summary()).test, false);
  assert.equal(parseAuction(summary({ test: true })).test, true);
  assert.throws(() => parseAuction(summary({ test: 'yes' })), /invalid_response/);
  const base = { rulesVersion: '2026-11-28', showClosedPublicly: true, artistEmail: 'studio@example.test', winner: { mode: 'contact_privately' } };
  assert.equal(parseTerms({ terms: base }).test, false);
  assert.equal(parseTerms({ terms: { ...base, test: true } }).test, true);
  assert.deepEqual(plain(parseRemoval({ auctionId: 'lot-1', removed: true, removedAt: '2027-03-05T10:00:00.000Z', idempotentReplay: false })),
    { auctionId: 'lot-1', removedAt: '2027-03-05T10:00:00.000Z' });
  for (const bad of [{ auctionId: 'lot-1', removed: false, removedAt: '2027-03-05T10:00:00.000Z' }, { auctionId: 'lot-1', removed: true, removedAt: 'today' }, null])
    assert.throws(() => parseRemoval(bad), /invalid_response/);
});

function recordingPort(answer) {
  const calls = [];
  return { calls, port: async request => { calls.push(request); return answer(request); } };
}

test('transport and manager: a fixed path, an empty body and a key; the server decides what may be removed', async () => {
  const { calls, port } = recordingPort(request => request.path.includes('lot-notest')
    ? { status: 409, body: { error: 'not_a_test_auction' } }
    : { status: 200, body: { auctionId: 'lot-1', removed: true, removedAt: '2027-03-05T10:00:00.000Z', idempotentReplay: false } });
  const transport = createArtistV1Transport(port, () => 'artist-a');
  await transport.postRemoval('lot-1', 'remove-0123456789abcdef');
  assert.deepEqual(calls.map(c => [c.method, c.path, c.body]), [['POST', '/api/artist/auctions/lot-1/removal', '{}']]);
  assert.equal(calls[0].headers['Idempotency-Key'], 'remove-0123456789abcdef');
  await assert.rejects(transport.postRemoval('../x', 'remove-0123456789abcdef'), /invalid_auction/);
  await assert.rejects(transport.postRemoval('lot-1', 'short'), /invalid_idempotency_key/);
  const manager = createAuctionManager(transport, () => true);
  assert.deepEqual({ ...(await manager.removeTestAuction('lot-1')) }, { ok: true, code: null, needsSignIn: false });
  assert.deepEqual({ ...(await manager.removeTestAuction('lot-notest')) }, { ok: false, code: 'not_a_test_auction', needsSignIn: false });
  await assert.rejects(manager.removeTestAuction('../x'), /invalid_auction/);
  await assert.rejects(createAuctionManager(transport, () => false).removeTestAuction('lot-1'), /offline/);
  const bad = createAuctionManager(createArtistV1Transport(recordingPort(() => ({ status: 200, body: { removed: 'maybe' } })).port, () => 'artist-a'), () => true);
  await assert.rejects(bad.removeTestAuction('lot-1'), /invalid_response/, 'an answer that is not the documented one never counts as done');
});
