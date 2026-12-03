interface LiveObservation { livePresent?: boolean | null; liveObservedAt?: string | null; }
export type SiteCatalogState =
  | { state: 'unknown' }
  | ({ state: 'notSelected'; revision: string | null } & LiveObservation)
  | ({ state: 'selected'; hasMainImage: boolean; revision: string | null } & LiveObservation);

/** A dated public catalog observation, not confirmation of up-to-date metadata. */
export function livePresence(state: SiteCatalogState, now = Date.now()): boolean | null {
  if (state.state === 'unknown' || typeof state.livePresent !== 'boolean' || typeof state.liveObservedAt !== 'string') return null;
  const observed = Date.parse(state.liveObservedAt);
  return Number.isFinite(observed) && observed <= now + 5_000 && now - observed <= 120_000 ? state.livePresent : null;
}

export function siteCatalogLabel(state: SiteCatalogState, now = Date.now()): string {
  const presence = livePresence(state, now);
  if (state.state === 'unknown') return 'Stato sito sconosciuto';
  if (presence === true) return state.state === 'selected' ? 'Pubblicata sul sito' : 'Online, non selezionata';
  if (presence === false) return state.state === 'notSelected' ? 'Non pubblicata' :
    state.hasMainImage ? 'Selezionata, non online' : 'Selezionata: foto mancante';
  return state.state === 'notSelected' ? 'Non selezionata per il sito' :
    state.hasMainImage ? 'Selezionata per il sito' : 'Selezionata: foto mancante';
}

export interface SiteCatalogContext { signedIn: boolean; revision: number; online: boolean; }
export interface SiteCatalogSnapshot { states: Record<string, SiteCatalogState>; }

/** In-memory-only, session-bound catalog status. Never treats selection as a live deployment. */
export class SiteCatalogView {
  private states = new Map<string, SiteCatalogState>();
  private grantedRevision: number | null = null;
  private epoch = 0;
  private pending: { revision: number; promise: Promise<void> } | null = null;

  private readonly request: () => Promise<SiteCatalogSnapshot>;
  private readonly context: () => SiteCatalogContext;

  constructor(request: () => Promise<SiteCatalogSnapshot>, context: () => SiteCatalogContext) {
    this.request = request;
    this.context = context;
  }

  get ready(): boolean {
    const current = this.context();
    return current.online && current.signedIn && this.grantedRevision === current.revision;
  }

  status(id: string): SiteCatalogState {
    return this.ready ? this.states.get(id) ?? { state: 'unknown' } : { state: 'unknown' };
  }

  invalidate(): void {
    this.epoch++;
    this.grantedRevision = null;
    this.states.clear();
    this.pending = null;
  }

  refresh(): Promise<void> {
    const current = this.context();
    if (!current.signedIn || !current.online) {
      this.invalidate();
      return Promise.resolve();
    }
    if (this.pending?.revision === current.revision) return this.pending.promise;
    this.invalidate();
    const epoch = this.epoch;
    const valid = () => {
      const now = this.context();
      return this.epoch === epoch && now.signedIn && now.online && now.revision === current.revision;
    };
    const promise = Promise.resolve().then(() => {
      if (!valid()) throw Error('session_changed');
      return this.request();
    }).then(snapshot => {
      if (!valid()) return;
      if (!snapshot?.states || typeof snapshot.states !== 'object' || Array.isArray(snapshot.states)) return;
      const entries = Object.entries(snapshot.states);
      if (entries.some(([, item]) => !item ||
          (item.state !== 'unknown' && item.state !== 'notSelected' && item.state !== 'selected') ||
          (item.state === 'selected' && typeof item.hasMainImage !== 'boolean'))) return;
      this.states = new Map(entries);
      this.grantedRevision = current.revision;
    }).catch(() => { /* An unavailable or denied service leaves the column absent. */ })
      .finally(() => { if (this.epoch === epoch) this.pending = null; });
    this.pending = { revision: current.revision, promise };
    return promise;
  }
}
