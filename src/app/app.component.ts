import { loadCertificatePreview } from './certificate-preview';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { locale as osLocale } from '@tauri-apps/plugin-os';
import { AppLanguage, chooseLanguage, translate } from './i18n';
import { open, save } from '@tauri-apps/plugin-dialog';
import { api } from './api';
import { expenseBreakdown, expenseFundCodes, expenseTotalLabel, filterExpenses, repeatExpenseDraft } from './expense-repeat';
import { expenseSelectionCsv } from './expense-selection-csv';
import { readImportFile, importErrorParts, batchImportErrorMessage, type ArtworkMetadataPreview } from './artwork-metadata-import';
import { BatchImportSession, type BatchProgress } from './archive-batch-progress';
import { csvRegisterOptions, type CsvRegisterKind } from './csv-registers';
import { PaymentPlanComponent } from './payment-plan.component';
import { StudioDownloadComponent } from './studio-download.component';
import { MediaCenterComponent } from './media-center.component';
import { MediaEditorComponent } from './media-editor.component';
import { BrochuresComponent } from './brochures.component';
import { AuctionsComponent } from './auctions.component';
import { BusinessMailComponent } from './business-mail.component';
import type { WinnerMailDraft } from './auction-winner-mail';
import { ArtworkViewerComponent } from './artwork-viewer.component';
import { CertificateSheetComponent } from './certificate-sheet.component';
import { CertificateDesignerComponent } from './certificate-designer.component';
import { DEFAULT_CERTIFICATE_LAYOUT, layoutFor, loadLayoutStore, rememberLayout, saveLayoutStore } from './certificate-layout';
import type { CertificateLayout } from './certificate-layout';
import { emptyPayment, installmentRows, paymentToInput, toCents, type PaymentDraft } from './payments';
import { buildSaleIndexes, filterArtworks, filterCollectors } from './archive-filters';
import type { ArtworkOrder, CollectorFilter } from './archive-filters';
import { PHOTO_KINDS } from './models';
import { MenuState, SUPPORTS, TECHNIQUES, menuStateFor, valueFor } from './artwork-options';
import { EXAMPLE_SIZES, draftPriceFor, examplePriceCents, fixedPriceCentsFromEuros, priceFieldsFor, priceModeOf, priceOf } from './pricing';
import type { PriceMode } from './pricing';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { badgeText, notificationContent } from './mail-sync';
import { mailText } from './mail-i18n';
import { artworkDeletionMessage, bulkDeletionMessage, collectorDeletionMessage, hasDependents, mergeImpacts } from './deletion-impact';
import type { DeletionImpact } from './deletion-impact';
import { confirmed } from './confirm-dialog';
import { FIRST_UPDATE_CHECK_DELAY_MS, UPDATE_CHECK_INTERVAL_MS, isQuietStatus, progressPercent, updateMessage } from './updates';
import { getVersion } from '@tauri-apps/api/app';
import type {
  Artwork, ArtworkInput, ArtworkStatus, Collector, CollectorInput, Sale,
  Certificate, CertificateInput, Overview, BackupSummary, RestoreSummary,
  StudioSettings, Expense, ExpenseInput, FinanceOverview, GalleryImage,
  SaleReceipt, SaleReceiptInput, SaleReceiptMethod, SaleBalance, ReceiptYearOverview,
  MediaAudit, MediaIssue, ReceiptAttachment, McpSetup, McpClientStatus, CodePolicy, NewArtworkInput, PhotoKind, UpdateReply, MailSyncState, CollectorImage, AllocationPlan, AllocationPart, BackupScheduleStatus, BackupScheduleInput, Installment,
  EditOperation, PhotoSource, RawFile, MediaItem, PreviewData
} from './models';

/** A picture chosen for a new artwork, possibly edited before it is stored. */
interface PendingPhoto { mediaId: string; label: string; thumb: string; kind: PhotoKind; }
type SettingsTab = 'profile' | 'pricing' | 'archive' | 'backup' | 'export' | 'ai' | 'about';
interface SettingsTabInfo { id: SettingsTab; label: string; title: string; description: string; }
/** Categories of the Settings page, in the order they are listed. Texts are Italian interface strings. */
export const SETTINGS_TABS: readonly SettingsTabInfo[] = [
  { id: 'profile', label: 'Profilo', title: 'Profilo e preferenze', description: 'Il tuo nome sui certificati, la lingua dell’app e la guida di benvenuto.' },
  { id: 'pricing', label: 'Prezzi e vendite', title: 'Prezzi, vendite e tasse', description: 'Come si calcola il prezzo delle opere e come si ripartiscono gli incassi.' },
  { id: 'archive', label: 'Archivio', title: 'Archivio', description: 'Dove sono i dati, come si numerano le opere e il controllo delle fotografie.' },
  { id: 'backup', label: 'Backup', title: 'Backup e ripristino', description: 'Copie di sicurezza automatiche e manuali, e ripristino di un archivio.' },
  { id: 'export', label: 'Esportazioni', title: 'Esportazioni', description: 'Copie dei registri in formato CSV per Excel o LibreOffice.' },
  { id: 'ai', label: 'Assistenti IA', title: 'Assistenti IA locali', description: 'Collega un assistente IA installato sul tuo computer in sola lettura.' },
  { id: 'about', label: 'Aggiornamenti', title: 'Aggiornamenti e informazioni', description: 'Versione installata, aggiornamenti automatici e informazioni sul software.' },
];
type Section = 'overview' | 'artworks' | 'media' | 'collectors' | 'sales' | 'certificates' | 'auctions' | 'brochures' | 'mail' | 'finance' | 'settings';
const freshArtwork = (): ArtworkInput => ({
  code: null, title: '', year: null, technique: null, support: null,
  width_cm: null, height_cm: null, depth_cm: null, description: null,
  location: null, status: 'available', signed: false, final_varnish: false, framed: false,
  artist_coefficient_override: null, fixed_price_cents: null
});
const freshCollector = (): CollectorInput => ({
  first_name: '', last_name: null, email: null, phone: null, address: null, notes: null,
  birth_date: null, birth_time: null, birth_place: null,
  instagram: null, facebook: null, tiktok: null, website: null, linkedin: null
});
const today = () => new Date().toLocaleDateString('sv-SE');
const statusLabels: Record<ArtworkStatus, string> = {
  available: 'Disponibile', reserved: 'Riservata', sold: 'Venduta', archived: 'In archivio'
};

@Component({
  selector: 'rp-root',
  standalone: true,
  imports: [CommonModule, FormsModule, StudioDownloadComponent, PaymentPlanComponent, MediaCenterComponent, MediaEditorComponent, BrochuresComponent, AuctionsComponent, BusinessMailComponent, ArtworkViewerComponent, CertificateSheetComponent, CertificateDesignerComponent],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit {
  appVersion = '0.1.0';
  readonly settingsTabs = SETTINGS_TABS;
  settingsTab: SettingsTab = 'profile';
  private csvExportContext = 0;
  /** Figures from the background mail check; the badge in the menu shows the unread total. */
  mailSync: MailSyncState | null = null;
  mailUnread = 0;
  update: UpdateReply | null = null;
  updateChecking = false;
  updateInstalling = false;
  updateProgress: number | null = null;
  updateBannerHidden = false;
  autoUpdate = true;
  private readonly autoUpdateKey = 'repertica-auto-update';
  private updateTimer: ReturnType<typeof setInterval> | null = null;
  readonly sections: { id: Section; label: string }[] = [
    { id: 'overview', label: 'Panoramica' },
    { id: 'artworks', label: 'Opere' },
    { id: 'media', label: 'Libreria immagini' },
    { id: 'collectors', label: 'Collezionisti' },
    { id: 'sales', label: 'Vendite' },
    { id: 'certificates', label: 'Certificati' },
    { id: 'auctions', label: 'Aste' },
    { id: 'brochures', label: 'Brochure' },
    { id: 'mail', label: 'Posta' },
    { id: 'finance', label: 'Economia' },
    { id: 'settings', label: 'Impostazioni' }
  ];
  readonly statusLabels = statusLabels;
  language: AppLanguage = 'en';
  systemLanguage: AppLanguage = chooseLanguage(typeof navigator !== 'undefined' ? navigator.language : 'en');
  languageChoice = 'system';
  readonly languageOptions = [
    {code:'system',name:'System / Sistema'},
    {code:'en',name:'English'},
    {code:'it',name:'Italiano'},
    {code:'es',name:'Español'},
    {code:'fr',name:'Français'},
    {code:'de',name:'Deutsch'}
  ];
  section: Section = 'overview';
  initialized = false;
  // A failed post-restore readback requires a fresh process, not another write.
  archiveRecoveryError = '';
  loading = true;
  busy = false;
  errorMessage = '';
  notice = '';
  search = '';
  artworkStatusFilter: ArtworkStatus | 'all' = 'all';
  artworkCollectorFilter = 'all';
  artworkOrder: ArtworkOrder = 'recent';
  expandedCollectorId: string | null = null;
  /** Records ticked for deleting several at once (only the ones currently listed count). */
  selectedArtworkIds = new Set<string>();
  selectedCollectorIds = new Set<string>();
  selectedCertificateIds = new Set<string>();
  salesByCollector: Record<string, Sale[]> = {};
  salesByArtwork: Record<string, Sale> = {};
  artworks: Artwork[] = [];
  collectors: Collector[] = [];
  sales: Sale[] = [];
  receipts: SaleReceipt[] = [];
  balancesBySale: Record<string, SaleBalance> = {};
  selectedReceiptSale: Sale | null = null;
  receiptAttachments: Record<string, ReceiptAttachment | null> = {};
  receiptAttachmentsLoading = false;
  receiptPreview: { name: string; src: string } | null = null;
  private receiptAttachmentLoadVersion = 0;
  receiptDraft = {
    amount_eur: null as number | null, received_at: today(),
    method: 'bank_transfer' as SaleReceiptMethod,
    reference: null as string | null, notes: null as string | null
  };
  expenses: Expense[] = [];
  expenseSearch = '';
  expenseCategoryFilter: string | null = null;
  expenseFundFilter: string | null | undefined = undefined;
  expenseBreakdownOpen = false;
  expenseFrom = '';
  expenseTo = '';
  get expenseDateRangeInvalid(): boolean {
    return !!(this.expenseFrom && this.expenseTo && this.expenseFrom > this.expenseTo);
  }
  clearExpenseFilters(): void {
    this.expenseSearch = '';
    this.expenseCategoryFilter = null;
    this.expenseFundFilter = undefined;
    this.expenseFrom = '';
    this.expenseTo = '';
  }
  get visibleExpenses(): Expense[] {
    return filterExpenses(this.expenses, this.expenseSearch, this.expenseCategoryFilter, code => this.categoryLabel(code), this.expenseFrom, this.expenseTo, this.expenseFundFilter);
  }
  get visibleExpenseTotalLabel(): string | null {
    return this.expenseDateRangeInvalid ? null : expenseTotalLabel(this.visibleExpenses, this.language);
  }
  get visibleExpenseBreakdown() {
    if (this.expenseDateRangeInvalid) return null;
    return expenseBreakdown(this.visibleExpenses, this.language, code => this.categoryLabel(code),
      code => code === null ? this.tr('Spese senza fondo') : this.fundLabel(code));
  }
  async copyVisibleExpensesCsv(): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.expenseDateRangeInvalid || !this.visibleExpenses.length) return;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      const csv = expenseSelectionCsv(this.visibleExpenses, code => this.categoryLabel(code), code => this.fundLabel(code));
      if (csv === null) {
        this.errorMessage = this.tr('CSV non disponibile: data o importo non valido');
        return;
      }
      await navigator.clipboard.writeText(csv);
      this.notice = this.tr('CSV delle spese visualizzate copiato negli appunti');
    } catch {
      this.errorMessage = this.tr('Impossibile copiare il CSV delle spese');
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  get expenseFilterFunds(): string[] {
    return expenseFundCodes(this.expenses, this.expenseFundFilter)
      .sort((a, b) => this.fundLabel(a).localeCompare(this.fundLabel(b), this.language) || a.localeCompare(b));
  }
  get expenseFilterCategories(): string[] {
    const categories = new Set(this.expenses.map(e => e.category));
    if (this.expenseCategoryFilter !== null) categories.add(this.expenseCategoryFilter);
    return [...categories].sort((a, b) => this.categoryLabel(a).localeCompare(this.categoryLabel(b), this.language));
  }
  finances: FinanceOverview | null = null;
  receiptYear: ReceiptYearOverview | null = null;
  financeYear = new Date().getFullYear();
  financeYears = Array.from({length: 8}, (_,i)=>new Date().getFullYear()-i);
  settings: StudioSettings = {
    artist_coefficient:1,base_price_cm2_cents:16,personal_bp:3334,activity_bp:3333,
    savings_bp:3333,treasury_start_date:null,default_tax_bp:0,ui_language:null,artist_name:null,artist_alias:null,mail_notifications:true
  };
  settingsDraft: StudioSettings = {...this.settings};
  rateEuro = .16;
  installments: Installment[] = [];
  installmentsBySale: Record<string, Installment[]> = {};
  salePayment: PaymentDraft = emptyPayment(today());
  newSalePayment: PaymentDraft = emptyPayment(today());
  planDraft: PaymentDraft = emptyPayment(today());
  planEditing = false;
  private planEditAnchor: { saleId: string; context: number; version: number; snapshot: string } | null = null;
  schedule: BackupScheduleStatus | null = null;
  scheduleDraft = { enabled: false, frequency: 'DAILY' as BackupScheduleStatus['frequency'], time_of_day: '20:00',
    weekday: 0, day_of_month: 1, destination: null as string | null, keep_last: 0 };
  readonly weekdayIndexes = [0, 1, 2, 3, 4, 5, 6];
  allocationPlan: AllocationPlan = { enabled: true, parts: [] };
  allocationDraft = { enabled: true, parts: [] as { id?: string; name: string; percent: number; pays_expenses: boolean }[] };
  defaultTaxPercent = 0;
  /** How the price of the artwork in the form is set: artist coefficient, own coefficient or fixed price. */
  priceMode: PriceMode = 'auto';
  readonly exampleSizes = EXAMPLE_SIZES;
  /** Profile asked on the first start (full name, stage name, coefficient). */
  profileDraft = { name: '', alias: '', coefficient: 1 };
  /** Index (in the filtered list) of the artwork shown in the full-screen viewer; null when closed. */
  viewerIndex: number | null = null;
  viewerArtworks: Artwork[] = [];
  readonly techniqueOptions = TECHNIQUES;
  readonly supportOptions = SUPPORTS;
  techniqueMenu: MenuState = { choice: '', other: '' };
  supportMenu: MenuState = { choice: '', other: '' };
  expenseDialog = false;
  private expenseDialogContext = -1;
  private expenseEditSnapshot: string | null = null;
  readonly expenseCategories = [
    {code:'painting-materials',label:'Materiali pittura'},
    {code:'shipping',label:'Spedizioni e imballaggi'},
    {code:'equipment',label:'Attrezzatura'},
    {code:'software',label:'Software e servizi'},
    {code:'exhibitions',label:'Mostre e fiere'},
    {code:'marketing',label:'Marketing'},
    {code:'training',label:'Formazione'},
    {code:'other',label:'Altro'}
  ];
  expenseDraft = {
    id: undefined as string | undefined,expense_date:today(),
    category:'painting-materials',description:'',amount_eur:null as number|null,
    fund:null as string|null,supplier:null as string|null,
    purchase_url:null as string|null,notes:null as string|null
  };

  certificates: Certificate[] = [];
  overview: Overview = { artworks: 0, collectors: 0, sales: 0, certificates: 0, revenue_cents: 0 };
  dataPath = '';
  backupDestination = '';
  lastBackup: BackupSummary | null = null;
  restoreCandidate: BackupSummary | null = null;
  lastRestore: RestoreSummary | null = null;
  mediaAudit: MediaAudit | null = null;
  showGuide = false;
  private readonly guideKey = 'repertica-first-run-guide';
  mcpSetup: McpSetup | null = null;
  mcpClients: McpClientStatus[] = [];

  thumbnails: Record<string, string> = {};
  galleryArtwork: Artwork | null = null;
  private galleryFileOperation: object | null = null;
  galleryImages: GalleryImage[] = [];
  galleryPreviews: Record<string, string> = {};
  galleryCaption = '';
  galleryKind: PhotoKind = 'OTHER';
  readonly photoKinds = PHOTO_KINDS;
  importPhotoKindLabel(kind: string): string {
    return this.tr(this.photoKinds.find(item => item.code === kind)?.label ?? kind);
  }
  editingGalleryCaptionId: string | null = null;
  editingGalleryCaption = '';
  private editingGalleryCaptionSnapshot: string | null = null;
  artworkDialog = false;
  collectorDialog = false;
  saleDialog = false;
  certificateDialog = false;
  artworkDraft: ArtworkInput = freshArtwork();
  nextCode = '';
  get editingArtwork(): Artwork | null { return this.artworks.find(a => a.id === this.artworkDraft.id) ?? null; }
  newCover: PendingPhoto | null = null;
  newGallery: PendingPhoto[] = [];
  newRawPath: string | null = null;
  /** Library picture being edited (cover chosen for a new artwork, stored cover or gallery photo). */
  photoEditor: { mediaId: string; label: string; source: PreviewData; done: () => Promise<void> | void } | null = null;
  /** Pictures imported while the artwork dialog is open: unused ones are moved to the trash afterwards. */
  private readonly sessionImports = new Set<string>();
  libraryPicker: { purpose: 'new-cover' | 'new-gallery' | 'existing-cover' | 'existing-gallery'; artworkId?: string; coverCurrent?: () => boolean; galleryCurrent?: () => boolean } | null = null;
  rawByArtwork: Record<string, RawFile> = {};
  mediaOpenId: string | null = null;
  readonly rawExtensions = ['cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'orf', 'rw2', 'raf', 'pef', 'srw', '3fr',
    'fff', 'erf', 'kdc', 'dcr', 'mrw', 'x3f', 'iiq', 'rwl', 'raw', 'gpr', 'mef', 'mos', 'cap', 'rwz'];
  withSale = false;
  newSaleDraft = this.freshNewSale();
  codePolicy: CodePolicy = { prefix: 'ART', scope: 'GLOBAL', padding: 4, separator: '-' };
  collectorDraft: CollectorInput = freshCollector();
  collectorFilter: CollectorFilter = 'all';
  collectorThumbs: Record<string, string> = {};
  collectorImages: CollectorImage[] = [];
  collectorPreviews: Record<string, string> = {};
  newCollectorProfile: string | null = null;
  newCollectorPhotos: string[] = [];
  saleDraft = { artwork_id: '', collector_id: '', amount_eur: null as number | null,
    taxes_eur: 0, shipping_eur: 0, sold_at: today(), notes: null as string | null };
  certificateDraft: CertificateInput = { artwork_id: '', collector_name: null, notes: null, language: 'it', place: null };
  certificatePreview = false;
  private certificateRequest = 0;
  certificateImage: string | null = null;
  private readonly placeKey = 'repertica-certificate-place';
  selectedCertificate: Certificate | null = null;
  selectedSnapshot: Artwork | null = null;
  /** Template and paper of the certificate shown or printed. */
  certificateLayout: CertificateLayout = DEFAULT_CERTIFICATE_LAYOUT;
  private certificateLayouts = loadLayoutStore();

  constructor(private readonly change: ChangeDetectorRef) {}
  tr(key: string): string { return translate(key, this.language); }
  private applyLanguage(language: AppLanguage): void {
    this.language = language;
    document.documentElement.lang = language;
  }
  async ngOnInit(): Promise<void> {
    if (!isTauri()) {
      this.errorMessage = 'Apri Repertica Studio con npm run tauri:dev: il browser non può accedere al database locale.';
      this.loading = false;
      return;
    }
    try {
      const [system, stored] = await Promise.all([osLocale().catch(() => null), api.getSettings()]);
      this.systemLanguage = chooseLanguage(system ?? navigator.language);
      this.settings = stored;
      this.settingsDraft = {...stored};
      this.rateEuro = stored.base_price_cm2_cents / 100;
      this.defaultTaxPercent = stored.default_tax_bp / 100;
      this.languageChoice = stored.ui_language ?? 'system';
      this.applyLanguage(chooseLanguage(stored.ui_language ?? system ?? navigator.language));
      this.initialized = true;
      this.showGuide = !this.guideDismissed();
      try { this.codePolicy = await api.getArchiveCodePolicy(); } catch { /* keep defaults */ }
      await this.loadAllocationPlan();
      await this.loadSchedule();
      // The timer runs in the native side; it reports each automatic backup here.
      void listen<BackupScheduleStatus>('auto-backup-finished', event => {
        if (!this.schedule || !this.sameScheduleConfig(this.schedule, event.payload)) return;
        this.schedule = event.payload;
        this.notice = event.payload.last_status === 'OK' ? this.tr('Backup automatico completato') : '';
        if (event.payload.last_status === 'ERROR') this.errorMessage = event.payload.last_message ?? '';
        this.change.detectChanges();
      }).catch(() => undefined);
      // Mail: the native side checks the inboxes every minute; each check arrives here as an event.
      void listen<MailSyncState>('mail-status', event => this.onMailStatus(event.payload)).catch(() => undefined);
      void api.mailSyncState().then(state => this.onMailStatus({ ...state, fresh: [] })).catch(() => undefined);
      await this.refresh();
      void this.startUpdates();
    } catch (error) {
      this.errorMessage = this.error(error);
      this.loading = false;
    }
  }
  settingsTabInfo(id: SettingsTab): SettingsTabInfo { return SETTINGS_TABS.find(t => t.id === id) ?? SETTINGS_TABS[0]; }
  /** Open the Settings page on a given category. */
  selectSettingsTab(tab: SettingsTab): void {
    if (tab !== this.settingsTab) this.csvExportContext++;
    this.settingsTab = tab;
  }
  goToSettings(tab: SettingsTab): void {
    this.selectSettingsTab(tab);
    this.navigate('settings');
  }
  // ---------------------------------------------------------------- mail
  badge(count: number): string { return badgeText(count); }
  private onMailStatus(state: MailSyncState): void {
    this.mailSync = state;
    this.mailUnread = state.unread_total;
    void this.notifyMail(state);
    this.change.detectChanges();
  }
  /** System notification for mail that arrived since the previous check (if the user left it on). */
  private async notifyMail(state: MailSyncState): Promise<void> {
    if (!this.settings.mail_notifications || !state.fresh.length) return;
    const content = notificationContent(state.fresh, key => mailText(this.language, key));
    if (!content) return;
    try {
      let allowed = await isPermissionGranted();
      if (!allowed) allowed = (await requestPermission()) === 'granted';
      if (allowed) sendNotification(content);
    } catch { /* notifications are a convenience: the badge still shows the new mail */ }
  }
  async setMailNotifications(on: boolean): Promise<void> {
    if (this.archiveRecoveryError || this.busy) return;
    try {
      this.settings = await api.saveSettings({ ...this.settings, mail_notifications: on });
      this.settingsDraft = { ...this.settingsDraft, mail_notifications: this.settings.mail_notifications };
      // Ask the system for permission right away, so the first notification is not lost.
      if (on && !(await isPermissionGranted())) await requestPermission();
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  // ---------------------------------------------------------------- updates
  private async startUpdates(): Promise<void> {
    try { this.appVersion = await getVersion(); } catch { /* keep the built-in value */ }
    try { this.autoUpdate = localStorage.getItem(this.autoUpdateKey) !== 'off'; } catch { /* default: on */ }
    this.change.detectChanges();
    if (!this.autoUpdate) return;
    setTimeout(() => void this.checkUpdates(false), FIRST_UPDATE_CHECK_DELAY_MS);
    this.updateTimer = setInterval(() => void this.checkUpdates(false), UPDATE_CHECK_INTERVAL_MS);
  }
  setAutoUpdate(on: boolean): void {
    this.autoUpdate = on;
    try { localStorage.setItem(this.autoUpdateKey, on ? 'on' : 'off'); } catch { /* the choice lasts until the app closes */ }
    if (this.updateTimer) { clearInterval(this.updateTimer); this.updateTimer = null; }
    if (on) {
      void this.checkUpdates(false);
      this.updateTimer = setInterval(() => void this.checkUpdates(false), UPDATE_CHECK_INTERVAL_MS);
    }
  }
  /** `manual` checks report every outcome; automatic ones stay silent unless something is available. */
  async checkUpdates(manual: boolean): Promise<void> {
    if (this.updateChecking || this.updateInstalling) return;
    this.updateChecking = true;
    if (manual) { this.update = null; this.updateBannerHidden = false; }
    this.change.detectChanges();
    try {
      const reply = await api.checkForUpdate();
      if (reply.status === 'available') { this.update = reply; this.updateBannerHidden = false; }
      else if (manual || !isQuietStatus(reply.status)) this.update = reply;
    } catch (error) {
      if (manual) this.errorMessage = this.error(error);
    } finally {
      this.updateChecking = false;
    }
    this.change.detectChanges();
  }
  async installUpdate(skipBackup = false): Promise<void> {
    if (this.archiveRecoveryError) return;
    const version = this.update?.version;
    if (!version || this.updateInstalling || this.busy) return;
    this.updateInstalling = true; this.updateProgress = null; this.errorMessage = '';
    this.change.detectChanges();
    try {
      const reply = await api.installUpdate(version, skipBackup, p => {
        this.updateProgress = progressPercent(p.downloaded, p.total);
        this.change.detectChanges();
      });
      // A successful install restarts the app, so anything returned here is a result to show.
      this.update = reply.version ? reply : { ...reply, version };
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.updateInstalling = false;
    }
    this.change.detectChanges();
  }
  updateText(): string { return this.update ? this.tr(updateMessage(this.update.status)) : ''; }
  /** Artwork whose auction draft the Aste section should open (set from the artwork row). */
  auctionArtworkId: string | null = null;
  startAuction(artwork: Artwork): void {
    this.auctionArtworkId = artwork.id;
    this.navigate('auctions');
  }
  /** Draft of an e-mail to an auction winner: opens the mail window to read and edit it; nothing is sent. */
  mailPrefill: WinnerMailDraft | null = null;
  startWinnerMail(draft: WinnerMailDraft): void {
    this.mailPrefill = draft;
    this.navigate('mail');
  }
  navigate(section: Section): void {
    if (this.archiveRecoveryError) return;
    if (section !== this.section) {
      this.csvExportContext++;
      this.galleryFileOperation = null;
      this.editingGalleryCaptionId = null;
      this.editingGalleryCaption = '';
      this.editingGalleryCaptionSnapshot = null;
    }
    if (section !== this.section && (this.libraryPicker?.purpose === 'existing-cover' ||
        this.libraryPicker?.purpose === 'existing-gallery')) this.libraryPicker = null;
    if (section !== 'settings') this.clearMetadataImport();
    this.section = section;
    this.mediaOpenId = null;
    this.search = '';
    this.errorMessage = '';
    this.notice = '';
    if (section === 'artworks') {
      this.artworkStatusFilter = 'all';
      this.artworkCollectorFilter = 'all';
      this.artworkOrder = 'recent';
    }
    if (section === 'collectors') this.expandedCollectorId = null;
    if (section === 'settings' && this.initialized) void this.loadMcpSetup();
  }
  private guideDismissed(): boolean {
    try { return localStorage.getItem(this.guideKey) === 'done'; } catch { return false; }
  }
  dismissGuide(): void {
    try { localStorage.setItem(this.guideKey, 'done'); } catch { /* the guide simply reappears next time */ }
    this.showGuide = false;
  }
  reopenGuide(): void {
    try { localStorage.removeItem(this.guideKey); } catch { /* ignore */ }
    this.navigate('overview');
    this.showGuide = true;
  }
  async loadMcpSetup(): Promise<void> {
    try {
      const [setup, clients] = await Promise.all([api.mcpSetupInfo(), api.mcpClientsStatus()]);
      this.mcpSetup = setup;
      // Installed assistants first.
      this.mcpClients = [...clients].sort((a, b) => Number(b.appFound) - Number(a.appFound));
    } catch (error) {
      this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  clientStatusLabel(client: McpClientStatus): string {
    if (client.error) return this.tr('Configurazione non leggibile');
    if (!client.appFound) return this.tr('Non trovato su questo computer');
    if (!client.configured) return this.tr('Non collegato');
    return client.upToDate ? this.tr('Collegato') : this.tr('Collegato, da aggiornare');
  }
  private replaceClient(updated: McpClientStatus): void {
    this.mcpClients = this.mcpClients.map(c => c.id === updated.id ? updated : c);
  }
  async connectClient(client: McpClientStatus): Promise<void> {
    if (this.busy) return;
    if (!(await confirmed(this.tr('Verrà aggiunto Repertica Studio alla configurazione di') + ' ' + client.name + '. ' + this.tr('Il file modificato è:') + '\n\n' + client.configPath +
        '\n\n' + this.tr('Una copia del file originale viene conservata accanto ad esso. Continuare?')))) return;
    await this.run(async () => { this.replaceClient(await api.mcpClientConfigure(client.id)); },
      this.tr('Collegamento completato: riavvia l’assistente'));
  }
  async disconnectClient(client: McpClientStatus): Promise<void> {
    if (this.busy) return;
    await this.run(async () => { this.replaceClient(await api.mcpClientRemove(client.id)); },
      this.tr('Collegamento rimosso: riavvia l’assistente'));
  }
  get mcpConfigJson(): string {
    const setup = this.mcpSetup;
    if (!setup) return '';
    return JSON.stringify({ mcpServers: { [setup.serverName]: { command: setup.command, args: setup.args } } }, null, 2);
  }
  get mcpTomlSnippet(): string {
    const setup = this.mcpSetup;
    if (!setup) return '';
    // TOML literal strings need no escaping of backslashes.
    const literal = (value: string) => value.includes("'") ? JSON.stringify(value) : `'${value}'`;
    return `[mcp_servers.${setup.serverName}]\ncommand = ${literal(setup.command)}\nargs = [${setup.args.map(literal).join(', ')}]`;
  }
  get mcpCommands(): string {
    const setup = this.mcpSetup;
    if (!setup) return '';
    const quote = (value: string) => `"${value}"`;
    const call = `${setup.serverName} -- ${quote(setup.command)} ${setup.args.map(a => a.startsWith('--') ? a : quote(a)).join(' ')}`;
    return `codex mcp add ${call}\nclaude mcp add ${call}`;
  }
  async copyText(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.notice = this.tr('Configurazione copiata');
    } catch {
      this.errorMessage = this.tr('Impossibile copiare: seleziona il testo e copialo a mano');
    }
    this.change.detectChanges();
  }
  get currentTitle(): string {
    return this.tr(this.sections.find(item => item.id === this.section)?.label ?? 'Repertica Studio');
  }
  get visibleArtworks(): Artwork[] {
    return filterArtworks(this.artworks, {
      query: this.search,
      status: this.artworkStatusFilter,
      collectorId: this.artworkCollectorFilter,
      order: this.artworkOrder
    }, { byCollector: this.salesByCollector, byArtwork: this.salesByArtwork });
  }
  get pickedArtworks(): Artwork[] { return this.visibleArtworks.filter(a => this.selectedArtworkIds.has(a.id)); }
  get pickedCollectors(): Collector[] { return this.visibleCollectors.filter(c => this.selectedCollectorIds.has(c.id)); }
  get pickedCertificates(): Certificate[] { return this.certificates.filter(c => this.selectedCertificateIds.has(c.id)); }
  toggleId(picked: Set<string>, id: string): void { if (!picked.delete(id)) picked.add(id); }
  allPicked(items: { id: string }[], picked: Set<string>): boolean { return items.length > 0 && items.every(item => picked.has(item.id)); }
  toggleAll(items: { id: string }[], picked: Set<string>): void {
    if (this.allPicked(items, picked)) items.forEach(item => picked.delete(item.id));
    else items.forEach(item => picked.add(item.id));
  }
  get visibleCollectors(): Collector[] {
    return filterCollectors(this.collectors, this.search,
      { byCollector: this.salesByCollector, byArtwork: this.salesByArtwork }, this.collectorFilter, this.artworks);
  }
  showCollectorArtworks(collectorId: string): void {
    this.navigate('artworks');
    this.artworkCollectorFilter = collectorId;
  }
  openCollectorFromArtwork(artworkId: string): void {
    const sale = this.salesByArtwork[artworkId];
    if (!sale) return;
    this.navigate('collectors');
    this.expandedCollectorId = sale.collector_id;
  }
  toggleCollectorAcquisitions(collectorId: string): void {
    this.expandedCollectorId = this.expandedCollectorId === collectorId ? null : collectorId;
  }
  get sellableArtworks(): Artwork[] { return this.artworks.filter(a => ['available','reserved'].includes(a.status)); }
  get money(): string { return this.euros(this.overview.revenue_cents); }
  euros(cents: number): string {
    return new Intl.NumberFormat(this.language, { style: 'currency', currency: 'EUR' }).format(cents / 100);
  }
  date(value: string): string {
    const d = new Date(value.length === 10 ? value + 'T12:00:00' : value);
    return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString(this.language);
  }
  dimensions(artwork: Artwork): string {
    const parts = [artwork.height_cm, artwork.width_cm, artwork.depth_cm].filter(v => v !== null);
    return parts.length ? parts.map(v => String(v)).join(' × ') + ' cm' : '—';
  }
  async refresh(): Promise<void> {
    this.loading = true;
    try {
      const [artworks, collectors, sales, certificates, overview, dataPath, expenses, finances,
        receipts, balances, receiptYear] = await Promise.all([
        api.listArtworks(), api.listCollectors(), api.listSales(), api.listCertificates(),
        api.overview(), api.dataDirectory(), api.listExpenses(), api.financeOverview(this.financeYear),
        api.listSaleReceipts(), api.listSaleBalances(), api.receiptYearOverview(this.financeYear)
      ]);
      this.artworks=artworks; this.collectors=collectors; this.sales=sales; this.certificates=certificates;
      this.overview=overview; this.dataPath=dataPath; this.expenses=expenses; this.finances=finances;
      this.receipts=receipts;
      this.installments = await api.listSaleInstallments();
      this.rawByArtwork = Object.fromEntries((await api.listArtworkRawFiles()).map(f => [f.artwork_id, f]));
      this.installmentsBySale = this.installments.reduce((map, item) => { (map[item.sale_id] ??= []).push(item); return map; }, {} as Record<string, Installment[]>);
      this.receiptYear=receiptYear;
      this.balancesBySale=Object.fromEntries(balances.map(b=>[b.sale_id,b]));
      // Build indexes once per refresh instead of scanning the full sales register for every row.
      const indexes = buildSaleIndexes(this.sales);
      this.salesByCollector = indexes.byCollector;
      this.salesByArtwork = indexes.byArtwork;
      if (this.artworkCollectorFilter !== 'all' &&
          !this.collectors.some(c => c.id === this.artworkCollectorFilter)) {
        this.artworkCollectorFilter = 'all';
      }
      if (this.expandedCollectorId && !this.collectors.some(c => c.id === this.expandedCollectorId)) {
        this.expandedCollectorId = null;
      }
      this.errorMessage = '';
      const wanted = this.artworks.filter(a => a.image_path && !this.thumbnails[a.id]).slice(0, 35);
      await Promise.all(wanted.map(async a => {
        try {
          const image = await api.artworkImage(a.id);
          if (image) this.thumbnails[a.id] = image;
        } catch { /* a missing local image must not hide the archive */ }
      }));
      const profiles = this.collectors.filter(c => c.profile_image_id && !this.collectorThumbs[c.profile_image_id]).slice(0, 60);
      await Promise.all(profiles.map(async c => {
        try { this.collectorThumbs[c.profile_image_id!] = await api.collectorImageData(c.profile_image_id!); }
        catch { /* a missing photograph must not hide the list */ }
      }));
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.loading = false;
      this.change.detectChanges();
    }
  }
  private error(error: unknown): string {
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : 'Operazione non riuscita';
    return message === 'La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.' ? this.tr(message) : message;
  }
  private async refreshAfterStaleEdit(): Promise<void> {
    const message = this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
    if (this.errorMessage !== message || this.busy) return;
    // Refresh the list only: keep the unsaved draft and its original revision.
    await this.refresh();
    this.errorMessage = message;
    this.change.detectChanges();
  }
  private async run(action: () => Promise<unknown>, success: string): Promise<boolean> {
    if (this.archiveRecoveryError) return false;
    if (this.busy) return false;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      await action();
      this.notice = success;
      await this.refresh();
      return true;
    } catch (error) {
      this.errorMessage = this.error(error);
      return false;
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async verifyArtworkMedia(): Promise<void> {
    if (this.busy || !this.initialized) return;
    this.busy = true;
    this.mediaAudit = null;
    this.errorMessage = '';
    try {
      this.mediaAudit = await api.auditArtworkMedia();
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  mediaProblemLabel(problem: MediaIssue['problem']): string {
    const labels: Record<MediaIssue['problem'], string> = {
      unsafe_path: 'Percorso non sicuro',
      missing: 'File mancante',
      unreadable: 'File non leggibile',
      not_regular: 'File non regolare o collegamento simbolico',
      invalid_size: 'Dimensione file non valida',
      invalid_header: 'Formato o intestazione non valida',
      invalid_snapshot: 'Snapshot del certificato non valido',
      invalid_metadata: 'Metadati dell’allegato RAW non validi',
      hash_mismatch: 'Integrità RAW compromessa (SHA-256 differente)'
    };
    return this.tr(labels[problem]);
  }
  mediaArtworkLabel(id: string): string {
    return this.artworks.find(a => a.id === id)?.title || this.collectors.find(c => c.id === id)?.name || id;
  }
  async chooseBackupDestination(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup') return;
    const previous = this.backupDestination, context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' &&
      this.settingsTab === 'backup' && this.csvExportContext === context && this.backupDestination === previous;
    this.busy = true;
    try {
      this.change.detectChanges();
      const selection = await open({ directory: true, multiple: false, title: this.tr('Cartella in cui conservare i backup') });
      if (!current() || typeof selection !== 'string' || !selection.trim()) return;
      this.backupDestination = selection;
      this.errorMessage = '';
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async makeBackup(): Promise<void> {
    const destination = this.backupDestination;
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || !destination.trim()) return;
    await this.run(async () => {
      this.lastBackup = await api.createBackup(destination);
    }, 'Backup completato e verificato. Conserva la cartella risultante in un luogo sicuro.');
  }
  private readonly batchSession = new BatchImportSession<ArtworkMetadataPreview>({
    preflight: api.preflightArchiveBatches,
    review: api.reviewArchiveBatch,
    commit: api.commitArchiveBatch
  });
  batchState: BatchProgress | null = null;
  batchPreview: ArtworkMetadataPreview | null = null;
  batchError = '';
  get uncertainBatchCodes(): readonly string[] { return this.batchSession.uncertainArtworkCodes; }

  private syncBatch(): void {
    this.batchState = this.batchSession.state;
    this.batchPreview = this.batchSession.preview;
  }
  private async batchAction(action: () => Promise<void>): Promise<void> {
    if (this.busy || !this.initialized) return;
    this.busy = true;
    this.batchError = '';
    try { await action(); }
    catch (error) { this.batchError = batchImportErrorMessage(error, key => this.tr(key)); }
    finally {
      this.syncBatch();
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async chooseBatchFolder(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.batchState || this.metadataImportUnknown || this.batchSession.busy || this.batchSession.state) return;
    const previous = this.metadataImport, previousSource = this.metadataSource, context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'export' && this.csvExportContext === context &&
      !this.batchState && !this.metadataImportUnknown && this.metadataImport === previous && this.metadataSource === previousSource;
    await this.batchAction(async () => {
      this.change.detectChanges();
      // Read through a function: start() may change the state after the initial guard.
      const readSessionState = () => this.batchSession.state;
      const directory = await open({directory:true, multiple:false, title:this.tr('Scegli cartella di migrazione')});
      if (typeof directory !== 'string' || !directory || !current() || this.batchSession.busy || readSessionState()) return;
      await this.batchSession.start(directory);
      // Preflight is read-only. Discard only this untouched new session if its view became stale.
      if (!current()) {
        const started = readSessionState();
        if (started?.phase === 'review' && started.next === 0 && started.imported === 0) {
          this.batchSession.stop();
          this.batchSession.reset();
        }
        return;
      }
      this.clearMetadataImport();
    });
  }
  async reviewNextBatch(): Promise<void> {
    const state = this.batchState;
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.metadataImportUnknown || !state || state.phase !== 'review' || this.batchPreview) return;
    const context = this.csvExportContext;
    const manifest = state.manifest, index = state.next, imported = state.imported, total = state.packages.length;
    const entry = state.packages[index];
    if (!entry) return;
    const digest = entry.sha256, count = entry.artworks;
    const matchesView = () => this.initialized && this.section === 'settings' && this.settingsTab === 'export' && this.csvExportContext === context &&
      !this.metadataImportUnknown && this.batchState === state && !this.batchPreview && state.phase === 'review' &&
      state.manifest === manifest && state.next === index && state.imported === imported &&
      state.packages.length === total && state.packages[index]?.sha256 === digest && state.packages[index]?.artworks === count;
    const matchesSession = (phase: 'review' | 'confirm') => {
      const active = this.batchSession.state;
      return !this.batchSession.busy && active?.phase === phase && active.manifest === manifest &&
        active.next === index && active.imported === imported && active.packages.length === total &&
        active.packages[index]?.sha256 === digest && active.packages[index]?.artworks === count;
    };
    if (!matchesView() || !matchesSession('review') || this.batchSession.preview) return;
    await this.batchAction(async () => {
      this.change.detectChanges();
      if (!matchesView() || !matchesSession('review') || this.batchSession.preview) return;
      await this.batchSession.reviewNext();
      // A late read is not consent. Keep already imported packages, but require a new review.
      if (!matchesView() && matchesSession('confirm')) this.batchSession.discardReviewed();
    });
  }
  async confirmReviewedBatch(): Promise<void> {
    const state = this.batchState, preview = this.batchPreview;
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.metadataImportUnknown || !state || state.phase !== 'confirm' || !preview) return;
    const context = this.csvExportContext;
    const manifest = state.manifest, index = state.next, imported = state.imported, total = state.packages.length;
    const digest = preview.digest, count = preview.artworks.length;
    // The displayed consent must refer to the current native-session candidate.
    const matchesReview = () => {
      const active = this.batchSession.state, candidate = this.batchSession.preview;
      return this.initialized && this.section === 'settings' && this.settingsTab === 'export' && this.csvExportContext === context && !this.metadataImportUnknown &&
        !this.batchSession.busy && this.batchState === state && this.batchPreview === preview &&
        state.phase === 'confirm' && state.manifest === manifest && state.next === index && state.imported === imported &&
        state.packages.length === total && state.packages[index]?.sha256 === digest && state.packages[index]?.artworks === count &&
        preview.digest === digest && preview.artworks.length === count &&
        active?.phase === 'confirm' && active.manifest === manifest && active.next === index && active.imported === imported &&
        active.packages.length === total && active.packages[index]?.sha256 === digest && active.packages[index]?.artworks === count &&
        candidate?.digest === digest && candidate.artworks.length === count;
    };
    if (!matchesReview()) return;
    // Own the archive lock across native consent, commit and readback.
    this.busy = true;
    let submitted = false;
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Importare solo il pacchetto in anteprima? I pacchetti già importati non saranno annullati.'))) || !matchesReview()) return;
      this.batchError = '';
      submitted = true;
      await this.batchSession.commitReviewed();
      // Refresh even after a lost IPC response: the database may have changed.
      this.syncBatch();
      this.errorMessage = '';
      await this.refresh();
      // refresh() reports read failures through errorMessage instead of rejecting.
      if (this.errorMessage) throw new Error(this.errorMessage);
    } catch (error) {
      this.batchError = this.tr('Verifica del pacchetto non riuscita. Controlla la cartella e l’archivio.');
      if (submitted) {
        this.initialized = false;
        this.notice = '';
        this.archiveRecoveryError = [this.tr('Rilettura archivio non riuscita dopo l’importazione. Riavvia Repertica Studio prima di proseguire.'), this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  stopBatchImport(): void {
    if (this.busy || !['review','confirm'].includes(this.batchState?.phase ?? '')) return;
    this.batchSession.stop();
    this.batchError = '';
    this.syncBatch();
  }
  async resetBatchImport(): Promise<void> {
    const state = this.batchState;
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.metadataImportUnknown || !state) return;
    const context = this.csvExportContext;
    const phase = state.phase, manifest = state.manifest, index = state.next, imported = state.imported, total = state.packages.length;
    if (!['complete','stopped','unknown'].includes(phase)) return;
    const matchesSession = () => {
      const active = this.batchSession.state;
      return this.initialized && this.section === 'settings' && this.settingsTab === 'export' && this.csvExportContext === context && !this.metadataImportUnknown &&
        !this.batchSession.busy && this.batchState === state && state.phase === phase && state.manifest === manifest &&
        state.next === index && state.imported === imported && state.packages.length === total &&
        active?.phase === phase && active.manifest === manifest && active.next === index &&
        active.imported === imported && active.packages.length === total;
    };
    if (!matchesSession()) return;
    this.busy = true;
    try {
      this.change.detectChanges();
      if (phase === 'unknown' && !(await confirmed(this.tr('Ho controllato manualmente l’archivio e non ripeterò alla cieca il pacchetto incerto.')))) return;
      if (!matchesSession()) return;
      this.batchSession.reset(phase === 'unknown');
      this.batchError = '';
      this.syncBatch();
    } catch {
      this.batchError = this.tr('Verifica del pacchetto non riuscita. Controlla la cartella e l’archivio.');
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }

  metadataImport: ArtworkMetadataPreview | null = null;
  private metadataSource: string | null = null;
  metadataImportError = '';
  metadataImported: number | null = null;
  metadataImportUnknown = false;

  clearMetadataImport(): void {
    this.metadataImport = null;
    this.metadataSource = null;
    this.metadataImportError = '';
    this.metadataImported = null;
  }
  private showMetadataImportError(error: unknown): void {
    const {key, row} = importErrorParts(error);
    const labels: Record<string,string> = {
      size: 'Il file supera 16 MiB.',
      format: 'Formato JSON di importazione non valido.',
      count: 'Il file deve contenere da 1 a 1000 opere.',
      invalid_row: 'Dati opera non validi. Riga:',
      duplicate: 'Codice opera già presente. Riga:',
      changed: 'Il contenuto è cambiato. Ripeti l’anteprima.',
      relations: 'Relazioni o dati commerciali non validi o non supportati.',
      collector_conflict: 'Collezionista già presente o ambiguo: nessuna fusione automatica.',
      database: 'Importazione non riuscita. Verifica l’archivio e ripeti l’anteprima.'
    };
    this.metadataImportError = this.tr(labels[key]) + (row ? ' ' + row : '');
  }
  async chooseMetadataImport(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.batchState || this.metadataImportUnknown) return;
    const previous = this.metadataImport, previousSource = this.metadataSource, context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'export' && this.csvExportContext === context &&
      !this.batchState && !this.metadataImportUnknown && this.metadataImport === previous && this.metadataSource === previousSource;
    this.busy = true;
    try {
      this.change.detectChanges();
      const source = await readImportFile(file);
      if (!current()) return;
      const preview = await api.previewArtworkMetadata(source);
      if (!current()) return;
      this.clearMetadataImport();
      this.metadataSource = source;
      this.metadataImport = preview;
    } catch (error) {
      // Do not leave an older file ready to confirm after an explicit replacement failed.
      if (current()) {
        this.clearMetadataImport();
        this.showMetadataImportError(error);
      }
    } finally { this.busy = false; this.change.detectChanges(); }
  }
  async confirmMetadataImport(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.batchState || this.metadataImportUnknown || !this.metadataImport || this.metadataSource === null) return;
    const source = this.metadataSource, preview = this.metadataImport;
    const digest = preview.digest, expectedCount = preview.artworks.length, context = this.csvExportContext;
    // Keep consent, the single native commit and its readback exclusive.
    this.busy = true;
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Importare tutti i record in anteprima? Nessun record esistente sarà sostituito.')))) return;
      if (!this.initialized || this.section !== 'settings' || this.settingsTab !== 'export' || this.csvExportContext !== context || this.batchState || this.metadataImportUnknown || this.metadataSource !== source || this.metadataImport !== preview || preview.digest !== digest || preview.artworks.length !== expectedCount) return;
      this.clearMetadataImport();
      // A rejected IPC or inconsistent acknowledgement can hide a committed write.
      try {
        const count = await api.importArtworkMetadata(source, digest);
        if (count === expectedCount && Number.isSafeInteger(count) && count > 0) {
          this.metadataImported = count;
        } else {
          this.metadataImportUnknown = true;
        }
      } catch {
        this.metadataImportUnknown = true;
      }
      // Refresh even on an uncertain reply, without losing an acknowledged success.
      // Do not allow another import or manual acknowledgement on a stale archive view.
      try {
        this.errorMessage = '';
        await this.refresh();
        if (this.errorMessage) throw new Error(this.errorMessage);
      } catch (error) {
        this.initialized = false;
        this.notice = '';
        this.archiveRecoveryError = [this.tr('Rilettura archivio non riuscita dopo l’importazione. Riavvia Repertica Studio prima di proseguire.'), this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      }
    } finally { this.busy = false; this.change.detectChanges(); }
  }

  async acknowledgeMetadataImport(): Promise<void> {
    if (this.busy || !this.initialized || !this.metadataImportUnknown) return;
    const section = this.section, context = this.csvExportContext;
    // Keep this acknowledgement exclusive until the native dialog settles.
    // Two pending dialogs could otherwise acknowledge two different uncertain imports.
    this.busy = true;
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Ho controllato manualmente l’archivio e non ripeterò alla cieca il pacchetto incerto.')))) return;
      if (!this.initialized || !this.metadataImportUnknown || this.section !== section || this.csvExportContext !== context) return;
      this.metadataImportUnknown = false;
    } finally { this.busy = false; this.change.detectChanges(); }
  }

  async exportLedger(kind: CsvRegisterKind): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'export') return;
    if (!Object.hasOwn(csvRegisterOptions, kind)) return;
    const option = csvRegisterOptions[kind], context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' &&
      this.settingsTab === 'export' && this.csvExportContext === context;
    // Keep the native Save dialog and the subsequent local write exclusive.
    this.busy = true;
    try {
      this.change.detectChanges();
      const destination = await save({
        title: this.tr(option.title),
        defaultPath: `ReperticaStudio-${option.filename}-${today()}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      });
      if (!current() || typeof destination !== 'string' || !destination.trim()) return;
      this.errorMessage = ''; this.notice = '';
      await api.exportLedgerCsv(kind, destination);
      // A read-only export does not require refreshing or mutating the archive.
      if (current()) this.notice = this.tr(option.success);
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async chooseRestoreFolder(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || this.batchState || this.metadataImportUnknown) return;
    let expected = this.restoreCandidate;
    const context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'backup' &&
      this.csvExportContext === context && !this.batchState && !this.metadataImportUnknown && this.restoreCandidate === expected;
    // Keep selection and inspection exclusive; a late response must not authorize a restore.
    this.busy = true;
    try {
      this.change.detectChanges();
      const selection = await open({ directory: true, multiple: false, title: 'Scegli una cartella di backup ReperticaStudio-backup-…' });
      if (!current() || typeof selection !== 'string' || !selection.trim()) return;
      // An explicit replacement consumes the old preview, even if inspection fails.
      this.restoreCandidate = expected = null;
      this.errorMessage = '';
      const candidate = await api.inspectBackup(selection);
      if (!current()) return;
      if (candidate?.verified !== true || typeof candidate.directory !== 'string' || !candidate.directory.trim()) {
        this.errorMessage = this.tr('Operazione non riuscita');
        return;
      }
      this.restoreCandidate = candidate;
    } catch (error) {
      if (current()) {
        this.restoreCandidate = null;
        this.errorMessage = this.error(error);
      }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async restoreSelectedBackup(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || this.batchState || !this.restoreCandidate || this.metadataImportUnknown) return;
    const candidate = this.restoreCandidate, preview = this.metadataImport, source = this.metadataSource;
    const directory = candidate.directory, context = this.csvExportContext;
    let submitted = false;
    if (candidate.verified !== true || typeof directory !== 'string' || !directory.trim()) return;
    this.busy = true;
    try {
      this.change.detectChanges();
      if (!(await confirmed('RIPRISTINO ARCHIVIO\n\nL’archivio locale attuale verrà sostituito con quello del backup. Una copia completa dell’archivio precedente verrà conservata accanto alla cartella dati.\n\nContinuare?'))) return;
      // Hold the lock across consent and restore; reject a changed view or import state.
      if (!this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || this.csvExportContext !== context || this.batchState || this.metadataImportUnknown || this.restoreCandidate !== candidate || candidate.directory !== directory || candidate.verified !== true || this.metadataImport !== preview || this.metadataSource !== source) return;
      if (preview != null || source != null) this.clearMetadataImport();
      this.errorMessage = ''; this.notice = '';
      // IPC failure may hide a completed swap. Never leave the old consent ready to retry.
      this.restoreCandidate = null;
      this.lastRestore = null;
      submitted = true;
      let restoreError = '';
      try {
        this.lastRestore = await api.restoreBackup(directory);
        if (!this.lastRestore || typeof this.lastRestore.previousArchive !== 'string' || !this.lastRestore.previousArchive.trim()) {
          this.lastRestore = null;
          restoreError = this.tr('Esito del ripristino non confermato');
        }
      } catch (error) {
        restoreError = this.error(error);
      }
      // A rejected IPC can follow a completed swap. Invalidate old cached data
      // before readback, even when the response was lost. Never retry the write.
      this.thumbnails = {};
      this.collectorThumbs = {};
      this.collectorImages = [];
      this.collectorPreviews = {};
      this.selectedArtworkIds.clear();
      this.selectedCollectorIds.clear();
      this.selectedCertificateIds.clear();
      this.expandedCollectorId = null;
      this.artworkCollectorFilter = 'all';
      this.viewerIndex = null;
      this.viewerArtworks = [];
      this.certificateRequest++;
      this.selectedCertificate = null;
      this.selectedSnapshot = null;
      this.certificatePreview = false;
      this.certificateImage = null;
      this.receiptAttachmentLoadVersion++;
      this.selectedReceiptSale = null;
      this.receiptAttachments = {};
      this.receiptAttachmentsLoading = false;
      this.receiptPreview = null;
      this.mediaAudit = null;
      this.schedule = null;
      this.closeGallery();
      const readErrors = [];
      // Some loaders report failures through errorMessage instead of rejecting.
      for (const read of [() => this.refresh(), () => this.loadAllocationPlan(), () => this.loadSchedule(),
        () => this.loadRestoredSettings(), () => this.loadRestoredCodePolicy()]) {
        this.errorMessage = '';
        try { await read(); }
        catch (error) { this.errorMessage = this.error(error); }
        if (this.errorMessage) readErrors.push(this.errorMessage);
      }
      this.errorMessage = restoreError;
      this.notice = '';
      if (readErrors.length) {
        this.errorMessage = [restoreError, this.tr('Rilettura archivio non riuscita dopo il ripristino. Riavvia Repertica Studio prima di proseguire.'), ...readErrors].filter(Boolean).join(' — ');
        this.initialized = false;
        this.archiveRecoveryError = this.errorMessage;
      } else if (!restoreError && this.lastRestore) {
        this.notice = this.tr('Archivio ripristinato e verificato. Copia precedente:') + ' ' + this.lastRestore.previousArchive;
      }
    } catch (error) {
      // Ignore an obsolete consent-dialog error, but never hide uncertainty after submission.
      if (submitted) {
        this.initialized = false;
        this.notice = '';
        this.archiveRecoveryError = [this.errorMessage, this.error(error), this.tr('Rilettura archivio non riuscita dopo il ripristino. Riavvia Repertica Studio prima di proseguire.')].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      } else if (this.csvExportContext === context && this.section === 'settings' && this.settingsTab === 'backup') {
        this.errorMessage = this.error(error);
      }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  bytes(value: number): string {
    return new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(value / 1048576) + ' MiB';
  }
  private async loadRestoredSettings(): Promise<void> {
    const stored = await api.getSettings();
    this.settings = stored;
    this.settingsDraft = {...stored};
    this.rateEuro = stored.base_price_cm2_cents / 100;
    this.defaultTaxPercent = stored.default_tax_bp / 100;
    this.profileDraft = { name: '', alias: '', coefficient: stored.artist_coefficient };
    this.languageChoice = stored.ui_language ?? 'system';
    this.selectLanguage();
  }
  private async loadRestoredCodePolicy(): Promise<void> {
    this.codePolicy = await api.getArchiveCodePolicy();
  }
  async loadFinanceYear(): Promise<void> {
    try {
      [this.finances,this.receiptYear] = await Promise.all([
        api.financeOverview(this.financeYear), api.receiptYearOverview(this.financeYear)
      ]);
      this.errorMessage = '';
    } catch (e) { this.errorMessage = this.error(e); }
    this.change.detectChanges();
  }
  monthName(month: string): string {
    const date = new Date(month + '-01T12:00:00');
    return date.toLocaleDateString(this.language, {month:'short'});
  }
  chartWidth(value: number): number {
    const limit = Math.max(1,...(this.finances?.months.map(m=>Math.max(m.gross_cents,m.expense_cents)) ?? [1]));
    return Math.max(0,Math.min(100,Math.round(value/limit*100)));
  }
  categoryLabel(code:string):string {
    const value=this.expenseCategories.find(c=>c.code===code);
    return value ? this.tr(value.label) : code;
  }
  async saveEconomySettings(): Promise<void> {
    const base=Math.round(this.rateEuro*100);
    const tax=Math.round(this.defaultTaxPercent*100);
    const draft: StudioSettings = {...this.settingsDraft,
      base_price_cm2_cents:base,default_tax_bp:tax,
      ui_language:this.languageChoice==='system'?null:this.languageChoice as AppLanguage};
    if (await this.run(async()=>{this.settings=await api.saveSettings(draft);this.settingsDraft={...this.settings};},
      this.tr('Salva impostazioni'))) {
      this.applyLanguage(this.languageChoice==='system'?this.systemLanguage:chooseLanguage(this.languageChoice));
      await this.loadFinanceYear();
    }
  }
  weekdayLabel(day: number): string {
    // 2024-01-01 was a Monday.
    return new Date(2024, 0, 1 + day).toLocaleDateString(this.language, { weekday: 'long' });
  }
  dateTime(value: string): string {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString(this.language, { dateStyle: 'medium', timeStyle: 'short' });
  }
  async loadSchedule(): Promise<void> {
    try {
      this.schedule = await api.getBackupSchedule();
      const s = this.schedule;
      this.scheduleDraft = { enabled: s.enabled, frequency: s.frequency, time_of_day: s.time_of_day, weekday: s.weekday,
        day_of_month: s.day_of_month, destination: s.destination, keep_last: s.keep_last };
    } catch (error) { this.schedule = null; this.errorMessage = this.error(error); }
  }
  private sameScheduleConfig(a: BackupScheduleInput, b: BackupScheduleInput): boolean {
    return a.enabled === b.enabled && a.frequency === b.frequency && a.time_of_day === b.time_of_day &&
      a.weekday === b.weekday && a.day_of_month === b.day_of_month &&
      a.destination === b.destination && a.keep_last === b.keep_last;
  }
  private scheduleInput(): BackupScheduleInput | null {
    return this.normalizedScheduleConfig(this.scheduleDraft);
  }
  private normalizedScheduleConfig(d: BackupScheduleInput): BackupScheduleInput | null {
    if (!d || typeof d !== 'object') return null;
    if (typeof d.enabled !== 'boolean' || !['DAILY', 'WEEKLY', 'MONTHLY'].includes(d.frequency) ||
        typeof d.time_of_day !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(d.time_of_day) ||
        !Number.isInteger(d.weekday) || d.weekday < 0 || d.weekday > 6 ||
        !Number.isInteger(d.day_of_month) || d.day_of_month < 1 || d.day_of_month > 28 ||
        !Number.isInteger(d.keep_last) || d.keep_last < 0 || d.keep_last > 365 ||
        (d.destination !== null && typeof d.destination !== 'string')) return null;
    const destination = d.destination?.trim() || null;
    if (d.enabled && !destination) return null;
    return { enabled: d.enabled, frequency: d.frequency, time_of_day: d.time_of_day,
      weekday: d.weekday, day_of_month: d.day_of_month, destination, keep_last: d.keep_last };
  }
  get scheduleDraftDiffers(): boolean {
    return !!this.schedule && !this.sameScheduleConfig(this.scheduleDraft, this.schedule);
  }
  async recoverBackupSchedule(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup') return;
    const context = this.csvExportContext, previous = this.schedule;
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'backup' &&
      this.csvExportContext === context && this.schedule === previous;
    this.busy = true; this.notice = ''; this.errorMessage = '';
    try {
      this.change.detectChanges();
      const saved = await api.getBackupSchedule();
      if (!current()) return;
      const config = this.normalizedScheduleConfig(saved);
      if (!config || !this.sameScheduleConfig(config, saved) ||
          ![null, 'OK', 'ERROR'].includes(saved.last_status) ||
          [saved.last_success_at, saved.last_attempt_at, saved.last_message, saved.last_directory, saved.next_run_at]
            .some(value => value !== null && typeof value !== 'string')) {
        throw Error(this.tr('Operazione non riuscita'));
      }
      // Reading the persisted state does not apply or discard any unsaved edits.
      // An automatic-backup event may have delivered newer state during the read.
      this.schedule = saved;
    } catch (error) {
      if (current()) { this.schedule = null; this.errorMessage = this.error(error); }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  useSavedBackupSchedule(): void {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || !this.schedule) return;
    const config = this.normalizedScheduleConfig(this.schedule);
    if (!config || !this.sameScheduleConfig(config, this.schedule)) return;
    this.scheduleDraft = config;
    this.notice = ''; this.errorMessage = '';
  }
  get canRunScheduledBackup(): boolean {
    const input = this.scheduleInput();
    return !!(this.initialized && !this.busy && this.section === 'settings' && this.settingsTab === 'backup' &&
      this.schedule && input?.destination && this.sameScheduleConfig(input, this.schedule));
  }
  async chooseScheduleDestination(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || !this.scheduleDraft.enabled) return;
    const draft = this.scheduleDraft, previous = { ...draft }, context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'backup' &&
      this.csvExportContext === context && this.scheduleDraft === draft && this.sameScheduleConfig(draft, previous);
    this.busy = true;
    try {
      this.change.detectChanges();
      const selection = await open({ directory: true, multiple: false, title: this.tr('Cartella di destinazione') });
      if (!current() || typeof selection !== 'string' || !selection.trim()) return;
      draft.destination = selection;
      this.errorMessage = '';
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async saveBackupSchedule(): Promise<void> {
    if (this.busy || !this.initialized || this.section !== 'settings' || this.settingsTab !== 'backup' || !this.schedule) return;
    const input = this.scheduleInput(), context = this.csvExportContext;
    if (!input) { this.errorMessage = this.tr('Operazione non riuscita'); this.notice = ''; return; }
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'backup' &&
      this.csvExportContext === context;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    // A lost response must not leave the previous settings ready to run.
    this.schedule = null;
    try {
      this.change.detectChanges();
      const saved = await api.saveBackupSchedule(input);
      if (!this.sameScheduleConfig(input, saved)) throw Error(this.tr('Operazione non riuscita'));
      this.schedule = saved;
      if (current()) this.notice = this.tr('Backup automatico salvato');
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async runBackupNow(): Promise<void> {
    if (!this.canRunScheduledBackup || !this.schedule) return;
    const input = this.schedule, context = this.csvExportContext;
    const current = () => this.initialized && this.section === 'settings' && this.settingsTab === 'backup' &&
      this.csvExportContext === context;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      this.change.detectChanges();
      const result = await api.runBackupNow();
      if (!this.sameScheduleConfig(input, result)) throw Error(this.tr('Operazione non riuscita'));
      this.schedule = result;
      if (current()) {
        if (result.last_status === 'OK') this.notice = this.tr('Backup completato');
        else this.errorMessage = result.last_message ?? this.tr('Operazione non riuscita');
      }
    } catch (error) {
      this.schedule = null;
      if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async loadAllocationPlan(): Promise<void> {
    try {
      this.allocationPlan = await api.getAllocationPlan();
      this.resetAllocationDraft();
    } catch (error) { this.errorMessage = this.error(error); }
  }
  private resetAllocationDraft(): void {
    this.allocationDraft = {
      enabled: this.allocationPlan.enabled,
      parts: this.allocationPlan.parts.map(p => ({ id: p.id, name: p.name, percent: p.share_bp / 100, pays_expenses: p.pays_expenses }))
    };
  }
  addAllocationPart(): void {
    if (this.allocationDraft.parts.length >= 12) return;
    this.allocationDraft.parts = [...this.allocationDraft.parts, { name: '', percent: 0, pays_expenses: false }];
  }
  removeAllocationPart(index: number): void {
    if (this.allocationDraft.parts.length <= 1) return;
    this.allocationDraft.parts = this.allocationDraft.parts.filter((_, i) => i !== index);
  }
  splitAllocationEvenly(): void {
    const parts = this.allocationDraft.parts;
    if (!parts.length) return;
    const base = Math.floor(10000 / parts.length);
    parts.forEach((p, i) => p.percent = (i === parts.length - 1 ? 10000 - base * (parts.length - 1) : base) / 100);
  }
  get allocationTotal(): number {
    return this.allocationDraft.parts.reduce((sum, p) => sum + Math.round((Number(p.percent) || 0) * 100), 0) / 100;
  }
  get allocationValid(): boolean {
    const parts = this.allocationDraft.parts;
    const names = parts.map(p => p.name.trim().toLowerCase());
    return parts.length > 0 && parts.every(p => p.name.trim() && Number.isFinite(Number(p.percent)) && p.percent >= 0 && p.percent <= 100)
      && new Set(names).size === names.length && Math.round(this.allocationTotal * 100) === 10000;
  }
  async saveAllocationPlan(): Promise<void> {
    if (this.allocationDraft.enabled && !this.allocationValid) { this.errorMessage = this.tr('Deve essere 100%'); return; }
    const input = {
      enabled: this.allocationDraft.enabled,
      parts: this.allocationDraft.parts.map(p => ({ id: p.id, name: p.name.trim(),
        share_bp: Math.round((Number(p.percent) || 0) * 100), pays_expenses: p.pays_expenses }))
    };
    if (await this.run(async () => { this.allocationPlan = await api.saveAllocationPlan(input); },
      this.tr('Ripartizione salvata'))) {
      this.resetAllocationDraft();
      await this.loadFinanceYear();
    }
  }
  private readonly defaultPartNames: Record<string, string> = { personal: 'Personale', activity: 'Attività', savings: 'Risparmio' };
  /** The three default parts are shown in the interface language until the artist renames them. */
  partName(id: string, name: string): string {
    return this.defaultPartNames[id] === name ? this.tr(name) : name;
  }
  /** Parts an expense can be charged to; a part that is no longer offered stays selectable on old expenses. */
  get expenseFunds(): AllocationPart[] {
    const funds = this.allocationPlan.parts.filter(p => p.pays_expenses);
    const current = this.expenseDraft.fund;
    return current && !funds.some(p => p.id === current)
      ? [...funds, { id: current, name: this.fundLabel(current), share_bp: 0, pays_expenses: true, position: 99, active: false }]
      : funds;
  }
  fundLabel(fund: string | null): string {
    if (!fund) return '—';
    const part = this.finances?.parts.find(p => p.part_id === fund) ?? this.allocationPlan.parts.find(p => p.id === fund);
    const name = part ? ('name' in part ? part.name : '') : '';
    return name ? this.partName(fund, name) : fund;
  }
  selectLanguage(): void {
    this.applyLanguage(this.languageChoice === 'system' ? this.systemLanguage : chooseLanguage(this.languageChoice));
  }
  newExpense(): void {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError || this.expenseDialog) return;
    this.expenseDialogContext = this.csvExportContext;
    this.expenseEditSnapshot = null;
    this.expenseDraft={id:undefined,expense_date:today(),category:'painting-materials',description:'',amount_eur:null,
      fund:this.allocationPlan.parts.find(p=>p.pays_expenses)?.id ?? null,supplier:null,purchase_url:null,notes:null};
    this.expenseDialog=true;
  }
  get expenseCategoryOptions(): {code:string;label:string}[] {
    const code = this.expenseDraft.category;
    return this.expenseCategories.some(c => c.code === code)
      ? this.expenseCategories : [...this.expenseCategories, { code, label: code }];
  }
  repeatExpense(e: Expense): void {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError || this.expenseDialog) return;
    if (!this.expenses.includes(e)) return;
    this.expenseDialogContext = this.csvExportContext;
    this.expenseEditSnapshot = null;
    this.expenseDraft = repeatExpenseDraft(e, today(), this.allocationPlan.parts);
    this.expenseDialog = true;
  }
  editExpense(e: Expense): void {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError || this.expenseDialog) return;
    if (!this.expenses.includes(e)) return;
    this.expenseDialogContext = this.csvExportContext;
    this.expenseEditSnapshot = JSON.stringify(e);
    this.expenseDraft={id:e.id,expense_date:e.expense_date,category:e.category,description:e.description,
      amount_eur:e.amount_cents/100,fund:e.fund,supplier:e.supplier,purchase_url:e.purchase_url,notes:e.notes};
    this.expenseDialog=true;
  }
  async saveExpense(): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError || !this.expenseDialog) return;
    const draft = this.expenseDraft;
    const previous = draft.id ? this.expenses.find(e => e.id === draft.id) : undefined;
    if (this.expenseDialogContext !== this.csvExportContext ||
        (draft.id ? !previous || JSON.stringify(previous) !== this.expenseEditSnapshot : this.expenseEditSnapshot !== null)) {
      this.errorMessage = this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
      return;
    }
    const value = draft.amount_eur;
    const cents = typeof value === 'number' ? Math.round(value * 100) : NaN;
    if (typeof value !== 'number' || !Number.isSafeInteger(cents) || cents <= 0 ||
        cents > 100_000_000_000 || Math.abs(value * 100 - cents) > 0.00002) {
      this.errorMessage = this.tr('Importo spesa (€)'); return;
    }
    const day = Date.parse(draft.expense_date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expense_date) || !Number.isFinite(day) ||
        new Date(day).toISOString().slice(0, 10) !== draft.expense_date ||
        !draft.category.trim() || [...draft.category].length > 120 ||
        !draft.description.trim() || [...draft.description].length > 1500 ||
        (draft.supplier !== null && [...draft.supplier].length > 400) ||
        (draft.purchase_url !== null && [...draft.purchase_url].length > 2000) ||
        (draft.purchase_url?.trim() && !/^https?:\/\//.test(draft.purchase_url.trim())) ||
        (draft.notes !== null && [...draft.notes].length > 20000) ||
        (draft.fund !== null && !this.allocationPlan.parts.some(p => p.id === draft.fund && p.pays_expenses))) {
      this.errorMessage = this.tr('Dati spesa non validi'); return;
    }
    const input: ExpenseInput = {
      id: draft.id, expense_date: draft.expense_date, category: draft.category.trim(),
      description: draft.description.trim(), amount_cents: cents, fund: draft.fund,
      supplier: draft.supplier?.trim() || null, purchase_url: draft.purchase_url?.trim() || null,
      notes: draft.notes?.trim() || null
    };
    const previousIds = new Set(this.expenses.map(e => e.id));
    const uncertain = this.tr('Esito del salvataggio spesa non verificabile. Riavvia Repertica Studio e controlla le spese registrate prima di riprovare.');
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      let saved: Expense | undefined;
      let writeError = '';
      try { saved = await api.saveExpense(input); }
      catch (error) { writeError = this.error(error) || uncertain; }
      // A failed IPC can have committed. Read back once, never resubmit.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      const persisted = saved ? this.expenses.filter(e => e.id === saved?.id) : [];
      const matches = saved && typeof saved.id === 'string' && !!saved.id &&
        (input.id ? saved.id === input.id : !previousIds.has(saved.id)) &&
        saved.expense_date === input.expense_date && saved.category === input.category &&
        saved.description === input.description && saved.amount_cents === input.amount_cents &&
        saved.fund === input.fund && saved.supplier === input.supplier &&
        saved.purchase_url === input.purchase_url && saved.notes === input.notes &&
        persisted.length === 1 && persisted[0].expense_date === saved.expense_date &&
        persisted[0].category === saved.category && persisted[0].description === saved.description &&
        persisted[0].amount_cents === saved.amount_cents && persisted[0].fund === saved.fund &&
        persisted[0].supplier === saved.supplier && persisted[0].purchase_url === saved.purchase_url &&
        persisted[0].notes === saved.notes && persisted[0].created_at === saved.created_at &&
        persisted[0].updated_at === saved.updated_at &&
        (!previous || saved.created_at === previous.created_at);
      if (writeError || this.errorMessage || !matches) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Salva spesa');
      if (this.expenseDraft === draft) {
        this.expenseDialog = false;
        this.expenseEditSnapshot = null;
        this.expenseDialogContext = -1;
      }
    } catch (error) {
      this.notice = '';
      this.initialized = false;
      this.archiveRecoveryError = [uncertain, this.error(error)].filter(Boolean).join(' — ');
      this.errorMessage = this.archiveRecoveryError;
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async deleteExpense(e: Expense): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError || this.section !== 'finance' ||
        this.expenseDialog || !this.visibleExpenses.includes(e) || !e.id ||
        this.expenses.filter(item => item.id === e.id).length !== 1) return;
    const expenses = this.expenses;
    const snapshot = JSON.stringify(e);
    const id = e.id;
    const context = this.csvExportContext;
    const otherIds = new Set(expenses.filter(item => item.id !== id).map(item => item.id));
    const year = this.financeYear;
    const search = this.expenseSearch;
    const category = this.expenseCategoryFilter;
    const fund = this.expenseFundFilter;
    const from = this.expenseFrom;
    const to = this.expenseTo;
    const current = () => this.initialized && !this.loading && !this.archiveRecoveryError &&
      this.csvExportContext === context && this.section === 'finance' &&
      !this.expenseDialog && this.expenses === expenses && this.financeYear === year &&
      this.expenseSearch === search && this.expenseCategoryFilter === category &&
      this.expenseFundFilter === fund && this.expenseFrom === from && this.expenseTo === to &&
      this.visibleExpenses.includes(e) && expenses.filter(item => item.id === id).length === 1 &&
      JSON.stringify(e) === snapshot;
    const uncertain = this.tr('Esito dell’eliminazione spesa non verificabile. Riavvia Repertica Studio e controlla le spese registrate prima di riprovare.');
    let submitted = false;
    this.busy = true;
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Elimina') + ': ' + e.description + ' (' +
          this.date(e.expense_date) + ', ' + this.euros(e.amount_cents) + ')?')) || !current()) return;
      this.errorMessage = ''; this.notice = '';
      submitted = true;
      let writeError = '';
      try { await api.deleteExpense(id); }
      catch (error) { writeError = this.error(error) || uncertain; }
      // A lost response can follow a committed deletion. Never send the delete again.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      const remainingIds = new Set(this.expenses.map(item => item.id));
      const verified = this.expenses !== expenses && !remainingIds.has(id) &&
        remainingIds.size === this.expenses.length &&
        [...otherIds].every(otherId => remainingIds.has(otherId));
      if (writeError || this.errorMessage || !verified) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Elimina');
    } catch (error) {
      if (submitted) {
        this.initialized = false;
        this.notice = '';
        this.archiveRecoveryError = [uncertain, this.errorMessage, this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      } else {
        this.errorMessage = this.tr(this.error(error));
      }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  openViewer(artwork: Artwork): void {
    // A snapshot: the list getter builds a new array on every change detection.
    const list = [...this.visibleArtworks];
    const index = list.findIndex(a => a.id === artwork.id);
    if (index >= 0) { this.viewerArtworks = list; this.viewerIndex = index; }
  }
  get buyersByArtwork(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.salesByArtwork).map(([id, sale]) => [id, sale.collector_name]));
  }
  // ---------------------------------------------------------------- price
  get priceRules() { return { rateCm2Cents: this.settings.base_price_cm2_cents, artistCoefficient: this.settings.artist_coefficient }; }
  /** Price of the artwork in the form, recalculated as the measures, coefficient or fixed price change. */
  get draftPrice() {
    const d = this.artworkDraft;
    return draftPriceFor(this.priceMode, d.width_cm, d.height_cm, this.priceRules, d.artist_coefficient_override, d.fixed_price_cents);
  }
  get fixedPriceEur(): number | null { return this.artworkDraft.fixed_price_cents === null ? null : this.artworkDraft.fixed_price_cents / 100; }
  setFixedPriceEur(value: number | null): void {
    this.artworkDraft.fixed_price_cents = fixedPriceCentsFromEuros(value);
  }
  setPriceMode(mode: PriceMode): void {
    const d = this.artworkDraft;
    if (mode === 'coefficient' && d.artist_coefficient_override === null) d.artist_coefficient_override = this.settings.artist_coefficient;
    // Starting a fixed price from the calculated one is usually what the artist wants to round off.
    if (mode === 'fixed' && d.fixed_price_cents === null) d.fixed_price_cents = this.draftPrice.cents !== null ? Math.round(this.draftPrice.cents / 100) * 100 : null;
    this.priceMode = mode;
  }
  /** The price fields to store for the chosen mode, or null (with a message shown) when the input is incomplete. */
  private priceFields() {
    const d = this.artworkDraft;
    const fields = priceFieldsFor(this.priceMode, d.artist_coefficient_override, d.fixed_price_cents);
    if ('error' in fields) { this.errorMessage = this.tr(fields.error); return null; }
    return fields;
  }
  /** Price of a stored artwork, with how it was obtained (for the archive and the viewer). */
  priceInfo(a: Artwork) { return priceOf(a.width_cm, a.height_cm, this.priceRules, a.artist_coefficient_override, a.fixed_price_cents); }
  priceLabel(a: Artwork): string {
    const info = this.priceInfo(a);
    return info.cents === null ? '—' : this.euros(info.cents);
  }
  priceNote(a: Artwork): string {
    if (a.fixed_price_cents !== null) return this.tr('Prezzo fisso');
    return a.artist_coefficient_override !== null ? this.tr('Coefficiente') + ' ' + a.artist_coefficient_override : '';
  }
  get pricesByArtwork(): Record<string, string> {
    return Object.fromEntries(this.viewerArtworks.map(a => [a.id, this.priceLabel(a) + (this.priceNote(a) ? ' · ' + this.priceNote(a) : '')]));
  }
  exampleCents(size: { width: number; height: number }, coefficient: number): number | null {
    return examplePriceCents(size, this.priceRules, coefficient);
  }
  /** Same examples for the economy settings, which edit the rate and the coefficient before saving. */
  exampleCentsDraft(size: { width: number; height: number }): number | null {
    return examplePriceCents(size, { rateCm2Cents: Math.round(this.rateEuro * 100), artistCoefficient: this.settingsDraft.artist_coefficient }, this.settingsDraft.artist_coefficient);
  }
  private syncMenus(): void {
    this.techniqueMenu = menuStateFor(TECHNIQUES, this.artworkDraft.technique);
    this.supportMenu = menuStateFor(SUPPORTS, this.artworkDraft.support);
  }
  setTechniqueChoice(choice: string): void {
    this.techniqueMenu = { choice, other: choice === 'Altro' ? this.techniqueMenu.other : '' };
    this.artworkDraft.technique = valueFor(this.techniqueMenu.choice, this.techniqueMenu.other);
  }
  setTechniqueOther(text: string): void {
    this.techniqueMenu = { ...this.techniqueMenu, other: text };
    this.artworkDraft.technique = valueFor(this.techniqueMenu.choice, text);
  }
  setSupportChoice(choice: string): void {
    this.supportMenu = { choice, other: choice === 'Altro' ? this.supportMenu.other : '' };
    this.artworkDraft.support = valueFor(this.supportMenu.choice, this.supportMenu.other);
  }
  setSupportOther(text: string): void {
    this.supportMenu = { ...this.supportMenu, other: text };
    this.artworkDraft.support = valueFor(this.supportMenu.choice, text);
  }
  private freshNewSale() {
    return { collector_id: '', new_collector_name: null as string | null, amount_eur: null as number | null,
      taxes_eur: 0, shipping_eur: 0, sold_at: today(), notes: null as string | null };
  }
  fileName(path: string): string { return path.split(/[\\/]/).pop() ?? path; }
  async newArtwork(): Promise<void> {
    this.artworkDraft = freshArtwork(); this.priceMode = 'auto'; this.syncMenus();
    this.newCover = null; this.newGallery = []; this.newRawPath = null; this.withSale = false; this.sessionImports.clear();
    this.newSaleDraft = this.freshNewSale(); this.newSalePayment = emptyPayment(today()); this.nextCode = '';
    this.artworkDialog = true;
    await this.refreshNextCode();
  }
  async refreshNextCode(): Promise<void> {
    if (this.artworkDraft.id || !this.initialized) return;
    try { this.nextCode = await api.nextArchiveCode(this.artworkDraft.year); } catch { this.nextCode = ''; }
    this.change.detectChanges();
  }
  // Every picture goes through the library, so it can be cropped and corrected right away.
  private async toPending(id: string, label: string, large: boolean): Promise<PendingPhoto> {
    let thumb = '';
    try { thumb = large ? (await api.mediaPreview(id, 720)).data_url : await api.mediaThumbnail(id); }
    catch (error) { this.errorMessage = this.error(error); }
    return { mediaId: id, label, thumb, kind: 'OTHER' };
  }
  private async importToLibrary(paths: string[]): Promise<MediaItem[]> {
    if (!paths.length) return [];
    const result = await api.mediaImport(paths);
    if (result.failed.length) this.errorMessage = result.failed.map(f => `${f.path}: ${f.message}`).join(' · ');
    for (const item of result.imported) this.sessionImports.add(item.id);
    return result.imported;
  }
  async openPhotoEditor(mediaId: string, label: string, done: () => Promise<void> | void): Promise<void> {
    try {
      this.photoEditor = { mediaId, label, source: await api.mediaPreview(mediaId, 1400), done };
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  readonly previewLibraryEdit = (operations: EditOperation[]): Promise<PreviewData> =>
    api.mediaPreview(this.photoEditor!.mediaId, 1400, operations);
  async applyLibraryEdit(operations: EditOperation[]): Promise<void> {
    const editor = this.photoEditor;
    if (!editor) return;
    try {
      await api.mediaApplyEdit(editor.mediaId, operations);
      this.photoEditor = null;
      await editor.done();
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async closePhotoEditor(): Promise<void> {
    const editor = this.photoEditor;
    this.photoEditor = null;
    if (editor) await editor.done();
    this.change.detectChanges();
  }
  async pickCover(): Promise<void> {
    if (this.busy) return;
    try {
      const path = await this.pickPhoto(this.tr('Scegli copertina…'));
      if (!path) return;
      this.busy = true; this.change.detectChanges();
      const [item] = await this.importToLibrary([path]);
      if (item) {
        const label = item.title || item.original_name;
        this.newCover = await this.toPending(item.id, label, true);
        this.busy = false;
        await this.openPhotoEditor(item.id, label, async () => { this.newCover = await this.toPending(item.id, label, true); });
      }
    } catch (error) { this.errorMessage = this.error(error); }
    finally { this.busy = false; }
    this.change.detectChanges();
  }
  async pickGalleryPhotos(): Promise<void> {
    if (this.busy) return;
    try {
      const selected = await open({ directory: false, multiple: true, title: this.tr('Aggiungi fotografie…'),
        filters: [{ name: 'JPEG / PNG / WebP', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
      const paths = (Array.isArray(selected) ? selected : typeof selected === 'string' ? [selected] : []).slice(0, 20 - this.newGallery.length);
      if (!paths.length) return;
      this.busy = true; this.change.detectChanges();
      for (const item of await this.importToLibrary(paths)) {
        this.newGallery = [...this.newGallery, await this.toPending(item.id, item.title || item.original_name, false)];
      }
    } catch (error) { this.errorMessage = this.error(error); }
    finally { this.busy = false; }
    this.change.detectChanges();
  }
  removeNewGalleryPhoto(index: number): void { this.newGallery = this.newGallery.filter((_, i) => i !== index); }
  async editNewPhoto(cover: boolean, index = 0): Promise<void> {
    const photo = cover ? this.newCover : this.newGallery[index];
    if (!photo) return;
    await this.openPhotoEditor(photo.mediaId, photo.label, async () => {
      const refreshed = { ...(await this.toPending(photo.mediaId, photo.label, cover)), kind: photo.kind };
      if (cover) this.newCover = refreshed;
      else this.newGallery = this.newGallery.map(p => p.mediaId === photo.mediaId ? refreshed : p);
    });
  }
  openLibraryPicker(purpose: 'new-cover' | 'new-gallery' | 'existing-cover' | 'existing-gallery', artworkId?: string): void {
    if (this.busy) return;
    if (purpose === 'existing-cover') {
      const artwork = this.artworks.find(a => a.id === artworkId);
      if (!this.initialized || this.loading || !this.artworkDialog ||
          !artwork || this.artworkDraft.id !== artworkId) return;
      const section = this.section;
      const draft = this.artworkDraft;
      const artworks = this.artworks;
      const snapshot = JSON.stringify(artwork);
      const coverCurrent = () => this.initialized && !this.loading && this.artworkDialog &&
        this.section === section && this.artworkDraft === draft && draft.id === artworkId &&
        this.artworks === artworks && artworks.includes(artwork) && JSON.stringify(artwork) === snapshot;
      this.libraryPicker = { purpose, artworkId, coverCurrent };
      return;
    }
    if (purpose === 'existing-gallery') {
      const artwork = this.galleryArtwork;
      const artworks = this.artworks;
      const entry = artworks.find(a => a.id === artworkId);
      if (!this.initialized || this.loading || !artwork || artwork.id !== artworkId ||
          !entry || this.galleryImages.length >= 20) return;
      const section = this.section;
      const images = this.galleryImages;
      const snapshot = JSON.stringify(images);
      const artworkSnapshot = JSON.stringify(entry);
      const caption = this.galleryCaption;
      const kind = this.galleryKind;
      const galleryCurrent = () => this.initialized && !this.loading && this.section === section &&
        this.galleryArtwork === artwork && artwork.id === artworkId &&
        this.artworks === artworks && artworks.includes(entry) && JSON.stringify(entry) === artworkSnapshot &&
        this.galleryImages === images && JSON.stringify(images) === snapshot && images.length < 20 &&
        this.galleryCaption === caption && this.galleryKind === kind;
      this.libraryPicker = { purpose, artworkId, galleryCurrent };
      return;
    }
    this.libraryPicker = { purpose, artworkId };
  }
  async onLibraryPicked(item: MediaItem, picker = this.libraryPicker): Promise<void> {
    if (!picker || picker !== this.libraryPicker || this.busy) return;
    if (picker.purpose === 'existing-cover') {
      const current = () => this.libraryPicker === picker && picker.coverCurrent?.() === true;
      if (!current()) { this.libraryPicker = null; this.change.detectChanges(); return; }
      const artwork = this.artworks.find(a => a.id === picker.artworkId);
      if (!artwork || item.state !== 'ACTIVE') return;
      const mediaId = item.id;
      const revision = item.current_revision_id;
      const imagePath = item.image_path;
      const name = item.original_name;
      this.busy = true;
      try {
        this.change.detectChanges();
        if (artwork.image_path && (!(await confirmed(this.tr('Cambia copertina…') + ': ' +
            artwork.title + '\n' + this.fileName(artwork.image_path) + ' → ' + name + '?')) || !current())) return;
        this.errorMessage = ''; this.notice = '';
        const detail = await api.mediaDetail(mediaId);
        if (!current()) return;
        if (detail.item.id !== mediaId || detail.item.state !== 'ACTIVE' ||
            detail.item.current_revision_id !== revision || detail.item.image_path !== imagePath ||
            detail.item.original_name !== name) {
          this.errorMessage = this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
          return;
        }
        delete this.thumbnails[artwork.id];
        try {
          await api.artworkSetCoverFromMedia(artwork.id, mediaId);
        } catch (error) {
          try { await this.refresh(); } catch { /* preserve original error */ }
          this.errorMessage = this.error(error);
          return;
        }
        await this.refresh();
        if (!this.errorMessage) this.notice = this.tr('Copertina aggiornata');
      } catch (error) {
        this.errorMessage = this.error(error);
      } finally {
        if (this.libraryPicker === picker) this.libraryPicker = null;
        this.busy = false;
        this.change.detectChanges();
      }
      return;
    }
    if (picker.purpose === 'existing-gallery') {
      const current = () => this.libraryPicker === picker && picker.galleryCurrent?.() === true;
      if (!current()) { this.libraryPicker = null; this.change.detectChanges(); return; }
      const artworkId = picker.artworkId;
      if (!artworkId || item.state !== 'ACTIVE') return;
      const mediaId = item.id;
      const revision = item.current_revision_id;
      const path = item.image_path;
      const name = item.original_name;
      const caption = this.galleryCaption || null;
      const kind = this.galleryKind;
      this.busy = true;
      try {
        this.errorMessage = ''; this.notice = '';
        this.change.detectChanges();
        const detail = await api.mediaDetail(mediaId);
        if (!current()) return;
        if (detail.item.id !== mediaId || detail.item.state !== 'ACTIVE' ||
            detail.item.current_revision_id !== revision || detail.item.image_path !== path ||
            detail.item.original_name !== name) {
          this.errorMessage = this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
          return;
        }
        try {
          await api.artworkAddGalleryFromMedia(artworkId, mediaId, caption, kind);
        } catch (error) {
          // A write may have succeeded before an error was delivered. Read back, never retry it.
          if (current()) {
            try {
              const images = await api.listArtworkGallery(artworkId);
              if (current()) this.galleryImages = images;
            } catch { /* preserve original error */ }
          }
          this.errorMessage = this.error(error);
          return;
        }
        if (!current()) return;
        const images = await api.listArtworkGallery(artworkId);
        if (!current()) return;
        this.galleryImages = images;
        this.galleryCaption = '';
        this.notice = this.tr('Fotografia aggiunta alla galleria');
      } catch (error) {
        this.errorMessage = this.error(error);
      } finally {
        if (this.libraryPicker === picker) this.libraryPicker = null;
        this.busy = false;
        this.change.detectChanges();
      }
      return;
    }
    this.libraryPicker = null;
    const label = item.title || item.original_name;
    try {
      if (picker.purpose === 'new-cover') {
        this.newCover = await this.toPending(item.id, label, true);
      } else if (picker.purpose === 'new-gallery') {
        if (this.newGallery.length < 20 && !this.newGallery.some(g => g.mediaId === item.id)) {
          this.newGallery = [...this.newGallery, await this.toPending(item.id, label, false)];
        }
      }
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  /** Edit a picture that is already stored (the artwork shows the new version straight away). */
  private async editStoredPicture(path: string | null, done: () => Promise<void>): Promise<void> {
    if (!path) return;
    try {
      const id = await api.mediaIdForPath(path);
      if (!id) { this.errorMessage = this.tr('Immagine non trovata nella libreria'); return; }
      await this.openPhotoEditor(id, this.fileName(path), done);
    } catch (error) { this.errorMessage = this.error(error); }
  }
  async editCoverPicture(): Promise<void> {
    const artwork = this.editingArtwork;
    if (!artwork) return;
    await this.editStoredPicture(artwork.image_path, async () => { delete this.thumbnails[artwork.id]; await this.refresh(); });
  }
  async editGalleryPicture(image: GalleryImage): Promise<void> {
    const artwork = this.galleryArtwork;
    if (!artwork) return;
    await this.editStoredPicture(image.image_path, async () => {
      this.galleryPreviews = {};
      this.galleryImages = await api.listArtworkGallery(artwork.id);
      await this.refresh();
    });
  }
  /** Pictures imported for a dialog that was not completed are moved to the trash (recoverable there). */
  private async finishPhotoSession(keep: Set<string>): Promise<void> {
    const leftovers = [...this.sessionImports].filter(id => !keep.has(id));
    this.sessionImports.clear();
    for (const id of leftovers) { try { await api.mediaTrash(id); } catch { /* in use or already gone */ } }
  }
  async cancelArtworkDialog(): Promise<void> {
    this.artworkDialog = false;
    await this.finishPhotoSession(new Set());
  }
  async pickRaw(): Promise<void> {
    try {
      const selected = await open({ directory: false, multiple: false, title: this.tr('Scegli file RAW…'),
        filters: [{ name: 'RAW', extensions: this.rawExtensions }] });
      if (typeof selected === 'string') this.newRawPath = selected;
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async attachRaw(artworkId: string): Promise<void> {
    await this.changeRaw(artworkId, false);
  }
  async removeRaw(artworkId: string): Promise<void> {
    await this.changeRaw(artworkId, true);
  }
  private async changeRaw(artworkId: string, removing: boolean): Promise<void> {
    if (this.busy || this.loading || !this.initialized || !this.artworkDialog ||
        this.artworkDraft.id !== artworkId || !this.editingArtwork) return;
    const draft = this.artworkDraft;
    const artworks = this.artworks;
    const artwork = this.editingArtwork;
    const rawIndex = this.rawByArtwork;
    const raw = rawIndex[artworkId];
    if (removing && !raw) return;
    const snapshot = JSON.stringify(raw);
    const section = this.section;
    const current = () => this.initialized && !this.loading && this.artworkDialog &&
      this.section === section && this.artworkDraft === draft && draft.id === artworkId &&
      this.artworks === artworks && this.editingArtwork === artwork &&
      this.rawByArtwork === rawIndex && JSON.stringify(rawIndex[artworkId]) === snapshot;
    this.busy = true;
    try {
      this.change.detectChanges();
      let selected: string | null = null;
      if (removing) {
        if (!(await confirmed(this.tr('Rimuovere il file RAW allegato? Il file dell’archivio verrà eliminato.') +
            '\n\n' + raw.original_name)) || !current()) return;
      } else {
        const path = await open({ directory: false, multiple: false, title: this.tr('Scegli file RAW…'),
          filters: [{ name: 'RAW', extensions: this.rawExtensions }] });
        if (typeof path !== 'string' || !path || !current()) return;
        selected = path;
        if (raw && (!(await confirmed(this.tr('Sostituisci file RAW…') + ': ' +
            raw.original_name + ' → ' + this.fileName(path) + '?')) || !current())) return;
      }
      this.errorMessage = ''; this.notice = '';
      try {
        if (removing) await api.removeArtworkRaw(artworkId);
        else if (selected !== null) await api.attachArtworkRaw(artworkId, selected);
      } catch (error) {
        try { await this.refresh(); } catch { /* preserve the original error */ }
        this.errorMessage = this.error(error);
        return;
      }
      await this.refresh();
      if (!this.errorMessage) this.notice = this.tr(removing ? 'File RAW rimosso' : 'File RAW allegato');
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async exportRaw(artworkId: string): Promise<void> {
    const raw = this.rawByArtwork[artworkId];
    if (!raw || this.busy) return;
    try {
      const extension = raw.original_name.split('.').pop() ?? 'raw';
      const destination = await save({ title: this.tr('Salva copia del file RAW'), defaultPath: raw.original_name,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
      if (typeof destination !== 'string') return;
      await this.run(() => api.exportArtworkRaw(artworkId, destination), this.tr('Copia del file RAW salvata'));
    } catch (error) { this.errorMessage = this.error(error); }
  }
  onWithSaleChange(): void {
    if (this.withSale && !this.newSaleDraft.collector_id) {
      this.newSaleDraft.collector_id = this.collectors.length ? '' : '__new__';
    }
    // The price of the artwork is the natural amount of its sale.
    const price = this.draftPrice.cents;
    if (this.withSale && this.newSaleDraft.amount_eur === null && price !== null && price > 0) {
      this.newSaleDraft.amount_eur = price / 100;
      this.recalculateNewSaleTax();
    }
  }
  recalculateNewSaleTax(): void {
    const amount = this.newSaleDraft.amount_eur;
    if (amount === null || !Number.isFinite(amount) || amount < 0) return;
    this.newSaleDraft.taxes_eur = Math.round(amount * this.defaultTaxPercent) / 100;
  }
  get codeExample(): string {
    const p = this.codePolicy;
    const number = '1'.padStart(Math.min(8, Math.max(2, Number(p.padding) || 4)), '0');
    const prefix = (p.prefix || 'ART').toUpperCase();
    return p.scope === 'YEARLY' ? [prefix, new Date().getFullYear(), number].join(p.separator) : [prefix, number].join(p.separator);
  }
  async saveCodePolicy(): Promise<void> {
    await this.run(async () => {
      this.codePolicy = await api.saveArchiveCodePolicy({ ...this.codePolicy, padding: Number(this.codePolicy.padding) });
    }, this.tr('Codice archivio salvato'));
  }
  editArtwork(a: Artwork): void {
    this.artworkDraft = {
      id: a.id, expected_updated_at: a.updated_at, code: a.code, title: a.title, year: a.year, technique: a.technique,
      support: a.support, width_cm: a.width_cm, height_cm: a.height_cm,
      depth_cm: a.depth_cm, description: a.description, location: a.location, status: a.status,
      signed: a.signed, final_varnish: a.final_varnish, framed: a.framed,
      artist_coefficient_override: a.artist_coefficient_override, fixed_price_cents: a.fixed_price_cents
    };
    this.syncMenus();
    this.priceMode = priceModeOf(a.artist_coefficient_override, a.fixed_price_cents);
    this.artworkDialog = true;
  }
  async saveArtwork(): Promise<void> {
    const priced = this.priceFields();
    if (!priced) return;
    this.artworkDraft = { ...this.artworkDraft, ...priced };
    if (this.artworkDraft.id) {
      if (await this.run(() => api.saveArtwork(this.artworkDraft), this.tr('Opera salvata'))) this.artworkDialog = false;
      else await this.refreshAfterStaleEdit();
      return;
    }
    let sale: NewArtworkInput['sale'] = null;
    if (this.withSale) {
      const draft = this.newSaleDraft;
      const amount = draft.amount_eur;
      const newCollector = draft.collector_id === '__new__';
      if (amount === null || !Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) > 100_000_000_000) {
        this.errorMessage = this.tr('Inserisci un importo maggiore di zero'); return;
      }
      if (!draft.collector_id || (newCollector && !(draft.new_collector_name ?? '').trim())) {
        this.errorMessage = this.tr('Scegli un collezionista o inserisci il nome del nuovo'); return;
      }
      const tax = Math.round(draft.taxes_eur * 100);
      const shipping = Math.round(draft.shipping_eur * 100);
      if (![tax, shipping].every(v => Number.isFinite(v) && v >= 0) || tax + shipping > Math.round(amount * 100)) {
        this.errorMessage = this.tr('Importo tasse (€)') + ' / ' + this.tr('Spese spedizione (€)'); return;
      }
      const payment = paymentToInput(this.newSalePayment, Math.round(amount * 100));
      if (!payment.ok) { this.errorMessage = this.tr(payment.error); return; }
      sale = {
        payment: payment.input,
        collector_id: newCollector ? null : draft.collector_id,
        new_collector_name: newCollector ? (draft.new_collector_name ?? '').trim() : null,
        amount_cents: Math.round(amount * 100), sold_at: draft.sold_at, notes: draft.notes,
        tax_cents: tax, shipping_cents: shipping
      };
    }
    const { id: _unused, ...record } = this.artworkDraft;
    const source = (photo: PendingPhoto): PhotoSource => ({ path: null, media_id: photo.mediaId, operations: [], kind: photo.kind });
    const input: NewArtworkInput = {
      artwork: { ...record, code: null, status: this.withSale ? 'sold' : record.status },
      cover: this.newCover ? source(this.newCover) : null, gallery: this.newGallery.map(source), raw_path: this.newRawPath, sale
    };
    const used = new Set([...(this.newCover ? [this.newCover.mediaId] : []), ...this.newGallery.map(p => p.mediaId)]);
    if (await this.run(() => api.createArtworkFull(input), this.tr('Opera salvata'))) { this.artworkDialog = false; await this.finishPhotoSession(used); }
  }
  // Hold the archive lock from the first impact read through consent and all writes.
  private async confirmImpactDeletion(
    isCurrent: () => boolean, read: () => Promise<DeletionImpact[]>,
    ask: (impacts: DeletionImpact[]) => Promise<boolean>,
    remove: (impact: DeletionImpact, index: number) => Promise<void>, success: string
  ): Promise<boolean> {
    if (this.busy || !isCurrent()) return false;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    let done = 0, attempted = false, total = 0;
    try {
      this.change.detectChanges();
      const impacts = await read();
      total = impacts.length;
      if (!total || !isCurrent() || !(await ask(impacts)) || !isCurrent()) return false;
      // Never apply consent to a different cascade than the one that was shown.
      const latest = await read();
      if (!isCurrent()) return false;
      if (JSON.stringify(latest) !== JSON.stringify(impacts)) {
        this.errorMessage = this.tr("L'archivio è cambiato: ripeti la conferma di eliminazione");
        return false;
      }
      for (const impact of impacts) {
        attempted = true;
        await remove(impact, done);
        done++;
      }
      await this.refresh();
      this.notice = success;
      return true;
    } catch (error) {
      if (attempted) await this.refresh();
      const detail = this.tr(this.error(error));
      this.errorMessage = total > 1 && attempted
        ? `${done}/${total} ${this.tr('eliminati')}: ${detail}`
        : detail;
      return false;
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async deleteArtwork(a: Artwork): Promise<void> {
    const current = () => this.artworks.includes(a);
    if (await this.confirmImpactDeletion(current, async () => [await api.artworkDeletionImpact(a.id)],
      async ([impact]) => await confirmed(artworkDeletionMessage(a.title, impact, this.formatters())),
      async (impact) => api.deleteArtwork(a.id, hasDependents(impact), impact.revision ?? ''), 'Opera eliminata')) delete this.thumbnails[a.id];
  }

  /** One confirmation for the whole selection, then the records are deleted one after the other. */
  private async confirmCertificateDeletion(
    items: Certificate[], isCurrent: () => boolean, ask: () => Promise<boolean>, success: string
  ): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.section !== 'certificates' ||
        !items.length || !isCurrent() || !items.every(c => this.certificates.includes(c))) return;
    const certificates = this.certificates;
    const selected = this.selectedCertificate;
    const preview = this.certificatePreview;
    const snapshot = JSON.stringify(items);
    const targets = items.map(c => ({ id: c.id }));
    const current = () => this.initialized && !this.loading && this.section === 'certificates' &&
      this.certificates === certificates && this.selectedCertificate === selected &&
      this.certificatePreview === preview && isCurrent() &&
      items.every(c => certificates.includes(c)) && JSON.stringify(items) === snapshot;
    const deleted = new Set<string>();
    let attempted = false;
    this.busy = true;
    try {
      this.change.detectChanges();
      if (!(await ask()) || !current()) return;
      this.errorMessage = ''; this.notice = '';
      for (const c of targets) {
        attempted = true;
        await api.deleteCertificate(c.id);
        deleted.add(c.id);
      }
      await this.refresh();
      this.notice = this.tr(success);
    } catch (error) {
      if (attempted) {
        try { await this.refresh(); } catch { /* preserve the original error */ }
      }
      const detail = this.tr(this.error(error));
      this.errorMessage = targets.length > 1 && attempted
        ? `${deleted.size}/${targets.length} ${this.tr('eliminati')}: ${detail}`
        : detail;
    } finally {
      for (const id of deleted) {
        this.selectedCertificateIds.delete(id);
        if (this.selectedCertificate?.id === id) {
          this.selectedCertificate = null;
          this.selectedSnapshot = null;
          this.certificatePreview = false;
        }
      }
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async deleteSelectedArtworks(): Promise<void> {
    const items = this.pickedArtworks;
    if (!items.length) return;
    const current = () => { const picked = this.pickedArtworks; return picked.length === items.length && items.every((a, i) => picked[i] === a); };
    if (await this.confirmImpactDeletion(current, () => Promise.all(items.map(a => api.artworkDeletionImpact(a.id))),
      async impacts => await confirmed(bulkDeletionMessage('artworks', items.map(a => a.title), mergeImpacts(impacts), this.formatters())),
      async (impact, i) => api.deleteArtwork(items[i].id, hasDependents(impact), impact.revision ?? ''), 'Opere eliminate')) {
      items.forEach(a => { delete this.thumbnails[a.id]; this.selectedArtworkIds.delete(a.id); });
    }
  }
  async deleteSelectedCollectors(): Promise<void> {
    const items = this.pickedCollectors;
    if (!items.length) return;
    const current = () => { const picked = this.pickedCollectors; return picked.length === items.length && items.every((c, i) => picked[i] === c); };
    if (await this.confirmImpactDeletion(current, () => Promise.all(items.map(c => api.collectorDeletionImpact(c.id))),
      async impacts => await confirmed(bulkDeletionMessage('collectors', items.map(c => c.name), mergeImpacts(impacts), this.formatters())),
      async (impact, i) => api.deleteCollector(items[i].id, impact.sales.length > 0, impact.revision ?? ''), 'Contatti eliminati')) {
      items.forEach(c => this.selectedCollectorIds.delete(c.id));
    }
  }

  async deleteSelectedCertificates(): Promise<void> {
    const items = this.pickedCertificates;
    const current = () => {
      const picked = this.pickedCertificates;
      return picked.length === items.length && items.every((c, i) => picked[i] === c);
    };
    const none: DeletionImpact = { certificates: [], sales: [], receipts: 0, attachments: 0 };
    await this.confirmCertificateDeletion(items, current,
      async () => await confirmed(bulkDeletionMessage('certificates', items.map(c => `${c.serial} (${c.artwork_title})`), none, this.formatters())),
      'Certificati eliminati');
  }
  private formatters() {
    return { t: (key: string) => this.tr(key), money: (cents: number) => this.euros(cents), date: (value: string) => this.date(value) };
  }
  async deleteCertificate(c: Certificate): Promise<void> {
    await this.confirmCertificateDeletion([c], () => this.certificates.includes(c),
      async () => await confirmed(`${this.tr('Eliminare il certificato')} ${c.serial} (${c.artwork_title})?\n\n${this.tr('L’opera e la sua vendita non vengono modificate. Questa operazione non è reversibile.')}`),
      'Certificato eliminato');
  }
  private async pickPhoto(title: string): Promise<string | null> {
    const selected = await open({
      directory: false, multiple: false, title,
      filters: [{ name: 'JPEG / PNG / WebP', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
    });
    return typeof selected === 'string' ? selected : null;
  }
  async chooseCoverPhoto(artwork: Artwork): Promise<void> {
    if (this.busy || this.loading || !this.initialized || !this.artworks.includes(artwork) ||
        (this.artworkDialog && this.artworkDraft.id !== artwork.id)) return;
    const section = this.section;
    const dialog = this.artworkDialog;
    const draft = this.artworkDraft;
    const artworks = this.artworks;
    const snapshot = JSON.stringify(artwork);
    const sameView = () => this.initialized && !this.loading && this.section === section &&
      this.artworkDialog === dialog && this.artworkDraft === draft &&
      (!dialog || draft.id === artwork.id);
    const current = () => sameView() && this.artworks === artworks &&
      artworks.includes(artwork) && JSON.stringify(artwork) === snapshot;
    this.busy = true;
    try {
      this.change.detectChanges();
      const path = await this.pickPhoto(this.tr('Foto'));
      if (!path || !current()) return;
      if (artwork.image_path && (!(await confirmed(this.tr('Cambia copertina…') + ': ' +
          artwork.title + '\n' + this.fileName(artwork.image_path) + ' → ' + this.fileName(path) + '?')) || !current())) return;
      this.errorMessage = ''; this.notice = '';
      // Existing artwork imports belong to the library, not an unsaved artwork session.
      const result = await api.mediaImport([path]);
      if (result.failed.length) {
        this.errorMessage = result.failed.map(f => `${f.path}: ${f.message}`).join(' · ');
        return;
      }
      const [item] = result.imported;
      if (!item || !current()) return;
      delete this.thumbnails[artwork.id];
      try {
        await api.artworkSetCoverFromMedia(artwork.id, item.id);
      } catch (error) {
        try { await this.refresh(); } catch { /* preserve original error */ }
        this.errorMessage = this.error(error);
        return;
      }
      await this.refresh();
      if (this.errorMessage) return;
      this.notice = this.tr('Immagine principale salvata');
      if (!sameView() || !this.artworks.some(a => a.id === artwork.id)) return;
      const refreshed = this.artworks;
      const source = await api.mediaPreview(item.id, 1400);
      if (!sameView() || this.artworks !== refreshed) return;
      const reload = async () => { delete this.thumbnails[artwork.id]; await this.refresh(); };
      this.photoEditor = { mediaId: item.id, label: item.title || item.original_name, source, done: reload };
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async openGallery(artwork: Artwork): Promise<void> {
    if (this.busy) return;
    this.galleryArtwork = artwork;
    this.galleryImages = [];
    this.galleryPreviews = {};
    this.galleryCaption = '';
    this.galleryKind = 'OTHER';
    this.cancelGalleryCaptionEdit();
    try {
      this.galleryImages = await api.listArtworkGallery(artwork.id);
      if (this.galleryImages.length) await this.loadGalleryPreview(this.galleryImages[0]);
    } catch (error) {
      this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  closeGallery(): void {
    this.galleryFileOperation = null;
    if (this.libraryPicker?.purpose === 'existing-gallery') this.libraryPicker = null;
    this.galleryArtwork = null;
    this.galleryImages = [];
    this.galleryPreviews = {};
    this.galleryCaption = '';
    this.galleryKind = 'OTHER';
    this.cancelGalleryCaptionEdit();
  }
  setNewPhotoKind(index: number, kind: PhotoKind): void {
    this.newGallery = this.newGallery.map((p, i) => i === index ? { ...p, kind } : p);
  }
  async setGalleryKind(image: GalleryImage, kind: PhotoKind): Promise<void> {
    if (image.kind === kind || !PHOTO_KINDS.some(item => item.code === kind)) return;
    await this.updateGalleryMetadata(image, 'kind', kind);
  }
  startGalleryCaptionEdit(image: GalleryImage): void {
    if (!this.initialized || this.loading || this.busy ||
        this.galleryArtwork?.id !== image.artwork_id || !this.galleryImages.includes(image)) return;
    this.editingGalleryCaptionId = image.id;
    this.editingGalleryCaption = image.caption ?? '';
    this.editingGalleryCaptionSnapshot = JSON.stringify(image);
  }
  cancelGalleryCaptionEdit(): void {
    this.editingGalleryCaptionId = null;
    this.editingGalleryCaption = '';
    this.editingGalleryCaptionSnapshot = null;
  }
  async saveGalleryCaption(image: GalleryImage): Promise<void> {
    if (this.editingGalleryCaptionId !== image.id ||
        this.editingGalleryCaptionSnapshot !== JSON.stringify(image)) return;
    await this.updateGalleryMetadata(image, 'caption', this.editingGalleryCaption);
  }
  private async updateGalleryMetadata(image: GalleryImage, field: 'caption' | 'kind', value: string): Promise<void> {
    const artwork = this.galleryArtwork;
    const images = this.galleryImages;
    if (!this.initialized || this.loading || this.busy || !artwork ||
        image.artwork_id !== artwork.id || !images.includes(image)) return;
    const section = this.section;
    const snapshot = JSON.stringify(images);
    const caption = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') || null;
    const expected = images.map(item => item === image ? {
      ...item, ...(field === 'caption' ? { caption } : { kind: value })
    } : item);
    const operation = {};
    this.galleryFileOperation = operation;
    const current = () => this.galleryFileOperation === operation && this.initialized && !this.loading &&
      this.section === section && this.galleryArtwork === artwork && this.galleryImages === images &&
      JSON.stringify(images) === snapshot;
    const stale = () => this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
    this.busy = true;
    this.errorMessage = ''; this.notice = '';
    try {
      this.change.detectChanges();
      const before = await api.listArtworkGallery(artwork.id);
      if (!current()) return;
      if (JSON.stringify(before) !== snapshot) {
        this.galleryImages = before;
        this.cancelGalleryCaptionEdit();
        this.errorMessage = stale();
        return;
      }
      if (field === 'caption' && (this.editingGalleryCaptionId !== image.id ||
          this.editingGalleryCaption !== value || this.editingGalleryCaptionSnapshot !== JSON.stringify(image))) return;
      let saved: GalleryImage;
      try {
        saved = field === 'caption' ? await api.updateArtworkGalleryCaption(image.id, value) :
          await api.updateArtworkGalleryKind(image.id, value as PhotoKind);
      } catch (error) {
        if (current()) {
          this.errorMessage = this.error(error);
          try {
            const updated = await api.listArtworkGallery(artwork.id);
            if (current()) {
              this.galleryImages = updated;
              if (JSON.stringify(updated) !== snapshot) this.cancelGalleryCaptionEdit();
            }
          } catch { /* preserve original error */ }
        }
        return;
      }
      if (!current()) return;
      const updated = await api.listArtworkGallery(artwork.id);
      if (!current()) return;
      this.galleryImages = updated;
      this.cancelGalleryCaptionEdit();
      if (JSON.stringify(saved) !== JSON.stringify(expected[images.indexOf(image)]) ||
          JSON.stringify(updated) !== JSON.stringify(expected)) {
        this.errorMessage = stale();
        return;
      }
      this.notice = this.tr(field === 'caption' ? 'Didascalia aggiornata' : 'Tipo di fotografia aggiornato');
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      if (this.galleryFileOperation === operation) this.galleryFileOperation = null;
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async moveGalleryPhoto(image: GalleryImage, direction: 'up' | 'down'): Promise<void> {
    const artwork = this.galleryArtwork;
    const images = this.galleryImages;
    if (!this.initialized || this.loading || this.busy || !artwork ||
        image.artwork_id !== artwork.id || !images.includes(image) ||
        (direction !== 'up' && direction !== 'down')) return;
    const index = images.indexOf(image);
    const neighbor = index + (direction === 'up' ? -1 : 1);
    if (neighbor < 0 || neighbor >= images.length) return;
    const section = this.section;
    const snapshot = JSON.stringify(images);
    const expected = images.map(item => item.id);
    [expected[index], expected[neighbor]] = [expected[neighbor], expected[index]];
    const operation = {};
    this.galleryFileOperation = operation;
    const current = () => this.galleryFileOperation === operation && this.initialized && !this.loading &&
      this.section === section && this.galleryArtwork === artwork && this.galleryImages === images &&
      JSON.stringify(images) === snapshot;
    const stale = () => this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
    this.busy = true;
    this.errorMessage = ''; this.notice = '';
    try {
      this.change.detectChanges();
      // Confirm the displayed neighbor is still current before issuing the relative move.
      const before = await api.listArtworkGallery(artwork.id);
      if (!current()) return;
      if (JSON.stringify(before) !== snapshot) {
        this.galleryImages = before;
        this.cancelGalleryCaptionEdit();
        this.errorMessage = stale();
        return;
      }
      try {
        await api.moveArtworkGalleryImage(artwork.id, image.id, direction);
      } catch (error) {
        // A lost response does not authorize repeating a relative move.
        if (current()) {
          this.errorMessage = this.error(error);
          try {
            const updated = await api.listArtworkGallery(artwork.id);
            if (current()) this.galleryImages = updated;
          } catch { /* preserve original error */ }
        }
        return;
      }
      if (!current()) return;
      const updated = await api.listArtworkGallery(artwork.id);
      if (!current()) return;
      this.galleryImages = updated;
      if (JSON.stringify(updated.map(item => item.id)) !== JSON.stringify(expected) ||
          updated.some((item, position) => item.artwork_id !== artwork.id || item.sort_order !== position + 1)) {
        this.cancelGalleryCaptionEdit();
        this.errorMessage = stale();
        return;
      }
      this.notice = this.tr('Ordine fotografie aggiornato');
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      if (this.galleryFileOperation === operation) this.galleryFileOperation = null;
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async loadGalleryPreview(image: GalleryImage): Promise<void> {
    if (this.galleryPreviews[image.id]) return;
    try {
      const data = await api.artworkGalleryImageData(image.id);
      if (this.galleryArtwork?.id === image.artwork_id) this.galleryPreviews[image.id] = data;
    } catch (error) {
      this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  async addGalleryPhoto(): Promise<void> {
    const artwork = this.galleryArtwork;
    const artworks = this.artworks;
    const entry = artworks.find(a => a.id === artwork?.id);
    const images = this.galleryImages;
    if (!this.initialized || this.loading || !artwork || !entry || this.busy || images.length >= 20) return;
    const section = this.section;
    const snapshot = JSON.stringify(images);
    const artworkSnapshot = JSON.stringify(entry);
    const caption = this.galleryCaption;
    const kind = this.galleryKind;
    const operation = {};
    this.galleryFileOperation = operation;
    const current = () => this.galleryFileOperation === operation && this.initialized && !this.loading &&
      this.section === section && this.galleryArtwork === artwork && this.artworks === artworks &&
      artworks.includes(entry) && JSON.stringify(entry) === artworkSnapshot &&
      this.galleryImages === images && JSON.stringify(images) === snapshot && images.length < 20 &&
      this.galleryCaption === caption && this.galleryKind === kind;
    this.busy = true;
    try {
      this.change.detectChanges();
      const path = await this.pickPhoto(this.tr('Aggiungi fotografia'));
      if (!path || !current()) return;
      this.errorMessage = ''; this.notice = '';
      // Keep imports for existing artworks in the library, even when the gallery closes.
      const result = await api.mediaImport([path]);
      if (!current()) return;
      if (result.failed.length) {
        this.errorMessage = result.failed.map(f => f.path + ': ' + f.message).join(' · ');
        return;
      }
      const [item] = result.imported;
      if (result.imported.length !== 1 || !item || item.state !== 'ACTIVE') return;
      const detail = await api.mediaDetail(item.id);
      if (!current()) return;
      if (detail.item.id !== item.id || detail.item.state !== 'ACTIVE' ||
          detail.item.current_revision_id !== item.current_revision_id ||
          detail.item.image_path !== item.image_path || detail.item.original_name !== item.original_name) {
        this.errorMessage = this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
        return;
      }
      try {
        await api.artworkAddGalleryFromMedia(artwork.id, item.id, caption || null, kind);
      } catch (error) {
        // Read back an uncertain write; never repeat it automatically.
        if (current()) {
          this.errorMessage = this.error(error);
          try {
            const updated = await api.listArtworkGallery(artwork.id);
            if (current()) this.galleryImages = updated;
          } catch { /* preserve original error */ }
        }
        return;
      }
      if (!current()) return;
      const updated = await api.listArtworkGallery(artwork.id);
      if (!current()) return;
      this.galleryImages = updated;
      this.galleryCaption = '';
      this.notice = this.tr('Fotografia aggiunta alla galleria');
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      if (this.galleryFileOperation === operation) this.galleryFileOperation = null;
      this.busy = false;
      this.change.detectChanges();
    }
  }
  // Keep the archive busy while consent is pending. A closed/reopened editor,
  // changed photo list or another record must never inherit that consent.
  private async confirmPhotoChange(message: string, isCurrent: () => boolean): Promise<boolean> {
    if (this.busy || !isCurrent()) return false;
    this.busy = true;
    try {
      this.change.detectChanges();
      return (await confirmed(message)) && isCurrent();
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async makeGalleryPrimary(image: GalleryImage): Promise<void> {
    const artwork = this.galleryArtwork;
    const images = this.galleryImages;
    const archive = this.artworks;
    if (!this.initialized || this.loading || this.busy || !artwork ||
        image.artwork_id !== artwork.id || !images.includes(image) ||
        !image.image_path || artwork.image_path === image.image_path) return;
    const section = this.section;
    const artworkSnapshot = JSON.stringify(artwork);
    const gallerySnapshot = JSON.stringify(images);
    const expected = artwork.image_path ? images.map(item => item === image ?
      { ...item, image_path: artwork.image_path, caption: null, kind: 'OTHER' } : item) :
      images.filter(item => item !== image);
    const operation = {};
    this.galleryFileOperation = operation;
    const current = () => this.galleryFileOperation === operation && this.initialized && !this.loading &&
      this.section === section && this.galleryArtwork === artwork && this.galleryImages === images &&
      this.artworks === archive && JSON.stringify(artwork) === artworkSnapshot &&
      JSON.stringify(images) === gallerySnapshot;
    const stale = () => this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
    this.busy = true;
    this.errorMessage = ''; this.notice = '';
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Impostare questa foto come principale? La precedente, se presente, resterà in galleria. La didascalia della foto scelta non verrà trasferita.'))) || !current()) return;
      let [latestArtworks, latestImages] = await Promise.all([
        api.listArtworks(), api.listArtworkGallery(artwork.id)
      ]);
      if (!current()) return;
      const applyReadback = () => {
        const latest = latestArtworks.find(item => item.id === artwork.id) ?? null;
        if (latest?.image_path !== artwork.image_path) delete this.thumbnails[artwork.id];
        this.artworks = latestArtworks;
        this.galleryArtwork = latest;
        this.galleryImages = latest ? latestImages : [];
        this.galleryPreviews = {};
        this.cancelGalleryCaptionEdit();
      };
      if (JSON.stringify(latestArtworks.find(item => item.id === artwork.id)) !== artworkSnapshot ||
          JSON.stringify(latestImages) !== gallerySnapshot) {
        applyReadback();
        this.errorMessage = stale();
        return;
      }
      // A lost response might still mean the swap was committed. Invalidate the
      // cached cover before dispatch, and never retry an uncertain write.
      delete this.thumbnails[artwork.id];
      let writeFailed = false;
      let failure = '';
      try {
        await api.promoteArtworkGalleryImage(artwork.id, image.id);
      } catch (error) {
        writeFailed = true;
        failure = this.error(error);
      }
      if (!current()) return;
      try {
        [latestArtworks, latestImages] = await Promise.all([
          api.listArtworks(), api.listArtworkGallery(artwork.id)
        ]);
      } catch (error) {
        if (current()) this.errorMessage = writeFailed ? failure : this.error(error);
        return;
      }
      if (!current()) return;
      const latest = latestArtworks.find(item => item.id === artwork.id);
      const verified = !!latest && latest.image_path === image.image_path &&
        latest.updated_at !== artwork.updated_at &&
        JSON.stringify({ ...latest, image_path: artwork.image_path, updated_at: artwork.updated_at }) === artworkSnapshot &&
        JSON.stringify(latestImages) === JSON.stringify(expected);
      // Preview failures do not hide an otherwise readable archive.
      const [cover, firstPreview] = await Promise.all([
        latest?.image_path ? api.artworkImage(artwork.id).catch(() => null) : Promise.resolve(null),
        latestImages.length ? api.artworkGalleryImageData(latestImages[0].id).catch(() => null) : Promise.resolve(null)
      ]);
      if (!current()) return;
      applyReadback();
      if (cover) this.thumbnails[artwork.id] = cover;
      if (latest && firstPreview && latestImages.length) this.galleryPreviews[latestImages[0].id] = firstPreview;
      if (writeFailed || !verified) {
        this.errorMessage = writeFailed ? failure : stale();
        return;
      }
      this.notice = this.tr('Fotografia principale aggiornata');
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      if (this.galleryFileOperation === operation) this.galleryFileOperation = null;
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async removeGalleryPhoto(image: GalleryImage): Promise<void> {
    const artwork = this.galleryArtwork;
    const images = this.galleryImages;
    if (!this.initialized || this.loading || this.busy || !artwork ||
        image.artwork_id !== artwork.id || !images.includes(image)) return;
    const section = this.section;
    const snapshot = JSON.stringify(images);
    const expected = JSON.stringify(images.filter(item => item !== image));
    const operation = {};
    this.galleryFileOperation = operation;
    const current = () => this.galleryFileOperation === operation && this.initialized && !this.loading &&
      this.section === section && this.galleryArtwork === artwork && this.galleryImages === images &&
      JSON.stringify(images) === snapshot;
    const stale = () => this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
    this.busy = true;
    this.errorMessage = ''; this.notice = '';
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Eliminare questa fotografia aggiuntiva?'))) || !current()) return;
      const before = await api.listArtworkGallery(artwork.id);
      if (!current()) return;
      if (JSON.stringify(before) !== snapshot) {
        this.galleryImages = before;
        this.galleryPreviews = {};
        this.cancelGalleryCaptionEdit();
        this.errorMessage = stale();
        return;
      }
      // The write may have succeeded even if its IPC response was lost.
      // Keep the lock through readback and never repeat the deletion.
      let writeFailed = false;
      let failure = '';
      try {
        await api.deleteArtworkGalleryImage(image.id);
      } catch (error) {
        writeFailed = true;
        failure = this.error(error);
      }
      if (!current()) return;
      let updated;
      try {
        updated = await api.listArtworkGallery(artwork.id);
      } catch (error) {
        if (current()) this.errorMessage = writeFailed ? failure : this.error(error);
        return;
      }
      if (!current()) return;
      const verified = JSON.stringify(updated) === expected;
      this.galleryImages = updated;
      if (verified) {
        delete this.galleryPreviews[image.id];
        if (this.editingGalleryCaptionId === image.id) this.cancelGalleryCaptionEdit();
      } else {
        this.galleryPreviews = {};
        this.cancelGalleryCaptionEdit();
      }
      if (writeFailed || !verified) {
        this.errorMessage = writeFailed ? failure : stale();
        return;
      }
      this.notice = this.tr('Fotografia eliminata');
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      if (this.galleryFileOperation === operation) this.galleryFileOperation = null;
      this.busy = false;
      this.change.detectChanges();
    }
  }
  initials(c: Collector): string {
    return ((c.first_name.slice(0, 1) + (c.last_name ?? '').slice(0, 1)) || c.name.slice(0, 1)).toUpperCase();
  }
  get profileImage(): CollectorImage | null { return this.collectorImages.find(i => i.kind === 'PROFILE') ?? null; }
  get profilePreview(): string { const p = this.profileImage; return p ? (this.collectorPreviews[p.id] ?? '') : ''; }
  get otherCollectorImages(): CollectorImage[] { return this.collectorImages.filter(i => i.kind === 'PHOTO'); }
  newCollector(): void {
    this.collectorDraft = freshCollector();
    this.collectorImages = []; this.collectorPreviews = {};
    this.newCollectorProfile = null; this.newCollectorPhotos = [];
    this.collectorDialog = true;
  }
  editCollector(c: Collector): void {
    this.collectorDraft = {
      id: c.id, expected_updated_at: c.updated_at, first_name: c.first_name, last_name: c.last_name, email: c.email, phone: c.phone,
      address: c.address, notes: c.notes, birth_date: c.birth_date, birth_time: c.birth_time,
      birth_place: c.birth_place, instagram: c.instagram, facebook: c.facebook, tiktok: c.tiktok,
      website: c.website, linkedin: c.linkedin
    };
    this.collectorImages = []; this.collectorPreviews = {};
    this.collectorDialog = true;
    void this.loadCollectorImages(c.id);
  }
  private async loadCollectorImages(collectorId: string): Promise<void> {
    const draft = this.collectorDraft;
    const isCurrent = () => this.collectorDialog && this.collectorDraft === draft && draft.id === collectorId;
    if (!isCurrent()) return;
    try {
      const images = await api.listCollectorImages(collectorId);
      if (!isCurrent()) return;
      this.collectorImages = images;
      await Promise.all(images.map(async image => {
        try {
          const data = await api.collectorImageData(image.id);
          if (isCurrent() && this.collectorImages === images) this.collectorPreviews[image.id] = data;
        } catch { /* shown without a preview */ }
      }));
    } catch (error) {
      if (isCurrent()) this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  async saveCollector(): Promise<void> {
    if (this.collectorDraft.id) {
      if (await this.run(() => api.saveCollector(this.collectorDraft), this.tr('Collezionista salvato'))) this.collectorDialog = false;
      else await this.refreshAfterStaleEdit();
      return;
    }
    const { id: _unused, ...record } = this.collectorDraft;
    if (await this.run(() => api.createCollectorFull({
      collector: record, profile_path: this.newCollectorProfile, photo_paths: this.newCollectorPhotos
    }), this.tr('Collezionista salvato'))) this.collectorDialog = false;
  }
  async pickCollectorProfile(): Promise<void> {
    try {
      const path = await this.pickPhoto(this.tr('Scegli foto profilo…'));
      if (path) this.newCollectorProfile = path;
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  private async pickPhotos(title: string): Promise<string[]> {
    const selected = await open({ directory: false, multiple: true, title,
      filters: [{ name: 'JPEG / PNG / WebP', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
    return Array.isArray(selected) ? selected : typeof selected === 'string' ? [selected] : [];
  }
  async pickCollectorPhotos(): Promise<void> {
    try {
      const paths = await this.pickPhotos(this.tr('Aggiungi fotografie…'));
      this.newCollectorPhotos = [...new Set([...this.newCollectorPhotos, ...paths])].slice(0, 20);
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  removeNewCollectorPhoto(index: number): void { this.newCollectorPhotos = this.newCollectorPhotos.filter((_, i) => i !== index); }
  async setCollectorProfile(): Promise<void> {
    const id = this.collectorDraft.id;
    if (!id || this.busy) return;
    try {
      const path = await this.pickPhoto(this.tr('Scegli foto profilo…'));
      if (!path) return;
      if (await this.run(() => api.addCollectorImageFromPath(id, path, 'PROFILE'), this.tr('Foto profilo salvata'))) {
        await this.loadCollectorImages(id);
      }
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async addCollectorPhotos(): Promise<void> {
    const id = this.collectorDraft.id;
    if (!id || this.busy) return;
    try {
      const paths = (await this.pickPhotos(this.tr('Aggiungi fotografie…'))).slice(0, 20 - this.otherCollectorImages.length);
      if (!paths.length) return;
      if (await this.run(async () => { for (const path of paths) await api.addCollectorImageFromPath(id, path, 'PHOTO'); },
        this.tr('Fotografie aggiunte'))) {
        await this.loadCollectorImages(id);
      }
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async deleteCollectorImage(image: CollectorImage): Promise<void> {
    const draft = this.collectorDraft;
    const images = this.collectorImages;
    const id = draft.id;
    const isCurrent = () => !!id && this.collectorDialog && this.collectorDraft === draft &&
      image.collector_id === id && this.collectorImages === images && images.includes(image);
    if (!id || !(await this.confirmPhotoChange(this.tr('Eliminare questa fotografia aggiuntiva?'), isCurrent))) return;
    if (this.busy || !isCurrent()) return;
    if (await this.run(() => api.deleteCollectorImage(image.id), this.tr('Fotografia eliminata')) && isCurrent()) {
      delete this.collectorPreviews[image.id];
      await this.loadCollectorImages(id);
    }
  }
  async deleteCollector(c: Collector): Promise<void> {
    const current = () => this.collectors.includes(c);
    await this.confirmImpactDeletion(current, async () => [await api.collectorDeletionImpact(c.id)],
      async ([impact]) => await confirmed(collectorDeletionMessage(c.name, impact, this.formatters())),
      async (impact) => api.deleteCollector(c.id, impact.sales.length > 0, impact.revision ?? ''), 'Collezionista eliminato');
  }

  recalculateDefaultSaleTax(): void {
    const amount=this.saleDraft.amount_eur;
    if (amount===null || !Number.isFinite(amount) || amount<0) return;
    this.saleDraft.taxes_eur=Math.round(amount*this.defaultTaxPercent)/100;
  }
  newSale(): void {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError || this.saleDialog || this.section !== 'sales') return;
    this.saleDraft = {
      artwork_id: this.sellableArtworks[0]?.id ?? '',
      collector_id: this.collectors[0]?.id ?? '',
      amount_eur: null, taxes_eur:0, shipping_eur:0, sold_at: today(), notes: null
    };
    this.salePayment = emptyPayment(today());
    this.saleDialog = true;
  }
  async saveSale(): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError ||
        this.section !== 'sales' || !this.saleDialog || this.selectedReceiptSale) return;
    const draft = this.saleDraft;
    const amount_cents = toCents(draft.amount_eur);
    const tax_cents = toCents(draft.taxes_eur), shipping_cents = toCents(draft.shipping_eur);
    const invalid = this.tr('Dati vendita non validi o non aggiornati');
    const day = Date.parse(draft.sold_at);
    if (!Number.isSafeInteger(amount_cents) || amount_cents <= 0 ||
        !Number.isSafeInteger(tax_cents) || !Number.isSafeInteger(shipping_cents) ||
        draft.taxes_eur < 0 || draft.shipping_eur < 0 || tax_cents + shipping_cents > amount_cents ||
        !/^\d{4}-\d{2}-\d{2}$/.test(draft.sold_at) || !Number.isFinite(day) ||
        new Date(day).toISOString().slice(0, 10) !== draft.sold_at ||
        (draft.notes !== null && [...draft.notes.trim()].length > 15000)) {
      this.errorMessage = invalid; return;
    }
    const sales = this.sales, artworks = this.artworks, collectors = this.collectors;
    const receipts = this.receipts, plans = this.installments, certificates = this.certificates;
    const balances = this.balancesBySale;
    const unique = (items: readonly { id: string }[]) =>
      items.every(item => !!item.id) && new Set(items.map(item => item.id)).size === items.length;
    const artwork = artworks.find(item => item.id === draft.artwork_id);
    const collector = collectors.find(item => item.id === draft.collector_id);
    if (!unique(sales) || !unique(artworks) || !unique(collectors) || !unique(receipts) ||
        !unique(plans) || !unique(certificates) || !artwork || !collector || !artwork.updated_at ||
        !['available', 'reserved'].includes(artwork.status) || sales.some(item => item.artwork_id === artwork.id) ||
        !['UNPAID', 'PAID', 'PARTIAL', 'INSTALLMENTS'].includes(this.salePayment.mode)) {
      this.errorMessage = invalid; return;
    }
    const payment = paymentToInput(this.salePayment, amount_cents);
    if (!payment.ok) { this.errorMessage = this.tr(payment.error); return; }
    const input = {
      artwork_id: artwork.id, collector_id: collector.id, amount_cents, tax_cents, shipping_cents,
      sold_at: draft.sold_at, notes: draft.notes?.trim() || null, payment: payment.input
    };
    const received = input.payment?.received_cents ?? 0;
    if ((received > 0 && (!['bank_transfer', 'cash', 'card', 'other'].includes(input.payment!.method) ||
        [...(input.payment!.reference ?? '')].length > 200)) ||
        input.payment?.installments.some(item => [...(item.notes ?? '')].length > 500)) {
      this.errorMessage = invalid; return;
    }
    const rows = (items: readonly unknown[]) => JSON.stringify(items.map(item => JSON.stringify(item)).sort());
    const planRows = (items: readonly Installment[]) => rows(items.map(item =>
      [item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes]));
    const allSales = rows(sales), allReceipts = rows(receipts), allPlans = planRows(plans);
    const allCollectors = rows(collectors), allCertificates = rows(certificates);
    const allBalances = rows(Object.values(balances));
    const otherArtworks = rows(artworks.filter(item => item.id !== artwork.id));
    const oldRevision = artwork.updated_at;
    const expectedArtwork = JSON.stringify({ ...artwork, status: 'sold', updated_at: '' });
    const expectedPlan = [...(input.payment?.installments ?? [])].sort((a, b) =>
      a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0);
    const uncertain = this.tr('Esito della registrazione vendita non verificabile. Riavvia Repertica Studio e controlla la vendita e gli incassi prima di riprovare.');
    let submitted = false;
    this.busy = true; this.notice = ''; this.errorMessage = '';
    try {
      this.change.detectChanges();
      submitted = true;
      let writeError = '';
      // record_sale returns void; identify the new record by the unique artwork and verify the full local readback.
      try { await api.recordSale(input); }
      catch (error) { writeError = this.error(error) || uncertain; }
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      const matching = this.sales.filter(item => item.artwork_id === input.artwork_id);
      const sale = matching[0];
      const updated = this.artworks.filter(item => item.id === input.artwork_id);
      const actualReceipts = this.receipts.filter(item => item.sale_id === sale?.id);
      const actualPlan = this.installments.filter(item => item.sale_id === sale?.id).sort((a, b) => a.position - b.position);
      const balance = sale && this.balancesBySale[sale.id];
      const verified = this.sales !== sales && this.artworks !== artworks && this.collectors !== collectors &&
        this.receipts !== receipts && this.installments !== plans && this.certificates !== certificates &&
        this.balancesBySale !== balances && unique(this.sales) && unique(this.artworks) &&
        unique(this.receipts) && unique(this.installments) && matching.length === 1 && !!sale &&
        !sales.some(item => item.id === sale.id) && !!sale.created_at && sale.collector_id === input.collector_id &&
        sale.artwork_title === artwork.title && sale.collector_name === collector.name &&
        sale.amount_cents === amount_cents && sale.currency === 'EUR' && sale.sold_at === input.sold_at &&
        sale.notes === input.notes && rows(this.sales.filter(item => item.id !== sale.id)) === allSales &&
        updated.length === 1 && updated[0].status === 'sold' && !!updated[0].updated_at &&
        updated[0].updated_at !== oldRevision && JSON.stringify({ ...updated[0], updated_at: '' }) === expectedArtwork &&
        rows(this.artworks.filter(item => item.id !== input.artwork_id)) === otherArtworks &&
        rows(this.collectors) === allCollectors && rows(this.certificates) === allCertificates &&
        rows(this.receipts.filter(item => item.sale_id !== sale.id)) === allReceipts &&
        planRows(this.installments.filter(item => item.sale_id !== sale.id)) === allPlans &&
        actualReceipts.length === (received > 0 ? 1 : 0) &&
        (received === 0 || (actualReceipts[0].amount_cents === received && !!actualReceipts[0].created_at &&
          actualReceipts[0].received_at === input.payment?.received_at && actualReceipts[0].method === input.payment?.method &&
          actualReceipts[0].reference === input.payment?.reference && actualReceipts[0].notes === null)) &&
        actualPlan.length === expectedPlan.length && actualPlan.every((item, index) =>
          item.position === index + 1 && item.due_date === expectedPlan[index].due_date &&
          item.amount_cents === expectedPlan[index].amount_cents && item.notes === expectedPlan[index].notes) &&
        !!balance && balance.sale_id === sale.id && balance.sale_cents === amount_cents &&
        balance.received_cents === received && balance.outstanding_cents === amount_cents - received &&
        rows(Object.values(this.balancesBySale).filter(item => item.sale_id !== sale.id)) === allBalances;
      if (writeError || this.errorMessage || !verified) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Vendita registrata e stato dell’opera aggiornato');
      if (this.saleDraft === draft) this.saleDialog = false;
    } catch (error) {
      this.notice = '';
      if (submitted) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, this.errorMessage, this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      } else this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async deleteSale(sale: Sale): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError ||
        this.section !== 'sales' || this.saleDialog || this.selectedReceiptSale || !this.sales.includes(sale)) return;
    if (this.receipts.some(receipt => receipt.sale_id === sale.id)) {
      this.errorMessage = this.tr('La vendita ha incassi registrati: elimina prima gli incassi (e i relativi allegati)');
      return;
    }
    const sales = this.sales, receipts = this.receipts, installments = this.installments;
    const artworks = this.artworks, collectors = this.collectors, certificates = this.certificates;
    const saleId = sale.id, artworkId = sale.artwork_id, collectorId = sale.collector_id;
    const balance = this.balancesBySale[saleId];
    const artwork = artworks.find(item => item.id === artworkId);
    const unique = (items: readonly { id: string }[]) =>
      items.every(item => !!item.id) && new Set(items.map(item => item.id)).size === items.length;
    if (!saleId || !artworkId || !collectorId || !unique(sales) || !unique(artworks) ||
        !unique(collectors) || !unique(receipts) || !unique(installments) || !unique(certificates) ||
        sales.filter(item => item.artwork_id === artworkId).length !== 1 ||
        !artwork || artwork.status !== 'sold' || !artwork.updated_at ||
        !collectors.some(item => item.id === collectorId) ||
        !Number.isSafeInteger(sale.amount_cents) || sale.amount_cents <= 0 ||
        !balance || balance.sale_id !== saleId || balance.sale_cents !== sale.amount_cents ||
        balance.received_cents !== 0 || balance.outstanding_cents !== sale.amount_cents) return;
    const context = this.csvExportContext, version = this.receiptAttachmentLoadVersion;
    const rows = (items: readonly unknown[]) => JSON.stringify(items.map(item => JSON.stringify(item)).sort());
    const planRows = (items: readonly Installment[]) => rows(items.map(item =>
      [item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes]));
    const allSales = rows(sales), allArtworks = rows(artworks), allCollectors = rows(collectors);
    const allReceipts = rows(receipts), allCertificates = rows(certificates), allPlans = planRows(installments);
    const balanceSnapshot = JSON.stringify(balance);
    const expectedSales = rows(sales.filter(item => item.id !== saleId));
    const expectedPlans = planRows(installments.filter(item => item.sale_id !== saleId));
    const expectedOtherArtworks = rows(artworks.filter(item => item.id !== artworkId));
    const oldRevision = artwork.updated_at;
    const expectedArtwork = JSON.stringify({ ...artwork, status: 'available', updated_at: '' });
    const viewCurrent = () => this.section === 'sales' && this.csvExportContext === context &&
      this.receiptAttachmentLoadVersion === version && !this.saleDialog && !this.selectedReceiptSale;
    const current = () => this.initialized && !this.loading && !this.archiveRecoveryError && viewCurrent() &&
      this.sales === sales && this.artworks === artworks && this.collectors === collectors &&
      this.receipts === receipts && this.installments === installments && this.certificates === certificates &&
      this.balancesBySale[saleId] === balance && JSON.stringify(balance) === balanceSnapshot &&
      rows(sales) === allSales && rows(artworks) === allArtworks && rows(collectors) === allCollectors &&
      rows(receipts) === allReceipts && rows(certificates) === allCertificates && planRows(installments) === allPlans;
    const uncertain = this.tr('Esito dell’annullamento vendita non verificabile. Riavvia Repertica Studio e controlla la vendita e l’opera prima di riprovare.');
    let submitted = false;
    this.busy = true;
    try {
      this.change.detectChanges();
      const prompt = this.tr('Annullare questa vendita? L’opera tornerà disponibile e l’eventuale piano rateale sarà eliminato.');
      if (!(await confirmed(prompt + '\n' + sale.artwork_title)) || !current()) return;
      this.errorMessage = ''; this.notice = '';
      submitted = true;
      let writeError = '';
      try { await api.deleteSale(saleId); }
      catch (error) { writeError = this.error(error) || uncertain; }
      // A transport error may follow a committed transaction. Never resend it automatically.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      const updated = this.artworks.filter(item => item.id === artworkId);
      const verified = this.sales !== sales && this.artworks !== artworks && this.collectors !== collectors &&
        this.receipts !== receipts && this.installments !== installments && this.certificates !== certificates &&
        rows(this.sales) === expectedSales && planRows(this.installments) === expectedPlans &&
        rows(this.receipts) === allReceipts && rows(this.collectors) === allCollectors &&
        rows(this.certificates) === allCertificates && !Object.prototype.hasOwnProperty.call(this.balancesBySale, saleId) &&
        rows(this.artworks.filter(item => item.id !== artworkId)) === expectedOtherArtworks &&
        updated.length === 1 && updated[0].status === 'available' && !!updated[0].updated_at &&
        updated[0].updated_at !== oldRevision &&
        JSON.stringify({ ...updated[0], updated_at: '' }) === expectedArtwork;
      if (writeError || this.errorMessage || !verified) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Vendita eliminata');
    } catch (error) {
      if (submitted) {
        this.initialized = false;
        this.notice = '';
        this.archiveRecoveryError = [uncertain, this.errorMessage, this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      } else if (viewCurrent()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  get saleAmountCents(): number | null {
    const cents = toCents(this.saleDraft.amount_eur);
    return Number.isFinite(cents) && cents > 0 ? cents : null;
  }
  get newSaleAmountCents(): number | null {
    const cents = toCents(this.newSaleDraft.amount_eur);
    return Number.isFinite(cents) && cents > 0 ? cents : null;
  }
  nextInstallment(saleId: string): Installment | null {
    return (this.installmentsBySale[saleId] ?? []).find(item => item.status !== 'PAID') ?? null;
  }
  installmentStatusLabel(status: Installment['status']): string {
    return this.tr({ PAID: 'Pagata', PARTIAL: 'Parzialmente pagata', OVERDUE: 'Scaduta', DUE: 'Da incassare' }[status]);
  }
  private planEditSnapshot(): string {
    return JSON.stringify([this.sales, this.receipts, this.installments, this.balancesBySale]);
  }
  startPlanEdit(sale: Sale): void {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError ||
        this.section !== 'sales' || this.selectedReceiptSale !== sale ||
        this.sales.filter(item => item.id === sale.id).length !== 1 ||
        !this.sales.some(item => item.id === sale.id && JSON.stringify(item) === JSON.stringify(sale))) return;
    const existing = this.installmentsBySale[sale.id] ?? [];
    this.planDraft = { ...emptyPayment(today()), mode: 'INSTALLMENTS', count: Math.max(2, existing.length || 3),
      installments: existing.map(i => ({ due_date: i.due_date, amount_eur: i.amount_cents / 100, notes: i.notes })) };
    this.planEditAnchor = { saleId: sale.id, context: this.csvExportContext,
      version: this.receiptAttachmentLoadVersion, snapshot: this.planEditSnapshot() };
    this.planEditing = true;
  }
  async savePlan(sale: Sale): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError ||
        this.section !== 'sales' || this.selectedReceiptSale !== sale || !this.planEditing) return;
    const anchor = this.planEditAnchor;
    const stale = this.tr('La scheda è cambiata dopo l’apertura. Chiudi e riapri la modifica per vedere i dati aggiornati.');
    if (!anchor || anchor.saleId !== sale.id || anchor.context !== this.csvExportContext ||
        anchor.version !== this.receiptAttachmentLoadVersion || anchor.snapshot !== this.planEditSnapshot()) {
      this.errorMessage = stale;
      return;
    }
    const sales = this.sales, receipts = this.receipts, installments = this.installments;
    const balances = this.balancesBySale, balance = balances[sale.id];
    const draft = this.planDraft;
    const unique = (items: readonly { id: string }[]) =>
      items.every(item => !!item.id) && new Set(items.map(item => item.id)).size === items.length;
    const existing = installments.filter(item => item.sale_id === sale.id);
    if (!sale.id || !unique(sales) || !unique(receipts) || !unique(installments) ||
        sales.filter(item => item.id === sale.id && JSON.stringify(item) === JSON.stringify(sale)).length !== 1 ||
        !Number.isSafeInteger(sale.amount_cents) || sale.amount_cents <= 0 ||
        !balance || balance.sale_id !== sale.id || balance.sale_cents !== sale.amount_cents ||
        !Number.isSafeInteger(balance.received_cents) || balance.received_cents < 0 ||
        !Number.isSafeInteger(balance.outstanding_cents) || balance.outstanding_cents < 0 ||
        balance.received_cents + balance.outstanding_cents !== sale.amount_cents ||
        JSON.stringify(existing) !== JSON.stringify(this.installmentsBySale[sale.id] ?? [])) {
      this.errorMessage = stale;
      return;
    }
    const plan = installmentRows(draft.installments, sale.amount_cents);
    if (!plan.ok) { this.errorMessage = this.tr(plan.error); return; }
    if (draft.installments.some(item => item.notes != null && [...item.notes].length > 500)) {
      this.errorMessage = this.tr('La nota della rata non può superare 500 caratteri');
      return;
    }
    // Rust replaces all IDs and orders by date, preserving input order for equal dates.
    const expected = [...plan.items].sort((a, b) => a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0);
    const oldIds = new Set(installments.map(item => item.id));
    const rows = (items: readonly unknown[]) => JSON.stringify(items.map(item => JSON.stringify(item)).sort());
    const planRows = (items: readonly Installment[]) => rows(items.map(item =>
      [item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes]));
    const otherPlans = planRows(installments.filter(item => item.sale_id !== sale.id));
    const allSales = rows(sales), allReceipts = rows(receipts), allBalances = rows(Object.values(balances));
    const uncertain = this.tr('Esito del salvataggio piano rateale non verificabile. Riavvia Repertica Studio e controlla rate e incassi prima di riprovare.');
    this.busy = true;
    this.errorMessage = ''; this.notice = '';
    try {
      let writeError = '';
      try { await api.saveSaleInstallments(sale.id, plan.items); }
      catch (error) { writeError = this.error(error) || uncertain; }
      // A lost response can follow a committed replacement. Never resend automatically.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      const persisted = this.installments.filter(item => item.sale_id === sale.id);
      const verified = this.sales !== sales && this.receipts !== receipts && this.installments !== installments &&
        this.balancesBySale !== balances && unique(this.installments) &&
        rows(this.sales) === allSales && rows(this.receipts) === allReceipts &&
        rows(Object.values(this.balancesBySale)) === allBalances &&
        planRows(this.installments.filter(item => item.sale_id !== sale.id)) === otherPlans &&
        persisted.length === expected.length &&
        planRows(this.installmentsBySale[sale.id] ?? []) === planRows(persisted) &&
        persisted.every((item, index) => !oldIds.has(item.id) && item.position === index + 1 &&
          item.due_date === expected[index].due_date && item.amount_cents === expected[index].amount_cents &&
          item.notes === expected[index].notes);
      if (writeError || this.errorMessage || !verified) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Piano rateale salvato');
      if (this.planDraft === draft && this.planEditAnchor === anchor) {
        this.planEditing = false;
        this.planEditAnchor = null;
      }
    } catch (error) {
      this.initialized = false;
      this.notice = '';
      this.archiveRecoveryError = [uncertain, this.errorMessage, this.error(error)].filter(Boolean).join(' — ');
      this.errorMessage = this.archiveRecoveryError;
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async removePlan(sale: Sale): Promise<void> {
    const plan = this.installmentsBySale[sale.id];
    const balance = this.balancesBySale[sale.id];
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError ||
        this.section !== 'sales' || this.selectedReceiptSale !== sale ||
        this.planEditing || !plan?.length || !sale.id || !balance ||
        balance.sale_id !== sale.id || balance.sale_cents !== sale.amount_cents ||
        this.sales.filter(item => item.id === sale.id && item.amount_cents === sale.amount_cents).length !== 1 ||
        this.sales.filter(item => item.id === sale.id).length !== 1) return;
    const context = this.csvExportContext, attachmentVersion = this.receiptAttachmentLoadVersion;
    const installments = this.installments, receipts = this.receipts, sales = this.sales;
    const planSnapshot = JSON.stringify(plan);
    const saleSnapshot = JSON.stringify(sale);
    const balanceSnapshot = JSON.stringify(balance);
    const receiptSnapshot = JSON.stringify(receipts.map(item => JSON.stringify(item)).sort());
    const allPlansSnapshot = JSON.stringify(installments.map(item => JSON.stringify(item)).sort());
    const targetIds = new Set(plan.map(item => item.id));
    if (targetIds.size !== plan.length || plan.some(item => !item.id || item.sale_id !== sale.id) ||
        new Set(installments.map(item => item.id)).size !== installments.length ||
        new Set(receipts.map(item => item.id)).size !== receipts.length ||
        JSON.stringify(installments.filter(item => item.sale_id === sale.id)) !== planSnapshot) return;
    // Derived status/paid fields may legitimately change with the date; preserve the stored plan fields.
    const otherPlans = JSON.stringify(installments.filter(item => item.sale_id !== sale.id)
      .map(item => JSON.stringify([item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes])).sort());
    const current = () => this.initialized && !this.loading && !this.archiveRecoveryError &&
      this.section === 'sales' && this.csvExportContext === context &&
      this.receiptAttachmentLoadVersion === attachmentVersion && this.selectedReceiptSale === sale &&
      !this.planEditing && this.installmentsBySale[sale.id] === plan &&
      this.installments === installments && this.receipts === receipts && this.sales === sales &&
      this.balancesBySale[sale.id] === balance && JSON.stringify(sale) === saleSnapshot &&
      JSON.stringify(plan) === planSnapshot && JSON.stringify(balance) === balanceSnapshot &&
      JSON.stringify(receipts.map(item => JSON.stringify(item)).sort()) === receiptSnapshot &&
      JSON.stringify(installments.map(item => JSON.stringify(item)).sort()) === allPlansSnapshot;
    const uncertain = this.tr('Esito della rimozione piano rateale non verificabile. Riavvia Repertica Studio e controlla rate e incassi prima di riprovare.');
    let submitted = false;
    this.busy = true;
    try {
      this.change.detectChanges();
      if (!(await confirmed(this.tr('Rimuovere il piano rateale? Gli incassi registrati non vengono modificati.'))) ||
          !current()) return;
      this.errorMessage = ''; this.notice = '';
      submitted = true;
      let writeError = '';
      try { await api.saveSaleInstallments(sale.id, []); }
      catch (error) { writeError = this.error(error) || uncertain; }
      // A lost response can follow a committed removal; never repeat the write.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      const persistedSales = this.sales.filter(item => item.id === sale.id);
      const verified = this.installments !== installments && this.receipts !== receipts &&
        this.sales !== sales && !this.installmentsBySale[sale.id]?.length &&
        !this.installments.some(item => item.sale_id === sale.id || targetIds.has(item.id)) &&
        JSON.stringify(this.installments.map(item =>
          JSON.stringify([item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes])).sort()) === otherPlans &&
        JSON.stringify(this.receipts.map(item => JSON.stringify(item)).sort()) === receiptSnapshot &&
        persistedSales.length === 1 && JSON.stringify(persistedSales[0]) === saleSnapshot &&
        JSON.stringify(this.balancesBySale[sale.id]) === balanceSnapshot;
      if (writeError || this.errorMessage || !verified) {
        this.initialized = false;
        this.archiveRecoveryError = [uncertain, writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Piano rateale rimosso');
    } catch (error) {
      if (submitted) {
        this.initialized = false;
        this.notice = '';
        this.archiveRecoveryError = [uncertain, this.errorMessage, this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      } else {
        this.errorMessage = this.error(error);
      }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  balanceForSale(sale: Sale): SaleBalance {
    return this.balancesBySale[sale.id] ?? {
      sale_id:sale.id, sale_cents:sale.amount_cents, received_cents:0,
      outstanding_cents:sale.amount_cents
    };
  }
  saleReceipts(saleId: string): SaleReceipt[] {
    return this.receipts.filter(receipt=>receipt.sale_id===saleId);
  }
  openSaleReceipts(sale: Sale): void {
    this.planEditAnchor = null;
    this.planEditing = false;
    this.selectedReceiptSale=sale;
    this.receiptAttachments = {};
    this.receiptPreview = null;
    const remaining=this.balanceForSale(sale).outstanding_cents;
    this.receiptDraft={amount_eur:remaining>0?remaining/100:null,
      received_at:today(),method:'bank_transfer',reference:null,notes:null};
    void this.loadReceiptAttachments(sale.id);
  }
  async saveSaleReceipt(): Promise<void> {
    if (this.busy || this.loading || !this.initialized || this.archiveRecoveryError) return;
    const sale = this.selectedReceiptSale;
    const balance = sale && this.balancesBySale[sale.id];
    const draft = this.receiptDraft;
    const value = draft.amount_eur;
    const cents = typeof value === 'number' ? Math.round(value * 100) : NaN;
    if (!sale || !balance || balance.sale_id !== sale.id ||
        !this.sales.some(s => s.id === sale.id && s.amount_cents === sale.amount_cents) ||
        balance.sale_cents !== sale.amount_cents ||
        !Number.isSafeInteger(balance.received_cents) || balance.received_cents < 0 ||
        !Number.isSafeInteger(balance.outstanding_cents) ||
        balance.received_cents + balance.outstanding_cents !== balance.sale_cents ||
        !Number.isSafeInteger(cents) || cents <= 0 || cents > 100_000_000_000 ||
        cents > balance.outstanding_cents) {
      this.errorMessage = this.tr('Importo incasso non valido'); return;
    }
    const day = Date.parse(draft.received_at);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.received_at) || !Number.isFinite(day) ||
        new Date(day).toISOString().slice(0, 10) !== draft.received_at ||
        !['bank_transfer', 'cash', 'card', 'other'].includes(draft.method) ||
        (draft.reference !== null && [...draft.reference].length > 200) ||
        (draft.notes !== null && [...draft.notes].length > 2000)) {
      this.errorMessage = this.tr('Dati incasso non validi'); return;
    }
    const input: SaleReceiptInput = {
      sale_id: sale.id, amount_cents: cents, received_at: draft.received_at, method: draft.method,
      reference: draft.reference?.trim() || null, notes: draft.notes?.trim() || null
    };
    const previousIds = new Set(this.receipts.map(r => r.id));
    const received = balance.received_cents + cents;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      let saved: SaleReceipt | undefined;
      let writeError = '';
      try { saved = await api.recordSaleReceipt(input); }
      catch (error) { writeError = this.error(error) || this.tr('Esito della registrazione incasso non verificabile. Riavvia Repertica Studio e controlla gli incassi registrati prima di riprovare.'); }
      // A rejected IPC can still have committed. Never retry the write automatically.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error); }
      const persisted = saved ? this.receipts.filter(r => r.id === saved?.id) : [];
      const current = this.balancesBySale[sale.id];
      const matches = saved && typeof saved.id === 'string' && !!saved.id && !previousIds.has(saved.id) &&
        saved.sale_id === input.sale_id && saved.amount_cents === input.amount_cents &&
        saved.received_at === input.received_at && saved.method === input.method &&
        saved.reference === input.reference && saved.notes === input.notes &&
        persisted.length === 1 && persisted[0].sale_id === saved.sale_id &&
        persisted[0].amount_cents === saved.amount_cents && persisted[0].received_at === saved.received_at &&
        persisted[0].method === saved.method && persisted[0].reference === saved.reference &&
        persisted[0].notes === saved.notes && persisted[0].created_at === saved.created_at &&
        current?.sale_id === sale.id && current.sale_cents === balance.sale_cents &&
        current.received_cents === received && current.outstanding_cents === balance.sale_cents - received;
      if (writeError || this.errorMessage || !matches) {
        this.initialized = false;
        this.archiveRecoveryError = [this.tr('Esito della registrazione incasso non verificabile. Riavvia Repertica Studio e controlla gli incassi registrati prima di riprovare.'), writeError, this.errorMessage].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      this.notice = this.tr('Incasso registrato');
      if (this.selectedReceiptSale === sale && this.receiptDraft === draft) {
        // A second receipt requires a fresh amount and reference, not a resubmission.
        this.receiptDraft = { ...draft, amount_eur: null, reference: null, notes: null };
        await this.loadReceiptAttachments(sale.id);
      }
    } catch (error) {
      this.notice = '';
      this.initialized = false;
      this.archiveRecoveryError = [this.tr('Esito della registrazione incasso non verificabile. Riavvia Repertica Studio e controlla gli incassi registrati prima di riprovare.'), this.error(error)].filter(Boolean).join(' — ');
      this.errorMessage = this.archiveRecoveryError;
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async deleteSaleReceipt(receipt: SaleReceipt): Promise<void> {
    await this.confirmReceiptRemoval(receipt, false);
  }

  private async confirmReceiptRemoval(receipt: SaleReceipt, documentOnly: boolean): Promise<void> {
    const sale = this.selectedReceiptSale;
    const file = this.receiptAttachments[receipt.id];
    const balance = sale && this.balancesBySale[sale.id];
    // Unknown or unrelated attachment metadata never authorizes removal.
    if (this.busy || this.loading || this.receiptAttachmentsLoading || !this.initialized ||
        this.archiveRecoveryError || this.section !== 'sales' || !sale || !receipt.id ||
        sale.id !== receipt.sale_id || !this.receipts.includes(receipt) ||
        this.receipts.filter(item => item.id === receipt.id).length !== 1 ||
        (documentOnly ? !file || file.receipt_id !== receipt.id : file !== null) ||
        !balance || balance.sale_id !== sale.id || balance.sale_cents !== sale.amount_cents ||
        !Number.isSafeInteger(receipt.amount_cents) || receipt.amount_cents <= 0 ||
        !Number.isSafeInteger(balance.received_cents) || balance.received_cents < receipt.amount_cents ||
        !Number.isSafeInteger(balance.outstanding_cents) || balance.outstanding_cents < 0 ||
        balance.received_cents + balance.outstanding_cents !== balance.sale_cents) return;
    const sales = this.sales, receipts = this.receipts, installments = this.installments;
    const matchingSales = sales.filter(item => item.id === sale.id);
    if (matchingSales.length !== 1 || matchingSales[0].amount_cents !== sale.amount_cents ||
        new Set(receipts.map(item => item.id)).size !== receipts.length) return;
    const section = this.section, version = this.receiptAttachmentLoadVersion, context = this.csvExportContext;
    const id = receipt.id, saleId = sale.id;
    const snapshot = JSON.stringify([receipt, file, sale, balance]);
    const fileSnapshot = JSON.stringify(file);
    const saleSnapshot = JSON.stringify(matchingSales[0]);
    const receiptSnapshot = JSON.stringify(receipts.map(item => JSON.stringify(item)).sort());
    const expectedReceipts = JSON.stringify(receipts.filter(item => documentOnly || item.id !== id)
      .map(item => JSON.stringify(item)).sort());
    const planSnapshot = JSON.stringify(installments.map(item =>
      JSON.stringify([item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes])).sort());
    const expectedReceived = balance.received_cents - (documentOnly ? 0 : receipt.amount_cents);
    const viewCurrent = () => this.section === section && this.csvExportContext === context &&
      this.selectedReceiptSale === sale && this.receiptAttachmentLoadVersion === version;
    const current = () => this.initialized && !this.archiveRecoveryError && !this.loading &&
      !this.receiptAttachmentsLoading && viewCurrent() && this.sales === sales &&
      this.receipts === receipts && this.installments === installments &&
      this.balancesBySale[saleId] === balance && this.receiptAttachments[id] === file &&
      this.receipts.includes(receipt) && JSON.stringify([receipt, file, sale, balance]) === snapshot &&
      JSON.stringify(sales.filter(item => item.id === saleId)) === '[' + saleSnapshot + ']' &&
      JSON.stringify(receipts.map(item => JSON.stringify(item)).sort()) === receiptSnapshot &&
      JSON.stringify(installments.map(item =>
        JSON.stringify([item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes])).sort()) === planSnapshot;
    const uncertain = this.tr('Esito della rimozione incasso o allegato non verificabile. Riavvia Repertica Studio e controlla gli incassi e i documenti prima di riprovare.');
    let submitted = false;
    this.busy = true;
    try {
      this.change.detectChanges();
      const prompt = this.tr(documentOnly ? 'Confermi rimozione dell’allegato?' : 'Confermi eliminazione incasso?');
      if (!(await confirmed(prompt + '\n' + (documentOnly && file ? file.original_name :
          this.date(receipt.received_at) + ' — ' + this.euros(receipt.amount_cents)))) || !current()) return;
      const before = await api.getReceiptAttachment(id);
      if (!current()) return;
      if (JSON.stringify(before) !== fileSnapshot) {
        delete this.receiptAttachments[id];
        this.receiptPreview = null;
        this.errorMessage = this.tr('L’incasso o il documento è cambiato. Chiudi e riapri gli incassi prima di riprovare.');
        return;
      }
      this.errorMessage = ''; this.notice = '';
      submitted = true;
      let writeError = '';
      try {
        if (documentOnly) await api.removeReceiptAttachment(id);
        else await api.deleteSaleReceipt(id);
      } catch (error) { writeError = this.error(error) || uncertain; }
      // A rejected IPC can follow a committed removal; read back but never resubmit.
      try { await this.refresh(); }
      catch (error) { this.errorMessage = this.error(error) || uncertain; }
      let readError = this.errorMessage;
      let attachmentRemoved = false;
      try { attachmentRemoved = await api.getReceiptAttachment(id) === null; }
      catch (error) { readError = [readError, this.error(error) || uncertain].filter(Boolean).join(' — '); }
      const updatedBalance = this.balancesBySale[saleId];
      const persistedSales = this.sales.filter(item => item.id === saleId);
      const verified = attachmentRemoved && this.receipts !== receipts && this.sales !== sales &&
        this.installments !== installments && persistedSales.length === 1 &&
        JSON.stringify(persistedSales[0]) === saleSnapshot &&
        JSON.stringify(this.receipts.map(item => JSON.stringify(item)).sort()) === expectedReceipts &&
        JSON.stringify(this.installments.map(item =>
          JSON.stringify([item.id, item.sale_id, item.position, item.due_date, item.amount_cents, item.notes])).sort()) === planSnapshot &&
        updatedBalance?.sale_id === saleId && updatedBalance.sale_cents === balance.sale_cents &&
        updatedBalance.received_cents === expectedReceived &&
        updatedBalance.outstanding_cents === balance.sale_cents - expectedReceived;
      if (writeError || readError || !verified) {
        this.initialized = false;
        this.receiptPreview = null;
        this.archiveRecoveryError = [uncertain, writeError, readError].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
        return;
      }
      if (viewCurrent()) {
        this.receiptPreview = null;
        await this.loadReceiptAttachments(saleId);
        if (this.errorMessage) throw new Error(this.errorMessage);
      }
      this.notice = this.tr(documentOnly ? 'Documento rimosso' : 'Incasso eliminato');
    } catch (error) {
      if (submitted) {
        this.initialized = false;
        this.receiptPreview = null;
        this.notice = '';
        this.archiveRecoveryError = [uncertain, this.errorMessage, this.error(error)].filter(Boolean).join(' — ');
        this.errorMessage = this.archiveRecoveryError;
      } else if (viewCurrent()) {
        this.errorMessage = this.error(error);
      }
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }

  private async loadReceiptAttachments(saleId: string): Promise<void> {
    const version = ++this.receiptAttachmentLoadVersion;
    this.receiptAttachmentsLoading = true;
    try {
      const entries = await Promise.all(this.saleReceipts(saleId).map(async (receipt) =>
        [receipt.id, await api.getReceiptAttachment(receipt.id)] as const));
      if (version === this.receiptAttachmentLoadVersion && this.selectedReceiptSale?.id === saleId) {
        this.receiptAttachments = Object.fromEntries(entries);
      }
    } catch (error) {
      if (version === this.receiptAttachmentLoadVersion && this.selectedReceiptSale?.id === saleId) {
        this.receiptAttachments = {};
        this.errorMessage = this.error(error);
      }
    } finally {
      if (version === this.receiptAttachmentLoadVersion) {
        this.receiptAttachmentsLoading = false;
        this.change.detectChanges();
      }
    }
  }
  private receiptFileContext(receipt: SaleReceipt, file: ReceiptAttachment | null): (() => boolean) | null {
    const sale = this.selectedReceiptSale, version = this.receiptAttachmentLoadVersion, context = this.csvExportContext;
    const snapshot = JSON.stringify([receipt, file]);
    const current = () => this.initialized && !this.archiveRecoveryError && !this.loading &&
      !this.receiptAttachmentsLoading && !!sale && this.selectedReceiptSale === sale &&
      sale.id === receipt.sale_id && this.receiptAttachmentLoadVersion === version &&
      this.csvExportContext === context && this.receipts.includes(receipt) &&
      this.receiptAttachments[receipt.id] === file && (!file || file.receipt_id === receipt.id) &&
      JSON.stringify([receipt, file]) === snapshot;
    return current() ? current : null;
  }
  async attachReceiptFile(receipt: SaleReceipt): Promise<void> {
    if (this.busy) return;
    const current = this.receiptFileContext(receipt, null);
    if (!current) return;
    this.busy = true;
    let submitted = false;
    try {
      this.change.detectChanges();
      const selected = await open({
        directory: false, multiple: false, title: this.tr('Allega documento'),
        filters: [{ name: 'PDF / JPEG / PNG / WebP', extensions: ['pdf', 'jpg', 'jpeg', 'png', 'webp'] }]
      });
      if (typeof selected !== 'string' || !selected.trim() || !current()) return;
      const existing = await api.getReceiptAttachment(receipt.id);
      if (!current()) return;
      if (existing !== null) {
        if (existing?.receipt_id === receipt.id) this.receiptAttachments[receipt.id] = existing;
        else delete this.receiptAttachments[receipt.id];
        return;
      }
      this.errorMessage = ''; this.notice = '';
      submitted = true;
      const result = await api.attachReceiptFile(receipt.id, selected);
      const persisted = await api.getReceiptAttachment(receipt.id);
      if (!result || result.receipt_id !== receipt.id || !persisted ||
          JSON.stringify(result) !== JSON.stringify(persisted)) {
        throw new Error(this.tr('Formato documento non valido'));
      }
      if (current()) {
        this.receiptAttachments[receipt.id] = persisted;
        this.receiptPreview = null;
        this.notice = this.tr('Documento allegato');
      }
    } catch (error) {
      if (submitted) {
        // A lost IPC response can hide a committed attachment. Never retry automatically.
        if (current()) {
          delete this.receiptAttachments[receipt.id];
          this.receiptPreview = null;
          this.notice = '';
          this.errorMessage = this.error(error);
          await this.loadReceiptAttachments(receipt.sale_id);
        }
      } else if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async viewReceiptImage(receipt: SaleReceipt, file: ReceiptAttachment): Promise<void> {
    if (this.busy || !file.mime_type.startsWith('image/')) return;
    const current = this.receiptFileContext(receipt, file);
    if (!current) return;
    this.busy = true;
    this.errorMessage = '';
    try {
      this.change.detectChanges();
      const before = await api.getReceiptAttachment(receipt.id);
      if (!current() || JSON.stringify(before) !== JSON.stringify(file)) return;
      const data = await api.receiptAttachmentData(receipt.id);
      if (!data.startsWith(`data:${file.mime_type};base64,`)) {
        throw new Error(this.tr('Formato documento non valido'));
      }
      if (!current()) return;
      const after = await api.getReceiptAttachment(receipt.id);
      if (current() && JSON.stringify(after) === JSON.stringify(file)) {
        this.receiptPreview = { name: file.original_name, src: data };
      }
    } catch (error) {
      if (current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async exportReceiptFile(receipt: SaleReceipt, file: ReceiptAttachment): Promise<void> {
    if (this.busy) return;
    const current = this.receiptFileContext(receipt, file);
    if (!current) return;
    const ext = file.mime_type === 'application/pdf' ? 'pdf' :
      file.mime_type === 'image/jpeg' ? 'jpg' :
      file.mime_type === 'image/png' ? 'png' : 'webp';
    this.busy = true;
    let submitted = false;
    try {
      this.change.detectChanges();
      const destination = await save({
        title: this.tr('Esporta documento'),
        defaultPath: `ReperticaStudio-incasso-${receipt.id.slice(0, 8)}.${ext}`,
        filters: [{ name: 'PDF / JPEG / PNG / WebP', extensions: [ext] }]
      });
      if (typeof destination !== 'string' || !destination.trim() || !current()) return;
      const persisted = await api.getReceiptAttachment(receipt.id);
      if (!current() || JSON.stringify(persisted) !== JSON.stringify(file)) return;
      this.errorMessage = ''; this.notice = '';
      submitted = true;
      await api.exportReceiptAttachment(receipt.id, destination);
      if (current()) this.notice = this.tr('Documento esportato');
    } catch (error) {
      if (submitted || current()) this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async removeReceiptFile(receipt: SaleReceipt): Promise<void> {
    await this.confirmReceiptRemoval(receipt, true);
  }
  newCertificate(): void {
    let place: string | null = null;
    try { place = localStorage.getItem(this.placeKey); } catch { /* optional convenience */ }
    this.certificateDraft = {
      artwork_id: this.artworks[0]?.id ?? '', collector_name: null, notes: null, language: 'it', place
    };
    this.certificateDialog = true;
  }
  get artistName(): string { return (this.settings.artist_name ?? '').trim(); }
  /** Name shown on certificates and brochures: the stage name when there is one. */
  get displayArtistName(): string { return (this.settings.artist_alias ?? '').trim() || this.artistName; }
  /** Save the artist's names (and, from the first-start card, the coefficient). */
  async saveArtistProfile(name: string, alias: string, coefficient?: number): Promise<void> {
    const fullName = name.trim();
    if (this.busy || !fullName) return;
    if (coefficient !== undefined && !(Number.isFinite(coefficient) && coefficient > 0 && coefficient <= 100_000)) {
      this.errorMessage = this.tr('Il coefficiente deve essere un numero maggiore di zero'); return;
    }
    const draft: StudioSettings = {
      ...this.settings, artist_name: fullName, artist_alias: alias.trim() || null,
      artist_coefficient: coefficient ?? this.settings.artist_coefficient
    };
    if (await this.run(async () => {
      this.settings = await api.saveSettings(draft);
      this.settingsDraft = { ...this.settingsDraft, artist_name: this.settings.artist_name, artist_alias: this.settings.artist_alias, artist_coefficient: this.settings.artist_coefficient };
    }, this.tr('Profilo dell’artista salvato'))) {
      this.profileDraft = { name: '', alias: '', coefficient: this.settings.artist_coefficient };
    }
  }
  async saveCertificate(): Promise<void> {
    const certificate = await this.captureCertificate();
    if (certificate) {
      try { if (this.certificateDraft.place) localStorage.setItem(this.placeKey, this.certificateDraft.place); } catch { /* optional */ }
      this.certificateDialog = false;
      await this.previewCertificate(certificate);
    }
  }
  private async captureCertificate(): Promise<Certificate | null> {
    if (this.busy) return null;
    this.busy = true; this.errorMessage = '';
    try {
      const c = await api.issueCertificate(this.certificateDraft);
      await this.refresh();
      this.notice = `Certificato ${c.serial} emesso`;
      return c;
    } catch (error) {
      this.errorMessage = this.error(error);
      return null;
    } finally { this.busy = false; this.change.detectChanges(); }
  }
  async showCertificate(c: Certificate): Promise<boolean> {
    const request = ++this.certificateRequest;
    this.selectedCertificate = c;
    this.certificateLayout = layoutFor(this.certificateLayouts, c.id);
    this.selectedSnapshot = null;
    this.certificateImage = null;
    this.certificatePreview = false;
    this.errorMessage = '';
    this.change.detectChanges();
    try {
      const { snapshot, image } = await loadCertificatePreview(c.snapshot_json, c.artwork_id,
        () => api.certificateImage(c.id, c.snapshot_json));
      if (request !== this.certificateRequest) return false;
      this.selectedSnapshot = snapshot;
      this.certificateImage = image;
      this.change.detectChanges();
      return true;
    } catch (error) {
      if (request === this.certificateRequest) {
        this.errorMessage = this.tr('Impossibile aprire il certificato: dati o fotografia storica non disponibili.') + ' ' + this.error(error);
        this.change.detectChanges();
      }
      return false;
    }
  }
  async previewCertificate(c: Certificate): Promise<void> {
    const pending = this.showCertificate(c);
    const request = this.certificateRequest;
    if (!await pending || request !== this.certificateRequest) return;
    this.certificatePreview = true;
    this.change.detectChanges();
  }
  closeCertificatePreview(): void {
    ++this.certificateRequest;
    this.certificatePreview = false;
    this.selectedCertificate = null;
    this.selectedSnapshot = null;
    this.certificateImage = null;
  }
  setCertificateLayout(layout: CertificateLayout): void {
    if (!this.selectedCertificate || !this.selectedSnapshot || !this.certificatePreview) return;
    this.certificateLayouts = rememberLayout(this.certificateLayouts, this.selectedCertificate.id, layout);
    this.certificateLayout = layoutFor(this.certificateLayouts, this.selectedCertificate.id);
    saveLayoutStore(this.certificateLayouts);
  }
  async printCertificate(c: Certificate): Promise<void> {
    const pending = this.showCertificate(c);
    const request = this.certificateRequest;
    if (!await pending || request !== this.certificateRequest) return;
    try {
      if (this.certificateImage) {
        const image = document.querySelector<HTMLImageElement>('.print-only rp-certificate-sheet img');
        if (!image) throw new Error('Historical photograph not rendered');
        await image.decode();
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (request === this.certificateRequest) window.print();
    } catch (error) {
      if (request === this.certificateRequest) {
        this.closeCertificatePreview();
        this.errorMessage = this.tr('Impossibile aprire il certificato: dati o fotografia storica non disponibili.') + ' ' + this.error(error);
        this.change.detectChanges();
      }
    }
  }
}
