import { WINNER_BODY_MAX, WINNER_BODY_MIN, WINNER_MODES, WINNER_SUBJECT_MAX, type WinnerMode } from './auction-winner-email';
import { validateAuctionArtworkIdentity } from './auction-artwork-identity';
import { isAuctionCurrency, type AuctionCurrency } from './auction-currency';
import { auctionVideoUrl, deliveryTerms, type DeliveryDraft } from './auction-public-details';
import { publicAuctionTranslations, type AuctionTranslationsDraft } from './auction-translations';

/** Payment policy used by published auctions. */
export type IfUnpaid = 'second_bidder' | 'cancel_sale';
export const IF_UNPAID: readonly IfUnpaid[] = ['second_bidder', 'cancel_sale'];
export const PAYMENT_DAYS_MIN = 1;
export const PAYMENT_DAYS_MAX = 30;
export const PAYMENT_DAYS_DEFAULT = 7;
/** The chosen public destinations; a personal site is separately authorized by the server. */
export type AuctionDestination = 'personal' | 'auctions' | 'both';
export const AUCTION_DESTINATIONS: readonly AuctionDestination[] = ['personal', 'auctions', 'both'];

/**
 * Offline-only boundary for one explicitly selected artwork. No transport or credentials.
 * The page address is not part of it: the site derives it from the public title.
 */
export interface AuctionDraft {
  readonly artworkId: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  startingAmount: number | null;
  minimumIncrementAmount: number | null;
  /** Older drafts do not have a currency and remain denominated in euros. */
  currency?: AuctionCurrency;
  videoUrl?: string;
  delivery?: DeliveryDraft;
  localized?: AuctionTranslationsDraft;
  /** Optional reserve price in cents (Gestionale Opere). */
  reserveAmount?: number | null;
  /** The artist's e-mail: it receives the winner's details, and the replies to the custom winner e-mail. */
  artistEmail?: string;
  artistLocale?: 'it' | 'en' | 'es' | 'fr';
  /** How the winner is reached after closing (owner decision, 27 November 2026). */
  winnerMode?: WinnerMode;
  winnerAutomatic?: boolean;
  winnerSubject?: string;
  winnerBody?: string;
  paymentDays?: number | null;
  ifUnpaid?: IfUnpaid;
  test?: boolean;
  /** Absent in older drafts: keep their previous site / alsoRepertica behavior. */
  destination?: AuctionDestination;
  alsoRepertica?: boolean;
}

export function auctionDestination(draft: Pick<AuctionDraft, 'destination' | 'alsoRepertica'>, hasPersonalSite: boolean): AuctionDestination {
  if (draft.destination !== undefined) {
    if (!AUCTION_DESTINATIONS.includes(draft.destination)) throw new Error('invalid_destination');
    return draft.destination;
  }
  return hasPersonalSite ? (draft.alsoRepertica === true ? 'both' : 'personal') : 'auctions';
}

export function destinationSite(destination: AuctionDestination, slug: string | null): { slug: string; alsoRepertica: boolean } | undefined {
  if (!AUCTION_DESTINATIONS.includes(destination)) throw new Error('invalid_destination');
  if (destination === 'auctions') return undefined;
  if (!slug) throw new Error('personal_site_unavailable');
  return { slug, alsoRepertica: destination === 'both' };
}

/** Test auctions must not be linked to a personal-site channel on the server. */
export function validateTestChannel(draft: Pick<AuctionDraft, 'test'>, personalSite: unknown): void {
  if (draft.test === true && personalSite) throw new Error('test_personal_site_unavailable');
}

/** Use only the capability that was reviewed for the current authenticated profile. */
export function publicationChannel(target: { destination: AuctionDestination; siteSlug: string | null } | null | undefined,
  grantedSite: string | null): { slug: string; alsoRepertica: boolean } | undefined {
  if (!target || target.siteSlug !== grantedSite) throw new Error('tenant_changed');
  return destinationSite(target.destination, target.siteSlug);
}

export function destinationLabel(destination: AuctionDestination): string {
  switch (destination) {
    case 'personal': return 'Solo sito personale';
    case 'auctions': return 'Solo Repertica Auctions';
    case 'both': return 'Sito personale e Repertica Auctions';
    default: throw new Error('invalid_destination');
  }
}

/** Public artwork details shown on the auction page (Gestionale Opere), taken from the archive. */
export interface PublicArtwork {
  readonly year: number | null;
  readonly technique: string | null;
  readonly support: string | null;
  readonly widthCm: number | null;
  readonly heightCm: number | null;
  readonly depthCm: number | null;
}

/** Only these archive fields become public; text that the server would refuse is left out. */
export function publicArtworkFrom(artwork: { year?: string | null; technique?: string | null; support?: string | null;
  width_cm?: number | null; height_cm?: number | null; depth_cm?: number | null } | null | undefined): PublicArtwork | null {
  if (!artwork) return null;
  const text = (v: string | null | undefined) => {
    const t = typeof v === 'string' ? v.trim() : '';
    return t.length >= 2 && t.length <= 120 && !/[\u0000-\u001f\u007f<>]/.test(t) ? t : null;
  };
  const cm = (v: number | null | undefined) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100_000 ? Math.round(v * 100) / 100 : null;
  const year = typeof artwork.year === 'string' && /^\d{4}$/.test(artwork.year.trim()) ? Number(artwork.year.trim()) : null;
  return { year: year !== null && year >= 1000 && year <= 2200 ? year : null, technique: text(artwork.technique),
    support: text(artwork.support), widthCm: cm(artwork.width_cm), heightCm: cm(artwork.height_cm), depthCm: cm(artwork.depth_cm) };
}

/** What goes with the publication besides the draft: the staged main image and the public artwork details. */
export const MAX_AUCTION_GALLERY = 20;
export interface PublicationMedia {
  readonly mainImageId: string;
  readonly galleryImageIds?: readonly string[];
  readonly artwork: PublicArtwork | null;
  readonly titleEn?: string | null;
}

export function publicAuctionTitleEn(value: string | null | undefined): string | null {
  const title = value?.trim() || null;
  if (title && (title.length > 160 || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(title))) {
    throw new Error('invalid_english_title');
  }
  return title;
}

export interface PreparedPreview {
  readonly artworkId: string;
  /** Server auction id, derived from the idempotency key so that every retry names the same auction. */
  readonly auctionId: string;
  readonly idempotencyKey: string;
  /** Exact body of POST /api/artist/publications (contract artist-v1). */
  readonly body: string;
}

// Private archive description, location, images, prices and buyer information are not defaults.
export function newAuctionDraft(artwork: { id: string; title: string; status: string }): AuctionDraft {
  if (!artwork.id || artwork.status !== 'available') throw new Error('artwork_not_available');
  return { artworkId: artwork.id, title: artwork.title, description: '',
    startsAt: '', endsAt: '', startingAmount: null, minimumIncrementAmount: null, reserveAmount: null, currency: 'EUR',
    artistEmail: '', winnerMode: 'contact_privately', winnerSubject: '', winnerBody: '',
    paymentDays: PAYMENT_DAYS_DEFAULT, ifUnpaid: 'second_bidder' };
}

function utc(value: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error('invalid_schedule');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) throw new Error('invalid_schedule');
  return time;
}

function cents(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 1_000_000_000) {
    throw new Error('invalid_amount');
  }
  return value;
}

const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** How the winner is reached, validated exactly as the server does (contract artist-v1, "terms"). */
export function winnerTerms(draft: AuctionDraft) {
  const email = (draft.artistEmail ?? '').trim();
  if (email.length > 254 || !ADDRESS.test(email)) throw new Error('invalid_artist_email');
  const locale = draft.artistLocale;
  if (locale !== undefined && !['it','en','es','fr'].includes(locale)) throw new Error('invalid_terms');
  const common = {artistEmail:email.toLowerCase(), ...(locale ? {artistLocale:locale} : {})};
  const mode = draft.winnerMode ?? 'contact_privately';
  if (!WINNER_MODES.includes(mode)) throw new Error('invalid_terms');
  if (mode === 'contact_privately') return { ...common, winner: { mode } };
  if (draft.winnerAutomatic === true) return { ...common, winner: {mode, automatic:true} };
  const subject = (draft.winnerSubject ?? '').trim();
  if (subject.length < 3 || subject.length > WINNER_SUBJECT_MAX || /[\u0000-\u001f\u007f]/.test(subject)) throw new Error('invalid_winner_subject');
  const body = (draft.winnerBody ?? '').replace(/\r\n?/g, '\n').trim();
  if (body.length < WINNER_BODY_MIN || body.length > WINNER_BODY_MAX || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(body)) {
    throw new Error('invalid_winner_body');
  }
  return { ...common, winner: { mode, subject, body } };
}

/** Whole payment days and the outcome when the winner does not pay. */
export function paymentTerms(draft: AuctionDraft): { windowHours: number; ifUnpaid: IfUnpaid } {
  const days = draft.paymentDays === undefined ? PAYMENT_DAYS_DEFAULT : draft.paymentDays;
  if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < PAYMENT_DAYS_MIN || days > PAYMENT_DAYS_MAX) throw new Error('invalid_payment_days');
  const ifUnpaid = draft.ifUnpaid ?? 'second_bidder';
  if (!IF_UNPAID.includes(ifUnpaid)) throw new Error('invalid_if_unpaid');
  return { windowHours: days * 24, ifUnpaid };
}

/** Call only after the user reviews the public fields and chooses a tenant.
 * Persist the returned body + key before attempting a request; retries must reuse both.
 * A changed payload is a new attempt, not a retry. Never queue automatic publication.
 */
export function preparePreview(draft: AuctionDraft, tenantId: string, idempotencyKey: string,
  now: number = Date.now(), media?: PublicationMedia, personalSite?: { slug: string; alsoRepertica: boolean },
  identity?: {localId:string;onlineId:string|null}): PreparedPreview {
  validateTestChannel(draft, personalSite);
  if (!draft.artworkId) throw new Error('artwork_not_selected');
  if (identity) validateAuctionArtworkIdentity(identity,draft.artworkId);
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(tenantId)) throw new Error('invalid_tenant');
  if (!/^[A-Za-z0-9_-]{16,96}$/.test(idempotencyKey)) throw new Error('invalid_idempotency_key');
  if (personalSite && (typeof personalSite.slug !== 'string' || personalSite.slug.length > 100
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(personalSite.slug) || typeof personalSite.alsoRepertica !== 'boolean')) throw new Error('invalid_personal_site');
  if (draft.title.trim().length < 3 || draft.title.length > 160) throw new Error('invalid_title');
  if (draft.description.length > 1500) throw new Error('invalid_description');
  const start = utc(draft.startsAt), end = utc(draft.endsAt);
  if (!Number.isFinite(now) || start < now || end <= start || end - start > 7 * 86_400_000) {
    throw new Error('invalid_schedule');
  }
  const startingAmount = cents(draft.startingAmount);
  const currency = draft.currency ?? 'EUR';
  if (!isAuctionCurrency(currency)) throw new Error('invalid_auction_currency');
  const reserve = draft.reserveAmount === null || draft.reserveAmount === undefined ? null : cents(draft.reserveAmount);
  const terms = { ...winnerTerms(draft), payment: paymentTerms(draft), ...deliveryTerms(draft.delivery), ...(draft.test === true ? { test: true } : {}) };
  const videoUrl = auctionVideoUrl(draft.videoUrl);
  if (media && !/^[a-f0-9]{64}$/.test(media.mainImageId)) throw new Error('image_required');
  if (media?.galleryImageIds && (media.galleryImageIds.length > MAX_AUCTION_GALLERY
      || media.galleryImageIds.some(id => !/^[a-f0-9]{64}$/.test(id))
      || new Set([media.mainImageId, ...media.galleryImageIds]).size !== media.galleryImageIds.length + 1)) throw new Error('image_required');
  const artwork = media?.artwork ? Object.fromEntries(Object.entries(media.artwork).filter(([, v]) => v !== null)) : null;
  const localizedContent = publicAuctionTranslations(draft.localized);
  const titleEn = draft.localized?.sourceLanguage === 'en' ? null : publicAuctionTitleEn(localizedContent?.translations.en?.title ?? media?.titleEn);
  const auctionId = `auc-${idempotencyKey}`;
  // Explicit allowlist: never spread the draft or the artwork into a network payload.
  // The server expects epoch milliseconds (UTC) and amounts in hundredths of the selected currency.
  // Anti-sniping (2 + 2 minutes) is applied by the server.
  const body = JSON.stringify({
    auction: { id: auctionId, tenantId, startsAt: start, endsAt: end,
      startingAmount, incrementAmount: cents(draft.minimumIncrementAmount), ...(reserve === null ? {} : { reserveAmount: reserve }) },
    details: { title: draft.title.trim(), description: draft.description.trim(), ...(currency !== 'EUR' ? { currency } : {}),
      ...(titleEn ? { titleEn } : {}), ...(localizedContent ? {localizedContent} : {}) },
    ...(identity ? {localArtworkId:identity.localId,...(identity.onlineId ? {studioArtworkId:identity.onlineId} : {})} : {}),
    terms,
    ...(videoUrl ? { videoUrl } : {}),
    ...(personalSite ? { personalSite: { site: personalSite.slug, alsoRepertica: personalSite.alsoRepertica } } : {}),
    ...(media ? { images: { main: media.mainImageId, ...(media.galleryImageIds?.length ? { gallery: media.galleryImageIds } : {}) },
      ...(artwork && Object.keys(artwork).length ? { artwork } : {}) } : {}),
  });
  if (new TextEncoder().encode(body).length > 8192) throw new Error('payload_too_large');
  return Object.freeze({ artworkId: draft.artworkId, auctionId, idempotencyKey, body });
}

export interface ReviewRow { readonly field: string; readonly value: string }

/**
 * Validates the draft exactly as the future request would and lists the fields that would be sent.
 * The tenant is a placeholder (assigned by the server after sign-in) and is not listed.
 * Nothing is persisted or transmitted. Throws the validation error code of preparePreview.
 */
export function reviewRows(draft: AuctionDraft, now: number = Date.now(), artwork: PublicArtwork | null = null,
  archiveTitleEn?: string | null): ReviewRow[] {
  const prepared = preparePreview(draft, 'review-offline', 'review-offline-0123456789', now);
  const localized = publicAuctionTranslations(draft.localized);
  const titleEn = draft.localized?.sourceLanguage === 'en' ? null : publicAuctionTitleEn(localized?.translations.en?.title ?? archiveTitleEn);
  const video = auctionVideoUrl(draft.videoUrl);
  const delivery = draft.delivery;
  const body = JSON.parse(prepared.body) as { auction: Record<string, number | string>; details: Record<string, string>;
    terms: { artistEmail: string; artistLocale?: string; winner: { mode: WinnerMode; automatic?: boolean; subject?: string; body?: string }; payment: { windowHours: number; ifUnpaid: IfUnpaid }; test?: boolean } };
  // Exactly the fields of the request; tenant and generated id are assigned at sign-in / send time.
  return [
    { field: 'title', value: body.details['title'] },
    ...(titleEn ? [{ field: 'titleEn', value: titleEn }] : []),
    { field: 'description', value: body.details['description'] },
    ...(localized?.sourceLanguage ? [{field:'sourceLanguage', value:localized.sourceLanguage}] : []),
    ...Object.entries(localized?.translations ?? {}).flatMap(([lang, entry]) => [
      ...(entry?.title && lang !== 'en' ? [{field:`title_${lang}`,value:entry.title}] : []),
      ...(entry?.description ? [{field:`description_${lang}`,value:entry.description}] : []),
    ]),
    { field: 'startsAt', value: new Date(body.auction['startsAt'] as number).toISOString() },
    { field: 'endsAt', value: new Date(body.auction['endsAt'] as number).toISOString() },
    { field: 'startingAmount', value: String(body.auction['startingAmount']) },
    { field: 'minimumIncrementAmount', value: String(body.auction['incrementAmount']) },
    ...(body.auction['reserveAmount'] === undefined ? [] : [{ field: 'reserveAmount', value: String(body.auction['reserveAmount']) }]),
    { field: 'currency', value: draft.currency ?? 'EUR' },
    ...(video ? [{ field: 'videoUrl', value: video }] : []),
    ...(delivery?.mode ? [{ field: 'shippingMode', value: delivery.mode }] : []),
    ...(delivery?.mode === 'countries' ? [{ field: 'shippingCountries', value: delivery.countries.join(', ') }] : []),
    ...(delivery?.mode && delivery.pickup ? [{ field: 'pickup', value: 'true' }] : []),
    ...(delivery?.originCountry ? [{ field: 'origin', value: [delivery.originCity.trim(), delivery.originCountry].filter(Boolean).join(', ') }] : []),
    ...(delivery?.estimateMin.trim() ? [{ field: 'shippingEstimate', value: delivery.estimateMin.trim() + (delivery.estimateMax.trim() ? ' – ' + delivery.estimateMax.trim() : '') + ' ' + (draft.currency ?? 'EUR') }] : []),
    ...(delivery?.contact.trim() ? [{ field: 'publicContact', value: delivery.contact.trim() }] : []),
    ...(delivery?.paymentMethods.length || delivery?.otherPaymentMethods.trim() ? [{ field: 'paymentMethods', value: [...delivery.paymentMethods, delivery.otherPaymentMethods.trim()].filter(Boolean).join(', ') }] : []),
    { field: 'artistEmail', value: body.terms.artistEmail },
    ...(body.terms.artistLocale ? [{field:'artistLocale', value:body.terms.artistLocale}] : []),
    { field: 'winnerMode', value: body.terms.winner.mode },
    ...(body.terms.winner.automatic ? [{field:'winnerAutomatic', value:'true'}] : []),
    ...(body.terms.winner.mode === 'custom_email' && !body.terms.winner.automatic ? [{ field: 'winnerSubject', value: body.terms.winner.subject ?? '' },
      { field: 'winnerBody', value: body.terms.winner.body ?? '' }] : []),
    { field: 'paymentDays', value: String(body.terms.payment.windowHours / 24) },
    { field: 'ifUnpaid', value: body.terms.payment.ifUnpaid },
    ...(body.terms.test === true ? [{ field: 'test', value: 'true' }] : []),
    // Gestionale Opere: the main image is required; it is re-encoded on this computer when publishing.
    { field: 'mainImage', value: 'main' },
    ...(artwork?.year ? [{ field: 'year', value: String(artwork.year) }] : []),
    ...(artwork?.technique ? [{ field: 'technique', value: artwork.technique }] : []),
    ...(artwork?.support ? [{ field: 'support', value: artwork.support }] : []),
    ...(artwork && (artwork.widthCm || artwork.heightCm || artwork.depthCm)
      ? [{ field: 'dimensions', value: [artwork.widthCm, artwork.heightCm, artwork.depthCm].filter(v => v !== null).join(' × ') + ' cm' }] : []),
  ];
}
