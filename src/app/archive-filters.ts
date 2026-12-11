import type { Artwork, ArtworkStatus, ArtworkTransfer, Collector, Sale } from './models';

export type ArtworkOrder = 'recent' | 'title' | 'year';
export type ArtworkFilterStatus = ArtworkStatus | 'all' | 'donated' | 'private_collection' | 'in_progress';

export interface ArtworkFilters {
  query: string;
  sculpturesOnly?: boolean;
  status: ArtworkFilterStatus;
  collectorId: string;
  order: ArtworkOrder;
}

export interface SaleIndexes {
  byCollector: Record<string, Sale[]>;
  byArtwork: Record<string, Sale>;
  transfersByCollector?: Record<string, ArtworkTransfer[]>;
}

/** Pure, in-memory indexes. Keys come from local UUIDs but must not mutate Object.prototype. */
export function buildSaleIndexes(sales: Sale[]): SaleIndexes {
  const byCollector: Record<string, Sale[]> = Object.create(null);
  const byArtwork: Record<string, Sale> = Object.create(null);
  for (const sale of sales) {
    if (sale.collector_id) (byCollector[sale.collector_id] ??= []).push(sale);
    if (sale.current_sale !== false) byArtwork[sale.artwork_id] = sale;
  }
  return { byCollector, byArtwork };
}

const LATIN_EQUIVALENTS: Readonly<Record<string, string>> = {
  'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'þ': 'th', 'ð': 'd',
  'đ': 'd', 'ł': 'l', 'ø': 'o', 'ı': 'i', 'ħ': 'h'
};

/** Normalize Latin diacritics, case and whitespace for local search. */
function foldSearch(value: string): string {
  // NFKC maps imported fullwidth archive codes (ＡＲＴ－００４２), digits and
  // ideographic spaces to their searchable equivalents. The original fields
  // and codes in SQLite are never rewritten.
  return value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    // Ligatures and Latin letters without a base+accent decomposition need
    // explicit equivalents. Apply identically to saved fields and search terms.
    .replace(/[æœßþðđłøıħ]/gu, letter => LATIN_EQUIVALENTS[letter] ?? letter)
    // Names and artwork titles often arrive from phones with typographic quotes/dashes.
    // Normalize their punctuation consistently in queries and stored fields.
    .replace(/[\u2018\u2019\u02bc]/gu, "'")
    .replace(/[\u201c\u201d]/gu, '"')
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    // Dimensions can be entered with decimal commas and the multiplication
    // sign commonly used in artwork catalogues (e.g. 30,5 × 40 cm).
    .replace(/(\d),(\d)/gu, '$1.$2')
    .replace(/(\d)\s*[x×]\s*(?=\d)/giu, '$1x')
    // The unit is implicit in the stored dimensions, but may be typed by a user.
    .replace(/(\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?){1,2})\s*cm\b/giu, '$1')
    .replace(/\s+/gu, ' ').trim();
}

/**
 * Unquoted words are independent AND terms. Double quotes keep a sequence of
 * words together, e.g. `"olio su tela" marina` finds the phrase in one field
 * and "marina" in any other field. An unclosed quote includes the remainder.
 */
function searchTerms(query: string): string[] {
  const terms: string[] = [];
  let token = '';
  let quoted = false;
  const push = () => {
    const term = token.replace(/\s+/gu, ' ').trim();
    if (term) terms.push(term);
    token = '';
  };
  for (const character of foldSearch(query)) {
    if (character === '"') {
      push();
      quoted = !quoted;
    } else if (!quoted && /\s/u.test(character)) {
      push();
    } else {
      token += character;
    }
  }
  push();
  return terms;
}

/**
 * Phone numbers are commonly pasted without the spaces, parentheses or dashes
 * used in the saved contact. Keep this alternative strictly numeric and at
 * least five digits long: normal words, years and quoted prose remain literal.
 */
function phoneDigitsForSearch(term: string): string | null {
  if (!/^[+\d\s().\/-]+$/u.test(term)) return null;
  const digits = term.replace(/\D/gu, '');
  return digits.length >= 5 ? digits : null;
}

function matchesTerms(
  terms: string[], fields: Array<string | null | undefined>, phone?: string | null
): boolean {
  if (terms.length === 0) return true;
  // A quoted phrase cannot span multiple unrelated fields. The phone
  // alternative only compares digits against this collector's own phone.
  const normalizedFields = fields.map(field => foldSearch(field ?? ''));
  const savedPhoneDigits = (phone ?? '').replace(/\D/gu, '');
  return terms.every(term => {
    if (normalizedFields.some(field => field.includes(term))) return true;
    const digits = phoneDigitsForSearch(term);
    return digits !== null && savedPhoneDigits.includes(digits);
  });
}

/** Add human-sized cm measurements to artwork search without rounding stored values. */
function artworkDimensionFields(artwork: Artwork): string[] {
  const cm = (value: number | null): string | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? String(value) : null;
  const width = cm(artwork.width_cm);
  const height = cm(artwork.height_cm);
  const depth = cm(artwork.depth_cm);
  const pair = width !== null && height !== null ? `${width}x${height}` : null;
  const triple = pair !== null && depth !== null ? `${pair}x${depth}` : null;
  return [width, height, depth, pair, triple].filter((value): value is string => value !== null);
}

export function filterArtworks(
  artworks: Artwork[],
  filters: ArtworkFilters,
  indexes: SaleIndexes
): Artwork[] {
  const terms = searchTerms(filters.query);
  const acquiredIds = filters.collectorId === 'all' ? null :
    new Set([...(indexes.byCollector[filters.collectorId] ?? []).map(s => s.artwork_id),
      ...(indexes.transfersByCollector?.[filters.collectorId] ?? []).map(t => t.artwork_id)]);
  const sourceStatuses: Record<string, ArtworkFilterStatus> = {
    VENDUTA: 'sold', DONATA: 'donated', COLLEZIONE_PRIVATA: 'private_collection', IN_LAVORAZIONE: 'in_progress'
  };
  const visible = artworks.filter(a =>
    (!filters.sculpturesOnly || a.is_sculpture) &&
    (filters.status === 'all' || (a.status === 'archived' && (a.local_status ?? a.source_status) && sourceStatuses[(a.local_status ?? a.source_status)!]
      ? sourceStatuses[(a.local_status ?? a.source_status)!] === filters.status : a.status === filters.status)) &&
    (acquiredIds === null || acquiredIds.has(a.id)) &&
    matchesTerms(terms, [a.title, a.code, a.year, a.technique, a.support,
      a.description, a.title_en, a.description_en, a.technique_en, a.support_en,
      ...(a.translations ?? []).flatMap(row => [row.title, row.description]),
      a.location, indexes.byArtwork[a.id]?.collector_name,
      ...artworkDimensionFields(a)]));

  if (filters.order === 'title') {
    return visible.sort((a, b) =>
      a.title.localeCompare(b.title, 'it', { numeric: true, sensitivity: 'base' }) ||
      a.code.localeCompare(b.code, 'it', { numeric: true }));
  }
  if (filters.order === 'year') {
    // Free-text years (e.g. "circa 2000") sort after numeric years.
    const year = (a: Artwork) => /^\d{1,4}$/.test(a.year?.trim() ?? '') ?
      Number(a.year) : Number.NEGATIVE_INFINITY;
    return visible.sort((a, b) => {
      const diff = year(a) === year(b) ? 0 : year(b) - year(a);
      return diff || a.title.localeCompare(b.title, 'it', { sensitivity: 'base' });
    });
  }
  return visible; // Backend delivers updated_at descending.
}

export type CollectorFilter = 'all' | 'buyers' | 'incomplete';

export function filterCollectors(
  collectors: Collector[],
  query: string,
  indexes: SaleIndexes,
  filter: CollectorFilter = 'all',
  artworks: Artwork[] = []
): Collector[] {
  const base = filter === 'all' ? collectors : collectors.filter(c => filter === 'buyers'
    ? (indexes.byCollector[c.id]?.length ?? 0) > 0
    : !c.email?.trim() && !c.phone?.trim());
  const terms = searchTerms(query);
  if (terms.length === 0) return base;
  // Search the current metadata of works actually acquired by this collector.
  // Index by UUID: identical titles must not leak details from another buyer's
  // work, and unsold works must never affect this collector's search results.
  const detailsByArtwork = new Map(artworks.map(a => [a.id, [
    a.code, a.title, a.year, a.technique, a.support, a.description, a.location,
    ...artworkDimensionFields(a)
  ]] as const));
  return base.filter(c =>
    matchesTerms(terms, [c.name, c.email, c.phone, c.address, c.notes, c.birth_place,
      c.instagram, c.facebook, c.tiktok, c.website, c.linkedin,
      ...(indexes.byCollector[c.id] ?? []).flatMap(s =>
        // Preserve the recorded sale title even when the artwork list has not
        // been loaded; otherwise use current linked artwork metadata as well.
        [s.artwork_title, ...(detailsByArtwork.get(s.artwork_id) ?? [])]),
      ...(indexes.transfersByCollector?.[c.id] ?? []).flatMap(t => [t.artwork_title,...(detailsByArtwork.get(t.artwork_id) ?? [])])], c.phone));
}
