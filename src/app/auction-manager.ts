/**
 * Orchestration of publication and bid cancellation over an abstract transport.
 *
 * The contract is "artist-v1" (Repertica-auctions docs/ARTIST_API_V1.md); auction-http-transport.ts maps it over
 * the native port of auction-native.ts. This module never reports success from a transport answer alone; the
 * outcome is decided by re-reading the server state, and a failed re-read leaves the operation "pending
 * confirmation". Tests load it through tests/ts-resolve.mjs (extensionless imports, as the Angular build needs).
 */
import { parseAuction, parseBidPage, parseEmailPolicy, parseParticipants, parsePaymentResult, parseProfile, parseRemoval, parseTerms, type ArtistProfile, type PaymentResult, type AuctionBid, type AuctionParticipant,
  type AuctionSummary, type AuctionTermsView, type CancelResult, CANCEL_REASONS, type CancelRequest, type EmailPolicy } from './auction-contract';
import { newIdempotencyKey } from './auction-publications';
import { afterTransport, beginOperation, confirmCancellation, publicationConfirmation, retry, type Operation } from './auction-operations';
import type { PreparedPreview } from './auction-preview';
import { auctionVideoUrl } from './auction-public-details';

export interface AuctionTransport {
  /** Throws (or rejects) when the response is lost. */
  publish(body: string, idempotencyKey: string): Promise<{ status: number; error?: string | null }>;
  listAuctions(): Promise<unknown>;
  listBids(auctionId: string, cursor: string | null): Promise<unknown>;
  /** `body` is the contract answer already mapped by the transport (see auction-http-transport.ts). */
  cancelBid(auctionId: string, bidId: string, request: CancelRequest, idempotencyKey: string): Promise<{ status: number; body?: CancelResult }>;
  /** Private management of one auction and of the artist's e-mail blocks (artist-v1, "Gestione completa"). */
  getParticipants(auctionId: string): Promise<unknown>;
  getTerms(auctionId: string): Promise<unknown>;
  getEmailPolicy(): Promise<unknown>;
  blockEmail(email: string, reason: string | null, idempotencyKey: string): Promise<{ status: number; error?: string | null }>;
  unblockEmail(blockId: string, idempotencyKey: string): Promise<{ status: number; error?: string | null }>;
  /** The artist's public page (artist-v1, "Pagina artista"). */
  getProfile(): Promise<unknown>;
  postProfile(fields: ProfileFields, idempotencyKey: string, context?:{nativeRevision:number;accountBinding:string}): Promise<{ status: number; error?: string | null; body?: unknown }>;
  /** Removes a test auction from every page (artist-v1, "Aste di test"). */
  postRemoval(auctionId: string, idempotencyKey: string): Promise<{ status: number; error?: string | null; body?: unknown }>;
  /** The artist records whether the winner paid (artist-v1, "Termine di pagamento"). */
  postPayment(auctionId: string, outcome: 'paid' | 'unpaid', expectedRound: number, expectedWinnerBidId: string, idempotencyKey: string): Promise<{ status: number; error?: string | null; body?: unknown }>;
}

/** What the server answered to a block or an unblock; the caller reloads the list to show the real state. */
export interface PolicyOutcome {
  readonly ok: boolean;
  readonly code: string | null;
  /** The session is missing or expired: sign in, then try again. */
  readonly needsSignIn: boolean;
}

/** What the artist can write on the public page; empty text clears a field. Photos are set from the site. */
export interface ProfileFields {
  readonly tagline?: string | null; readonly city?: string | null;
  readonly bioIt?: string | null; readonly bioEn?: string | null; readonly bioEs?: string | null; readonly bioFr?: string | null;
  readonly bioOriginal?: string | null; readonly bioLanguage?: string | null; readonly taglineLanguage?: string | null;
  readonly taglineIt?: string | null; readonly taglineEn?: string | null; readonly taglineEs?: string | null; readonly taglineFr?: string | null;
  readonly emailLanguage?: string | null; readonly videoUrl?: string | null;
  readonly reviewedTranslations?: readonly string[];
  readonly links?: readonly { label: string; url: string }[];
}

/** The server's answer to a payment record: what it did and the auction as it is now. */
export interface PaymentRecord extends PolicyOutcome {
  readonly result: PaymentResult | null;
  readonly auction: AuctionSummary | null;
}

const CANCEL_OUTCOMES: readonly string[] = ['cancelled', 'already_cancelled', 'not_allowed', 'contested'];
function cancelAnswer(value: unknown, bidId: string): CancelResult | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<CancelResult>;
  return v.bidId === bidId && typeof v.outcome === 'string' && CANCEL_OUTCOMES.includes(v.outcome) ? v as CancelResult : null;
}

export interface OperationOutcome {
  readonly operation: Operation;
  /** The request was refused because the session is missing or expired: sign in, then retry with the same key. */
  readonly needsSignIn: boolean;
}

export interface PublicationOutcome extends OperationOutcome {
  /** The same server record that confirmed the publication, or null until confirmed. */
  readonly auction: AuctionSummary | null;
}

const MAX_PAGES = 40;

export interface AuctionManager {
  loadAuctions(): Promise<AuctionSummary[]>;
  loadBids(auctionId: string): Promise<AuctionBid[]>;
  publish(prepared: PreparedPreview, previous?: Operation): Promise<PublicationOutcome>;
  cancelBid(auctionId: string, bidId: string, request: CancelRequest, idempotencyKey: string,
    previous?: Operation): Promise<{ outcome: OperationOutcome; bids: AuctionBid[] | null }>;
  loadParticipants(auctionId: string): Promise<{ participants: AuctionParticipant[]; contactsAvailable: boolean }>;
  loadTerms(auctionId: string): Promise<AuctionTermsView | null>;
  loadEmailPolicy(): Promise<EmailPolicy>;
  blockEmail(email: string, reason: string | null): Promise<PolicyOutcome>;
  unblockEmail(blockId: string): Promise<PolicyOutcome>;
  loadProfile(): Promise<ArtistProfile>;
  /** Saves the page; the answer is the profile as the server now has it. */
  saveProfile(fields: ProfileFields, context?:{nativeRevision:number;accountBinding:string}): Promise<{ readonly ok: boolean; readonly code: string | null; readonly needsSignIn: boolean; readonly profile: ArtistProfile | null }>;
  /** Removes a test auction for good from every page; only test auctions (the server refuses any other). */
  removeTestAuction(auctionId: string): Promise<PolicyOutcome>;
  /** Records that the winner paid, or that they did not after the deadline (the server applies the choice made at publication). */
  recordPayment(auction: AuctionSummary, outcome: 'paid' | 'unpaid'): Promise<PaymentRecord>;
}

export function createAuctionManager(transport: AuctionTransport, isOnline: () => boolean): AuctionManager {
  const requireOnline = (): void => { if (!isOnline()) throw new Error('offline'); };

  async function loadAuctions(): Promise<AuctionSummary[]> {
    requireOnline();
    const raw = await transport.listAuctions() as { items?: unknown };
    if (!raw || !Array.isArray(raw.items)) throw new Error('invalid_response');
    return raw.items.map(parseAuction);
  }

  /** The complete private history, read page by page; the app can retain a dated local copy. */
  async function loadBids(auctionId: string): Promise<AuctionBid[]> {
    requireOnline();
    const all = new Map<string, AuctionBid>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { bids, nextCursor } = parseBidPage(await transport.listBids(auctionId, cursor));
      for (const bid of bids) all.set(bid.bidId, bid);
      if (nextCursor === null) {
        // The server lists bids in the order it accepted them; a stable sort keeps that order for equal times.
        return [...all.values()].sort((a, b) => a.placedAt.localeCompare(b.placedAt));
      }
      if (nextCursor === cursor) throw new Error('invalid_response');
      cursor = nextCursor;
    }
    throw new Error('too_many_pages');
  }

  /** Publication of an already reviewed request. Pass the same `prepared` again to retry. */
  async function publish(prepared: PreparedPreview, previous?: Operation): Promise<PublicationOutcome> {
    requireOnline();
    // The site chooses the page address, so a publication is recognised by the auction id the request carries.
    const auctionId = (JSON.parse(prepared.body) as { auction: { id: string } }).auction.id;
    if (previous && (previous.body !== prepared.body || previous.idempotencyKey !== prepared.idempotencyKey)) {
      throw new Error('request_changed');
    }
    let op = previous ? retry(previous) : beginOperation('publish', auctionId, prepared.idempotencyKey, prepared.body);
    let status = 0;
    try {
      const answer = await transport.publish(prepared.body, prepared.idempotencyKey);
      status = answer.status;
      op = afterTransport(op, { kind: 'response', status, error: answer.error ?? null });
    } catch { op = afterTransport(op, { kind: 'lost' }); }
    let auction: AuctionSummary | null = null;
    if (op.state === 'pending_confirmation') {
      try {
        const confirmed = publicationConfirmation(op, await loadAuctions());
        op = confirmed.operation;
        auction = confirmed.auction;
      } catch { /* stays pending */ }
    }
    return { operation: op, auction, needsSignIn: status === 401 };
  }

  /** Cancellation of a suspect bid; the history is reloaded to learn the official outcome. */
  async function cancelBid(auctionId: string, bidId: string, request: CancelRequest, idempotencyKey: string,
    previous?: Operation): Promise<{ outcome: OperationOutcome; bids: AuctionBid[] | null }> {
    requireOnline();
    // Gestionale Opere: one of five reasons, an optional private note of up to 500 characters, an optional block.
    const note = typeof request?.note === 'string' ? request.note.trim() : '';
    if (!request || !(CANCEL_REASONS as readonly string[]).includes(request.reason) || note.length > 500
      || (request.blockEmail !== undefined && typeof request.blockEmail !== 'boolean')) throw new Error('invalid_reason');
    const sent: CancelRequest = { reason: request.reason, ...(note ? { note } : {}), ...(request.blockEmail ? { blockEmail: true } : {}) };
    const body = JSON.stringify({ auctionId, bidId, ...sent });
    if (previous && previous.body !== body) throw new Error('request_changed');
    let op = previous ? retry(previous) : beginOperation('cancel_bid', bidId, idempotencyKey, body);
    let answer: CancelResult | null = null;
    let status = 0;
    try {
      const response = await transport.cancelBid(auctionId, bidId, sent, idempotencyKey);
      status = response.status;
      op = afterTransport(op, { kind: 'response', status });
      answer = cancelAnswer(response.body, bidId);
      // Already cancelled (e.g. by an earlier attempt whose answer was lost): the server history decides.
      if (answer?.outcome === 'already_cancelled') op = Object.freeze({ ...op, state: 'pending_confirmation' as const, reason: null });
    } catch { op = afterTransport(op, { kind: 'lost' }); }
    let bids: AuctionBid[] | null = null;
    try { bids = await loadBids(auctionId); } catch { bids = null; }
    if (bids !== null && op.state !== 'rejected') op = confirmCancellation(op, bids, answer);
    else if (op.state === 'rejected' && answer && answer.reason) op = Object.freeze({ ...op, reason: answer.reason });
    return { outcome: { operation: op, needsSignIn: status === 401 }, bids };
  }

  async function loadParticipants(auctionId: string) {
    requireOnline();
    return parseParticipants(await transport.getParticipants(auctionId));
  }
  async function loadTerms(auctionId: string) {
    requireOnline();
    return parseTerms(await transport.getTerms(auctionId));
  }
  async function loadEmailPolicy() {
    requireOnline();
    return parseEmailPolicy(await transport.getEmailPolicy());
  }

  function policyOutcome(status: number, error: string | null | undefined): PolicyOutcome {
    return Object.freeze({ ok: status === 200 || status === 201, needsSignIn: status === 401,
      code: status === 200 || status === 201 ? null : error ?? `http_${status}` });
  }
  // Blocking is idempotent on the server, and the caller reloads the list afterwards: no journal is needed.
  async function blockEmail(email: string, reason: string | null): Promise<PolicyOutcome> {
    requireOnline();
    const address = typeof email === 'string' ? email.trim() : '';
    if (address.length < 3 || address.length > 254 || !/^[^\s@,;]+@[^\s@,;]+$/.test(address)) throw new Error('invalid_email');
    const note = typeof reason === 'string' ? reason.trim() : '';
    if (note.length > 200 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(note)) throw new Error('invalid_reason');
    const answer = await transport.blockEmail(address, note || null, newIdempotencyKey().replace(/^pub-/, 'block-'));
    return policyOutcome(answer.status, answer.error);
  }
  async function unblockEmail(blockId: string): Promise<PolicyOutcome> {
    requireOnline();
    if (!/^[a-f0-9]{24}$/.test(blockId)) throw new Error('invalid_response');
    const answer = await transport.unblockEmail(blockId, newIdempotencyKey().replace(/^pub-/, 'unblock-'));
    return policyOutcome(answer.status, answer.error);
  }

  async function loadProfile(): Promise<ArtistProfile> {
    requireOnline();
    return parseProfile(await transport.getProfile());
  }
  // The same limits as the server, so that a refusal is explained before anything is sent.
  function cleanProfile(fields: ProfileFields): ProfileFields {
    const one = (value: string | null, min: number, max: number): string | null => {
      const t = (value ?? '').replace(/\s+/g, ' ').trim();
      if (!t) return null;
      if (t.length < min || t.length > max || /[<>]/.test(t)) throw new Error('invalid_profile');
      return t;
    };
    const many = (value: string | null): string | null => {
      const t = (value ?? '').replace(/\r\n?/g, '\n').trim();
      if (!t) return null;
      if (t.length < 10 || t.length > 2000 || /[\u0000-\u0008\u000b-\u001f\u007f<>]/.test(t)) throw new Error('invalid_profile');
      return t;
    };
    const result:Record<string,unknown> = {};
    for (const key of ['tagline','taglineIt','taglineEn','taglineEs','taglineFr'] as const)
      if (fields[key] !== undefined) result[key]=one(fields[key] ?? null,3,120);
    if (fields.city !== undefined) result['city']=one(fields.city ?? null,2,80);
    for (const key of ['bioIt','bioEn','bioEs','bioFr','bioOriginal'] as const)
      if (fields[key] !== undefined) result[key]=many(fields[key] ?? null);
    for (const key of ['bioLanguage','taglineLanguage','emailLanguage'] as const) if (fields[key] !== undefined) {
      const value=fields[key] || null;
      if (value && !['it','en','es','fr'].includes(value)) throw new Error('invalid_profile');
      result[key]=value;
    }
    if (fields.videoUrl !== undefined) result['videoUrl']=auctionVideoUrl(fields.videoUrl ?? '');
    if (fields.reviewedTranslations !== undefined) {
      const reviewed=fields.reviewedTranslations;
      if (!Array.isArray(reviewed) || reviewed.length>8 || reviewed.some(key=>!/^(bio|tagline)(It|En|Es|Fr)$/.test(key))) throw new Error('invalid_profile');
      result['reviewedTranslations']=[...new Set(reviewed)];
    }
    if (fields.links !== undefined) {
      const links = fields.links.map(l => ({ label: (l.label ?? '').trim(), url: (l.url ?? '').trim() })).filter(l => l.label || l.url);
      if (links.length > 10 || new Set(links.map(l => l.url)).size !== links.length) throw new Error('invalid_profile');
      for (const l of links) {
        if (l.label.length < 2 || l.label.length > 40 || l.url.length > 300 || !/^https:\/\/[^\s@/]+\.[^\s@/]+/.test(l.url) || /[\s]/.test(l.url)) throw new Error('invalid_profile');
      }
      result['links']=links;
    }
    return result as ProfileFields;
  }
  async function saveProfile(fields: ProfileFields, context?:{nativeRevision:number;accountBinding:string}) {
    requireOnline();
    const clean = cleanProfile(fields);
    const answer = await transport.postProfile(clean, newIdempotencyKey().replace(/^pub-/, 'profile-'),context);
    if (answer.status >= 500 || answer.status === 408 || answer.status === 429) throw new Error('profile_change_unconfirmed');
    const base = policyOutcome(answer.status, answer.error);
    return Object.freeze({ ok: base.ok, code: base.code, needsSignIn: base.needsSignIn, profile: base.ok ? parseProfile(answer.body) : null });
  }

  // Idempotent on the server; the caller reloads the list, where a removed auction no longer appears.
  async function removeTestAuction(auctionId: string): Promise<PolicyOutcome> {
    requireOnline();
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(auctionId)) throw new Error('invalid_auction');
    const answer = await transport.postRemoval(auctionId, newIdempotencyKey().replace(/^pub-/, 'remove-'));
    if (answer.status === 200) parseRemoval(answer.body);
    return policyOutcome(answer.status, answer.error);
  }

  // Not queued or retried by the app: a lost answer is cleared by reloading the auction, whose state says what happened.
  async function recordPayment(auction: AuctionSummary, outcome: 'paid' | 'unpaid'): Promise<PaymentRecord> {
    requireOnline();
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(auction.auctionId) || !auction.payment || !auction.winnerBidId
        || !/^[A-Za-z0-9_-]{1,100}$/.test(auction.winnerBidId) || !Number.isSafeInteger(auction.payment.round)
        || auction.payment.round < 1 || (outcome !== 'paid' && outcome !== 'unpaid')) throw new Error('invalid_payment');
    const answer = await transport.postPayment(auction.auctionId, outcome, auction.payment.round, auction.winnerBidId,
      newIdempotencyKey().replace(/^pub-/, 'pay-'));
    // A server error may arrive after the write; force the caller to reconcile before another action.
    if (answer.status >= 500) throw new Error('payment_unconfirmed');
    const base = policyOutcome(answer.status, answer.error);
    if (!base.ok) return Object.freeze({ ...base, result: null, auction: null });
    const parsed = parsePaymentResult(answer.body);
    return Object.freeze({ ...base, result: parsed.outcome, auction: parsed.auction });
  }

  return { loadAuctions, loadBids, publish, cancelBid, loadParticipants, loadTerms, loadEmailPolicy, blockEmail, unblockEmail, recordPayment, removeTestAuction, loadProfile, saveProfile };
}
