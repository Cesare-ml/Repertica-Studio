// Payment deadline of the winner (Repertica-auctions docs/ARTIST_API_V1.md, "Termine di pagamento"): what the
// summary and the terms carry, and what the artist's "paid" / "unpaid" record sends and returns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuction, parseTerms, parsePaymentResult, parsePaymentTerms } from '../src/app/auction-contract.ts';
import { createArtistV1Transport } from '../src/app/auction-http-transport.ts';
import { createAuctionManager } from '../src/app/auction-manager.ts';

const summary = (extra = {}) => ({ auctionId: 'lot-1', tenantId: 'artist-a', slug: 'opera', title: 'Opera', state: 'awarded', currency: 'EUR',
  startsAt: '2027-03-04T10:00:00.000Z', endsAt: '2027-03-04T11:00:00.000Z', maxEndsAt: '2027-03-05T11:00:00.000Z', startingAmount: 10000,
  minimumIncrementAmount: 1000, reserveAmount: null, reserveMet: true, currentAmount: 13000, leadingBidId: 'bid-2', minimumNextBidAmount: 14000,
  bidCount: 2, cancelledBidCount: 0, winnerBidId: 'bid-2', winningAmount: 13000, paymentRecorded: false, studioArtworkId: null, version: 5, ...extra });
const payment = (extra = {}) => ({ windowHours: 72, ifUnpaid: 'second_bidder', status: 'awaiting', round: 1, dueAt: '2027-03-07T11:00:00.000Z', paidAt: null, ...extra });
const plain = value => JSON.parse(JSON.stringify(value));

test('summary: no payment terms is fine (older auctions and servers); with them the state is read and must agree with paymentRecorded', () => {
  const none = parseAuction(summary());
  assert.equal(none.payment, null);
  assert.equal(none.paymentRecorded, false);
  assert.equal(parseAuction(summary({ paymentRecorded: true })).payment, null, 'older summaries may omit payment details');
  const waiting = parseAuction(summary({ payment: payment() }));
  assert.deepEqual(plain(waiting.payment), payment());
  const overdue = parseAuction(summary({ payment: payment({ status: 'overdue' }) }));
  assert.equal(overdue.payment.status, 'overdue');
  const paid = parseAuction(summary({ paymentRecorded: true, payment: payment({ status: 'paid', paidAt: '2027-03-06T09:00:00.000Z' }) }));
  assert.equal(paid.paymentRecorded, true);
  assert.equal(paid.payment.paidAt, '2027-03-06T09:00:00.000Z');
  const noWinner = parseAuction(summary({ state: 'live', winnerBidId: null, winningAmount: null, payment: payment({ status: 'none', dueAt: null }) }));
  assert.equal(noWinner.payment.status, 'none');
  for (const bad of [
    summary({ paymentRecorded: true, payment: payment() }),                                // recorded while awaiting
    summary({ payment: payment({ status: 'paid', paidAt: '2027-03-06T09:00:00.000Z' }) }), // paid but not recorded
    summary({ paymentRecorded: 'yes' }),
    summary({ payment: payment({ status: 'refunded' }) }),
    summary({ payment: payment({ windowHours: 23 }) }), summary({ payment: payment({ windowHours: 721 }) }), summary({ payment: payment({ windowHours: 72.5 }) }),
    summary({ payment: payment({ ifUnpaid: 'refund' }) }),
    summary({ payment: payment({ round: 0 }) }),
    summary({ payment: payment({ dueAt: null }) }),                                        // awaiting needs a deadline
    summary({ payment: payment({ status: 'none' }) }),                                     // none must not carry one
    summary({ payment: payment({ status: 'paid', paidAt: null }) }),
    summary({ payment: payment({ dueAt: '2027-03-07' }) }),
  ]) assert.throws(() => parseAuction(bad), /invalid_response/, JSON.stringify(bad.payment));
});

test('terms: the payment choice is read, and is null for auctions published without it', () => {
  const base = { rulesVersion: '2026-11-28', showClosedPublicly: true, artistEmail: 'studio@example.test', winner: { mode: 'contact_privately' } };
  assert.equal(parseTerms({ terms: base }).payment, null);
  assert.deepEqual(plain(parseTerms({ terms: { ...base, payment: { windowHours: 168, ifUnpaid: 'cancel_sale' } } }).payment), { windowHours: 168, ifUnpaid: 'cancel_sale' });
  assert.deepEqual(plain(parsePaymentTerms({ windowHours: 24, ifUnpaid: 'second_bidder' })), { windowHours: 24, ifUnpaid: 'second_bidder' });
  for (const bad of [{ windowHours: 0, ifUnpaid: 'cancel_sale' }, { windowHours: 168, ifUnpaid: 'x' }, { windowHours: '168', ifUnpaid: 'cancel_sale' }, 'x'])
    assert.throws(() => parseTerms({ terms: { ...base, payment: bad } }), /invalid_response/);
});

test('payment answer: only the four documented outcomes, with the auction as it is now', () => {
  for (const outcome of ['paid', 'passed_to_next_bidder', 'no_next_bidder', 'sale_cancelled']) {
    const answer = parsePaymentResult({ outcome, actedAt: '2027-03-07T12:00:00.000Z', idempotentReplay: false, auction: summary() });
    assert.equal(answer.outcome, outcome);
    assert.equal(answer.auction.auctionId, 'lot-1');
  }
  for (const bad of [{ outcome: 'refunded', actedAt: '2027-03-07T12:00:00.000Z', auction: summary() }, { outcome: 'paid', actedAt: 'today', auction: summary() },
    { outcome: 'paid', actedAt: '2027-03-07T12:00:00.000Z' }, null, { outcome: 'paid', actedAt: '2027-03-07T12:00:00.000Z', auction: { ...summary(), currency: 'USD' } }])
    assert.throws(() => parsePaymentResult(bad), /invalid_response/);
});

function recordingPort(answer) {
  const calls = [];
  return { calls, port: async request => { calls.push(request); return answer(request); } };
}

test('transport: payment is bound to the reviewed winner and round and uses an idempotency key', async () => {
  const body = { outcome: 'paid', actedAt: '2027-03-07T12:00:00.000Z', idempotentReplay: false, auction: summary() };
  const { calls, port } = recordingPort(() => ({ status: 201, body }));
  const transport = createArtistV1Transport(port, () => 'artist-a');
  const answer = await transport.postPayment('lot-1', 'paid', 2, 'bid-2', 'pay-0123456789abcdef');
  assert.deepEqual(calls.map(c => [c.method, c.path, c.body]), [['POST', '/api/artist/auctions/lot-1/payment', JSON.stringify({ outcome: 'paid', expectedRound: 2, expectedWinnerBidId: 'bid-2' })]]);
  assert.equal(calls[0].headers['Idempotency-Key'], 'pay-0123456789abcdef');
  assert.equal(answer.status, 201);
  assert.deepEqual(plain(answer.body), plain(body));
  const refused = await createArtistV1Transport(recordingPort(() => ({ status: 409, body: { error: 'payment_not_due' } })).port, () => 'artist-a')
    .postPayment('lot-1', 'unpaid', 2, 'bid-2', 'pay-0123456789abcdef');
  assert.deepEqual([refused.status, refused.error, refused.body], [409, 'payment_not_due', undefined]);
  await assert.rejects(transport.postPayment('../x', 'paid', 2, 'bid-2', 'pay-0123456789abcdef'), /invalid_auction/);
  await assert.rejects(transport.postPayment('lot-1', 'refund', 2, 'bid-2', 'pay-0123456789abcdef'), /invalid_payment/);
  await assert.rejects(transport.postPayment('lot-1', 'paid', 2, 'bid-2', 'short'), /invalid_idempotency_key/);
  await assert.rejects(transport.postPayment('lot-1', 'paid', 0, 'bid-2', 'pay-0123456789abcdef'), /invalid_payment/);
  await assert.rejects(transport.postPayment('lot-1', 'paid', 2, '../bid', 'pay-0123456789abcdef'), /invalid_payment/);
});

test('manager: what the server did is returned with the auction as it is now; refusals and sign-in are reported, a bad answer never counts as done', async () => {
  const sent = [];
  const transport = { async postPayment(auctionId, outcome, round, winner, key) {
    sent.push([auctionId, outcome, round, winner, key]);
    if (auctionId === 'lot-signin') return { status: 401, error: 'sign_in_required' };
    if (auctionId === 'lot-early') return { status: 409, error: 'payment_not_due' };
    if (auctionId === 'lot-uncertain') return { status: 503, error: 'service_unavailable' };
    if (auctionId === 'lot-bad') return { status: 201, body: { outcome: 'who-knows' } };
    return { status: 201, body: { outcome: outcome === 'paid' ? 'paid' : 'passed_to_next_bidder', actedAt: '2027-03-07T12:00:00.000Z', idempotentReplay: false, auction: summary() } };
  } };
  const manager = createAuctionManager(transport, () => true);
  const current = (extra = {}) => parseAuction(summary({ payment: payment(), ...extra }));
  const paid = await manager.recordPayment(current(), 'paid');
  assert.deepEqual([paid.ok, paid.result, paid.code, paid.needsSignIn, paid.auction.auctionId], [true, 'paid', null, false, 'lot-1']);
  assert.deepEqual(sent[0].slice(0, 4), ['lot-1', 'paid', 1, 'bid-2']);
  assert.match(sent[0][4], /^pay-[0-9a-f]{36}$/);
  assert.equal((await manager.recordPayment(current(), 'unpaid')).result, 'passed_to_next_bidder');
  assert.notEqual(sent[0][4], sent[1][4], 'every record has its own key');
  const early = await manager.recordPayment(current({ auctionId: 'lot-early' }), 'unpaid');
  assert.deepEqual([early.ok, early.code, early.result, early.auction], [false, 'payment_not_due', null, null]);
  assert.equal((await manager.recordPayment(current({ auctionId: 'lot-signin' }), 'paid')).needsSignIn, true);
  await assert.rejects(manager.recordPayment(current({ auctionId: 'lot-uncertain' }), 'paid'), /payment_unconfirmed/);
  await assert.rejects(manager.recordPayment(current({ auctionId: 'lot-bad' }), 'paid'), /invalid_response/);
  await assert.rejects(manager.recordPayment({ ...current(), auctionId: '../x' }, 'paid'), /invalid_payment/);
  await assert.rejects(manager.recordPayment({ ...current(), winnerBidId: null }, 'paid'), /invalid_payment/);
  await assert.rejects(manager.recordPayment(current(), 'refund'), /invalid_payment/);
  await assert.rejects(createAuctionManager(transport, () => false).recordPayment(current(), 'paid'), /offline/);
});
