import {
  ChangeDetectorRef, Component, ElementRef, EventEmitter, Output, ViewChild, inject
} from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { ShopInboxComponent } from './shop-inbox.component';
import type { OrderArtwork } from './shop-orders';
import { SitePublisher, validPrivateShopTarget } from './site-publisher';
import { shopHeading } from './studio-shop-access';

type Work = OrderArtwork & { code: string; year: string | null };
type Candidate = Pick<Work, 'id' | 'code' | 'year' | 'title'>;
type Selection = {op:'list'} | {op:'thumbnail' | 'copy'; id:string} | {op:'find'; query:string};
type Snapshot = {session:string; siteId:string; origin:string; shopDomain?:string; error:string | null};
type Operation = 'sync' | 'search' | 'copy' | 'toggle' | 'open';

function codeOf(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '';
}

function accessLost(code: string): boolean {
  return ['pilot_denied', 'session_changed', 'sign_in_required'].includes(code);
}

@Component({
  selector: 'rp-studio-shop',
  standalone: true,
  imports: [ShopInboxComponent],
  templateUrl: './studio-shop.component.html',
  styleUrl: './studio-shop.component.css'
})
export class StudioShopComponent {
  @Output() readonly denied = new EventEmitter<void>();
  @ViewChild('question', {static:true}) private question!: ElementRef<HTMLDialogElement>;
  private readonly change = inject(ChangeDetectorRef);
  private revision = 0;
  private destroyed = false;
  private revoked = false;
  private session = '';
  private siteId = '';
  heading = shopHeading(undefined);
  private first?: Snapshot;
  private confirmation?: (yes:boolean) => void;
  private timer?: ReturnType<typeof setInterval>;
  private readonly online = () => {
    if (this.session) void this.sync();
    else if (!this.working && !this.revoked) void this.connect();
  };

  readonly publisher: SitePublisher = new SitePublisher(async request => {
    if (request.action === 'status' && this.first) {
      const first = this.first;
      this.first = undefined;
      return first;
    }
    return this.pilot(request);
  }, () => ({
    signedIn: !!this.session, revision: this.revision, tester: !!this.session,
    online: navigator.onLine, language: 'it'
  }), () => {
    if (!this.working && this.session && !this.publisher.busy && !this.publisher.ready) {
      this.clear();
      this.error = 'La verifica del negozio è scaduta. Riprova per aggiornare la sessione.';
    }
    this.render();
  }, message => this.askBeforeChange(message), Date.now, true);

  readonly prices = new Intl.NumberFormat('it-IT', {style:'currency', currency:'EUR'});
  works: Work[] = [];
  results: Candidate[] | null = null;
  images = new Map<string,string>();
  query = '';
  selectedTab: 'works' | 'orders' = 'works';
  working = false;
  pending: Operation | null = null;
  prompt = '';
  error = '';
  notice = '';

  get busy() { return this.working || !!this.pending || this.publisher.busy || !!this.confirmation; }

  ngOnInit() {
    window.addEventListener('online', this.online);
    this.timer = setInterval(() => void this.sync(), 50_000);
    void this.connect();
  }

  ngOnDestroy() {
    this.destroyed = true;
    clearInterval(this.timer);
    window.removeEventListener('online', this.online);
    this.clear();
    this.publisher.destroy();
  }

  private render() { if (!this.destroyed) this.change.markForCheck(); }
  private current(revision:number) {
    return !this.destroyed && !this.revoked && this.revision === revision;
  }

  private clear() {
    ++this.revision;
    this.decide(false);
    this.session = '';
    this.siteId = '';
    this.heading = shopHeading(undefined);
    this.first = undefined;
    this.publisher.invalidate();
    this.works = [];
    this.images.clear();
    this.clearSearch();
    this.selectedTab = 'works';
    this.pending = null;
    this.working = false;
    this.error = this.notice = '';
  }

  // Reject late replies even when the new view belongs to the same account.
  // An old command must neither repopulate the list nor revoke a newer grant.
  private async guarded<T>(send: () => Promise<T>): Promise<T> {
    const revision = this.revision;
    if (!this.current(revision)) throw Error('session_changed');
    try {
      const value = await send();
      if (!this.current(revision)) throw Error('session_changed');
      return value;
    } catch (error) {
      if (this.current(revision) && accessLost(codeOf(error))) {
        this.revoked = true;
        this.clear();
        this.denied.emit();
      }
      throw error;
    }
  }

  private pilot(request: {action:string; session?:string}): Promise<Snapshot> {
    return this.guarded(async () => {
      const response = await invoke<Snapshot>('private_shop_pilot', {request});
      if (!response || typeof response.session !== 'string' || !response.session ||
          !validPrivateShopTarget(response.origin, response.siteId) ||
          (this.session && (response.session !== this.session || response.siteId !== this.siteId)) ||
          (request.action !== 'status' && request.session !== response.session)) {
        throw Error('session_changed');
      }
      if (response.error && accessLost(response.error)) throw Error(response.error);
      return response;
    });
  }

  async connect() {
    if (this.busy || this.destroyed || this.revoked) return;
    this.clear();
    const revision = this.revision;
    this.working = true;
    try {
      if (!navigator.onLine) throw Error('network_unavailable');
      const status = await this.pilot({action:'status'});
      if (!this.current(revision)) return;
      this.session = status.session;
      this.siteId = status.siteId;
      this.heading = shopHeading(status.shopDomain);
      this.first = status;
      await this.publisher.tick(true);
      if (!this.current(revision)) return;
      if (!this.publisher.ready) throw Error('preview_unavailable');
      const items = await this.art<Work[]>({op:'list'});
      if (this.current(revision)) this.show(items);
    } catch (error) {
      if (!this.current(revision)) return;
      this.clear();
      this.error = this.problem(error, 'Impossibile preparare il negozio. Verifica la connessione e riprova.');
    } finally {
      if (this.current(revision)) this.working = false;
      this.render();
    }
  }

  private problem(error:unknown, fallback:string) {
    switch (codeOf(error)) {
      case 'shop_busy':
        return 'Il profilo del negozio è già in uso. Chiudi la vecchia anteprima del negozio e riprova.';
      case 'preview_unavailable':
        return 'L’anteprima locale non si avvia. Verifica l’installazione del negozio e che le porte 4301, 14302 e 13781 siano libere.';
      case 'network_unavailable':
        return 'Serve una connessione per verificare la sessione di Studio. Riprova quando sei online.';
      default: return fallback;
    }
  }

  private async run(op:Operation, task:(revision:number) => Promise<void>, fallback:string) {
    if (!this.publisher.ready || this.busy || !this.session) return;
    const revision = this.revision;
    this.pending = op;
    if (op !== 'sync') this.notice = '';
    this.error = '';
    try {
      await task(revision);
    } catch (error) {
      if (this.current(revision)) this.error = this.problem(error, fallback);
    } finally {
      if (this.current(revision)) {
        this.pending = null;
        this.render();
      }
    }
  }

  private async refresh() {
    if (!navigator.onLine) throw Error('network_unavailable');
    await this.publisher.tick(true);
  }

  sync() {
    return this.run('sync', () => this.refresh(), 'Sincronizzazione non riuscita. Riprova fra poco.');
  }

  open(desk:boolean) {
    return this.run('open', async revision => {
      await this.refresh();
      if (!this.current(revision)) return;
      if (!this.publisher.ready || this.publisher.error || !this.session) throw Error('unavailable');
      const session = this.session;
      await this.guarded(() => invoke('shop_window', {session, desk}));
    }, 'Impossibile aprire il negozio. Sincronizza e riprova.');
  }

  private art<T>(selection:Selection) {
    const session = this.session;
    return this.guarded(async () => {
      if (!session || !this.publisher.ready) throw Error('session_changed');
      const value = await invoke<T>('shop_artworks', {session, selection});
      if (session !== this.session || !this.publisher.ready) throw Error('session_changed');
      return value;
    });
  }

  private show(items:Work[]) {
    this.works = items;
    this.images.clear();
    this.render();
    void this.thumbnails(items, this.revision);
  }

  private async thumbnails(items:Work[], revision:number) {
    const active = () => this.current(revision) && items === this.works && this.publisher.ready;
    for (const {id} of items) {
      if (!active()) return;
      try {
        const image = await this.art<string>({op:'thumbnail', id});
        if (!active()) return;
        if (image.startsWith('data:image/jpeg;base64,')) this.images.set(id, image);
        this.render();
      } catch { /* Missing covers do not prevent managing the artwork. */ }
    }
  }

  clearSearch() {
    this.query = '';
    this.results = null;
  }

  find() {
    const query = this.query.trim();
    if (!query) return;
    void this.run('search', async revision => {
      this.results = null;
      const matches = await this.art<Candidate[]>({op:'find', query});
      if (this.current(revision) && this.query.trim() === query) this.results = matches;
    }, 'Impossibile leggere l’archivio di Studio. Controlla il titolo o il codice e riprova.');
  }

  async copy(work:Candidate) {
    const before = this.revision;
    if (this.busy || !this.results?.includes(work) || !await this.askBeforeChange(
      'Copia o aggiorna «' + work.title + '» nel negozio di prova?\n\n' +
      'La copia comprende copertina, dati tecnici, disponibilità e prezzo fisso. ' +
      'Se l’opera è già in vetrina, la copia verrà aggiornata. L’archivio originale resta invariato.'
    ) || !this.current(before) || !this.results?.includes(work)) return;
    await this.run('copy', async revision => {
      const items = await this.art<Work[]>({op:'copy', id:work.id});
      if (!this.current(revision)) return;
      this.clearSearch();
      this.show(items);
      this.notice = 'Copia di «' + work.title + '» salvata nel negozio di prova.';
      await this.refresh();
    }, 'Controlla la copertina e il codice dell’opera in Studio, poi riprova.');
  }

  async toggle(work:Work) {
    const revision = this.revision;
    const visible = this.publisher.selected(work.id);
    if (this.busy || !this.works.includes(work) || !await this.askBeforeChange(
      (visible ? 'Ritira dalla vetrina di prova' : 'Mostra nella vetrina di prova') + ' «' + work.title + '»?\n\n' +
      (visible ? 'Le edizioni collegate verranno sospese.' :
        'L’opera resterà su questo PC. Per abilitare l’acquisto diretto apri Gestisci negozio.')
    ) || !this.current(revision) || this.publisher.selected(work.id) !== visible) return;
    await this.run('toggle', async () => {
      if (visible) await this.publisher.remove(work.id);
      else await this.publisher.includeCopy(work.id);
    }, 'Impossibile aggiornare la vetrina. Sincronizza il negozio e riprova.');
  }

  private askBeforeChange(text:string): Promise<boolean> {
    if (this.confirmation || !this.publisher.ready || this.destroyed) return Promise.resolve(false);
    this.prompt = text;
    this.question.nativeElement.showModal();
    this.render();
    return new Promise(resolve => this.confirmation = resolve);
  }

  decide(yes:boolean) {
    if (this.question?.nativeElement.open) this.question.nativeElement.close();
    this.confirmation?.(yes && this.publisher.ready && !this.destroyed);
    this.confirmation = undefined;
    this.prompt = '';
  }
}
