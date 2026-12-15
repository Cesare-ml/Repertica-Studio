export type Locale = 'it' | 'en';
type Text = Record<Locale, string>;
export type Work = { id: number; title: Text; year: number | null; slug: string; thumbnail: string };
export type Placement = 'FEATURED' | 'CURRENT' | 'ARCHIVE';
export type Draft = {
  title: Text; subtitle: Text; description: Text; slug: string; placement: Placement;
  artworkIds: number[]; coverId: number | null;
};
export type Collection = {
  id: number; revision: number; draft: Draft; published: Draft | null; publishedAt: string | null;
};
export type Snapshot = { works: Work[]; collections: Collection[] };
export type CollectionRequest =
  | { action: 'list' }
  | { action: 'save' | 'publish'; id: number | null; revision: number; draft: Draft }
  | { action: 'withdraw' | 'delete'; id: number; revision: number };

export const maxWorks = 250;

const positive = (id: number) => Number.isSafeInteger(id) && id > 0;
const textPair = (pair: Text) => typeof pair?.it === 'string' && typeof pair?.en === 'string';
const validSlug = (slug: string) => typeof slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);

function validDraft(draft: Draft): boolean {
  return validSlug(draft?.slug) && draft.slug.length <= 80 && textPair(draft.title) && !!draft.title.it.trim() &&
    textPair(draft.subtitle) && textPair(draft.description) && ['FEATURED','CURRENT','ARCHIVE'].includes(draft.placement)
    && Array.isArray(draft.artworkIds) && draft.artworkIds.length <= maxWorks && draft.artworkIds.every(positive)
    && new Set(draft.artworkIds).size === draft.artworkIds.length
    && (draft.coverId === null || draft.artworkIds.includes(draft.coverId));
}

// A removed artwork may still be referenced by a draft. Keep its ID so the owner can remove it.
// Reject ambiguous IDs and malformed responses before replacing a pending edit.
export function readSnapshot(input: unknown): Snapshot {
  const snapshot = input as Snapshot;
  if (!Array.isArray(snapshot?.works) || !Array.isArray(snapshot.collections)) throw Error('unavailable');
  const workIds = new Set<number>(), ids = new Set<number>(), slugs = new Set<string>();
  for (const work of snapshot.works) {
    if (!positive(work?.id) || workIds.has(work.id) || !textPair(work.title) || !validSlug(work.slug)
        || (work.year !== null && !Number.isInteger(work.year)) || typeof work.thumbnail !== 'string'
        || !work.thumbnail.startsWith('https://artist-assets-service.mirkolancerotto.workers.dev/')) throw Error('unavailable');
    workIds.add(work.id);
  }
  for (const item of snapshot.collections) {
    if (!positive(item?.id) || ids.has(item.id) || !positive(item.revision) || !validDraft(item.draft)
        || slugs.has(item.draft.slug) || (item.published !== null &&
        (!validDraft(item.published) || item.published.slug !== item.draft.slug))) throw Error('unavailable');
    ids.add(item.id);
    slugs.add(item.draft.slug);
  }
  return snapshot;
}

function plain(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
}

export function slugFor(title: string): string {
  return plain(title).replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '');
}

export function publicUrl(slug: string, language: Locale): string {
  return 'https://www.mirkolancerotto.it/' + (language === 'it' ? 'it/collezioni/' : 'en/collections/') + slug;
}

export function searchWorks(works: Work[], query: string): Work[] {
  const tokens = plain(query).split(/\s+/).filter(Boolean);
  return tokens.length ? works.filter(work => {
    const haystack = plain([work.title.it, work.title.en, work.year, work.slug, '#' + work.id].join(' '));
    return tokens.every(token => haystack.includes(token));
  }) : works;
}

export function workTitle(work: Work, language: Locale): string {
  return work.title[language] || work.title.it || work.title.en || '#' + work.id;
}

function clean(pair: Text): Text {
  return { it: pair.it.trim(), en: pair.en.trim() };
}

// Copy every field explicitly to keep the draft, live version and outgoing request independent.
function copy(draft: Draft): Draft {
  return {
    slug: draft.slug, title: clean(draft.title), subtitle: clean(draft.subtitle),
    description: clean(draft.description), placement: draft.placement,
    artworkIds: [...draft.artworkIds], coverId: draft.coverId,
  };
}

export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(copy(a)) === JSON.stringify(copy(b));
}

function blank(): Draft {
  return {
    slug: '', title: {it: '', en: ''}, subtitle: {it: '', en: ''}, description: {it: '', en: ''},
    placement: 'CURRENT', artworkIds: [], coverId: null,
  };
}

export class CollectionEditor {
  readonly record: Collection | null;
  readonly draft: Draft;
  private readonly original: Draft;
  private manualSlug = false;

  constructor(record: Collection | null = null) {
    this.record = record;
    this.original = record?.draft ?? blank();
    this.draft = copy(this.original);
  }

  get dirty(): boolean { return !sameDraft(this.draft, this.original); }
  get changedForSite(): boolean {
    return !this.record?.published || !sameDraft(this.draft, this.record.published);
  }
  get autoSlug(): boolean { return !this.record && !this.manualSlug; }

  title(value: string) {
    this.draft.title.it = value;
    if (this.autoSlug) this.draft.slug = slugFor(value);
  }

  slug(value?: string) {
    if (this.record) return;
    this.manualSlug = value !== undefined;
    this.draft.slug = value ?? slugFor(this.draft.title.it);
  }

  // A stale revision can be recovered as a separate draft, never written over a newer record.
  asCopy(): CollectionEditor {
    const editor = new CollectionEditor();
    Object.assign(editor.draft, copy(this.draft));
    editor.slug((this.draft.slug.slice(0, 78).replace(/-$/, '') || 'collection') + '-2');
    return editor;
  }

  toggle(id: number) {
    const ids = this.draft.artworkIds;
    const index = ids.indexOf(id);
    if (index >= 0) {
      ids.splice(index, 1);
      if (this.draft.coverId === id) this.draft.coverId = ids[0] ?? null;
    } else if (ids.length < maxWorks) {
      ids.push(id);
      this.draft.coverId ??= id;
    }
  }

  move(index: number, offset: number) {
    const ids = this.draft.artworkIds;
    const next = index + offset;
    if (index >= 0 && index < ids.length && next >= 0 && next < ids.length) {
      ids.splice(next, 0, ...ids.splice(index, 1));
    }
  }

  issue(action: 'save' | 'publish', works: ReadonlyMap<number, Work>): 'title' | 'length' | 'slug' | 'empty' | 'missing_work' | 'cover' | 'invalid' | null {
    const d = copy(this.draft);
    if (!d.title.it) return 'title';
    if (!validSlug(d.slug) || d.slug.length > 80) return 'slug';
    for (const locale of ['it', 'en'] as const) {
      if ([...d.title[locale]].length > 120 || [...d.subtitle[locale]].length > 200 ||
          [...d.description[locale]].length > 3000) return 'length';
    }
    if (d.artworkIds.length > maxWorks || new Set(d.artworkIds).size !== d.artworkIds.length) return 'invalid';
    if (action === 'publish' && !d.artworkIds.length) return 'empty';
    if (d.artworkIds.some(id => !works.has(id))) return 'missing_work';
    if (d.coverId !== null && !d.artworkIds.includes(d.coverId)) return 'cover';
    if (action === 'publish' && d.coverId === null) return 'cover';
    return null;
  }

  request(action: 'save' | 'publish', works: ReadonlyMap<number, Work>) {
    if (this.issue(action, works)) return null;
    return { action, id: this.record?.id ?? null, revision: this.record?.revision ?? 0, draft: copy(this.draft) };
  }
}
