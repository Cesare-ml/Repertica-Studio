/**
 * Client-side reading of the Auctions server responses, contract "artist-v1"
 * (Repertica-auctions docs/ARTIST_API_V1.md; fixtures in tests/fixtures/auctions-artist-v1 were captured from the
 * real server running with synthetic data).
 *
 * The server is the authority on bids, deadlines, cancellations and results. These parsers only check that
 * what arrives has the expected shape (explicit allowlist, strict UTC times, integer cents) so the interface
 * never shows invented or malformed values. Nothing here computes an official result.
 */
import { isAuctionCurrency, type AuctionCurrency } from './auction-currency';
import { auctionVideoUrl } from './auction-public-details';

export const AUCTION_CONTRACT_VERSION = 'artist-v1';
/**
 * Production switch, mirrored by ONLINE_ENABLED in src-tauri/src/auction_online.rs (the source of truth): the
 * interface reads the real availability from the native side. On since Auctions and the Repertica sign-in are live
 * (27 November 2026).
 */
export const AUCTION_API_CONNECTED = true;

export type AuctionState = 'upcoming' | 'live' | 'ended' | 'awarded' | 'not_awarded' | 'cancelled' | 'unknown';
const STATES: readonly string[] = ['upcoming', 'live', 'ended', 'awarded', 'not_awarded', 'cancelled'];

/** What may happen when the winner does not pay by the deadline. */
export type IfUnpaidChoice = 'second_bidder' | 'cancel_sale';
/** Payment terms chosen at publication (public choice). */
export interface PaymentTerms { readonly windowHours: number; readonly ifUnpaid: IfUnpaidChoice }
/**
 * Where the winner's payment stands, as recorded by the artist: 'none' (no winner), 'awaiting', 'overdue' (the deadline
 * passed: the artist decides) or 'paid'. `round` counts the winners in turn (1, 2, ...).
 */
export interface PaymentView extends PaymentTerms {
  readonly status: 'none' | 'awaiting' | 'overdue' | 'paid';
  readonly round: number;
  readonly dueAt: string | null;
  readonly paidAt: string | null;
}

export interface AuctionSummary {
  readonly auctionId: string;
  readonly tenantId: string;
  readonly currency: AuctionCurrency;
  readonly video?: { readonly youtubeId:string; readonly url:string };
  readonly publicVisibility: { readonly public:boolean; readonly removed:boolean } | null;
  readonly personalSite?: { readonly host: string; readonly alsoRepertica: boolean };
  readonly slug: string;
  readonly title: string;
  /** Omitted by servers that predate bilingual auction titles. */
  readonly titleEn?: string | null;
  readonly description: string;
  readonly closedWithoutAward: boolean;
  readonly closedAt: string | null;
  readonly state: AuctionState;
  readonly startsAt: string;
  /** Current close, including anti-sniping extensions already granted by the server. */
  readonly endsAt: string;
  /** Latest possible close if every extension is used. */
  readonly maxEndsAt: string;
  readonly startingAmount: number;
  readonly minimumIncrementAmount: number;
  readonly reserveAmount: number | null;
  readonly reserveMet: boolean;
  /** Server values, never recomputed locally. */
  readonly currentAmount: number | null;
  readonly leadingBidId: string | null;
  readonly minimumNextBidAmount: number;
  readonly bidCount: number;
  readonly cancelledBidCount: number;
  readonly winnerBidId: string | null;
  readonly winningAmount: number | null;
  readonly studioArtworkId: number | null;
  /** null means the server predates explicit legacy artwork associations. */
  readonly artworkReferenceBound: boolean | null;
  /** null means the server does not support explicit fictional-test declarations. */
  readonly fictionalTestDeclared: boolean | null;
  /** True only after the artist recorded that the winner paid. */
  readonly paymentRecorded: boolean;
  /** Null for auctions published without payment terms (and for servers that do not send it). */
  readonly payment: PaymentView | null;
  /** A test auction: not listed anywhere, reached only by its link; the artist can remove it. */
  readonly test: boolean;
  readonly version: number;
}

export interface AuctionBid {
  readonly bidId: string;
  readonly amount: number;
  readonly placedAt: string;
  /** Stable per auction (#1, #2…), never an identity. */
  readonly bidderLabel: string;
  /** Private: only for the authorised artist, never logged or shown publicly. The local archive retains the last
   * verified copy, including contacts, for offline use and backups. Null when the
   * server cannot decrypt the contact. */
  readonly bidderEmail: string | null;
  /** Name the bidder gave when verifying (private, like the e-mail). */
  readonly bidderName: string | null;
  readonly state: 'valid' | 'cancelled';
  readonly isLeading: boolean;
  readonly cancelledAt: string | null;
  /** One of CANCEL_REASONS. */
  readonly cancelReason: string | null;
  readonly cancelNote: string | null;
}

/** Reasons of Gestionale Opere for invalidating a bid (artist-v1). */
export const CANCEL_REASONS = Object.freeze(['suspected_abuse', 'obvious_test_or_troll', 'duplicate_or_technical_error',
  'participant_request_confirmed', 'other_admin_reason'] as const);
export type CancelReason = typeof CANCEL_REASONS[number];
export interface CancelRequest { readonly reason: CancelReason; readonly note?: string; readonly blockEmail?: boolean }

export type CancelOutcome = 'cancelled' | 'already_cancelled' | 'not_allowed' | 'contested';
export interface CancelResult { readonly bidId: string; readonly outcome: CancelOutcome; readonly reason: string | null }

const fail = (): never => { throw new Error('invalid_response'); };
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail();
const id = (value: unknown): string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : fail();
const text = (value: unknown, max: number, min = 1): string =>
  typeof value === 'string' && value.length >= min && value.length <= max ? value : fail();
const cents = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000 ? value : fail();
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fail();
const bool = (value: unknown): boolean => typeof value === 'boolean' ? value : fail();

export function utcInstant(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return fail();
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? value : fail();
}

/** null only when the field is explicitly null; a missing field is a malformed answer. */
const nullable = <T>(value: unknown, read: (v: unknown) => T): T | null => value === null ? null : read(value);

export function parseAuction(input: unknown): AuctionSummary {
  const o = record(input);
  const personal = o['personalSite'] === undefined ? undefined : record(o['personalSite']);
  if (personal && (typeof personal['host'] !== 'string' || personal['host'].length > 253
      || !/^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?)+$/.test(personal['host']))) fail();
  const state = typeof o['state'] === 'string' && STATES.includes(o['state']) ? o['state'] as AuctionState : 'unknown';
  const startsAt = utcInstant(o['startsAt']), endsAt = utcInstant(o['endsAt']), maxEndsAt = utcInstant(o['maxEndsAt']);
  if (Date.parse(endsAt) <= Date.parse(startsAt) || Date.parse(maxEndsAt) < Date.parse(endsAt)) fail();
  const currency = o['currency'];
  if (!isAuctionCurrency(currency)) fail();
  let video: {youtubeId:string;url:string} | undefined;
  if (o['video'] !== undefined && o['video'] !== null) {
    const raw = record(o['video']);
    if (typeof raw['youtubeId'] !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(raw['youtubeId']) || typeof raw['url'] !== 'string') fail();
    let url: string | null;
    try { url = auctionVideoUrl(raw['url'] as string); } catch { return fail(); }
    if (url !== `https://www.youtube.com/watch?v=${raw['youtubeId']}`) fail();
    video = {youtubeId:raw['youtubeId'] as string, url:url as string};
  }
  const visibility = o['publicVisibility'] == null ? null : record(o['publicVisibility']);
  const publicVisibility = visibility ? {public:bool(visibility['public']), removed:bool(visibility['removed'])} : null;
  if (publicVisibility?.public && publicVisibility.removed) fail();
  // When payment details are supplied they must agree with the recorded flag.
  const paymentRecorded = bool(o['paymentRecorded']);
  const payment = o['payment'] === undefined || o['payment'] === null ? null : parsePayment(o['payment']);
  if (payment && paymentRecorded !== (payment.status === 'paid')) fail();
  const studioArtworkId = nullable(o['studioArtworkId'], v =>
    typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail());
  return Object.freeze({
    auctionId: id(o['auctionId']), tenantId: id(o['tenantId']), slug: text(o['slug'], 100), title: text(o['title'], 160),
    ...(o['titleEn'] !== undefined ? { titleEn: nullable(o['titleEn'], v => text(v, 160)) } : {}),
    description: o['description'] === undefined ? '' : text(o['description'], 1500, 0),
    closedWithoutAward: o['closedWithoutAward'] === undefined ? false : bool(o['closedWithoutAward']),
    closedAt: o['closedAt'] === undefined ? null : utcInstant(o['closedAt']),
    ...(personal ? { personalSite: { host:personal['host'] as string, alsoRepertica:bool(personal['alsoRepertica']) } } : {}),
    state, startsAt, endsAt, maxEndsAt, currency: currency as AuctionCurrency, publicVisibility, ...(video ? {video} : {}),
    startingAmount: cents(o['startingAmount']), minimumIncrementAmount: cents(o['minimumIncrementAmount']),
    reserveAmount: nullable(o['reserveAmount'], cents), reserveMet: bool(o['reserveMet']),
    currentAmount: nullable(o['currentAmount'], cents), leadingBidId: nullable(o['leadingBidId'], id),
    minimumNextBidAmount: cents(o['minimumNextBidAmount']),
    bidCount: count(o['bidCount']), cancelledBidCount: count(o['cancelledBidCount']),
    winnerBidId: nullable(o['winnerBidId'], id), winningAmount: nullable(o['winningAmount'], cents),
    studioArtworkId, artworkReferenceBound: o['artworkReferenceBound'] == null ? null : bool(o['artworkReferenceBound']),
    fictionalTestDeclared: o['fictionalTestDeclared'] == null ? null : bool(o['fictionalTestDeclared']),
    paymentRecorded, payment, test: o['test'] === undefined ? false : bool(o['test']), version: count(o['version']),
  });
}

const PAYMENT_STATUSES: readonly string[] = ['none', 'awaiting', 'overdue', 'paid'];
export function parsePaymentTerms(input: unknown): PaymentTerms {
  const p = record(input);
  const windowHours = p['windowHours'], ifUnpaid = p['ifUnpaid'];
  if (typeof windowHours !== 'number' || !Number.isSafeInteger(windowHours) || windowHours < 24 || windowHours > 720) fail();
  if (ifUnpaid !== 'second_bidder' && ifUnpaid !== 'cancel_sale') fail();
  return Object.freeze({ windowHours: windowHours as number, ifUnpaid: ifUnpaid as IfUnpaidChoice });
}
function parsePayment(input: unknown): PaymentView {
  const p = record(input);
  const status = p['status'];
  if (typeof status !== 'string' || !PAYMENT_STATUSES.includes(status)) fail();
  const round = count(p['round']);
  if (round < 1) fail();
  const dueAt = nullable(p['dueAt'], utcInstant), paidAt = nullable(p['paidAt'], utcInstant);
  if ((status === 'none') !== (dueAt === null) || (status === 'paid') !== (paidAt !== null)) fail();
  return Object.freeze({ ...parsePaymentTerms(p), status: status as PaymentView['status'], round, dueAt, paidAt });
}

/** A link on the artist's public page (https only). */
export interface ProfileLink { readonly label: string; readonly url: string }
/** The artist's public page as the server has it (docs/ARTIST_API_V1.md, "Pagina artista"). Photos are set from the site. */
export interface ArtistProfile {
  readonly name: string;
  readonly slug: string;
  readonly published: boolean;
  readonly tagline: string | null;
  readonly city: string | null;
  readonly bioIt: string | null;
  readonly bioEn: string | null;
  readonly localizedProfile: boolean;
  readonly bioOriginal: string | null;
  readonly bioLanguage: string | null;
  readonly taglineLanguage: string | null;
  readonly bioEs: string | null; readonly bioFr: string | null;
  readonly taglineIt: string | null; readonly taglineEn: string | null; readonly taglineEs: string | null; readonly taglineFr: string | null;
  readonly emailLanguageOverride: string | null;
  readonly pendingReview: readonly string[];
  readonly videoUrl: string | null;
  readonly links: readonly ProfileLink[];
  readonly hasAvatar: boolean;
  readonly hasCover: boolean;
}

/** GET and POST /api/artist/profile. */
export function parseProfile(input: unknown): ArtistProfile {
  const o = record(input);
  if (!Array.isArray(o['links']) || o['links'].length > 10) fail();
  const links = (o['links'] as unknown[]).map(item => {
    const l = record(item);
    const url = text(l['url'], 300, 10);
    if (!/^https:\/\/[^\s]+$/.test(url)) fail();
    return Object.freeze({ label: text(l['label'], 40, 2), url });
  });
  const optionalText=(key:string,max:number,min=0):string|null => o[key] == null ? null : text(o[key],max,min);
  const pending=o['pendingReview'] ?? [];
  if (!Array.isArray(pending) || pending.length>8 || pending.some(value=>typeof value!=='string' || !/^(bio|tagline)(It|En|Es|Fr)$/.test(value))) fail();
  let videoUrl:string|null=null;
  if (o['video'] != null) {
    const video=record(o['video']);
    if (typeof video['url']!=='string' || typeof video['youtubeId']!=='string' || !/^[A-Za-z0-9_-]{11}$/.test(video['youtubeId'])) fail();
    try { videoUrl=auctionVideoUrl(video['url'] as string); } catch { return fail(); }
    if (videoUrl!==`https://www.youtube.com/watch?v=${video['youtubeId']}`) fail();
  }
  return Object.freeze({ name: text(o['name'], 160), slug: text(o['slug'], 100), published: bool(o['published']),
    tagline: nullable(o['tagline'], v => text(v, 120, 3)), city: nullable(o['city'], v => text(v, 80, 2)),
    bioIt: nullable(o['bioIt'], v => text(v, 2000, 10)), bioEn: nullable(o['bioEn'], v => text(v, 2000, 10)), links: Object.freeze(links),
    localizedProfile:Object.hasOwn(o,'bioOriginal'), bioOriginal:optionalText('bioOriginal',2000,10),
    bioLanguage:optionalText('bioLanguage',63), taglineLanguage:optionalText('taglineLanguage',63),
    bioEs:optionalText('bioEs',2000,10), bioFr:optionalText('bioFr',2000,10),
    taglineIt:optionalText('taglineIt',120,3), taglineEn:optionalText('taglineEn',120,3), taglineEs:optionalText('taglineEs',120,3), taglineFr:optionalText('taglineFr',120,3),
    emailLanguageOverride:optionalText('emailLanguageOverride',10), pendingReview:Object.freeze(pending as string[]), videoUrl,
    hasAvatar: o['avatar'] !== null && o['avatar'] !== undefined, hasCover: o['cover'] !== null && o['cover'] !== undefined });
}

/** POST /api/artist/auctions/:id/removal: a test auction removed from every page. */
export function parseRemoval(input: unknown): { readonly auctionId: string; readonly removedAt: string } {
  const o = record(input);
  if (o['removed'] !== true) fail();
  return Object.freeze({ auctionId: id(o['auctionId']), removedAt: utcInstant(o['removedAt']) });
}

/** What the server did with the artist's record of the winner's payment. */
export type PaymentResult = 'paid' | 'passed_to_next_bidder' | 'no_next_bidder' | 'sale_cancelled';
const PAYMENT_RESULTS: readonly string[] = ['paid', 'passed_to_next_bidder', 'no_next_bidder', 'sale_cancelled'];
/** POST /api/artist/auctions/:id/payment (201 first time, 200 idempotent replay). */
export function parsePaymentResult(input: unknown): { readonly outcome: PaymentResult; readonly auction: AuctionSummary } {
  const o = record(input);
  if (typeof o['outcome'] !== 'string' || !PAYMENT_RESULTS.includes(o['outcome'])) fail();
  utcInstant(o['actedAt']);
  return Object.freeze({ outcome: o['outcome'] as PaymentResult, auction: parseAuction(o['auction']) });
}

export function parseBid(input: unknown): AuctionBid {
  const o = record(input);
  const state = o['state'];
  if (state !== 'valid' && state !== 'cancelled') fail();
  const bidderEmail = nullable(o['bidderEmail'], v => {
    const email = text(v, 254, 3);
    return /^[^\s@]+@[^\s@]+$/.test(email) ? email : fail();
  });
  const cancelledAt = nullable(o['cancelledAt'], utcInstant);
  if ((state === 'cancelled') !== (cancelledAt !== null)) fail();
  const label = text(o['bidderLabel'], 8);
  if (!/^#\d{1,6}$/.test(label)) fail();
  return Object.freeze({
    bidId: id(o['bidId']), amount: cents(o['amount']), placedAt: utcInstant(o['placedAt']), bidderLabel: label, bidderEmail,
    bidderName: o['bidderName'] === undefined ? null : nullable(o['bidderName'], v => text(v, 80)),
    state: state as 'valid' | 'cancelled', isLeading: bool(o['isLeading']), cancelledAt,
    cancelReason: nullable(o['cancelReason'], v => text(v, 500)),
    cancelNote: o['cancelNote'] === undefined ? null : nullable(o['cancelNote'], v => text(v, 500)),
  });
}

/** One page of the private bid history; duplicates (replayed pages) collapse, order is by server time and, for equal
 * times, the order in which the server accepted the bids (a stable sort keeps the page order). */
export function parseBidPage(input: unknown): { bids: AuctionBid[]; nextCursor: string | null } {
  const o = record(input);
  if (!Array.isArray(o['items']) || o['items'].length > 500) fail();
  const seen = new Map<string, AuctionBid>();
  for (const item of o['items'] as unknown[]) { const bid = parseBid(item); seen.set(bid.bidId, bid); }
  const bids = [...seen.values()].sort((a, b) => a.placedAt.localeCompare(b.placedAt));
  return { bids, nextCursor: nullable(o['nextCursor'], v => text(v, 512)) };
}

/** Successful cancellation answer (201 first time, 200 idempotent replay). */
export function parseCancelResult(input: unknown): CancelResult {
  const o = record(input);
  if (o['outcome'] !== 'cancelled') fail();
  utcInstant(o['cancelledAt']);
  return Object.freeze({ bidId: id(o['bidId']), outcome: 'cancelled' as const, reason: null });
}

/** Refusals of the contract mapped to what the interface explains; anything else is not a cancel outcome. */
export function cancelOutcomeFromError(bidId: string, status: number, body: unknown): CancelResult | null {
  const code = body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)['error'] : undefined;
  if (status === 409 && code === 'bid_already_cancelled') return Object.freeze({ bidId, outcome: 'already_cancelled' as const, reason: null });
  if (status === 409 && code === 'auction_closed') return Object.freeze({ bidId, outcome: 'not_allowed' as const, reason: 'auction_closed' });
  if (status === 409 && code === 'auction_cancelled') return Object.freeze({ bidId, outcome: 'not_allowed' as const, reason: 'auction_cancelled' });
  if (status === 409 && code === 'block_unavailable') return Object.freeze({ bidId, outcome: 'not_allowed' as const, reason: 'block_unavailable' });
  if (status === 403) return Object.freeze({ bidId, outcome: 'not_allowed' as const, reason: 'tenant_access_denied' });
  return null;
}

export interface ArtistTenant { readonly id: string; readonly name: string; readonly role: string; readonly canPublish: boolean;
  readonly personalSite?: { readonly slug: string } }

/** GET /api/artist/tenants: the artist profiles the signed-in account manages. */
export function parseTenants(input: unknown): ArtistTenant[] {
  const o = record(input);
  if (!Array.isArray(o['tenants']) || o['tenants'].length > 100) fail();
  return (o['tenants'] as unknown[]).map(item => {
    const t = record(item);
    const role = t['role'];
    if (role !== 'owner' && role !== 'editor' && role !== 'viewer') fail();
    const tenantId = id(t['id']);
    const site = t['personalSite'] === undefined ? undefined : record(t['personalSite']);
    if (site && (typeof site['slug'] !== 'string' || site['slug'].length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(site['slug']))) fail();
    return Object.freeze({ id: tenantId, name: t['name'] === null ? tenantId : text(t['name'], 160), role: role as string,
      canPublish: bool(t['canPublish']), ...(site ? { personalSite: { slug: site['slug'] as string } } : {}) });
  });
}

/** A bidder who verified the e-mail for one auction. Private: for the authorised artist only, never stored on disk. */
export interface AuctionParticipant {
  readonly name: string | null;
  readonly email: string;
  readonly status: 'verified' | 'blocked';
  readonly validBidCount: number;
  readonly isLeading: boolean;
  /** When the bidder confirmed the code. */
  readonly verifiedAt: string | null;
}

/** GET /api/artist/auctions/:id/participants */
export function parseParticipants(input: unknown): { participants: AuctionParticipant[]; contactsAvailable: boolean } {
  const o = record(input);
  if (!Array.isArray(o['items']) || o['items'].length > 500) fail();
  const participants = (o['items'] as unknown[]).map(item => {
    const p = record(item);
    const status = p['status'];
    if (status !== 'verified' && status !== 'blocked') fail();
    const email = text(p['email'], 254, 3);
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) fail();
    return Object.freeze({ name: nullable(p['name'], v => text(v, 80)), email, status: status as 'verified' | 'blocked',
      validBidCount: count(p['validBidCount']), isLeading: bool(p['isLeading']), verifiedAt: nullable(p['verifiedAt'], utcInstant) });
  });
  return { participants, contactsAvailable: bool(o['contactsAvailable']) };
}

export type WinnerTerms = { readonly mode: 'contact_privately' } | { readonly mode: 'custom_email'; readonly subject: string; readonly body: string; readonly automatic?: boolean };
/** The terms an auction was published under (private, for the artist). */
export interface AuctionTermsView {
  readonly rulesVersion: string;
  readonly showClosedPublicly: boolean;
  readonly artistEmail: string;
  readonly winner: WinnerTerms;
  /** Null for auctions published without payment terms. */
  readonly payment: PaymentTerms | null;
  readonly test: boolean;
}

/** GET /api/artist/auctions/:id/terms: null when the server has no terms for the auction. */
export function parseTerms(input: unknown): AuctionTermsView | null {
  const o = record(input);
  if (o['terms'] === null) return null;
  const t = record(o['terms']), w = record(t['winner']);
  const winner: WinnerTerms = w['mode'] === 'custom_email'
    ? { mode: 'custom_email', subject: text(w['subject'], 300, 3), body: text(w['body'], 6000), ...(w['automatic'] !== undefined ? {automatic:bool(w['automatic'])} : {}) }
    : w['mode'] === 'contact_privately' ? { mode: 'contact_privately' } : fail();
  return Object.freeze({ rulesVersion: text(t['rulesVersion'], 40), showClosedPublicly: bool(t['showClosedPublicly']),
    artistEmail: text(t['artistEmail'], 254, 3), winner: Object.freeze(winner),
    payment: t['payment'] === undefined || t['payment'] === null ? null : parsePaymentTerms(t['payment']),
    test: t['test'] === undefined ? false : bool(t['test']) });
}

/** An address the artist blocked: the server returns only a hint ("a***@example.com"), never the address. */
export interface BlockedEmail { readonly id: string; readonly emailHint: string | null; readonly reason: string; readonly blockedAt: string }
export interface EmailPolicy {
  readonly blockedEmails: readonly BlockedEmail[];
  /** The platform's list of temporary-address domains: read only, the same for every artist. */
  readonly disposableDomains: { readonly count: number; readonly syncedAt: string | null };
}

/** GET /api/artist/email-policy?tenantId= */
export function parseEmailPolicy(input: unknown): EmailPolicy {
  const o = record(input);
  if (!Array.isArray(o['blockedEmails']) || o['blockedEmails'].length > 200) fail();
  const blockedEmails = (o['blockedEmails'] as unknown[]).map(item => {
    const b = record(item);
    const blockId = text(b['id'], 24, 24);
    if (!/^[a-f0-9]{24}$/.test(blockId)) fail();
    return Object.freeze({ id: blockId, emailHint: nullable(b['emailHint'], v => text(v, 260)), reason: text(b['reason'], 200),
      blockedAt: utcInstant(b['blockedAt']) });
  });
  const d = record(o['disposableDomains']);
  return Object.freeze({ blockedEmails, disposableDomains: Object.freeze({ count: count(d['count']), syncedAt: nullable(d['syncedAt'], utcInstant) }) });
}

/** The server's leading bid versus the history it returned. A mismatch is reported, never "fixed" locally. */
export function leadingConsistency(auction: AuctionSummary, bids: readonly AuctionBid[]): 'consistent' | 'mismatch' | 'unknown' {
  if (auction.leadingBidId === null) return bids.some(b => b.state === 'valid') ? 'mismatch' : 'consistent';
  const lead = bids.find(b => b.bidId === auction.leadingBidId);
  if (!lead) return 'unknown';
  return lead.state === 'valid' && lead.isLeading && (auction.currentAmount === null || auction.currentAmount === lead.amount)
    ? 'consistent' : 'mismatch';
}

/** Awarding is not a payment: the local archive never records a sale from an auction result by itself. */
export function resultNeedsExplicitSale(state: AuctionState): boolean {
  return state === 'awarded';
}

export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return at < 1 ? '***' : `${email[0]}***${email.slice(at)}`;
}
