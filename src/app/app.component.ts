import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, isDevMode, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { locale as osLocale } from '@tauri-apps/plugin-os';
import { APP_LANGUAGES, AppLanguage, chooseLanguage, translate } from './i18n';
import { accountKey } from './account-scope';
import { AccountsPanelComponent } from './accounts-panel.component';
import { open, save } from '@tauri-apps/plugin-dialog';
import { api } from './api';
import { csvRegisterOptions, type CsvRegisterKind } from './csv-registers';
import { PaymentPlanComponent } from './payment-plan.component';
import { StudioArchiveReviewComponent } from './studio-archive-review.component';
import { StudioArchiveService } from './studio-archive.service';
import { MediaCenterComponent } from './media-center.component';
import { ImageDropDirective } from './image-drop.directive';
import { MediaEditorComponent } from './media-editor.component';
import { openMediaEditSession, recoverLegacyEdit, restartMediaEdit, type MediaEditSession } from './media-edit-session';
import type { EditorResult } from './image-edit';
import { BrochuresComponent } from './brochures.component';
import { AuctionsComponent } from './auctions.component';
import { AuctionOnlineService } from './auction-online.service';
import { SiteCollectionsComponent } from './site-collections.component';
import { SessionMenuAccess } from './session-menu-access';
import { StudioShopComponent } from './studio-shop.component';
import { StudioShopAccess } from './studio-shop-access';
import { SitePublisher } from './site-publisher';
import { copyWebsiteCodes } from './site-artwork-codes';
import { SitePublisherReviewComponent } from './site-publisher-review.component';
import { SiteCatalogView, type SiteCatalogSnapshot } from './site-catalog-view';
import { BusinessMailComponent } from './business-mail.component';
import type { WinnerMailDraft } from './auction-winner-mail';
import { ArtworkViewerComponent } from './artwork-viewer.component';
import { AiAssistantComponent } from './ai-assistant.component';
import { AiCostsComponent } from './ai-costs.component';
import { AiStudioService } from './ai-studio.service';
import { ASSET_LABELS } from './ai-studio';
import { aiText } from './ai-i18n';
import { ArtworkThumbnailQueue as ThumbnailQueue } from './artwork-thumbnail-queue';
import { artworkLanguageCode, artworkLanguageName, changedArtworkTexts, isArtworkLanguage, normalizedTranslations, validateTranslations } from './artwork-translations';
import { GalleryPreviewQueue } from './gallery-preview-queue';
import { CertificateSheetComponent } from './certificate-sheet.component';
import { CertificateDesignerComponent } from './certificate-designer.component';
import { DEFAULT_CERTIFICATE_LAYOUT, layoutFor, loadLayoutStore, rememberLayout, saveLayoutStore } from './certificate-layout';
import type { CertificateLayout } from './certificate-layout';
import { emptyPayment, installmentRows, paymentToInput, toCents, type PaymentDraft } from './payments';
import { buildSaleIndexes, filterArtworks, filterCollectors } from './archive-filters';
import type { ArtworkFilterStatus, ArtworkOrder, CollectorFilter } from './archive-filters';
import { PHOTO_KINDS } from './models';
import { MenuState, SUPPORTS, TECHNIQUES, menuStateFor, optionsByUsage, valueFor } from './artwork-options';
import type { ArtworkDimensions } from './image-edit';
import { EXAMPLE_SIZES, MAX_HOURLY_RATE_CENTS, examplePriceCents, hourlyRateFor, laborInputError, priceFieldsFor, priceModeOf, priceOf, validHours, valuePerHourCents } from './pricing';
import type { PriceMethod, PriceMode, PriceRules } from './pricing';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { badgeText, notificationContent } from './mail-sync';
import { mailText } from './mail-i18n';
import { artworkDeletionMessage, bulkDeletionMessage, collectorDeletionMessage, hasDependents, mergeImpacts } from './deletion-impact';
import type { DeletionImpact } from './deletion-impact';
import { confirmed } from './confirm-dialog';
import { allMcpPermissions, enablesDirectWrites, readOnlyMcpPermissions } from './mcp-permissions';
import { FIRST_UPDATE_CHECK_DELAY_MS, UPDATE_CHECK_INTERVAL_MS, isQuietStatus, progressPercent, updateMessage } from './updates';
import { getVersion } from '@tauri-apps/api/app';
import { onlineAccountTakenText } from './auction-native';
import type {
  Artwork, ArtworkFrame, ArtworkInput, ArtworkStatus, ArtworkText, ArtworkTranslation, Collector, CollectorInput, Sale,
  Certificate, CertificateInput, Overview, BackupSummary, RestoreSummary,
  StudioSettings, Expense, ExpenseInput, FinanceOverview, GalleryImage,
  SaleReceipt, SaleReceiptInput, SaleReceiptMethod, SaleBalance, ReceiptYearOverview, ArtworkTransfer,
  MediaAudit, MediaIssue, ReceiptAttachment, McpSetup, McpClientStatus, McpPermissions, McpRequest, McpHistory, CodePolicy, NewArtworkInput, PhotoKind, UpdateReply, MailSyncState, CollectorImage, AllocationPlan, AllocationPart, BackupScheduleStatus, Installment,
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
  { id: 'ai', label: 'Assistenti IA', title: 'Assistenti IA', description: 'Analisi e testi scritti con l’IA, e collegamento degli assistenti installati sul computer.' },
  { id: 'about', label: 'Aggiornamenti', title: 'Aggiornamenti e informazioni', description: 'Versione installata, aggiornamenti automatici e informazioni sul software.' },
];
type Section = 'overview' | 'collections' | 'shop' | 'artworks' | 'media' | 'collectors' | 'sales' | 'certificates' | 'auctions' | 'brochures' | 'mail' | 'finance' | 'settings';
const freshFrame = (): ArtworkFrame => ({ height_cm: null, width_cm: null, depth_cm: null, color: null, gilded: false });
const freshArtwork = (): ArtworkInput => ({
  code: null, title: '', title_en: null, original_language: null, year: null,
  technique: null, support: null, technique_en: null, support_en: null,
  is_sculpture: false, width_cm: null, height_cm: null, depth_cm: null, description: null, description_en: null, translations: [],
  location: null, status: 'available', signed: false, final_varnish: false, varnish_finish: null,
  framed: false, frame_details: freshFrame(),
  artist_coefficient_override: null, fixed_price_cents: null,
  work_hours: null, hourly_rate_override_cents: null, price_method: null
});
const freshCollector = (): CollectorInput => ({
  first_name: '', last_name: null, email: null, phone: null, address: null, notes: null,
  birth_date: null, birth_time: null, birth_place: null,
  instagram: null, facebook: null, tiktok: null, website: null, linkedin: null
});
const today = () => new Date().toLocaleDateString('sv-SE');
const SALE_COLLECTORS_PAGE_SIZE = 24;
const statusLabels: Record<ArtworkStatus, string> = {
  available: 'Disponibile', reserved: 'Riservata', sold: 'Venduta', archived: 'In archivio'
};
const sourceStatuses: Record<string, string> = { VENDUTA: 'Venduta', DONATA: 'Donata', COLLEZIONE_PRIVATA: 'Collezione privata', IN_LAVORAZIONE: 'In lavorazione' };

@Component({
  selector: 'rp-root',
  standalone: true,
  imports: [CommonModule, FormsModule, ImageDropDirective, StudioArchiveReviewComponent, PaymentPlanComponent, MediaCenterComponent, MediaEditorComponent, BrochuresComponent, AuctionsComponent, BusinessMailComponent, ArtworkViewerComponent, CertificateSheetComponent, CertificateDesignerComponent, AiAssistantComponent, AiCostsComponent, AccountsPanelComponent, SitePublisherReviewComponent, StudioShopComponent, SiteCollectionsComponent],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit, OnDestroy {
  artworkStatusLabel(artwork: Artwork): string {
    const source = artwork.local_status ?? artwork.source_status;
    const imported = artwork.status === 'archived' && source ? sourceStatuses[source] : undefined;
    return imported ? this.tr(imported) : this.tr(statusLabels[artwork.status]);
  }
  appVersion = '0.1.0';
  get settingsTabs(): readonly SettingsTabInfo[] { return SETTINGS_TABS.filter(tab => tab.id !== 'ai' || this.ai.ready); }
  welcome = true;
  private offlineChosen = false;
  accountChecking = true;
  accountBusy = false;
  accountError = '';
  settingsTab: SettingsTab = 'profile';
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
  private readonly updateNotificationKey = 'repertica-last-notified-update';
  private lastNotifiedUpdate: string | null = null;
  private async notifyAvailableUpdate(version: string | null): Promise<void> {
    if (!version || this.lastNotifiedUpdate === version) return;
    try {
      if (localStorage.getItem(this.updateNotificationKey) === version) return;
    } catch { /* deduplicate in memory if storage is unavailable */ }
    try {
      let allowed = await isPermissionGranted();
      if (!allowed) allowed = (await requestPermission()) === 'granted';
      if (!allowed) return;
      sendNotification({ title: 'Repertica Studio', body: `${this.tr('È disponibile una nuova versione.')} v${version}` });
      this.lastNotifiedUpdate = version;
      try { localStorage.setItem(this.updateNotificationKey, version); } catch { /* memory fallback */ }
    } catch { /* the in-app update banner remains available */ }
  }
  private updateTimer: ReturnType<typeof setInterval> | null = null;
  private initialUpdateTimer: ReturnType<typeof setTimeout> | null = null;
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
  @ViewChild(SiteCollectionsComponent) private collectionsEditor?: SiteCollectionsComponent;
  collectionsVisible = false;
  private readonly collectionsAccess = new SessionMenuAccess(
    () => invoke<unknown>('site_collections_available'),
    visible => {
      this.collectionsVisible = visible;
      const i = this.sections.findIndex(item => item.id === 'collections');
      if (!visible && i !== -1) this.sections.splice(i, 1);
      if (visible && i === -1) {
        const afterArtworks = this.sections.findIndex(item => item.id === 'artworks') + 1;
        this.sections.splice(afterArtworks, 0, { id: 'collections', label: 'Collezioni' });
      }
      if (!visible && this.section === 'collections') this.showSection('artworks');
      this.change.markForCheck();
    });
  private readonly refreshCollections = () => void this.collectionsAccess.refresh(
    this.auctionOnline.sessionRevision, this.auctionOnline.status.signedIn,
    !!(this.collectionsEditor?.dirty || this.collectionsEditor?.busy));
  private collectionSession?: { unsubscribe(): void };
  closeCollections(): void {
    this.showSection('artworks');
    this.refreshCollections();
  }

  shopVisible = false;
  private readonly shopAccess = new StudioShopAccess(
    () => invoke<unknown>('private_shop_available'),
    visible => {
      if (!visible && this.shopVisible) void invoke('private_shop_close').catch(() => undefined);
      this.shopVisible = visible;
      const i = this.sections.findIndex(item => item.id === 'shop');
      if (!visible && i !== -1) this.sections.splice(i, 1);
      if (visible && i === -1) {
        const afterSales = this.sections.findIndex(item => item.id === 'sales') + 1;
        this.sections.splice(afterSales, 0, { id:'shop', label:'Negozio' });
      }
      if (!visible && this.section === 'shop') this.navigate('overview');
      this.change.markForCheck();
    });
  private readonly refreshShop = () => void this.shopAccess.refresh(
    this.auctionOnline.sessionRevision, navigator.onLine && this.auctionOnline.status.signedIn);
  private readonly hideOfflineShop = () => this.shopAccess.hide();
  shopDenied() { this.shopAccess.hide(); }

  readonly statusLabels = statusLabels;
  language: AppLanguage = 'en';
  systemLanguage: AppLanguage = chooseLanguage(typeof navigator !== 'undefined' ? navigator.language : 'en');
  languageChoice: AppLanguage | 'system' = 'system';
  readonly languageOptions = Object.entries(APP_LANGUAGES).map(([code, name]) => ({ code, name }));
  section: Section = 'overview';
  initialized = false;
  loading = true;
  busy = false;
  errorMessage = '';
  notice = '';
  search = '';
  sculpturesOnly = false;
  artworkStatusFilter: ArtworkFilterStatus = 'all';
  artworkCollectorFilter = 'all';
  artworkOrder: ArtworkOrder = 'recent';
  expandedCollectorId: string | null = null;
  /** Records ticked for deleting several at once (only the ones currently listed count). */
  selectedArtworkIds = new Set<string>();
  selectedCollectorIds = new Set<string>();
  selectedCertificateIds = new Set<string>();
  salesByCollector: Record<string, Sale[]> = {};
  transfersByCollector: Record<string, ArtworkTransfer[]> = {};
  salesByArtwork: Record<string, Sale> = {};
  artworks: Artwork[] = [];
  readonly siteCatalog = new SiteCatalogView(() => invoke<SiteCatalogSnapshot>('site_catalog_snapshot'), () => ({
    signedIn: this.auctionOnline.status.signedIn,
    revision: this.auctionOnline.sessionRevision,
    online: typeof navigator === 'undefined' || navigator.onLine
  }));
  // The independent site does not reuse the read-only historical catalog or its state.
  private publisherEnabled = isDevMode() && isTauri();
  readonly website = new SitePublisher(request => invoke('site_pilot', { request }), () => ({
    signedIn: this.publisherEnabled && this.auctionOnline.status.signedIn, revision: this.auctionOnline.sessionRevision,
    currentSale: id => !!this.salesByArtwork[id],
    tester: this.auctionOnline.testCapability, online: navigator.onLine, language: this.language
  }), () => this.change.detectChanges(), confirmed);
  private publisherInterval?: ReturnType<typeof setInterval>;
  private publisherSubscription?: { unsubscribe(): void };
  private publisherSession?: { unsubscribe(): void };
  private readonly resumePublishing = () => void this.website.tick(true);
  ngOnDestroy(): void {
    this.collectionsAccess.destroy();
    this.collectionSession?.unsubscribe();
    window.removeEventListener('online', this.refreshCollections);
    this.shopAccess.destroy();
    window.removeEventListener('offline', this.hideOfflineShop);
    window.removeEventListener('online', this.refreshShop);
    this.publisherSubscription?.unsubscribe();
    this.publisherSession?.unsubscribe();
    clearInterval(this.publisherInterval);
    window.removeEventListener('online', this.resumePublishing);
    this.website.destroy();
  }
  private async refreshSiteCatalog(): Promise<void> {
    const pending = this.siteCatalog.refresh();
    this.change.detectChanges();
    await pending;
    this.change.detectChanges();
  }
  siteCatalogLabel(id: string): string {
    const state = this.siteCatalog.status(id);
    if (state.state === 'selected') return this.tr(state.hasMainImage ? 'Selezionata per il sito' : 'Selezionata: foto mancante');
    return this.tr(state.state === 'notSelected' ? 'Non selezionata per il sito' : 'Stato sito sconosciuto');
  }
  collectors: Collector[] = [];
  sales: Sale[] = [];
  transfers: ArtworkTransfer[] = [];
  movementDraft: {id:string;kind:'sale'|'donation'|'exchange';title:string;date:string;time:string;
    collector_id:string;notes:string;channel:string;campaign:string;payment_method:string;
    amount_eur:number|null;tax_eur:number;shipping_eur:number}|null=null;
  receipts: SaleReceipt[] = [];
  balancesBySale: Record<string, SaleBalance> = {};
  selectedReceiptSale: Sale | null = null;
  receiptAttachments: Record<string, ReceiptAttachment | null> = {};
  receiptImagePreviews: Record<string, { sha256: string; src: string }> = {};
  receiptAttachmentsLoading = false;
  receiptPreview: { name: string; src: string } | null = null;
  private receiptAttachmentLoadVersion = 0;
  receiptDraft = {
    amount_eur: null as number | null, received_at: today(),
    method: 'bank_transfer' as SaleReceiptMethod,
    reference: null as string | null, notes: null as string | null
  };
  expenses: Expense[] = [];
  finances: FinanceOverview | null = null;
  receiptYear: ReceiptYearOverview | null = null;
  financeYear = new Date().getFullYear();
  financeYears = Array.from({length: 8}, (_,i)=>new Date().getFullYear()-i);
  settings: StudioSettings = {
    artist_coefficient:1,base_price_cm2_cents:16,personal_bp:3334,activity_bp:3333,
    savings_bp:3333,treasury_start_date:null,default_tax_bp:0,ui_language:null,artist_name:null,artist_alias:null,mail_notifications:true,
    hourly_rate_cents:0,price_method:'coefficient',labor_time_enabled:true
  };
  settingsDraft: StudioSettings = {...this.settings};
  rateEuro = .16;
  /** Value of one hour of work typed in the settings, in euros (null: not set). */
  hourlyRateEuro: number | null = null;
  installments: Installment[] = [];
  installmentsBySale: Record<string, Installment[]> = {};
  salePayment: PaymentDraft = emptyPayment(today());
  newSalePayment: PaymentDraft = emptyPayment(today());
  planDraft: PaymentDraft = emptyPayment(today());
  planEditing = false;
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
  techniqueOptions = TECHNIQUES;
  supportOptions = SUPPORTS;
  techniqueMenu: MenuState = { choice: '', other: '' };
  supportMenu: MenuState = { choice: '', other: '' };
  expenseDialog = false;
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
  selectedImportedCertificate: Certificate|null = null;
  certificateCorrection: {id:string;serial:string;issued_at:string;artist_name:string;collector_name:string;notes:string;language:string;issued_place:string;fields:Record<string,string>} | null = null;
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

  mcpPermissions: McpPermissions = readOnlyMcpPermissions();
  mcpPermissionsDraft: McpPermissions = { ...this.mcpPermissions };
  mcpRequests: McpRequest[] = [];
  mcpHistory: McpHistory[] = [];
  private mcpActivityReady = false;
  private mcpActivityLoading = false;

  thumbnails: Record<string, string> = {};
  private readonly artworkThumbnailQueue = new ThumbnailQueue(
    async (id, path) => {
      const mediaId = await api.mediaIdForPath(path);
      return mediaId ? api.mediaThumbnail(mediaId) : api.artworkImage(id);
    },
    (id, path, image) => {
      if (this.artworks.some(artwork => artwork.id === id && artwork.image_path === path)) {
        this.thumbnails[id] = image;
        this.change.detectChanges();
      }
    }
  );
  galleryArtwork: Artwork | null = null;
  galleryDialog = false;
  private galleryVersion = 0;
  private artworkDialogVersion = 0;
  galleryImages: GalleryImage[] = [];
  galleryPreviews: Record<string, string> = {};
  galleryPreviewErrors: Record<string, boolean> = {};
  galleryLoading = false;
  galleryLoadError = '';
  private readonly galleryPreviewQueue = new GalleryPreviewQueue(
    item => api.artworkGalleryThumbnail(item.id),
    (item, preview) => {
      if (this.galleryImages.some(image => image.id === item.id && image.image_path === item.path)) {
        this.galleryPreviews[item.id] = preview;
        delete this.galleryPreviewErrors[item.id];
        this.change.detectChanges();
      }
    },
    item => {
      if (this.galleryImages.some(image => image.id === item.id && image.image_path === item.path)) {
        this.galleryPreviewErrors[item.id] = true;
        this.change.detectChanges();
      }
    }
  );
  galleryCaption = '';
  galleryKind: PhotoKind = 'OTHER';
  readonly photoKinds = PHOTO_KINDS;
  editingGalleryCaptionId: string | null = null;
  editingGalleryCaption = '';
  artworkDialog = false;
  collectorDialog = false;
  saleDialog = false;
  certificateDialog = false;
  artworkDraft: ArtworkInput = freshArtwork();
  artworkTranslationRows: ArtworkTranslation[] = [];
  customArtworkLanguage = false;
  artworkTextsLoading = false;
  artworkTextsFailed = false;
  artworkTexts = new Map<string, ArtworkText>();
  private savedArtworkTexts = new Map<string, ArtworkText>();
  readonly artworkLanguageName = artworkLanguageName;

  get originalArtworkLanguage(): string {
    // Historic subtitles and poems store their original text under the Italian locale.
    const language = this.artworkDraft.original_language;
    return language && isArtworkLanguage(language) ? artworkLanguageCode(language) : 'it';
  }
  get showEnglishArtworkFields(): boolean {
    const draft = this.artworkDraft;
    return this.originalArtworkLanguage !== 'en'
      || !!(draft.title_en || draft.description_en || draft.technique_en || draft.support_en);
  }
  get otherArtworkTextLanguages(): string[] {
    return [...this.artworkTexts.keys()].filter(language => language !== 'en' && language !== this.originalArtworkLanguage);
  }
  selectArtworkLanguage(choice: string): void {
    this.customArtworkLanguage = choice === '__other';
    this.artworkDraft.original_language = this.customArtworkLanguage ? '' : choice || null;
  }
  setArtworkText(language: string, field: 'subtitle' | 'poeticText', value: string): void {
    const row = this.artworkTexts.get(language) ?? { language, subtitle: null, poeticText: null };
    this.artworkTexts.set(language, { ...row, [field]: value });
  }
  async loadArtworkTexts(): Promise<void> {
    const artworkId = this.artworkDraft.id;
    if (!artworkId || this.artworkTextsLoading) return;
    const version = this.artworkDialogVersion;
    this.artworkTextsLoading = true;
    this.artworkTextsFailed = false;
    try {
      const rows = await api.getArtworkTexts(artworkId);
      if (version !== this.artworkDialogVersion) return;
      this.savedArtworkTexts = new Map(rows.map(row => [artworkLanguageCode(row.language), row]));
      this.artworkTexts = new Map(this.savedArtworkTexts);
    } catch {
      if (version === this.artworkDialogVersion) this.artworkTextsFailed = true;
    } finally {
      if (version === this.artworkDialogVersion) this.artworkTextsLoading = false;
    }
  }
  private resetArtworkTexts(): void {
    this.artworkTextsLoading = false;
    this.artworkTextsFailed = false;
    this.artworkTexts = new Map();
    this.savedArtworkTexts = new Map();
  }
  get artworkTranslationError(): string {
    const language = this.artworkDraft.original_language;
    if (language !== null && !isArtworkLanguage(language)) {
      return this.tr('Inserisci un codice lingua valido, per esempio en, fr o pt-BR.');
    }
    const textTooLong = [...(this.artworkDraft.title_en ?? '')].length > 240
      || [...(this.artworkDraft.description_en ?? '')].length > 40_000;
    const error = textTooLong ? 'length' : validateTranslations(this.artworkTranslationRows);
    const messages = {
      language: 'Inserisci un codice lingua valido, per esempio en, fr o pt-BR.',
      english: 'Usa i campi della versione inglese.',
      duplicate: 'Ogni lingua può comparire una sola volta.',
      empty: 'Inserisci almeno un titolo o una descrizione per ogni lingua.',
      limit: 'Puoi aggiungere al massimo 100 lingue oltre all’inglese.',
      length: 'Il testo tradotto supera la lunghezza consentita.'
    };
    return error ? this.tr(messages[error]) : '';
  }
  addArtworkTranslation(): void { this.artworkTranslationRows.push({ language: '', title: null, description: null }); }
  removeArtworkTranslation(index: number): void { this.artworkTranslationRows.splice(index, 1); }
  nextCode = '';
  get editingArtwork(): Artwork | null { return this.artworks.find(a => a.id === this.artworkDraft.id) ?? null; }
  newCover: PendingPhoto | null = null;
  newGallery: PendingPhoto[] = [];
  newRawPath: string | null = null;
  /** Library picture being edited (cover chosen for a new artwork, stored cover or gallery photo). */
  photoEditor: { mediaId: string; label: string; session: MediaEditSession; dimensions: ArtworkDimensions; done: () => Promise<void> | void } | null = null;
  photoEditorSaving = false;
  /** Pictures imported while the artwork dialog is open: unused ones are moved to the trash afterwards. */
  private readonly sessionImports = new Set<string>();
  libraryPicker: { purpose: 'new-cover' | 'new-gallery' | 'existing-cover' | 'existing-gallery'; artworkId?: string } | null = null;
  rawByArtwork: Record<string, RawFile> = {};
  mediaOpenId: string | null = null;
  readonly rawExtensions = ['cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'orf', 'rw2', 'raf', 'pef', 'srw', '3fr',
    'fff', 'erf', 'kdc', 'dcr', 'mrw', 'x3f', 'iiq', 'rwl', 'raw', 'gpr', 'mef', 'mos', 'cap', 'rwz'];
  withSale = false;
  newSaleDraft = this.freshNewSale();
  saleCollectorQuery = '';
  saleCollectorMatches: Collector[] = [];
  saleCollectorLimit = SALE_COLLECTORS_PAGE_SIZE;
  get newSaleCollector(): Collector | undefined { return this.collectors.find(c => c.id === this.newSaleDraft.collector_id); }
  codePolicy: CodePolicy = { prefix: 'ART', scope: 'GLOBAL', padding: 4, separator: '-' };
  collectorDraft: CollectorInput = freshCollector();
  collectorFilter: CollectorFilter = 'all';
  collectorThumbs: Record<string, string> = {};
  private readonly collectorThumbnailQueue = new ThumbnailQueue(
    id => api.collectorImageThumbnail(id),
    (id, _, image) => {
      if (this.collectors.some(collector => collector.profile_image_id === id)) {
        this.collectorThumbs[id] = image;
        this.change.detectChanges();
      }
    }
  );
  collectorImages: CollectorImage[] = [];
  collectorPreviews: Record<string, string> = {};
  newCollectorProfile: string | null = null;
  newCollectorPhotos: string[] = [];
  newCollectorProfilePreview = '';
  newCollectorPhotoPreviews: Record<string, string> = {};
  saleDraft = { artwork_id: '', collector_id: '', amount_eur: null as number | null,
    taxes_eur: 0, shipping_eur: 0, sold_at: today(), notes: null as string | null, payment_method:'',channel:'',campaign:'' };
  certificateDraft: CertificateInput = { artwork_id: '', collector_name: null, notes: null, language: 'it', place: null };
  publishCertificateOnSite = false;
  certificatePreview = false;
  certificateImage: string | null = null;
  private readonly placeKey = 'repertica-certificate-place';
  selectedCertificate: Certificate | null = null;
  selectedSnapshot: Artwork | null = null;
  /** Template and paper of the certificate shown or printed. */
  certificateLayout: CertificateLayout = DEFAULT_CERTIFICATE_LAYOUT;
  private certificateLayouts = loadLayoutStore();

  /** Artwork whose AI assistant is open; null when closed. */
  aiArtwork: Artwork | null = null;
  constructor(private readonly change: ChangeDetectorRef, readonly auctionOnline: AuctionOnlineService,
    readonly ai: AiStudioService, readonly studioArchive: StudioArchiveService) {}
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
      this.hourlyRateEuro = stored.hourly_rate_cents ? stored.hourly_rate_cents / 100 : null;
      this.defaultTaxPercent = stored.default_tax_bp / 100;
      this.languageChoice = stored.ui_language ?? 'system';
      this.applyLanguage(chooseLanguage(stored.ui_language ?? system ?? navigator.language));
      this.initialized = true;
      this.studioArchive.changes.subscribe(changed => {
        if (changed) {
          this.thumbnails = {};
          void this.refresh();
        } else this.change.detectChanges();
      });
      void this.studioArchive.initialize();
      window.addEventListener('offline', () => { this.siteCatalog.invalidate(); this.change.detectChanges(); });
      window.addEventListener('online', () => { void this.refreshSiteCatalog(); void this.studioArchive.check(true); });
      if (!this.publisherEnabled) {
        this.publisherEnabled = await invoke<unknown>('site_pilot_available').catch(() => false) === true;
      }
      if (this.publisherEnabled) {
        this.publisherSubscription = this.auctionOnline.testCapabilityChanges.subscribe(() => this.website.sessionChanged());
        this.publisherSession = this.auctionOnline.sessionChanges.subscribe(() => this.website.sessionChanged());
        this.publisherInterval = setInterval(() => void this.website.tick(), 60_000);
        window.addEventListener('online', this.resumePublishing);
      }
      window.addEventListener('online', this.refreshCollections);
      this.collectionSession = this.auctionOnline.sessionChanges.subscribe(this.refreshCollections);
      window.addEventListener('online', this.refreshShop);
      window.addEventListener('offline', this.hideOfflineShop);
      this.auctionOnline.sessionChanges.subscribe(() => {
        this.refreshShop();
        void this.studioArchive.check();
        void this.refreshSiteCatalog();
        if (!this.ai.ready) this.clearExperimentalUi();
        this.change.detectChanges();
        void this.ai.refresh().then(() => {
          if (!this.ai.ready) this.clearExperimentalUi();
          else void this.loadMcpActivity();
          this.change.detectChanges();
        });
      });
      // Restore a saved session, but do not require a network account to use the archive.
      void this.auctionOnline.refreshStatus().catch(() => undefined).finally(() => {
        if (!this.offlineChosen) this.welcome = !this.auctionOnline.status.signedIn;
        this.accountChecking = false;
        if (!this.welcome) this.auctionOnline.initialize();
        this.change.detectChanges();
      });
      this.showGuide = !this.guideDismissed();
      try { this.codePolicy = await api.getArchiveCodePolicy(); } catch { /* keep defaults */ }
      await this.loadAllocationPlan();
      await this.loadSchedule();
      // The timer runs in the native side; it reports each automatic backup here.
      void listen<BackupScheduleStatus>('auto-backup-finished', event => {
        this.schedule = event.payload;
        this.notice = event.payload.last_status === 'OK' ? this.tr('Backup automatico completato') : '';
        if (event.payload.last_status === 'ERROR') this.errorMessage = event.payload.last_message ?? '';
        this.change.detectChanges();
      }).catch(() => undefined);
      // Mail: the native side checks the inboxes every minute; each check arrives here as an event.
      void listen<MailSyncState>('mail-status', event => this.onMailStatus(event.payload)).catch(() => undefined);
      void listen('mcp-requests-changed', () => { if (this.ai.ready) void this.loadMcpActivity(); }).catch(() => undefined);
      void api.mailSyncState().then(state => this.onMailStatus({ ...state, fresh: [] })).catch(() => undefined);
      await this.refresh();
      if (!this.welcome) this.auctionOnline.initialize();
      void this.ai.refresh().then(() => {
        if (this.ai.ready) void this.loadMcpActivity();
        this.change.detectChanges();
      });
      void this.startUpdates();
    } catch (error) {
      this.errorMessage = this.error(error);
      this.accountChecking = false;
      this.welcome = false;
      this.loading = false;
    }
  }
  get studioArchiveStatus(): string {
    if (this.studioArchive.checking) return this.tr('Ricezione delle opere in corso…');
    if (this.studioArchive.issue === 'archive_account_mismatch') return this.tr('Questo archivio è associato a un altro account Repertica.');
    if (this.studioArchive.issue === 'studio_cover_unavailable') return this.tr('Una copertina è in attesa di ricezione.');
    if (!this.studioArchive.receive) return '';
    if (!this.auctionOnline.status.signedIn || this.studioArchive.issue === 'studio_sign_in') return this.tr('In attesa dell’accesso Repertica.');
    if (this.studioArchive.issue) return this.tr('In attesa di Studio Online.');
    return this.tr('Ricezione automatica attiva.');
  }
  private clearExperimentalUi(): void {
    this.aiArtwork = null;
    if (this.settingsTab === 'ai') this.settingsTab = 'profile';
    this.mcpSetup = null; this.mcpClients = [];
    this.mcpRequests = []; this.mcpHistory = []; this.mcpActivityReady = false;
    if (!this.auctionOnline.canPublishSiteCertificates) this.publishCertificateOnSite = false;
  }
  async signInAccount(): Promise<void> {
    if (this.accountBusy || this.accountChecking) return;
    this.accountBusy = true; this.accountError = '';
    this.offlineChosen = false;
    this.change.detectChanges();
    try {
      await this.auctionOnline.signIn();
      if (this.auctionOnline.status.signedIn) {
        this.welcome = false;
        this.auctionOnline.initialize();
        await this.ai.refresh();
        if (this.ai.ready) void this.loadMcpActivity();
      }
    } catch (error) {
      this.accountError = this.error(error);
      if (this.auctionOnline.status.signedIn) {
        this.welcome = false;
        this.auctionOnline.initialize();
      }
    } finally { this.accountBusy = false; this.change.detectChanges(); }
  }
  async useOffline(): Promise<void> {
    if (this.accountBusy) return;
    this.accountBusy = true; this.offlineChosen = true;
    this.welcome = false; this.accountChecking = false; this.accountError = '';
    this.siteCatalog.invalidate();
    this.collectionsAccess.hide();
    const signOut = this.auctionOnline.signOut();
    this.clearExperimentalUi();
    this.auctionOnline.initialize();
    this.change.detectChanges();
    try { await signOut; }
    catch { /* Online capabilities are already hidden. Local data remains usable. */ }
    finally { this.accountBusy = false; this.change.detectChanges(); }
  }
  settingsTabInfo(id: SettingsTab): SettingsTabInfo { return SETTINGS_TABS.find(t => t.id === id) ?? SETTINGS_TABS[0]; }
  /** Open the Settings page on a given category. */
  goToSettings(tab: SettingsTab): void {
    this.settingsTab = tab === 'ai' && !this.ai.ready ? 'profile' : tab;
    this.navigate('settings');
  }
  async visitWebsite(artworkId?: string): Promise<void> {
    const url = artworkId === undefined ? this.website.origin : this.website.publishedUrl(artworkId);
    if (!url) return;
    // The existing native link opener validates web addresses and launches the system browser.
    try { await api.mailOpenLink(url); }
    catch {
      if (this.website.origin) this.errorMessage = this.website.text('browserFailed');
      this.change.detectChanges();
    }
  }
  websiteArtworkTitle(artworkId: string): string | undefined {
    return this.artworks.find(work => work.id === artworkId)?.title;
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
    this.initialUpdateTimer = setTimeout(() => { this.initialUpdateTimer = null; void this.checkUpdates(false); }, FIRST_UPDATE_CHECK_DELAY_MS);
    this.updateTimer = setInterval(() => void this.checkUpdates(false), UPDATE_CHECK_INTERVAL_MS);
  }
  setAutoUpdate(on: boolean): void {
    this.autoUpdate = on;
    try { localStorage.setItem(this.autoUpdateKey, on ? 'on' : 'off'); } catch { /* the choice lasts until the app closes */ }
    if (this.initialUpdateTimer) { clearTimeout(this.initialUpdateTimer); this.initialUpdateTimer = null; }
    if (this.updateTimer) { clearInterval(this.updateTimer); this.updateTimer = null; }
    if (on) {
      void this.checkUpdates(false);
      this.updateTimer = setInterval(() => void this.checkUpdates(false), UPDATE_CHECK_INTERVAL_MS);
    }
  }
  /** `manual` checks report every outcome; automatic ones stay silent unless something is available. */
  async checkUpdates(manual: boolean): Promise<void> {
    if ((!manual && !this.autoUpdate) || this.updateChecking || this.updateInstalling) return;
    this.updateChecking = true;
    if (manual) { this.update = null; this.updateBannerHidden = false; }
    this.change.detectChanges();
    try {
      const reply = await api.checkForUpdate();
      if (reply.status === 'available') {
        this.update = reply; this.updateBannerHidden = false;
        void this.notifyAvailableUpdate(reply.version);
      }
      else if (!manual && reply.status === 'current') this.update = null;
      else if (manual || !isQuietStatus(reply.status)) this.update = reply;
    } catch (error) {
      if (manual) this.errorMessage = this.error(error);
    } finally {
      this.updateChecking = false;
    }
    this.change.detectChanges();
  }
  async installUpdate(skipBackup = false): Promise<void> {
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
  mailVisited = false;
  startWinnerMail(draft: WinnerMailDraft): void {
    this.mailPrefill = draft;
    this.navigate('mail');
  }
  navigate(section: Section): void {
    const editor = this.collectionsEditor;
    if (this.section === 'collections' && section !== 'collections' && editor) {
      void editor.mayNavigate().then(allowed => {
        if (allowed && editor === this.collectionsEditor && this.collectionsVisible) this.showSection(section);
      });
      return;
    }
    this.showSection(section);
  }
  private showSection(section: Section): void {
    if (section === 'collections' && (!this.collectionsVisible || !this.auctionOnline.status.signedIn)) return;
    if (section === 'shop' && !this.shopVisible) return;
    this.section = section;
    if (section === 'mail') this.mailVisited = true;
    this.mediaOpenId = null;
    this.search = '';
    this.errorMessage = '';
    this.notice = '';
    if (section === 'artworks') {
      this.sculpturesOnly = false;
      this.artworkStatusFilter = 'all';
      this.artworkCollectorFilter = 'all';
      this.artworkOrder = 'recent';
    }
    if (section === 'collectors') this.expandedCollectorId = null;
    if (section === 'settings' && this.initialized && this.ai.ready && this.settingsTab === 'ai') void this.loadMcpSetup();
  }
  private guideDismissed(): boolean {
    try { return localStorage.getItem(accountKey(this.guideKey)) === 'done'; } catch { return false; }
  }
  dismissGuide(): void {
    try { localStorage.setItem(accountKey(this.guideKey), 'done'); } catch { /* the guide simply reappears next time */ }
    this.showGuide = false;
  }
  reopenGuide(): void {
    try { localStorage.removeItem(accountKey(this.guideKey)); } catch { /* ignore */ }
    this.navigate('overview');
    this.showGuide = true;
  }
  async loadMcpSetup(): Promise<void> {
    if (!this.ai.ready) return;
    const revision = this.auctionOnline.sessionRevision;
    try {
      const [setup, clients, permissions] = await Promise.all([api.mcpSetupInfo(), api.mcpClientsStatus(), api.mcpPermissions()]);
      if (!this.ai.ready || revision !== this.auctionOnline.sessionRevision) return;
      this.mcpSetup = setup;
      this.mcpPermissions = permissions;
      this.mcpPermissionsDraft = { ...permissions };
      // Installed assistants first.
      this.mcpClients = [...clients].sort((a, b) => Number(b.appFound) - Number(a.appFound));
      void this.loadMcpActivity();
    } catch (error) {
      if (this.ai.ready && revision === this.auctionOnline.sessionRevision) this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  get mcpPendingRequests(): McpRequest[] { return this.mcpRequests.filter(item => item.status === 'pending'); }
  get mcpFailedRequests(): McpRequest[] { return this.mcpRequests.filter(item => item.status === 'failed'); }
  get mcpSendingRequests(): McpRequest[] { return this.mcpRequests.filter(item => item.status === 'sending'); }
  allowAllMcp(): void {
    this.mcpPermissionsDraft = allMcpPermissions();
  }
  clearMcpExtras(): void {
    this.mcpPermissionsDraft = readOnlyMcpPermissions();
  }
  async loadMcpActivity(): Promise<void> {
    if (!this.ai.ready || this.mcpActivityLoading) return;
    const revision = this.auctionOnline.sessionRevision;
    this.mcpActivityLoading = true;
    try {
      const [requests, history] = await Promise.all([api.mcpListRequests(), api.mcpHistory()]);
      if (!this.ai.ready || revision !== this.auctionOnline.sessionRevision) return;
      const old = new Map(this.mcpRequests.map(item => [item.id, item.status]));
      const applied = this.mcpActivityReady && requests.some(item => item.status === 'applied' && old.get(item.id) !== 'applied');
      const failed = this.mcpActivityReady ? requests.find(item => item.status === 'failed' && old.get(item.id) !== 'failed') : undefined;
      this.mcpRequests = requests;
      this.mcpHistory = history;
      this.mcpActivityReady = true;
      if (applied && !this.busy) await this.refresh();
      if (failed) this.errorMessage = `${this.mcpRequestLabel(failed.operation)}: ${failed.error ?? this.tr('Richiesta non applicata')}`;
    } catch (error) {
      if (this.ai.ready && revision === this.auctionOnline.sessionRevision) this.errorMessage = this.error(error);
    } finally {
      this.mcpActivityLoading = false;
      this.change.detectChanges();
    }
  }
  async saveMcpPermissions(): Promise<void> {
    if (!this.ai.ready || this.busy) return;
    if (enablesDirectWrites(this.mcpPermissionsDraft, this.mcpPermissions) &&
        !(await confirmed(this.tr('Nelle categorie abilitate, gli assistenti potranno modificare opere e collezionisti senza chiedere conferma ogni volta. Continuare?')))) return;
    if (!this.ai.ready) return;
    this.busy = true;
    try {
      this.mcpPermissions = await api.mcpSavePermissions(this.mcpPermissionsDraft);
      this.mcpPermissionsDraft = { ...this.mcpPermissions };
      this.notice = this.tr('Permessi MCP salvati');
      await this.loadMcpActivity();
    } catch (error) { this.errorMessage = this.error(error); }
    finally { this.busy = false; this.change.detectChanges(); }
  }
  async decideMcpRequest(request: McpRequest, approve: boolean): Promise<void> {
    if (!this.ai.ready || this.busy || (approve && request.conflict)) return;
    this.busy = true;
    try {
      this.mcpRequests = await api.mcpDecideRequest(request.id, approve, request.preview_hash, request.related_label, request.outstanding_cents);
      const result = this.mcpRequests.find(item => item.id === request.id);
      try { this.mcpHistory = await api.mcpHistory(); } catch { /* The decision may already have completed. */ }
      if (!result) {
        this.errorMessage = this.tr('Richiesta non applicata');
      } else if (result.status === 'failed' || (approve && result.status === 'rejected')) {
        this.errorMessage = result.error ?? this.tr('Richiesta non applicata');
      } else if (result.status === 'sending') {
        this.notice = this.tr('Invio in corso o da verificare');
      } else if (result.status === 'applied') {
        this.notice = request.operation === 'mail_send' ?
          this.tr(result.result?.['sent_copy'] !== 'saved' ? 'Email inviata, ma la copia in Posta inviata non è stata salvata.' : 'Email inviata') : this.tr('Modifica applicata');
        if (request.operation !== 'mail_send') await this.refresh();
      } else {
        this.notice = this.tr(result.status === 'rejected' ? 'Richiesta rifiutata' : 'Richiesta in attesa');
      }
    } catch (error) {
      const message = this.error(error);
      await this.loadMcpActivity();
      const latest = this.mcpRequests.find(item => item.id === request.id);
      if (request.operation === 'mail_send' && approve && latest?.status === 'applied') {
        this.errorMessage = '';
        this.notice = this.tr(latest.result?.['sent_copy'] !== 'saved' ? 'Email inviata, ma la copia in Posta inviata non è stata salvata.' : 'Email inviata');
      } else {
        this.errorMessage = request.operation === 'mail_send' && approve ?
          this.tr('Esito dell’invio non confermato. Controlla la posta inviata prima di riprovare.') : message;
      }
    }
    finally { this.busy = false; this.change.detectChanges(); }
  }
  mcpDiff(before: Record<string, unknown> | null, after: Record<string, unknown>): { label: string; before: string; after: string }[] {
    const labels: Record<string, string> = {
      code: 'Codice', title: 'Titolo', title_en: 'Titolo in inglese', description_en: 'Descrizione in inglese',
      year: 'Anno', technique: 'Tecnica', support: 'Supporto', description: 'Descrizione', location: 'Posizione',
      width_cm: 'Larghezza (cm)', height_cm: 'Altezza (cm)', depth_cm: 'Profondità (cm)', status: 'Stato',
      signed: 'Firmata', final_varnish: 'Vernice finale', framed: 'Incorniciata',
      artist_coefficient_override: 'Coefficiente artista', fixed_price_cents: 'Prezzo fisso',
      work_hours: 'Ore di lavoro', hourly_rate_override_cents: 'Valore orario',
      price_method: 'Metodo di calcolo', translations: 'Traduzioni', first_name: 'Nome', last_name: 'Cognome', name: 'Nome',
      email: 'Email', phone: 'Telefono', address: 'Indirizzo', instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok',
      website: 'Sito web', linkedin: 'LinkedIn', collector_id: 'ID collezionista', artwork_id: 'ID opera', sale_id: 'ID vendita',
      amount_cents: 'Importo', sold_at: 'Data vendita', tax_cents: 'Tasse', shipping_cents: 'Spedizione',
      payment_method: 'Metodo di pagamento', channel: 'Canale', campaign: 'Campagna', received_at: 'Data incasso', method: 'Metodo',
      reference: 'Riferimento', artist_name: 'Artista', collector_name: 'Collezionista', notes: 'Note', language: 'Lingua',
      to: 'A', cc: 'CC', bcc: 'CCN', subject: 'Oggetto', body: 'Testo', in_reply_to: 'Messaggio originale', references: 'Conversazione',
      sections: 'Sezioni', cross_review: 'Revisione trasversale', independent_review: 'Prima lettura indipendente',
      place: 'Luogo', materials: 'Materiali', artwork_type: 'Tipologia opera', signature_position: 'Posizione della firma'
    };
    const value = (key: string, item: unknown): string => item === null || item === undefined || item === '' ? '—' :
      key.endsWith('_cents') && typeof item === 'number' ? this.euros(item) :
      typeof item === 'object' ? JSON.stringify(item, null, 2) : typeof item === 'boolean' ? this.tr(item ? 'Sì' : 'No') : String(item);
    return Object.entries(after).filter(([key]) => key !== 'collector_revision')
      .map(([key, next]) => ({label: this.tr(labels[key] ?? key), before: value(key, before?.[key]), after: value(key, next)}));
  }
  mcpAnalysisSections(request: McpRequest): { label: string; summary: string; claims: { text: string; review: boolean }[] }[] {
    const sections = request.changes['sections'];
    if (!Array.isArray(sections)) return [];
    return sections.filter(section => section && typeof section === 'object').map(section => {
      const type = typeof section.asset_type === 'string' ? section.asset_type : '';
      const claims = Array.isArray(section.affermazioni) ? section.affermazioni.filter((claim: any) => claim && typeof claim.affermazione === 'string')
        .map((claim: any) => ({ text: claim.affermazione as string, review: claim.richiede_revisione_umana === true })) : [];
      return { label: aiText(this.language, ASSET_LABELS[type] ?? type), summary: typeof section.sintesi === 'string' ? section.sintesi : '', claims };
    });
  }
  mcpRequestLabel(operation: McpRequest['operation']): string {
    const labels: Record<McpRequest['operation'], string> = { create: 'Nuova opera', update: 'Modifica opera',
      collector_create: 'Nuovo collezionista', collector_update: 'Modifica collezionista', sale: 'Nuova vendita',
      receipt: 'Nuovo incasso', certificate: 'Emissione certificato', mail_send: 'Invio email', analysis_save: 'Salvataggio analisi' };
    return this.tr(labels[operation]);
  }
  mcpHistoryLabel(item: McpHistory): string {
    const category: Record<McpHistory['category'], string> = { artwork: 'Opera', collector: 'Collezionista', sale: 'Vendita',
      receipt: 'Incasso', certificate: 'Certificato' };
    return this.tr(category[item.category]);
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
    if (this.busy || !this.ai.ready) return;
    if (!(await confirmed(this.tr('Verrà aggiunto Repertica Studio alla configurazione di') + ' ' + client.name + '. ' + this.tr('Il file modificato è:') + '\n\n' + client.configPath +
        '\n\n' + this.tr('Una copia del file originale viene conservata accanto ad esso. Continuare?')))) return;
    await this.run(async () => { this.replaceClient(await api.mcpClientConfigure(client.id)); },
      this.tr('Collegamento completato: riavvia l’assistente'));
  }
  async disconnectClient(client: McpClientStatus): Promise<void> {
    if (this.busy || !this.ai.ready) return;
    await this.run(async () => { this.replaceClient(await api.mcpClientRemove(client.id)); },
      this.tr('Collegamento rimosso: riavvia l’assistente'));
  }
  get mcpConfigJson(): string {
    const setup = this.mcpSetup;
    if (!setup) return '';
    return JSON.stringify({ mcpServers: { 'repertica-studio': { command: setup.command, args: setup.args } } }, null, 2);
  }
  get mcpTomlSnippet(): string {
    const setup = this.mcpSetup;
    if (!setup) return '';
    // TOML literal strings need no escaping of backslashes.
    const literal = (value: string) => value.includes("'") ? JSON.stringify(value) : `'${value}'`;
    return `[mcp_servers.repertica-studio]\ncommand = ${literal(setup.command)}\nargs = [${setup.args.map(literal).join(', ')}]`;
  }
  get mcpCommands(): string {
    const setup = this.mcpSetup;
    if (!setup) return '';
    const quote = (value: string) => `"${value}"`;
    const call = `repertica-studio -- ${quote(setup.command)} ${setup.args.map(a => a.startsWith('--') ? a : quote(a)).join(' ')}`;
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
  copyingWebsiteCodes = false;
  async copySelectedWebsiteCodes(): Promise<void> {
    if (this.busy || this.copyingWebsiteCodes) return;
    this.copyingWebsiteCodes = true;
    this.notice = this.errorMessage = '';
    const result = await copyWebsiteCodes(this.pickedArtworks, text => navigator.clipboard.writeText(text));
    this.copyingWebsiteCodes = false;
    if (this.section === 'artworks') {
      if (result === 'codesCopied') this.notice = this.website.text(result);
      else this.errorMessage = this.website.text(result);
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
      sculpturesOnly: this.sculpturesOnly,
      collectorId: this.artworkCollectorFilter,
      order: this.artworkOrder
    }, { byCollector: this.salesByCollector, byArtwork: this.salesByArtwork, transfersByCollector:this.transfersByCollector });
  }
  get pickedArtworks(): Artwork[] { return this.visibleArtworks.filter(a => this.selectedArtworkIds.has(a.id)); }
  get pickedCollectors(): Collector[] { return this.visibleCollectors.filter(c => this.selectedCollectorIds.has(c.id)); }
  get pickedCertificates(): Certificate[] { return this.certificates.filter(c => this.selectedCertificateIds.has(c.id)); }
  get selectableCertificates(): Certificate[] { return this.certificates.filter(c => !c.imported_source_id); }
  toggleId(picked: Set<string>, id: string): void { if (!picked.delete(id)) picked.add(id); }
  allPicked(items: { id: string }[], picked: Set<string>): boolean { return items.length > 0 && items.every(item => picked.has(item.id)); }
  toggleAll(items: { id: string }[], picked: Set<string>): void {
    if (this.allPicked(items, picked)) items.forEach(item => picked.delete(item.id));
    else items.forEach(item => picked.add(item.id));
  }
  get visibleCollectors(): Collector[] {
    return filterCollectors(this.collectors, this.search,
      { byCollector: this.salesByCollector, byArtwork: this.salesByArtwork, transfersByCollector:this.transfersByCollector }, this.collectorFilter, this.artworks);
  }
  showCollectorArtworks(collectorId: string): void {
    this.navigate('artworks');
    this.artworkCollectorFilter = collectorId;
  }
  openCollectorFromArtwork(artworkId: string): void {
    const sale = this.salesByArtwork[artworkId];
    if (!sale?.collector_id) return;
    this.navigate('collectors');
    this.expandedCollectorId = sale.collector_id;
  }
  toggleCollectorAcquisitions(collectorId: string): void {
    this.expandedCollectorId = this.expandedCollectorId === collectorId ? null : collectorId;
  }
  get sellableArtworks(): Artwork[] { return this.artworks.filter(a => ['available','reserved'].includes(a.status)); }
  get money(): string { return this.euros(this.overview.revenue_cents); }
  get availableArtworks(): number { return this.artworks.filter(a => a.status === 'available').length; }
  get outstandingSalesCents(): number { return Object.values(this.balancesBySale).reduce((sum, b) => sum + b.outstanding_cents, 0); }
  get businessMovements(): Array<{date:string;sale:Sale|null;transfer:ArtworkTransfer|null}> {
    return [...this.sales.map(s=>({date:s.occurred_at || s.sold_at,sale:s,transfer:null})),
      ...this.transfers.map(t=>({date:t.occurred_at,sale:null,transfer:t}))]
      .sort((a,b)=>b.date.localeCompare(a.date));
  }
  editImportedSale(s:Sale):void {
    this.movementDraft={id:s.id,kind:'sale',title:s.artwork_title,date:s.sold_at,
      time:s.time_known?(s.occurred_at?.slice(11,19) ?? ''):'',collector_id:s.collector_id ?? '',notes:s.notes ?? '',
      channel:s.channel ?? '',campaign:s.campaign ?? '',payment_method:s.payment_method ?? '',
      amount_eur:s.amount_cents/100,tax_eur:(s.tax_cents ?? 0)/100,shipping_eur:(s.shipping_cents ?? 0)/100};
  }
  editTransfer(t:ArtworkTransfer):void {
    this.movementDraft={id:t.id,kind:t.kind,title:t.artwork_title,date:t.occurred_at.slice(0,10),
      time:t.time_known?t.occurred_at.slice(11,19):'',collector_id:t.collector_id ?? '',notes:t.notes ?? '',
      channel:t.channel ?? '',campaign:t.campaign ?? '',payment_method:'',amount_eur:null,tax_eur:0,shipping_eur:0};
  }
  async saveMovement():Promise<void> {
    const d=this.movementDraft;if(!d)return;
    const cents=(v:number|null)=>v===null||!Number.isFinite(v)?null:Math.round(v*100);
    const input={id:d.id,kind:d.kind,date:d.date,time:d.time||null,collector_id:d.collector_id||null,notes:d.notes||null,
      channel:d.channel||null,campaign:d.campaign||null,payment_method:d.payment_method||null,
      amount_cents:d.kind==='sale'?cents(d.amount_eur):null,tax_cents:d.kind==='sale'?cents(d.tax_eur):null,
      shipping_cents:d.kind==='sale'?cents(d.shipping_eur):null};
    if(await this.run(()=>invoke('save_imported_movement',{input}),this.tr('Movimento aggiornato')))this.movementDraft=null;
  }
  get activeOnlineAuctions(): number { return this.auctionOnline.cache?.auctions.filter(a => a.state === 'live' || a.state === 'upcoming').length ?? 0; }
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
        receipts, balances, receiptYear, transfers] = await Promise.all([
        api.listArtworks(), api.listCollectors(), api.listSales(), api.listCertificates(),
        api.overview(), api.dataDirectory(), api.listExpenses(), api.financeOverview(this.financeYear),
        api.listSaleReceipts(), api.listSaleBalances(), api.receiptYearOverview(this.financeYear),
        invoke<ArtworkTransfer[]>('list_artwork_transfers')
      ]);
      this.website.archiveChanged();
      this.artworks=artworks; this.collectors=collectors; this.sales=sales; this.certificates=certificates;
      if (this.auctionOnline.status.signedIn) { this.siteCatalog.invalidate(); void this.refreshSiteCatalog(); }
      this.overview=overview; this.dataPath=dataPath; this.expenses=expenses; this.finances=finances; this.transfers=transfers;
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
      this.transfersByCollector=transfers.reduce((map,t)=>{if(t.collector_id)(map[t.collector_id] ??= []).push(t);return map;},Object.create(null) as Record<string,ArtworkTransfer[]>);
      if (this.artworkCollectorFilter !== 'all' &&
          !this.collectors.some(c => c.id === this.artworkCollectorFilter)) {
        this.artworkCollectorFilter = 'all';
      }
      if (this.expandedCollectorId && !this.collectors.some(c => c.id === this.expandedCollectorId)) {
        this.expandedCollectorId = null;
      }
      this.errorMessage = '';
      this.queueArtworkThumbnails(this.artworks);
      const profiles = this.collectors.filter(c => c.profile_image_id && !this.collectorThumbs[c.profile_image_id]).slice(0, 60);
      this.queueCollectorThumbnails(profiles);
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.loading = false;
      this.change.detectChanges();
    }
  }
  private error(error: unknown): string {
    const taken = onlineAccountTakenText(error, key => this.tr(key));
    if (taken) return taken;
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : 'Operazione non riuscita.';
    return this.tr(message);
  }
  private queueArtworkThumbnails(artworks: Artwork[], priority = false): void {
    this.artworkThumbnailQueue.enqueue(artworks.filter(a => !!a.image_path && !this.thumbnails[a.id])
      .map(a => ({ id: a.id, path: a.image_path! })), priority);
  }
  prioritizeArtworkThumbnails(): void { this.queueArtworkThumbnails(this.visibleArtworks, true); }
  private queueCollectorThumbnails(collectors: Collector[], priority = false): void {
    const images = collectors.flatMap(({ profile_image_id: id }) => id && !this.collectorThumbs[id] ? [{ id, path: id }] : []);
    this.collectorThumbnailQueue.enqueue(images, priority);
  }
  private async run(action: () => Promise<unknown>, success: string): Promise<boolean> {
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
      invalid_snapshot: 'Snapshot del certificato non valido'
    };
    return this.tr(labels[problem]);
  }
  mediaArtworkLabel(id: string): string {
    return this.artworks.find(a => a.id === id)?.title || this.collectors.find(c => c.id === id)?.name || id;
  }
  async chooseBackupDestination(): Promise<void> {
    if (this.busy || !this.initialized) return;
    try {
      const selection = await open({ directory: true, multiple: false, title: 'Cartella in cui conservare i backup' });
      if (typeof selection === 'string') this.backupDestination = selection;
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async makeBackup(): Promise<void> {
    if (!this.backupDestination || this.busy) return;
    await this.run(async () => {
      this.lastBackup = await api.createBackup(this.backupDestination);
    }, 'Backup completato e verificato. Conserva la cartella risultante in un luogo sicuro.');
  }
  async exportLedger(kind: CsvRegisterKind): Promise<void> {
    if (this.busy || !this.initialized) return;
    const option = csvRegisterOptions[kind];
    try {
      const destination = await save({
        title: this.tr(option.title),
        defaultPath: `ReperticaStudio-${option.filename}-${today()}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      });
      if (typeof destination !== 'string') return;
      await this.run(
        () => api.exportLedgerCsv(kind, destination),
        this.tr(option.success)
      );
    } catch (error) {
      this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  async chooseRestoreFolder(): Promise<void> {
    if (this.busy || !this.initialized) return;
    // Hold the archive lock while the native picker and inspection are pending.
    this.busy = true;
    try {
      this.change.detectChanges();
      const selection = await open({ directory: true, multiple: false, title: 'Scegli una cartella di backup ReperticaStudio-backup-…' });
      if (typeof selection !== 'string') return;
      this.errorMessage = '';
      this.restoreCandidate = await api.inspectBackup(selection);
    } catch (error) {
      this.restoreCandidate = null;
      this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async restoreSelectedBackup(): Promise<void> {
    if (this.busy || !this.restoreCandidate) return;
    const candidate = this.restoreCandidate;
    if (!(await confirmed('RIPRISTINO ARCHIVIO\n\nL’archivio locale attuale verrà sostituito con quello del backup. Una copia completa dell’archivio precedente verrà conservata accanto alla cartella dati.\n\nContinuare?'))) return;
    // The native dialog is asynchronous: the inspected backup or operation may have changed.
    if (this.busy || this.restoreCandidate !== candidate) return;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      if (this.publisherEnabled) this.website.invalidate();
      this.lastRestore = await api.restoreBackup(candidate.directory);
      if (this.publisherEnabled) this.website.invalidate();
      this.thumbnails = {};
      this.collectorThumbs = {};
      this.closeGallery();
      this.restoreCandidate = null;
      await this.refresh();
      await this.loadAllocationPlan();
      await this.loadSchedule();
      this.notice = 'Archivio ripristinato e verificato. Copia precedente: ' + this.lastRestore.previousArchive;
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  bytes(value: number): string {
    return new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(value / 1048576) + ' MiB';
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
    const hourly=Math.round((this.hourlyRateEuro ?? 0)*100);
    if (!Number.isFinite(hourly) || hourly<0 || hourly>MAX_HOURLY_RATE_CENTS) {
      this.errorMessage=this.tr('Il valore di un’ora di lavoro deve essere maggiore di zero'); return;
    }
    if (this.settingsDraft.labor_time_enabled && this.settingsDraft.price_method==='time' && hourly===0) {
      this.errorMessage=this.tr('Indica il valore di un’ora di lavoro per usarlo come metodo predefinito'); return;
    }
    const draft: StudioSettings = {...this.settingsDraft,
      hourly_rate_cents:hourly,
      base_price_cm2_cents:base,default_tax_bp:tax,
      ui_language:this.settings.ui_language};
    if (await this.run(async()=>{this.settings=await api.saveSettings(draft);this.settingsDraft={...this.settings};},
      this.tr('Salva impostazioni'))) {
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
    } catch (error) { this.errorMessage = this.error(error); }
  }
  async chooseScheduleDestination(): Promise<void> {
    if (this.busy || !this.initialized) return;
    try {
      const selection = await open({ directory: true, multiple: false, title: this.tr('Cartella di destinazione') });
      if (typeof selection === 'string') this.scheduleDraft.destination = selection;
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async saveBackupSchedule(): Promise<void> {
    const d = this.scheduleDraft;
    await this.run(async () => {
      this.schedule = await api.saveBackupSchedule({ enabled: d.enabled, frequency: d.frequency, time_of_day: d.time_of_day,
        weekday: Number(d.weekday), day_of_month: Number(d.day_of_month), destination: d.destination, keep_last: Number(d.keep_last) || 0 });
    }, this.tr('Backup automatico salvato'));
  }
  async runBackupNow(): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.errorMessage = ''; this.notice = '';
    try {
      this.schedule = await api.runBackupNow();
      if (this.schedule.last_status === 'OK') this.notice = this.tr('Backup completato');
      else this.errorMessage = this.schedule.last_message ?? this.tr('Operazione non riuscita');
    } catch (error) {
      this.errorMessage = this.error(error);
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
  async selectLanguage(choice: AppLanguage | 'system'): Promise<void> {
    const language = choice === 'system' ? null : choice;
    if (this.busy || language === this.settings.ui_language) return;
    this.busy = true;
    this.errorMessage = '';
    this.languageChoice = choice;
    this.applyLanguage(language ?? this.systemLanguage);
    try {
      await api.saveUiLanguage(language);
      this.settings.ui_language = language;
      this.settingsDraft.ui_language = language;
    } catch {
      this.languageChoice = this.settings.ui_language ?? 'system';
      this.applyLanguage(this.settings.ui_language ?? this.systemLanguage);
      this.errorMessage = this.tr('Impossibile salvare la lingua dell’app.');
    } finally {
      this.busy = false;
    }
  }
  newExpense(): void {
    this.expenseDraft={id:undefined,expense_date:today(),category:'painting-materials',description:'',amount_eur:null,
      fund:this.allocationPlan.parts.find(p=>p.pays_expenses)?.id ?? null,supplier:null,purchase_url:null,notes:null};
    this.expenseDialog=true;
  }
  editExpense(e: Expense): void {
    this.expenseDraft={id:e.id,expense_date:e.expense_date,category:e.category,description:e.description,
      amount_eur:e.amount_cents/100,fund:e.fund,supplier:e.supplier,purchase_url:e.purchase_url,notes:e.notes};
    this.expenseDialog=true;
  }
  async saveExpense(): Promise<void> {
    const value=this.expenseDraft.amount_eur;
    if (value===null || !Number.isFinite(value) || value<=0) { this.errorMessage=this.tr('Importo spesa (€)'); return; }
    const input: ExpenseInput={
      id:this.expenseDraft.id,expense_date:this.expenseDraft.expense_date,
      description:this.expenseDraft.description,category:this.expenseDraft.category,
      amount_cents:Math.round(value*100),fund:this.expenseDraft.fund,supplier:this.expenseDraft.supplier,
      purchase_url:this.expenseDraft.purchase_url,notes:this.expenseDraft.notes
    };
    if (await this.run(()=>api.saveExpense(input),this.tr('Salva spesa'))) this.expenseDialog=false;
  }
  async deleteExpense(e:Expense):Promise<void> {
    if(!(await confirmed(this.tr('Elimina') + ': '+e.description+'?')))return;
    await this.run(()=>api.deleteExpense(e.id),this.tr('Elimina'));
  }
  openAi(artwork: Artwork): void { if (this.ai.ready) this.aiArtwork = artwork; }
  /** The assistant saved texts: read the archive again and keep it on the same artwork. */
  async aiSaved(): Promise<void> {
    const id = this.aiArtwork?.id;
    await this.refresh();
    if (this.aiArtwork && this.aiArtwork.id === id) this.aiArtwork = this.artworks.find(a => a.id === id) ?? this.aiArtwork;
    this.change.detectChanges();
  }
  openViewer(artwork: Artwork): void {
    // A snapshot: the list getter builds a new array on every change detection.
    const list = [...this.visibleArtworks];
    const index = list.findIndex(a => a.id === artwork.id);
    if (index >= 0) { this.viewerArtworks = list; this.viewerIndex = index; }
  }
  get buyersByArtwork(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.salesByArtwork).filter(([,sale]) => !!sale.collector_name).map(([id, sale]) => [id, sale.collector_name!]));
  }
  // ---------------------------------------------------------------- price
  get priceRules(): PriceRules {
    return { rateCm2Cents: this.settings.base_price_cm2_cents, artistCoefficient: this.settings.artist_coefficient,
      hourlyRateCents: this.settings.hourly_rate_cents, defaultMethod: this.settings.price_method };
  }
  /** Method the price of the artwork in the form would be saved with (null: the studio's default). */
  private get draftMethod(): PriceMethod | null {
    if (this.priceMode === 'time') return 'time';
    if (this.priceMode === 'artist' || this.priceMode === 'coefficient') return 'coefficient';
    return this.artworkDraft.price_method === this.settings.price_method ? this.artworkDraft.price_method : null;
  }
  /** Price of the artwork in the form, recalculated as the measures, coefficient or fixed price change. */
  get draftPrice() {
    const d = this.artworkDraft;
    const fixed = this.priceMode === 'fixed' ? d.fixed_price_cents : null;
    const own = this.priceMode === 'coefficient' ? d.artist_coefficient_override : null;
    return priceOf(d.width_cm, d.height_cm, this.priceRules, own, fixed, { ...d, price_method: this.draftMethod });
  }
  get hourlyOverrideEur(): number | null { return this.artworkDraft.hourly_rate_override_cents === null ? null : this.artworkDraft.hourly_rate_override_cents / 100; }
  setHourlyOverrideEur(value: number | null): void {
    this.artworkDraft.hourly_rate_override_cents = value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 100);
  }
  /** Hours typed in the form, when they can be used in a calculation. */
  get draftHours(): number | null { return validHours(this.artworkDraft.work_hours) ? this.artworkDraft.work_hours : null; }
  /** With a price set by hand: what each hour of work is worth. */
  get draftHourValueCents(): number | null {
    return this.priceMode === 'fixed' ? valuePerHourCents(this.artworkDraft.fixed_price_cents, this.artworkDraft.work_hours) : null;
  }
  get draftHourlyRateCents(): number | null { return hourlyRateFor(this.priceRules, this.artworkDraft.hourly_rate_override_cents); }
  hoursText(hours: number): string { return hours.toLocaleString(this.language, { maximumFractionDigits: 2 }) + ' h'; }
  get fixedPriceEur(): number | null { return this.artworkDraft.fixed_price_cents === null ? null : this.artworkDraft.fixed_price_cents / 100; }
  setFixedPriceEur(value: number | null): void {
    this.artworkDraft.fixed_price_cents = value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 100);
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
    const fields = priceFieldsFor(this.priceMode, d.artist_coefficient_override, d.fixed_price_cents, d.price_method, this.settings.price_method);
    if ('error' in fields) { this.errorMessage = this.tr(fields.error); return null; }
    // While the feature is hidden its stored values pass through untouched.
    const problem = this.settings.labor_time_enabled ? laborInputError(this.priceMode, d, this.priceRules) : null;
    if (problem) { this.errorMessage = this.tr(problem); return null; }
    return fields;
  }
  /** Price of a stored artwork, with how it was obtained (for the archive and the viewer). */
  priceInfo(a: Artwork) { return priceOf(a.width_cm, a.height_cm, this.priceRules, a.artist_coefficient_override, a.fixed_price_cents, a); }
  priceLabel(a: Artwork): string {
    const info = this.priceInfo(a);
    return info.cents === null ? '—' : this.euros(info.cents);
  }
  priceNote(a: Artwork): string {
    if (a.fixed_price_cents !== null) return this.tr('Prezzo fisso');
    if (a.artist_coefficient_override !== null) return this.tr('Coefficiente') + ' ' + a.artist_coefficient_override;
    if (!this.settings.labor_time_enabled) return '';
    const info = this.priceInfo(a);
    if (info.source === 'time') return this.tr('Tempo di lavoro') + (validHours(a.work_hours) ? ': ' + this.hoursText(a.work_hours) : '');
    if (info.timeMissing === 'hours') return this.tr('Coefficiente: ore non indicate');
    return '';
  }
  /** Under a price set by hand, in the archive list: the hours and what each one is worth. */
  hourValueNote(a: Artwork): string {
    if (!this.settings.labor_time_enabled) return '';
    const value = valuePerHourCents(a.fixed_price_cents, a.work_hours);
    return value === null || a.work_hours === null ? '' : this.hoursText(a.work_hours) + ' · ' + this.euros(value) + '/h';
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
    this.techniqueOptions = optionsByUsage(TECHNIQUES, this.artworks.map(artwork => artwork.technique));
    this.supportOptions = optionsByUsage(SUPPORTS, this.artworks.map(artwork => artwork.support));
    this.techniqueMenu = menuStateFor(this.techniqueOptions, this.artworkDraft.technique);
    this.supportMenu = menuStateFor(this.supportOptions, this.artworkDraft.support);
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
    this.artworkDialogVersion++;
    this.artworkDraft = { ...freshArtwork(), original_language: this.language };
    this.artworkTranslationRows = [];
    this.customArtworkLanguage = false;
    this.resetArtworkTexts();
    this.priceMode = 'auto'; this.syncMenus();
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
  // Pending photos already reference their library entry, including any later edits.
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
  async openPhotoEditor(mediaId: string, label: string, dimensions: ArtworkDimensions, done: () => Promise<void> | void): Promise<void> {
    if (this.busy || this.photoEditor) return;
    this.busy = true;
    this.errorMessage = '';
    try {
      const { width_cm, height_cm } = dimensions;
      this.photoEditor = { mediaId, label, session: await openMediaEditSession(mediaId, dimensions), dimensions: { width_cm, height_cm }, done };
    } catch (error) { this.errorMessage = this.error(error); }
    finally { this.busy = false; this.change.detectChanges(); }
  }
  readonly previewLibraryEdit = (operations: EditOperation[], maxSide = 1400): Promise<PreviewData> =>
    api.mediaPreview(this.photoEditor!.mediaId, maxSide, operations, this.photoEditor!.session.sourceRevisionId);
  async applyLibraryEdit(result: EditorResult): Promise<void> {
    const editor = this.photoEditor;
    if (!editor || this.photoEditorSaving) return;
    this.photoEditorSaving = true;
    this.errorMessage = '';
    try {
      await api.mediaApplyEdit(editor.mediaId, result.operations, editor.session.sourceRevisionId, editor.session.expectedRevisionId, result.snapshot);
      this.photoEditor = null;
      await editor.done();
    } catch (error) { this.errorMessage = this.error(error); }
    finally { this.photoEditorSaving = false; this.change.detectChanges(); }
  }
  async restartLibraryEdit(): Promise<void> {
    const editor = this.photoEditor;
    if (!editor || this.photoEditorSaving) return;
    this.photoEditorSaving = true;
    try { this.photoEditor = { ...editor, session: await restartMediaEdit(editor.mediaId, editor.session) }; }
    catch (error) { this.errorMessage = this.error(error); }
    finally { this.photoEditorSaving = false; this.change.detectChanges(); }
  }
  async recoverLibraryEdit(sourceRevisionId: string): Promise<void> {
    const editor = this.photoEditor;
    if (!editor || this.photoEditorSaving) return;
    this.photoEditorSaving = true;
    try { this.photoEditor = { ...editor, session: await recoverLegacyEdit(editor.mediaId, editor.session, sourceRevisionId) }; }
    catch (error) { this.errorMessage = this.error(error); }
    finally { this.photoEditorSaving = false; this.change.detectChanges(); }
  }
  closePhotoEditor(): void {
    if (this.photoEditorSaving) return;
    this.photoEditor = null;
    this.errorMessage = '';
    this.change.detectChanges();
  }
  async pickCover(droppedPath?: string): Promise<void> {
    if (this.busy) return;
    try {
      const path = droppedPath ?? await this.pickPhoto(this.tr('Scegli copertina…'));
      if (!path) return;
      this.busy = true; this.change.detectChanges();
      const [item] = await this.importToLibrary([path]);
      if (item) {
        const label = item.title || item.original_name;
        this.newCover = await this.toPending(item.id, label, true);
      }
    } catch (error) { this.errorMessage = this.error(error); }
    finally { this.busy = false; }
    this.change.detectChanges();
  }
  async pickGalleryPhotos(droppedPaths?: string[]): Promise<void> {
    if (this.busy) return;
    try {
      const selected = droppedPaths ?? await open({ directory: false, multiple: true, title: this.tr('Aggiungi fotografie…'),
        filters: [{ name: 'JPEG / PNG / WebP', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
      const paths = Array.isArray(selected) ? selected : typeof selected === 'string' ? [selected] : [];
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
    await this.openPhotoEditor(photo.mediaId, photo.label, this.artworkDraft, async () => {
      const refreshed = { ...(await this.toPending(photo.mediaId, photo.label, cover)), kind: photo.kind };
      if (cover) this.newCover = refreshed;
      else this.newGallery = this.newGallery.map(p => p.mediaId === photo.mediaId ? refreshed : p);
    });
  }
  openLibraryPicker(purpose: 'new-cover' | 'new-gallery' | 'existing-cover' | 'existing-gallery', artworkId?: string): void {
    this.libraryPicker = { purpose, artworkId };
  }
  async onLibraryPicked(item: MediaItem): Promise<void> {
    const picker = this.libraryPicker;
    if (!picker) return;
    this.libraryPicker = null;
    const label = item.title || item.original_name;
    try {
      if (picker.purpose === 'new-cover') {
        this.newCover = await this.toPending(item.id, label, true);
      } else if (picker.purpose === 'new-gallery') {
        if (!this.newGallery.some(g => g.mediaId === item.id)) {
          this.newGallery = [...this.newGallery, await this.toPending(item.id, label, false)];
        }
      } else if (picker.artworkId) {
        const artworkId = picker.artworkId;
        const galleryVersion = this.galleryVersion;
        if (picker.purpose === 'existing-cover') {
          if (await this.run(() => api.artworkSetCoverFromMedia(artworkId, item.id), this.tr('Copertina aggiornata'))) {
            delete this.thumbnails[artworkId]; await this.refresh();
          }
        } else if (await this.run(() => api.artworkAddGalleryFromMedia(artworkId, item.id, this.galleryCaption || null, this.galleryKind), this.tr('Fotografia aggiunta alla galleria'))) {
          const images = await api.listArtworkGallery(artworkId);
          if (this.galleryVersion === galleryVersion && this.galleryArtwork?.id === artworkId) {
            this.galleryImages = images;
            this.galleryCaption = '';
            this.queueGalleryPreviews();
          }
        }
      }
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  /** Edit a picture that is already stored (the artwork shows the new version straight away). */
  private async editStoredPicture(path: string | null, dimensions: ArtworkDimensions, done: () => Promise<void>): Promise<void> {
    if (!path) return;
    try {
      const id = await api.mediaIdForPath(path);
      if (!id) { this.errorMessage = this.tr('Immagine non trovata nella libreria'); return; }
      await this.openPhotoEditor(id, this.fileName(path), dimensions, done);
    } catch (error) { this.errorMessage = this.error(error); }
  }
  async editCoverPicture(): Promise<void> {
    const artwork = this.editingArtwork;
    if (!artwork) return;
    await this.editStoredPicture(artwork.image_path, this.artworkDraft, async () => { delete this.thumbnails[artwork.id]; await this.refresh(); });
  }
  async editGalleryPicture(image: GalleryImage): Promise<void> {
    const artwork = this.galleryArtwork;
    if (!artwork) return;
    const version = this.galleryVersion;
    await this.editStoredPicture(image.image_path, artwork, async () => {
      const images = await api.listArtworkGallery(artwork.id);
      if (this.galleryVersion === version && this.galleryArtwork?.id === artwork.id) {
        this.galleryPreviewQueue.reset();
        this.galleryPreviews = {};
        this.galleryPreviewErrors = {};
        this.galleryImages = images;
        this.queueGalleryPreviews();
      }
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
    this.artworkDialogVersion++;
    this.artworkDialog = false;
    this.closeGallery();
    await this.finishPhotoSession(new Set());
  }
  async pickRaw(droppedPath?: string): Promise<void> {
    try {
      const selected = droppedPath ?? await open({ directory: false, multiple: false, title: this.tr('Scegli file RAW…'),
        filters: [{ name: 'RAW', extensions: this.rawExtensions }] });
      if (typeof selected === 'string') this.newRawPath = selected;
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async attachRaw(artworkId: string, droppedPath?: string): Promise<void> {
    if (this.busy) return;
    try {
      const selected = droppedPath ?? await open({ directory: false, multiple: false, title: this.tr('Scegli file RAW…'),
        filters: [{ name: 'RAW', extensions: this.rawExtensions }] });
      if (typeof selected !== 'string') return;
      await this.run(() => api.attachArtworkRaw(artworkId, selected), this.tr('File RAW allegato'));
    } catch (error) { this.errorMessage = this.error(error); }
  }
  async removeRaw(artworkId: string): Promise<void> {
    if (!(await confirmed(this.tr('Rimuovere il file RAW allegato? Il file dell’archivio verrà eliminato.')))) return;
    await this.run(() => api.removeArtworkRaw(artworkId), this.tr('File RAW rimosso'));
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
  searchSaleCollectors(query: string): void {
    this.saleCollectorQuery = query;
    this.saleCollectorLimit = SALE_COLLECTORS_PAGE_SIZE;
    this.saleCollectorMatches = filterCollectors(this.collectors, query, {
      byCollector: this.salesByCollector, byArtwork: this.salesByArtwork,
    });
    this.queueCollectorThumbnails(this.saleCollectorMatches.slice(0, this.saleCollectorLimit), true);
  }
  showMoreSaleCollectors(): void {
    const previousLimit = this.saleCollectorLimit;
    this.saleCollectorLimit += SALE_COLLECTORS_PAGE_SIZE;
    this.queueCollectorThumbnails(this.saleCollectorMatches.slice(previousLimit, this.saleCollectorLimit), true);
  }
  chooseSaleCollector(id: string, picker: HTMLDetailsElement, trigger: HTMLElement): void {
    this.newSaleDraft.collector_id = id;
    picker.open = false;
    trigger.focus();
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
    if (this.busy) return;
    this.artworkDialogVersion++;
    this.resetArtworkTexts();
    this.artworkDraft = {
      id: a.id, code: a.code, title: a.title, title_en: a.title_en ?? null, year: a.year, technique: a.technique,
      original_language: a.original_language ?? null, technique_en: a.technique_en ?? null, support_en: a.support_en ?? null,
      is_sculpture: a.is_sculpture, support: a.support, width_cm: a.width_cm, height_cm: a.height_cm,
      depth_cm: a.depth_cm, description: a.description, description_en: a.description_en ?? null, translations: a.translations ?? [], location: a.location, status: a.status,
      signed: a.signed, final_varnish: a.final_varnish, varnish_finish: a.varnish_finish ?? null,
      framed: a.framed, frame_details: { ...freshFrame(), ...a.frame_details },
      artist_coefficient_override: a.artist_coefficient_override, fixed_price_cents: a.fixed_price_cents,
      work_hours: a.work_hours, hourly_rate_override_cents: a.hourly_rate_override_cents, price_method: a.price_method
    };
    this.artworkTranslationRows = (a.translations ?? []).map(row => ({ ...row }));
    this.customArtworkLanguage = !!a.original_language && !Object.hasOwn(APP_LANGUAGES, a.original_language);
    this.syncMenus();
    this.priceMode = priceModeOf(a.artist_coefficient_override, a.fixed_price_cents, a.price_method, this.settings.price_method);
    this.artworkDialog = true;
    void this.loadArtworkTexts();
    void this.openGallery(a, false);
  }
  async saveArtwork(): Promise<void> {
    if (this.busy || this.artworkTextsLoading) return;
    if (this.artworkTranslationError) { this.errorMessage = this.artworkTranslationError; return; }
    const priced = this.priceFields();
    if (!priced) return;
    this.artworkDraft = {
      ...this.artworkDraft,
      ...priced,
      translations: normalizedTranslations(this.artworkTranslationRows),
      text_edits: changedArtworkTexts(this.savedArtworkTexts, this.artworkTexts),
    };
    if (this.artworkDraft.id) {
      if (await this.run(() => api.saveArtwork(this.artworkDraft), this.tr('Opera salvata'))) {
        this.artworkDialog = false;
        this.closeGallery();
      }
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
  private async deleteMany(steps: (() => Promise<void>)[], success: string): Promise<boolean> {
    return this.run(async () => {
      let done = 0;
      try { for (const step of steps) { await step(); done++; } }
      catch (error) {
        await this.refresh();
        throw new Error(`${done}/${steps.length} ${this.tr('eliminati')}: ${this.error(error)}`);
      }
    }, success);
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
    if (!items.length) return;
    if(items.some(c=>this.auctionOnline.siteCertificate(c.id))){this.errorMessage=this.tr('Un certificato collegato al sito non può essere eliminato da qui.');return;}
    const none: DeletionImpact = { certificates: [], sales: [], receipts: 0, attachments: 0 };
    if (!(await confirmed(bulkDeletionMessage('certificates', items.map(c => `${c.serial} (${c.artwork_title})`), none, this.formatters())))) return;
    if (await this.deleteMany(items.map(c => () => api.deleteCertificate(c.id)), 'Certificati eliminati')) {
      items.forEach(c => { this.selectedCertificateIds.delete(c.id); if (this.selectedCertificate?.id === c.id) this.selectedCertificate = null; });
    }
  }
  private formatters() {
    return { t: (key: string) => this.tr(key), money: (cents: number) => this.euros(cents), date: (value: string) => this.date(value) };
  }
  async deleteCertificate(c: Certificate): Promise<void> {
    if(this.auctionOnline.siteCertificate(c.id)){this.errorMessage=this.tr('Un certificato collegato al sito non può essere eliminato da qui.');return;}
    if (!(await confirmed(`${this.tr('Eliminare il certificato')} ${c.serial} (${c.artwork_title})?\n\n${this.tr('L’opera e la sua vendita non vengono modificate. Questa operazione non è reversibile.')}`))) return;
    if (await this.run(() => api.deleteCertificate(c.id), 'Certificato eliminato') && this.selectedCertificate?.id === c.id) this.selectedCertificate = null;
  }
  private async pickPhoto(title: string): Promise<string | null> {
    const selected = await open({
      directory: false, multiple: false, title,
      filters: [{ name: 'JPEG / PNG / WebP', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
    });
    return typeof selected === 'string' ? selected : null;
  }
  async chooseCoverPhoto(artwork: Artwork, droppedPath?: string): Promise<void> {
    if (this.busy || !this.initialized) return;
    const wasEditing = this.artworkDialog && this.editingArtwork?.id === artwork.id;
    const dialogVersion = this.artworkDialogVersion;
    try {
      const path = droppedPath ?? await this.pickPhoto(this.tr('Foto'));
      if (!path || this.busy) return;
      const isCurrent = () => !wasEditing || (this.artworkDialog && this.artworkDialogVersion === dialogVersion && this.editingArtwork?.id === artwork.id);
      await this.run(async () => {
        const [item] = await this.importToLibrary([path]);
        if (!item) throw new Error(this.errorMessage || this.tr('Operazione non riuscita'));
        this.sessionImports.delete(item.id);
        if (!isCurrent()) return;
        await api.artworkSetCoverFromMedia(artwork.id, item.id);
        delete this.thumbnails[artwork.id];
      }, this.tr('Immagine principale salvata'));
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async openGallery(artwork: Artwork, showDialog = true): Promise<void> {
    if (this.busy) return;
    this.galleryVersion++;
    const version = this.galleryVersion;
    this.galleryPreviewQueue.reset();
    this.galleryArtwork = artwork;
    this.galleryDialog = showDialog;
    this.galleryImages = [];
    this.galleryPreviews = {};
    this.galleryPreviewErrors = {};
    this.galleryLoading = true;
    this.galleryLoadError = '';
    this.galleryCaption = '';
    this.galleryKind = 'OTHER';
    this.cancelGalleryCaptionEdit();
    try {
      const images = await api.listArtworkGallery(artwork.id);
      if (this.galleryVersion !== version) return;
      this.galleryImages = images;
      this.queueGalleryPreviews();
    } catch (error) {
      if (this.galleryVersion === version) this.galleryLoadError = this.error(error);
    } finally {
      if (this.galleryVersion === version) {
        this.galleryLoading = false;
        this.change.detectChanges();
      }
    }
  }
  closeGallery(): void {
    this.galleryDialog = false;
    if (this.artworkDialog && this.artworkDraft.id === this.galleryArtwork?.id) return;
    this.galleryVersion++;
    this.galleryPreviewQueue.reset();
    this.galleryArtwork = null;
    this.galleryImages = [];
    this.galleryPreviews = {};
    this.galleryPreviewErrors = {};
    this.galleryLoading = false;
    this.galleryLoadError = '';
    this.galleryCaption = '';
    this.galleryKind = 'OTHER';
    this.cancelGalleryCaptionEdit();
  }
  setNewPhotoKind(index: number, kind: PhotoKind): void {
    this.newGallery = this.newGallery.map((p, i) => i === index ? { ...p, kind } : p);
  }
  async setGalleryKind(image: GalleryImage, kind: PhotoKind): Promise<void> {
    if (this.busy || image.kind === kind) return;
    await this.run(async () => {
      const saved = await api.updateArtworkGalleryKind(image.id, kind);
      this.galleryImages = this.galleryImages.map(i => i.id === image.id ? saved : i);
    }, this.tr('Tipo di fotografia aggiornato'));
  }
  startGalleryCaptionEdit(image: GalleryImage): void {
    if (this.busy) return;
    this.editingGalleryCaptionId = image.id;
    this.editingGalleryCaption = image.caption ?? '';
  }
  cancelGalleryCaptionEdit(): void {
    this.editingGalleryCaptionId = null;
    this.editingGalleryCaption = '';
  }
  async saveGalleryCaption(image: GalleryImage): Promise<void> {
    if (this.editingGalleryCaptionId !== image.id || this.galleryArtwork?.id !== image.artwork_id) return;
    const caption = this.editingGalleryCaption;
    await this.run(async () => {
      const saved = await api.updateArtworkGalleryCaption(image.id, caption);
      if (this.galleryArtwork?.id === saved.artwork_id) {
        this.galleryImages = this.galleryImages.map(item => item.id === saved.id ? saved : item);
        this.cancelGalleryCaptionEdit();
      }
    }, this.tr('Didascalia aggiornata'));
  }
  async moveGalleryPhoto(image: GalleryImage, direction: 'up' | 'down'): Promise<void> {
    const artwork = this.galleryArtwork;
    if (!artwork || this.busy || image.artwork_id !== artwork.id) return;
    const moved = await this.run(() => api.moveArtworkGalleryImage(artwork.id, image.id, direction),
      this.tr('Ordine fotografie aggiornato'));
    if (moved && this.galleryArtwork?.id === artwork.id) {
      this.galleryImages = await api.listArtworkGallery(artwork.id);
      this.change.detectChanges();
    }
  }
  private queueGalleryPreviews(): void {
    this.galleryPreviewQueue.enqueue(this.galleryImages
      .filter(image => !this.galleryPreviews[image.id] && !this.galleryPreviewErrors[image.id])
      .map(image => ({ id: image.id, path: image.image_path })));
  }
  loadGalleryPreview(image: GalleryImage): void {
    delete this.galleryPreviewErrors[image.id];
    this.queueGalleryPreviews();
  }
  async addGalleryPhoto(droppedPath?: string): Promise<void> {
    const artwork = this.galleryArtwork;
    if (!artwork || this.busy || this.galleryLoading || this.galleryLoadError) return;
    const version = this.galleryVersion;
    const isCurrent = () => this.galleryVersion === version && this.galleryArtwork === artwork;
    try {
      const path = droppedPath ?? await this.pickPhoto(this.tr('Aggiungi fotografia'));
      if (!path || !isCurrent() || this.busy) return;
      const caption = this.galleryCaption || null;
      const kind = this.galleryKind;
      let applied = false;
      if (await this.run(async () => {
        const [item] = await this.importToLibrary([path]);
        if (!item) return;
        this.sessionImports.delete(item.id);
        if (this.galleryArtwork !== artwork) return;
        await api.artworkAddGalleryFromMedia(artwork.id, item.id, caption, kind);
        applied = true;
      }, this.tr('Fotografia aggiunta alla galleria')) && applied && isCurrent()) {
        const images = await api.listArtworkGallery(artwork.id);
        if (isCurrent()) {
          this.galleryImages = images; this.galleryCaption = '';
          this.queueGalleryPreviews();
        }
      }
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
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
    const isCurrent = () => !!artwork && this.galleryArtwork === artwork &&
      image.artwork_id === artwork.id && this.galleryImages === images && images.includes(image);
    if (!artwork || !(await this.confirmPhotoChange(this.tr('Impostare questa foto come principale? La precedente, se presente, resterà in galleria. La didascalia della foto scelta non verrà trasferita.'), isCurrent))) return;
    if (this.busy || !isCurrent()) return;
    const promoted = await this.run(async () => {
      await api.promoteArtworkGalleryImage(artwork.id, image.id);
      // Refresh must reload the cover instead of reusing the previous thumbnail.
      delete this.thumbnails[artwork.id];
    }, this.tr('Fotografia principale aggiornata'));
    if (!promoted || !isCurrent()) return;
    try {
      const updated = await api.listArtworkGallery(artwork.id);
      if (!isCurrent()) return;
      this.galleryArtwork = this.artworks.find(item => item.id === artwork.id) ?? artwork;
      this.galleryPreviews = {};
      this.galleryPreviewErrors = {};
      this.cancelGalleryCaptionEdit();
      this.galleryImages = updated;
      if (updated.length) this.queueGalleryPreviews();
    } catch (error) {
      if (isCurrent()) this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  async removeGalleryPhoto(image: GalleryImage): Promise<void> {
    const artwork = this.galleryArtwork;
    const images = this.galleryImages;
    const isCurrent = () => !!artwork && this.galleryArtwork === artwork &&
      image.artwork_id === artwork.id && this.galleryImages === images && images.includes(image);
    if (!artwork || !(await this.confirmPhotoChange(this.tr('Eliminare questa fotografia aggiuntiva?'), isCurrent))) return;
    if (this.busy || !isCurrent()) return;
    if (!(await this.run(() => api.deleteArtworkGalleryImage(image.id), this.tr('Fotografia eliminata'))) || !isCurrent()) return;
    try {
      const updated = await api.listArtworkGallery(artwork.id);
      if (!isCurrent()) return;
      delete this.galleryPreviews[image.id];
      if (this.editingGalleryCaptionId === image.id) this.cancelGalleryCaptionEdit();
      this.galleryImages = updated;
    } catch (error) {
      if (isCurrent()) this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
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
    this.newCollectorProfilePreview = ''; this.newCollectorPhotoPreviews = {};
    this.collectorDialog = true;
  }
  editCollector(c: Collector): void {
    this.collectorDraft = {
      id: c.id, first_name: c.first_name, last_name: c.last_name, email: c.email, phone: c.phone,
      address: c.address, notes: c.notes, birth_date: c.birth_date, birth_time: c.birth_time,
      birth_place: c.birth_place, instagram: c.instagram, facebook: c.facebook, tiktok: c.tiktok,
      website: c.website, linkedin: c.linkedin
    };
    this.collectorImages = []; this.collectorPreviews = {};
    this.newCollectorProfile = null; this.newCollectorPhotos = [];
    this.newCollectorProfilePreview = ''; this.newCollectorPhotoPreviews = {};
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
      return;
    }
    const { id: _unused, ...record } = this.collectorDraft;
    if (await this.run(() => api.createCollectorFull({
      collector: record, profile_path: this.newCollectorProfile, photo_paths: this.newCollectorPhotos
    }), this.tr('Collezionista salvato'))) this.collectorDialog = false;
  }
  async pickCollectorProfile(droppedPath?: string): Promise<void> {
    if (this.busy) return;
    const draft = this.collectorDraft;
    const isCurrent = () => this.collectorDialog && this.collectorDraft === draft && !draft.id;
    try {
      const path = droppedPath ?? await this.pickPhoto(this.tr('Scegli foto profilo…'));
      if (!path || !isCurrent() || this.busy) return;
      this.busy = true; this.change.detectChanges();
      try {
        const preview = await api.mediaFilePreview(path, 240);
        if (isCurrent()) { this.newCollectorProfile = path; this.newCollectorProfilePreview = preview.data_url; }
      } finally { this.busy = false; }
    } catch (error) { if (isCurrent()) this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  removeNewCollectorProfile(): void { this.newCollectorProfile = null; this.newCollectorProfilePreview = ''; }
  private async pickPhotos(title: string): Promise<string[]> {
    const selected = await open({ directory: false, multiple: true, title,
      filters: [{ name: 'JPEG / PNG / WebP', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
    return Array.isArray(selected) ? selected : typeof selected === 'string' ? [selected] : [];
  }
  async pickCollectorPhotos(droppedPaths?: string[]): Promise<void> {
    if (this.busy) return;
    const draft = this.collectorDraft;
    const isCurrent = () => this.collectorDialog && this.collectorDraft === draft && !draft.id;
    try {
      const paths = droppedPaths ?? await this.pickPhotos(this.tr('Aggiungi fotografie…'));
      if (!isCurrent() || this.busy) return;
      if (droppedPaths && new Set([...this.newCollectorPhotos, ...paths]).size > 20) { this.errorMessage = this.tr('Puoi aggiungere al massimo 20 fotografie.'); return; }
      const merged = [...new Set([...this.newCollectorPhotos, ...paths])].slice(0, 20);
      const added = merged.filter(path => !this.newCollectorPhotos.includes(path));
      if (!added.length) return;
      this.busy = true; this.change.detectChanges();
      try {
        const previews = await Promise.all(added.map(async path => [path, (await api.mediaFilePreview(path, 240)).data_url] as const));
        if (isCurrent()) {
          this.newCollectorPhotos = merged;
          this.newCollectorPhotoPreviews = { ...this.newCollectorPhotoPreviews, ...Object.fromEntries(previews) };
        }
      } finally { this.busy = false; }
    } catch (error) { if (isCurrent()) this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  removeNewCollectorPhoto(index: number): void {
    const path = this.newCollectorPhotos[index];
    this.newCollectorPhotos = this.newCollectorPhotos.filter((_, i) => i !== index);
    if (path) delete this.newCollectorPhotoPreviews[path];
  }
  async setCollectorProfile(droppedPath?: string): Promise<void> {
    const id = this.collectorDraft.id;
    if (!id || this.busy) return;
    try {
      const path = droppedPath ?? await this.pickPhoto(this.tr('Scegli foto profilo…'));
      if (!path) return;
      if (await this.run(() => api.addCollectorImageFromPath(id, path, 'PROFILE'), this.tr('Foto profilo salvata'))) {
        await this.loadCollectorImages(id);
      }
    } catch (error) { this.errorMessage = this.error(error); }
    this.change.detectChanges();
  }
  async addCollectorPhotos(droppedPaths?: string[]): Promise<void> {
    const id = this.collectorDraft.id;
    if (!id || this.busy) return;
    try {
      const chosen = droppedPaths ?? await this.pickPhotos(this.tr('Aggiungi fotografie…'));
      if (droppedPaths && chosen.length > 20 - this.otherCollectorImages.length) { this.errorMessage = this.tr('Puoi aggiungere al massimo 20 fotografie.'); return; }
      const paths = chosen.slice(0, 20 - this.otherCollectorImages.length);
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
    this.saleDraft = {
      artwork_id: this.sellableArtworks[0]?.id ?? '',
      collector_id: this.collectors[0]?.id ?? '',
      amount_eur: null, taxes_eur:0, shipping_eur:0, sold_at: today(), notes: null,payment_method:'',channel:'',campaign:''
    };
    this.salePayment = emptyPayment(today());
    this.saleDialog = true;
  }
  async saveSale(): Promise<void> {
    const amount = this.saleDraft.amount_eur;
    if (amount === null || !Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) > 100_000_000_000) {
      this.errorMessage = 'Inserisci un importo maggiore di zero'; return;
    }
    const tax_cents=Math.round(this.saleDraft.taxes_eur*100);
    const shipping_cents=Math.round(this.saleDraft.shipping_eur*100);
    if (![tax_cents,shipping_cents].every(v=>Number.isFinite(v)&&v>=0) || tax_cents+shipping_cents>Math.round(amount*100)) {
      this.errorMessage=this.tr('Importo tasse (€)')+' / '+this.tr('Spese spedizione (€)');return;
    }
    const payment = paymentToInput(this.salePayment, Math.round(amount * 100));
    if (!payment.ok) { this.errorMessage = this.tr(payment.error); return; }
    const input = {
      artwork_id: this.saleDraft.artwork_id, collector_id: this.saleDraft.collector_id,
      amount_cents: Math.round(amount * 100), tax_cents, shipping_cents,
      sold_at: this.saleDraft.sold_at, notes: this.saleDraft.notes, payment: payment.input,
      payment_method:this.saleDraft.payment_method||null,channel:this.saleDraft.channel||null,campaign:this.saleDraft.campaign||null
    };
    if (await this.run(() => api.recordSale(input), 'Vendita registrata e stato dell’opera aggiornato')) this.saleDialog = false;
  }
  async deleteSale(sale: Sale): Promise<void> {
    if (!(await confirmed(`Eliminare la vendita di "${sale.artwork_title}"? L'opera tornerà disponibile.`))) return;
    await this.run(() => api.deleteSale(sale.id), 'Vendita eliminata');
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
  startPlanEdit(sale: Sale): void {
    const existing = this.installmentsBySale[sale.id] ?? [];
    this.planDraft = { ...emptyPayment(today()), mode: 'INSTALLMENTS', count: Math.max(2, existing.length || 3),
      installments: existing.map(i => ({ due_date: i.due_date, amount_eur: i.amount_cents / 100, notes: i.notes })) };
    this.planEditing = true;
  }
  async savePlan(sale: Sale): Promise<void> {
    const plan = installmentRows(this.planDraft.installments, sale.amount_cents);
    if (!plan.ok) { this.errorMessage = this.tr(plan.error); return; }
    if (await this.run(() => api.saveSaleInstallments(sale.id, plan.items), this.tr('Piano rateale salvato'))) this.planEditing = false;
  }
  async removePlan(sale: Sale): Promise<void> {
    if (!(await confirmed(this.tr('Rimuovere il piano rateale? Gli incassi registrati non vengono modificati.')))) return;
    await this.run(() => api.saveSaleInstallments(sale.id, []), this.tr('Piano rateale rimosso'));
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
    this.planEditing = false;
    this.selectedReceiptSale=sale;
    this.receiptAttachments = {};
    this.receiptImagePreviews = {};
    this.receiptPreview = null;
    const remaining=this.balanceForSale(sale).outstanding_cents;
    this.receiptDraft={amount_eur:remaining>0?remaining/100:null,
      received_at:today(),method:'bank_transfer',reference:null,notes:null};
    void this.loadReceiptAttachments(sale.id);
  }
  async saveSaleReceipt(): Promise<void> {
    const sale=this.selectedReceiptSale;
    const value=this.receiptDraft.amount_eur;
    const cents=value===null?NaN:Math.round(value*100);
    if (!sale || !Number.isFinite(cents) || !Number.isSafeInteger(cents) ||
        cents<=0 || cents>this.balanceForSale(sale).outstanding_cents) {
      this.errorMessage=this.tr('Importo incasso non valido');return;
    }
    const input: SaleReceiptInput={sale_id:sale.id,amount_cents:cents,
      received_at:this.receiptDraft.received_at,method:this.receiptDraft.method,
      reference:this.receiptDraft.reference,notes:this.receiptDraft.notes};
    if (await this.run(()=>api.recordSaleReceipt(input),this.tr('Incasso registrato'))) {
      const remaining=this.balanceForSale(sale).outstanding_cents;
      this.receiptDraft.amount_eur=remaining>0?remaining/100:null;
    }
  }
  async deleteSaleReceipt(receipt: SaleReceipt): Promise<void> {
    if (!(await confirmed(this.tr('Confermi eliminazione incasso?')))) return;
    await this.run(()=>api.deleteSaleReceipt(receipt.id),this.tr('Incasso eliminato'));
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
        this.errorMessage = this.error(error);
      }
    } finally {
      if (version === this.receiptAttachmentLoadVersion) {
        this.receiptAttachmentsLoading = false;
        this.change.detectChanges();
      }
    }
  }
  async attachReceiptFile(receipt: SaleReceipt, droppedPath?: string): Promise<void> {
    if (this.busy || this.receiptAttachmentsLoading || !this.initialized) return;
    try {
      const selected = droppedPath ?? await open({
        directory: false, multiple: false, title: this.tr('Allega documento'),
        filters: [{ name: 'PDF / JPEG / PNG / WebP', extensions: ['pdf', 'jpg', 'jpeg', 'png', 'webp'] }]
      });
      if (typeof selected !== 'string' || this.selectedReceiptSale?.id !== receipt.sale_id) return;
      const success = await this.run(
        () => api.attachReceiptFile(receipt.id, selected), this.tr('Documento allegato'));
      if (success) {
        await this.loadReceiptAttachments(receipt.sale_id);
        const file = this.receiptAttachments[receipt.id];
        if (file?.mime_type.startsWith('image/') && this.selectedReceiptSale?.id === receipt.sale_id) {
          try {
            // Read the verified saved attachment, not the source file which may
            // already have changed after the copy was made.
            const preview = await api.receiptAttachmentData(receipt.id);
            if (this.selectedReceiptSale?.id === receipt.sale_id && this.receiptAttachments[receipt.id]?.sha256 === file.sha256) {
              this.receiptImagePreviews = { [receipt.id]: { sha256: file.sha256, src: preview } };
            }
          } catch { /* The saved attachment remains available through the existing image viewer. */ }
        }
      }
    } catch (error) {
      this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  async viewReceiptImage(receipt: SaleReceipt, file: ReceiptAttachment): Promise<void> {
    if (this.busy || this.receiptAttachmentsLoading || !file.mime_type.startsWith('image/')) return;
    this.busy = true;
    this.errorMessage = '';
    try {
      const data = await api.receiptAttachmentData(receipt.id);
      if (!data.startsWith(`data:${file.mime_type};base64,`)) {
        throw new Error(this.tr('Formato documento non valido'));
      }
      if (this.selectedReceiptSale?.id === receipt.sale_id) {
        this.receiptPreview = { name: file.original_name, src: data };
      }
    } catch (error) {
      this.errorMessage = this.error(error);
    } finally {
      this.busy = false;
      this.change.detectChanges();
    }
  }
  async exportReceiptFile(receipt: SaleReceipt, file: ReceiptAttachment): Promise<void> {
    if (this.busy || this.receiptAttachmentsLoading || !this.initialized) return;
    const ext = file.mime_type === 'application/pdf' ? 'pdf' :
      file.mime_type === 'image/jpeg' ? 'jpg' :
      file.mime_type === 'image/png' ? 'png' : 'webp';
    try {
      const destination = await save({
        title: this.tr('Esporta documento'),
        defaultPath: `ReperticaStudio-incasso-${receipt.id.slice(0, 8)}.${ext}`,
        filters: [{ name: 'PDF / JPEG / PNG / WebP', extensions: [ext] }]
      });
      if (typeof destination !== 'string') return;
      await this.run(
        () => api.exportReceiptAttachment(receipt.id, destination), this.tr('Documento esportato'));
    } catch (error) {
      this.errorMessage = this.error(error);
    }
    this.change.detectChanges();
  }
  async removeReceiptFile(receipt: SaleReceipt): Promise<void> {
    if (this.busy || this.receiptAttachmentsLoading ||
      !(await confirmed(this.tr('Confermi rimozione dell’allegato?')))) return;
    const success = await this.run(
      () => api.removeReceiptAttachment(receipt.id), this.tr('Documento rimosso'));
    if (success) {
      this.receiptPreview = null;
      if (this.selectedReceiptSale?.id === receipt.sale_id) {
        await this.loadReceiptAttachments(receipt.sale_id);
      }
    }
  }
  newCertificate(): void {
    let place: string | null = null;
    try { place = localStorage.getItem(accountKey(this.placeKey)); } catch { /* optional convenience */ }
    this.certificateDraft = {
      artwork_id: this.artworks[0]?.id ?? '', collector_name: null, notes: null, language: 'it', place
    };
    this.publishCertificateOnSite=this.auctionOnline.canPublishSiteCertificates;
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
      try { if (this.certificateDraft.place) localStorage.setItem(accountKey(this.placeKey), this.certificateDraft.place); } catch { /* optional */ }
      this.certificateDialog = false;
      await this.previewCertificate(certificate);
    }
  }
  private async captureCertificate(): Promise<Certificate | null> {
    if (this.busy) return null;
    this.busy = true; this.errorMessage = '';
    try {
      if(this.publishCertificateOnSite&&!this.auctionOnline.canPublishSiteCertificates)throw new Error(this.tr('Accedi al profilo artista per collegare il certificato al sito.'));
      const c = await api.issueCertificate({...this.certificateDraft,site_tenant_id:this.publishCertificateOnSite?this.auctionOnline.tenantId:null});
      await this.auctionOnline.loadLocalSiteCertificates();
      if(this.publishCertificateOnSite)void this.auctionOnline.syncSiteCertificates();
      await this.refresh();
      this.notice = `Certificato ${c.serial} emesso`;
      return c;
    } catch (error) {
      this.errorMessage = this.error(error);
      return null;
    } finally { this.busy = false; this.change.detectChanges(); }
  }
  async publishExistingCertificate(c:Certificate):Promise<void> {
    if (!this.auctionOnline.canPublishSiteCertificates) return;
    try { await this.auctionOnline.queueSiteCertificate(c.id); this.notice=this.tr('Certificato preparato per la verifica sul sito.'); }
    catch { this.errorMessage=this.tr('Impossibile preparare il certificato per il sito.'); }
    this.change.detectChanges();
  }
  async openOriginalCertificate(c:Certificate,publicLink:boolean):Promise<void> {
    if (!c.imported_source_id) return;
    try { await invoke('open_imported_certificate',{sourceId:c.imported_source_id,public:publicLink}); }
    catch { this.errorMessage=this.tr('Impossibile aprire il certificato originale.'); }
    this.change.detectChanges();
  }
  certificateOriginalField(c:Certificate,key:string):string {
    try {const value=(JSON.parse(c.snapshot_json) as Record<string,unknown>)[key];
      return typeof value==='string'||typeof value==='number'?String(value):'—';
    } catch {return '—';}
  }
  editImportedCertificate(c:Certificate):void {
    let snapshot:Record<string,unknown>={};try {snapshot=JSON.parse(c.snapshot_json) as Record<string,unknown>;} catch {this.errorMessage=this.tr('Dati certificato non leggibili.');return;}
    const fields:Record<string,string>={};
    for(const key of ['title','year','technique','materials','support','dimensions','artworkType','signaturePosition','declarationIt','declarationEn']) {
      const value=snapshot[key];fields[key]=typeof value==='string'||typeof value==='number'?String(value):'';
    }
    this.selectedImportedCertificate=null;
    this.certificateCorrection={id:c.id,serial:c.serial,issued_at:c.issued_at,artist_name:c.artist_name,collector_name:c.collector_name??'',notes:c.notes??'',language:c.language,issued_place:c.issued_place??'',fields};
  }
  async saveImportedCertificate():Promise<void> {
    const d=this.certificateCorrection;if(!d||this.busy)return;
    this.busy=true;this.errorMessage='';
    try {
      await invoke('update_imported_certificate',{certificateId:d.id,input:{serial:d.serial,issued_at:d.issued_at,artist_name:d.artist_name,collector_name:d.collector_name||null,notes:d.notes||null,language:d.language,issued_place:d.issued_place||null,fields:d.fields}});
      this.certificates=await api.listCertificates();this.certificateCorrection=null;this.notice=this.tr('Certificato aggiornato');
    } catch(err) {this.errorMessage=String(err)||this.tr('Operazione non riuscita.');}
    finally {this.busy=false;this.change.detectChanges();}
  }
  async openSiteCertificate(c:Certificate):Promise<void> {
    if (!this.auctionOnline.canPublishSiteCertificates) return;
    try { await invoke('site_certificate_open',{certificateId:c.id}); }
    catch { this.errorMessage=this.tr('Impossibile aprire la verifica sul sito.'); }
    this.change.detectChanges();
  }
  async retrySiteCertificates():Promise<void> {
    if (!this.auctionOnline.canPublishSiteCertificates) return;
    await this.auctionOnline.syncSiteCertificates();
    const pending=this.auctionOnline.siteCertificates.some(c=>c.tenantId===this.auctionOnline.tenantId&&c.state==='pending');
    this.notice=(this.auctionOnline.siteCertificateError||pending) ? this.tr('Pubblicazione non ancora confermata: riprova quando il servizio è disponibile.') : this.tr('Verifica delle pubblicazioni completata.');
    this.change.detectChanges();
  }
  /** Frozen picture of the certificate: the exact file recorded in the snapshot, even if the cover changed since. */
  private async certificatePicture(path: string | null | undefined): Promise<string | null> {
    if (!path) return null;
    try {
      const id = await api.mediaIdForPath(path);
      if (!id) return null;
      const revision = (await api.mediaDetail(id)).revisions.find(r => r.image_path === path);
      return (await api.mediaPreview(id, 1600, null, revision?.id ?? null)).data_url;
    } catch { return null; }
  }
  async showCertificate(c: Certificate): Promise<void> {
    this.selectedCertificate = c;
    this.certificateLayout = layoutFor(this.certificateLayouts, c.id);
    try { this.selectedSnapshot = JSON.parse(c.snapshot_json) as Artwork; }
    catch { this.selectedSnapshot = null; }
    this.certificateImage = null;
    this.change.detectChanges();
    this.certificateImage = await this.certificatePicture(this.selectedSnapshot?.image_path);
    this.change.detectChanges();
  }
  async previewCertificate(c: Certificate): Promise<void> {
    await this.showCertificate(c);
    this.certificatePreview = true;
    this.change.detectChanges();
  }
  closeCertificatePreview(): void { this.certificatePreview = false; }
  setCertificateLayout(layout: CertificateLayout): void {
    if (!this.selectedCertificate) return;
    this.certificateLayouts = rememberLayout(this.certificateLayouts, this.selectedCertificate.id, layout);
    this.certificateLayout = layoutFor(this.certificateLayouts, this.selectedCertificate.id);
    saveLayoutStore(this.certificateLayouts);
  }
  async printCertificate(c: Certificate): Promise<void> {
    if (this.selectedCertificate?.id !== c.id || !this.selectedSnapshot) await this.showCertificate(c);
    window.setTimeout(() => window.print(), 150);
  }
}
