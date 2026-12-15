import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { invoke } from '@tauri-apps/api/core';
import { confirmed } from './confirm-dialog';
import type { AppLanguage } from './i18n';
import {
  CollectionEditor, maxWorks, publicUrl, readSnapshot, sameDraft, searchWorks, workTitle,
  type Collection, type CollectionRequest, type Locale, type Placement, type Snapshot, type Work,
} from './site-collections';

type Step = 'details' | 'works' | 'preview';

@Component({
  selector: 'app-site-collections',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './site-collections.component.html',
  styleUrl: './site-collections.component.css',
})
export class SiteCollectionsComponent implements OnInit, OnDestroy {
  @Input() language: AppLanguage = 'en';
  @Output() readonly closed = new EventEmitter<void>();
  readonly maxWorks = maxWorks;
  readonly workTitle = workTitle;
  readonly publicUrl = publicUrl;
  snapshot: Snapshot | null = null;
  works = new Map<number, Work>();
  matches: Work[] = [];
  editor: CollectionEditor | null = null;
  step: Step = 'details';
  locale: Locale = 'it';
  query = '';
  busy = false;
  error = '';
  notice = '';
  manualLink = '';
  private gone = false;

  constructor(private change: ChangeDetectorRef, private host: ElementRef<HTMLElement>) {}

  ngOnInit() { void this.refresh(); }
  ngOnDestroy() { this.gone = true; }

  get dirty() { return this.editor?.dirty ?? false; }
  get ui(): Locale { return this.language === 'it' ? 'it' : 'en'; }
  t(it: string, en: string) { return this.ui === 'it' ? it : en; }
  count(n: number) { return n + (n === 1 ? this.t(' opera', ' work') : this.t(' opere', ' works')); }
  placement(value: Placement) {
    return value === 'FEATURED' ? this.t('In evidenza', 'Featured') :
      value === 'CURRENT' ? this.t('In corso', 'Current') : this.t('Archivio', 'Archive');
  }
  status(item: Collection) {
    if (!item.published) return this.t('Bozza', 'Draft');
    return sameDraft(item.draft, item.published) ? this.t('Pubblicata', 'Published') :
      this.t('Pubblicata · modifiche in bozza', 'Published · draft changes');
  }
  cover(id: number | null) { return id === null ? undefined : this.works.get(id); }
  search(query: string) {
    this.query = query;
    this.matches = searchWorks(this.snapshot?.works ?? [], query);
  }

  private draw() { if (!this.gone) this.change.detectChanges(); }
  private focus(selector = '[data-start]') {
    this.draw();
    const target = this.host.nativeElement.querySelector<HTMLElement>(selector);
    target?.focus({preventScroll: true});
    this.host.nativeElement.scrollIntoView({block: 'start'});
  }
  private clearFeedback() { this.error = this.notice = this.manualLink = ''; }
  edited() {
    this.notice = this.manualLink = '';
    if (this.error !== 'conflict') this.error = '';
  }
  open(item: Collection | null = null) {
    if (this.busy || this.editor || !this.snapshot) return;
    this.clearFeedback();
    this.editor = new CollectionEditor(item);
    this.search('');
    this.show('details');
  }
  show(step: Step) {
    if (!this.editor || this.busy) return;
    this.step = step;
    this.locale = step === 'details' ? 'it' : this.ui;
    this.focus(step === 'works' ? '#collection-search' : step === 'details' ? '#collection-title' : '[data-preview]');
  }
  recover() {
    if (this.busy || !this.editor || this.error !== 'conflict') return;
    this.editor = this.editor.asCopy();
    this.clearFeedback();
    this.show('details');
  }

  @HostListener('window:beforeunload', ['$event'])
  unload(event: BeforeUnloadEvent) {
    if (this.dirty) { event.preventDefault(); event.returnValue = true; }
  }
  async canLeave(): Promise<boolean> {
    if (this.busy || this.gone) return false;
    if (!this.dirty) return true;
    const editor = this.editor;
    this.busy = true;
    try {
      return await confirmed(this.t('Uscire senza salvare le modifiche alla collezione?',
        'Leave without saving changes to the collection?')) && !this.gone && editor === this.editor;
    } finally { this.busy = false; this.draw(); }
  }
  async mayNavigate() { return await this.canLeave(); }
  async close() { if (await this.canLeave()) this.closed.emit(); }
  async back() {
    if (!(await this.canLeave())) return;
    this.editor = null;
    this.clearFeedback();
    this.focus();
  }
  async refresh() {
    if (await this.canLeave()) await this.run({action: 'list'});
  }

  async copyLink(item: Collection, locale: Locale) {
    if (!item.published || this.busy) return;
    const url = publicUrl(item.published.slug, locale);
    this.manualLink = this.notice = '';
    try {
      await navigator.clipboard.writeText(url);
      this.notice = this.t('Link copiato.', 'Link copied.');
    } catch { this.manualLink = url; }
    this.draw();
  }

  async store(action: 'save' | 'publish') {
    const editor = this.editor;
    if (!editor || this.busy || this.error === 'conflict' || (action === 'save' && !editor.dirty)) return;
    if (action === 'publish' && (this.step !== 'preview' || !editor.changedForSite)) return;
    const request = editor.request(action, this.works);
    if (!request) { this.error = editor.issue(action, this.works) ?? 'invalid'; return; }
    const d = request.draft;
    const question = action === 'publish' ? [
      this.t('Pubblicare sul sito?', 'Publish on the website?'), d.title.it,
      this.count(d.artworkIds.length) + ' · ' + this.placement(d.placement), publicUrl(d.slug, this.locale),
    ].join('\n') : '';
    await this.run(request, question);
  }
  async remove(action: 'withdraw' | 'delete') {
    const item = this.editor?.record;
    if (!item || this.dirty || this.busy || this.error === 'conflict' || Boolean(item.published) !== (action === 'withdraw')) return;
    const question = action === 'withdraw' ?
      this.t('Ritirare la collezione dal sito? La bozza e le singole opere resteranno disponibili.',
        'Take the collection off the website? Its draft and the individual works will remain available.') :
      this.t('Eliminare definitivamente questa bozza? Le opere resteranno sul sito.',
        'Permanently delete this draft? The works will remain on the website.');
    await this.run({action, id: item.id, revision: item.revision}, question + '\n' + item.draft.title.it);
  }

  private async run(request: CollectionRequest, question = '') {
    if (this.busy || this.gone) return;
    this.busy = true;
    const editor = this.editor;
    try {
      if (question && !(await confirmed(question))) return;
      if (this.gone || editor !== this.editor) return;
      if (request.action === 'publish' && (!editor || !sameDraft(editor.draft, request.draft))) return;
      const snapshot = readSnapshot(await invoke<unknown>('site_collections', {request}));
      if (this.gone) return;
      const updated = request.action === 'save' ? snapshot.collections.find(item =>
        request.id === null ? item.draft.slug === request.draft.slug : item.id === request.id) : null;
      if (request.action === 'save' && !updated) throw Error();
      this.clearFeedback();
      this.snapshot = snapshot;
      this.works = new Map(snapshot.works.map(work => [work.id, work]));
      this.search(updated ? this.query : '');
      this.editor = updated ? new CollectionEditor(updated) : null;
      this.notice = {
        list: '', save: this.t('Bozza salvata.', 'Draft saved.'),
        publish: this.t('Collezione pubblicata.', 'Collection published.'),
        withdraw: this.t('Collezione ritirata. La bozza è disponibile.', 'Collection withdrawn. The draft is available.'),
        delete: this.t('Bozza eliminata.', 'Draft deleted.'),
      }[request.action];
    } catch (reason) {
      if (this.gone) return;
      if (reason === 'denied') {
        this.snapshot = this.editor = null;
        this.works.clear();
        this.matches = [];
        this.closed.emit();
        return;
      }
      this.notice = '';
      if (this.error !== 'conflict') this.error = typeof reason === 'string' ? reason : 'unavailable';
    } finally {
      this.busy = false;
      if (!this.gone && (!this.editor || this.error)) this.focus(this.error ? '[role="alert"]' : '[data-start]');
      else this.draw();
    }
  }

  message(code: string): string {
    switch (code) {
      case 'conflict': return this.t('Questa collezione è cambiata altrove. Crea una copia per conservare le tue modifiche oppure ricarica la versione più recente.',
        'This collection changed elsewhere. Create a copy to keep your edits or reload the latest version.');
      case 'slug_taken': return this.t('Indirizzo già in uso. Scegline un altro.', 'This address is already in use. Choose another.');
      case 'slug': return this.t('Usa lettere minuscole, numeri e trattini singoli per l’indirizzo.', 'Use lowercase letters, numbers and single hyphens in the address.');
      case 'title': return this.t('Inserisci il titolo in italiano.', 'Enter the Italian title.');
      case 'length': return this.t('Accorcia il testo per rispettare i limiti.', 'Shorten the text to fit the limits.');
      case 'missing_work': return this.t('Una o più opere non sono più sul sito. Rimuovile dalla selezione o ricarica il catalogo.',
        'Some works are no longer on the website. Remove them from the selection or reload the catalogue.');
      case 'cover': return this.t('Scegli una delle opere come copertina.', 'Choose a work for the cover.');
      case 'empty': return this.t('Seleziona almeno un’opera per pubblicare.', 'Select at least one work to publish.');
      case 'invalid': return this.t('Controlla i testi, l’indirizzo e le opere selezionate.', 'Check the text, address and selected works.');
      default: return this.t('Servizio non disponibile. Controlla la connessione e riprova.', 'Service unavailable. Check your connection and try again.');
    }
  }
}
