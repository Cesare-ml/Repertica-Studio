import type { AppLanguage } from './i18n';
import type { PriceMethod } from './pricing';
/** Personal email is separate from newsletter campaigns. Secrets are never returned by IPC. */
export interface MailAccount {
  id: string; email: string; display_name: string;
  imap_host: string; imap_port: number; imap_username: string;
  smtp_host: string; smtp_port: number; smtp_username: string;
  sent_folder: string; signature: string;
  created_at: string; updated_at: string;
}
export type MailAccountInput = Omit<MailAccount,'created_at'|'updated_at'|'id'> & {
  id?: string | null; imap_password?: string | null; smtp_password?: string | null;
};
export interface MailFolder {
  /** Name on the server (what the commands take). */
  name: string;
  role: 'inbox'|'sent'|'drafts'|'trash'|'junk'|'archive'|'other';
  /** Readable name without prefixes or encoding. */
  display: string;
  /** Unread messages (only reported for the inbox and the spam folder). */
  unread: number | null;
}
/** Folders and the messages of one folder, loaded together. */
export interface MailOverview { folders: MailFolder[]; listing: MailList | null; }
export interface MailConnectionCheck {
  ok: boolean;
  folders: number;
  imap_error: string | null;
  smtp_error: string | null;
}
export interface MailAccountSync {
  account_id: string; email: string; unread: number; exists: number; uid_validity: number; uid_next: number;
  /** The last check failed (the previous figures are kept). */
  error: boolean;
}
export interface FreshMail { account_id: string; account_email: string; uid: number; sender: string; subject: string; }
/** Figures from the background mail watcher. */
export interface MailSyncState {
  unread_total: number; accounts: MailAccountSync[]; checked_at: string | null;
  /** Mail that arrived since the previous check (delivered once, with the event). */
  fresh: FreshMail[];
}
export interface MailHeader {
  uid: number; uid_validity: number; folder: string;
  subject: string; from: string; date: string; seen: boolean;
  flagged: boolean; size: number;
}
export interface MailList {
  folder: string; uid_validity: number; exists: number; has_older: boolean; items: MailHeader[];
}
export interface MailPageCursor {
  before_uid: number;
  uid_validity: number;
}
export interface MailInlineImage {
  content_id: string;
  data_uri: string;
}
export interface MailAttachment {
  part: number[];
  name: string;
}
export interface MailAttachmentDownload {
  account_id: string;
  folder: string;
  uid: number;
  uid_validity: number;
  part: number[];
  destination: string;
}
export interface MailDetail {
  header: MailHeader;
  reply_to: string[];
  to_addresses: string[];
  message_id: string | null;
  references: string[];
  body: string;
  html: string | null;
  inline_images: MailInlineImage[];
  attachment_count: number;
  attachments: MailAttachment[];
  preview_limited: boolean;
}
export interface MailForwardAttachment extends MailAttachment {
  folder: string;
  uid: number;
  uid_validity: number;
}
export interface MailDraft {
  id: string; account_id: string; to: string; cc: string; bcc: string;
  subject: string; body: string; revision: number; updated_at: string;
  attachments: string[];
  forwarded_attachments: MailForwardAttachment[];
  in_reply_to: string | null;
  references: string[];
  source_preview_limited: boolean;
  delivery_uncertain: boolean;
}
export type MailDraftInput = Omit<MailDraft,'updated_at'|'revision'|'id'|'delivery_uncertain'> & {
  id?: string | null; revision?: number | null;
};
export interface MailSendInput {
  account_id: string;
  draft_id: string;
  draft_revision: number;
  request_id: string;
  confirm: boolean;
  confirm_uncertain: boolean;
}
export type MailSentCopyStatus = 'pending' | 'saved' | 'not_saved' | 'not_configured';
export interface MailSendResult {
  delivery: 'accepted'; sent_copy: MailSentCopyStatus;
  draft_cleanup_failed: boolean;
}
export interface MailSentCopyUpdate {
  request_id: string;
  status: 'saved' | 'not_saved';
}

export type ArtworkStatus = 'available' | 'reserved' | 'sold' | 'archived';

export interface ImportedArtworkDetails {
  source_status: string | null;
  local_status: string | null;
  native_status: ArtworkStatus;
  revision: string;
  data: {
    opera?: Record<string, unknown>;
    asset?: Array<Record<string, unknown>>;
    analisi?: Array<Record<string, unknown>>;
    cronologia?: Array<Record<string, unknown>>;
    [key: string]: unknown;
  };
}

export interface ImportedArtworkRevision {
  id: string; section: string; item_id: string | null; saved_at: string;
}

export interface ImportedArtworkEdit {
  expected_revision: string; section: string; item_id: string | null; patch: Record<string, unknown>;
}

// Publication Engine documents are independent from the exported PDF snapshots.
export interface BrochureItem {
  artwork_id: string;
  template: 'classic' | 'full_bleed' | 'details';
  gallery_image_id: string | null;
  title_override: string;
  description_override: string;
  include_description: boolean;
}
export interface Brochure {
  id: string; title: string; subtitle: string; artist: string;
  introduction: string; contact_email: string; contact_website: string;
  contact_instagram: string; language: AppLanguage;
  items: BrochureItem[]; created_at: string; updated_at: string;
}


export interface ArtworkTranslation {
  language: string;
  title: string | null;
  description: string | null;
}
export type VarnishFinish = 'LUCIDA' | 'OPACA' | 'SATINATA';

export interface ArtworkFrame {
  height_cm: number | null;
  width_cm: number | null;
  depth_cm: number | null;
  color: string | null;
  gilded: boolean;
}

export interface ArtworkText {
  language: string;
  subtitle: string | null;
  poeticText: string | null;
}

export type ArtworkTextEdit = Pick<ArtworkText, 'language'> & Partial<Omit<ArtworkText, 'language'>>;

export interface Artwork {
  is_sculpture: boolean;
  id: string;
  code: string;
  title: string;
  title_en: string | null;
  original_language: string | null;
  technique_en: string | null;
  support_en: string | null;
  year: string | null;
  technique: string | null;
  support: string | null;
  width_cm: number | null;
  height_cm: number | null;
  depth_cm: number | null;
  description: string | null;
  description_en: string | null;
  translations: ArtworkTranslation[];
  location: string | null;
  status: ArtworkStatus;
  source_status?: string | null;
  local_status?: string | null;
  image_path: string | null;
  created_at: string;
  updated_at: string;
  /** The artist's signature is on the work. */
  signed: boolean;
  final_varnish: boolean;
  varnish_finish: VarnishFinish | null;
  framed: boolean;
  frame_details: ArtworkFrame;
  /** Coefficient for this artwork instead of the artist's one. */
  artist_coefficient_override: number | null;
  /** Price set by hand (cents); wins over the calculation. */
  fixed_price_cents: number | null;
  /** Hours of work spent on the artwork. */
  work_hours: number | null;
  /** Value of one hour (cents) for this artwork instead of the studio's one. */
  hourly_rate_override_cents: number | null;
  /** Price method chosen for this artwork instead of the studio's default. */
  price_method: PriceMethod | null;
}
export type ArtworkInput = Pick<Artwork,
  'title' | 'title_en' | 'original_language' | 'year' | 'technique' | 'technique_en' | 'support' | 'support_en' | 'is_sculpture' | 'width_cm' |
  'height_cm' | 'depth_cm' | 'description' | 'description_en' | 'translations' | 'location' | 'status' | 'signed' | 'final_varnish' | 'varnish_finish' | 'framed' | 'frame_details' | 'artist_coefficient_override' | 'fixed_price_cents' |
  'work_hours' | 'hourly_rate_override_cents' | 'price_method'
> & { id?: string; code?: string | null; text_edits?: ArtworkTextEdit[] };
/** For a new artwork the archive code is assigned by the application. */
export type NewArtworkRecord = ArtworkInput;
export interface NewSaleInput {
  collector_id: string | null; new_collector_name: string | null;
  amount_cents: number; sold_at: string; notes: string | null;
  tax_cents: number; shipping_cents: number; payment?: PaymentInput | null;
}
export type ColorBand = 'red' | 'orange' | 'yellow' | 'green' | 'aqua' | 'blue' | 'purple' | 'magenta';
export interface PhotoColorMix {
  band: ColorBand;
  hue: number;
  saturation: number;
  luminance: number;
}
export interface PhotoColorGrade {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  mixer_version?: number;
  mixer: PhotoColorMix[];
}

export interface PhotoSharpening {
  amount: number;
  radius: number;
  detail: number;
  masking: number;
}

export interface PhotoEffects {
  texture: number;
  clarity: number;
  dehaze: number;
  noise: number;
  moire: number;
}

export interface PhotoLensProfile {
  model: 'poly3' | 'poly5' | 'ptlens';
  coefficients: number[];
  calibration_crop: number;
  calibration_aspect: number;
  camera_crop: number;
}

export interface PhotoCameraMetadata {
  make: string | null;
  model: string | null;
  lens_make: string | null;
  lens_model: string | null;
  focal_length: number | null;
}

export type EditOperation =
  | { type: 'crop'; x: number; y: number; width: number; height: number }
  | { type: 'perspective'; points: { x: number; y: number }[]; outputAspectRatio: number | null }
  | { type: 'rotate'; degrees: number }
  | { type: 'flip'; horizontal: boolean; vertical: boolean }
  | { type: 'adjust'; exposure: number; contrast: number; saturation: number }
  | { type: 'color_grade'; settings: PhotoColorGrade }
  | { type: 'sharpen'; settings: PhotoSharpening }
  | { type: 'photo_effects'; settings: PhotoEffects }
  | { type: 'lens_profile'; settings: PhotoLensProfile }
  | { type: 'lens_correction'; distortion: number };
/** A picture of a new artwork: a file (optionally edited first) or an item of the library. */
export interface PhotoSource { path?: string | null; media_id?: string | null; operations: EditOperation[]; kind?: PhotoKind; }
export interface NewArtworkInput {
  artwork: NewArtworkRecord; cover: PhotoSource | null; gallery: PhotoSource[]; raw_path: string | null; sale: NewSaleInput | null;
}
export interface RawFile {
  artwork_id: string; media_path: string; original_name: string; size_bytes: number; sha256: string; created_at: string;
}
export interface MediaTag { id: string; name: string; }
export interface MediaRevision {
  id: string; number: number; kind: 'ORIGINAL' | 'EDIT'; image_path: string; width: number; height: number;
  size_bytes: number; sha256: string; operations_json: string | null; created_at: string;
}
export type CopyrightStatus = 'UNKNOWN' | 'OWNED' | 'LICENSED' | 'PUBLIC_DOMAIN';
export interface MediaItem {
  id: string; title: string | null; description: string | null; alt_text: string | null; credits: string | null;
  copyright_status: CopyrightStatus; original_name: string; state: 'ACTIVE' | 'TRASHED'; current_revision_id: string;
  image_path: string; width: number; height: number; size_bytes: number; revision_number: number;
  tags: MediaTag[]; usage_count: number; created_at: string; updated_at: string;
}
export interface MediaUsage { kind: 'ARTWORK_COVER' | 'ARTWORK_GALLERY' | 'COLLECTOR_PROFILE' | 'COLLECTOR_PHOTO'; owner_id: string; label: string; }
export interface MediaDetail { item: MediaItem; revisions: MediaRevision[]; usages: MediaUsage[]; collection_ids: string[]; }
export interface MediaPage { items: MediaItem[]; total: number; }
export interface MediaCollection { id: string; name: string; item_count: number; }
export interface MediaMetadataInput {
  title: string | null; description: string | null; alt_text: string | null; credits: string | null; copyright_status: CopyrightStatus;
}
export interface PreviewData { data_url: string; width: number; height: number; }
export interface ImportResult { imported: MediaItem[]; failed: { path: string; message: string }[]; }
export interface DuplicateGroup { sha256: string; size_bytes: number; items: MediaItem[]; }
export interface SimilarPair { first: MediaItem; second: MediaItem; distance: number; similarity: number; }
export interface MediaExportOptions { format?: 'jpeg' | 'png'; quality?: number; max_width?: number | null; max_height?: number | null; }
export interface CodePolicy {
  prefix: string; scope: 'GLOBAL' | 'YEARLY'; padding: number; separator: '-' | '.' | '_';
}

/** What an additional photograph shows (stable codes stored in the archive). */
export type PhotoKind = 'DETAIL' | 'SIGNATURE' | 'DIGITAL_MOCKUP' | 'IN_SITU' | 'OTHER' | 'FRAMED' | 'WORK_IN_PROGRESS';
/** Labels are Italian interface strings (translated with `tr`). */
export const PHOTO_KINDS: { code: PhotoKind; label: string }[] = [
  { code: 'DETAIL', label: 'Dettaglio' },
  { code: 'SIGNATURE', label: 'Firma' },
  { code: 'DIGITAL_MOCKUP', label: 'Mockup digitale' },
  { code: 'IN_SITU', label: 'Opera ambientata' },
  { code: 'FRAMED', label: 'Opera incorniciata' },
  { code: 'WORK_IN_PROGRESS', label: 'Work in progress' },
  { code: 'OTHER', label: 'Altro' },
];
export interface GalleryImage {
  id: string; artwork_id: string; image_path: string;
  caption: string | null; created_at: string; sort_order: number; kind: PhotoKind;
}

export type MediaProblem = 'unsafe_path' | 'missing' | 'unreadable' | 'not_regular' | 'invalid_size' | 'invalid_header' | 'invalid_snapshot';
export interface MediaIssue {
  artworkId: string; imageId: string | null; role: 'primary' | 'gallery' | 'certificate' | 'collector' | 'media';
  path: string; problem: MediaProblem;
}
export interface MediaAudit {
  checked: number; healthy: number; problems: number; truncated: boolean; issues: MediaIssue[];
}

export interface Collector {
  id: string; name: string; first_name: string; last_name: string | null;
  email: string | null; phone: string | null; address: string | null; notes: string | null;
  birth_date: string | null; birth_time: string | null; birth_place: string | null;
  instagram: string | null; facebook: string | null; tiktok: string | null;
  website: string | null; linkedin: string | null;
  profile_image_id: string | null; photo_count: number;
  created_at: string; updated_at: string;
}
export type CollectorInput = Pick<Collector, 'first_name' | 'last_name' | 'email' | 'phone' | 'address' | 'notes' |
  'birth_date' | 'birth_time' | 'birth_place' | 'instagram' | 'facebook' | 'tiktok' | 'website' | 'linkedin'> & { id?: string };
export interface CollectorImage {
  id: string; collector_id: string; kind: 'PROFILE' | 'PHOTO'; image_path: string; created_at: string;
}
export interface NewCollectorInput { collector: CollectorInput; profile_path: string | null; photo_paths: string[]; }

export interface Sale {
  id: string; artwork_id: string; collector_id: string | null; amount_cents: number;
  currency: 'EUR'; sold_at: string; notes: string | null;
  artwork_title: string; collector_name: string | null; created_at: string;
  current_sale?: boolean; imported_source_id?: string | null; occurred_at?: string | null;
  time_known?: boolean | null; payment_method?: string | null; channel?: string | null; campaign?: string | null;
  tax_cents?: number; shipping_cents?: number;
}
export interface ArtworkTransfer {
  id:string; artwork_id:string; artwork_title:string; collector_id:string|null; collector_name:string|null;
  kind:'donation'|'exchange'; occurred_at:string; time_known:boolean; notes:string|null; channel:string|null; campaign:string|null;
}
export interface InstallmentLineInput { due_date: string; amount_cents: number; notes: string | null; }
export interface PaymentInput {
  mode: 'UNPAID' | 'PAID' | 'PARTIAL' | 'INSTALLMENTS';
  received_cents: number | null; received_at: string | null;
  method: 'bank_transfer' | 'cash' | 'card' | 'other'; reference: string | null;
  installments: InstallmentLineInput[];
}
export interface SaleInput {
  artwork_id: string; collector_id: string; amount_cents: number; sold_at: string; notes: string | null; tax_cents: number; shipping_cents: number;
  payment?: PaymentInput | null;
  payment_method?:string|null; channel?:string|null; campaign?:string|null;
}
export type InstallmentStatus = 'PAID' | 'PARTIAL' | 'OVERDUE' | 'DUE';
export interface Installment {
  id: string; sale_id: string; position: number; due_date: string; amount_cents: number;
  notes: string | null; paid_cents: number; status: InstallmentStatus;
}
export interface PlanLine { due_date: string; amount_cents: number; }
export interface Certificate {
  id: string; artwork_id: string; serial: string; issued_at: string;
  artist_name: string; collector_name: string | null; notes: string | null;
  snapshot_json: string; artwork_title: string; created_at: string;
  language: 'it' | 'en' | 'bilingual'; issued_place: string | null;
  /** Name that signs the declaration; null on certificates issued before it was recorded. */
  declarant_name: string | null;
  imported_source_id?: string | null;
  original_pdf_available?: boolean;
  public_verification?: boolean;
  imported_status?: string | null;
}
export interface CertificateInput {
  artwork_id: string;
  /** Left empty: the artist name saved in the settings is used. */
  artist_name?: string | null;
  collector_name: string | null; notes: string | null;
  language: 'it' | 'en' | 'bilingual'; place: string | null;
  site_tenant_id?: string | null;
  materials?: string | null; artwork_type?: string | null; signature_position?: string | null;
}
export interface SiteCertificate {
  certificateId:string; tenantId:string; verificationUrl:string; verificationCode:string;
  contentHash:string; state:'pending'|'published'; createdAt:string; publishedAt:string|null;
}
export interface Overview {
  artworks: number; collectors: number; sales: number; certificates: number; revenue_cents: number;
}

export interface BackupSummary {
  directory: string; createdAt: string; files: number; totalBytes: number;
  artworks: number; collectors: number; sales: number; certificates: number;
  schemaVersion: number; verified: boolean;
}
export interface RestoreSummary { restored: BackupSummary; previousArchive: string }

export interface StudioSettings {
  artist_coefficient: number;
  base_price_cm2_cents: number;
  personal_bp: number;
  activity_bp: number;
  savings_bp: number;
  treasury_start_date: string | null;
  default_tax_bp: number;
  ui_language: AppLanguage | null;
  /** Name printed on certificates as the issuing artist. */
  artist_name: string | null;
  /** Stage name: shown on certificates and brochures instead of the full name. */
  artist_alias: string | null;
  /** Show a system notification when new mail arrives. */
  mail_notifications: boolean;
  /** Value of one hour of work in cents (0: not set). */
  hourly_rate_cents: number;
  /** Method that pre-calculates artwork prices. */
  price_method: PriceMethod;
  /** Show working time in the interface; hiding it changes no data and no price. */
  labor_time_enabled: boolean;
}
export interface Expense {
  id:string; expense_date:string; category:string; description:string;
  amount_cents:number; fund:string|null; supplier:string|null;
  purchase_url:string|null; notes:string|null; created_at:string;updated_at:string;
}
export type ExpenseInput = Pick<Expense,'expense_date'|'category'|'description'|'amount_cents'|'fund'|'supplier'|'purchase_url'|'notes'> & {id?:string};
export interface PartAmount { part_id:string; share_cents:number; expense_cents:number; }
export interface MonthlyFinance {
  month:string; gross_cents:number; taxes_cents:number; shipping_cents:number; net_cents:number;
  expense_cents:number; margin_cents:number; parts:PartAmount[];
}
export interface PartTotal {
  part_id:string; name:string; active:boolean; pays_expenses:boolean;
  share_cents:number; expense_cents:number; balance_cents:number;
}
export interface FinanceOverview {
  year:number; months:MonthlyFinance[]; gross_cents:number; net_cents:number;
  expense_cents:number; margin_cents:number; allocation_enabled:boolean; parts:PartTotal[];
}
export interface AllocationPart {
  id:string; name:string; share_bp:number; pays_expenses:boolean; position:number; active:boolean;
}
export interface AllocationPlan { enabled:boolean; parts:AllocationPart[]; }
export interface AllocationPartInput { id?:string; name:string; share_bp:number; pays_expenses:boolean; }
export interface AllocationPlanInput { enabled:boolean; parts:AllocationPartInput[]; }

export type SaleReceiptMethod = 'bank_transfer' | 'cash' | 'card' | 'other';
export interface SaleReceipt {
  id: string; sale_id: string; received_at: string; amount_cents: number;
  method: SaleReceiptMethod; reference: string | null; notes: string | null; created_at: string; original_method?: string | null;
}
export interface ReceiptAttachment {
  receipt_id: string; media_path: string; original_name: string;
  mime_type: 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
  size_bytes: number; sha256: string; created_at: string;
}
export type SaleReceiptInput = Pick<SaleReceipt, 'sale_id' | 'received_at' | 'amount_cents' | 'method' | 'reference' | 'notes'>;
export interface MonthlyReceipt {
  month: string; amount_cents: number; count: number;
}
export interface ReceiptYearOverview {
  year: number; months: MonthlyReceipt[]; total_cents: number; count: number;
}
export interface SaleBalance {
  sale_id: string; sale_cents: number; received_cents: number; outstanding_cents: number;
}

export interface BackupScheduleStatus {
  enabled: boolean; frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; time_of_day: string;
  weekday: number; day_of_month: number; destination: string | null; keep_last: number;
  last_success_at: string | null; last_attempt_at: string | null; last_status: 'OK' | 'ERROR' | null;
  last_message: string | null; last_directory: string | null; next_run_at: string | null;
}
export type BackupScheduleInput = Pick<BackupScheduleStatus,
  'enabled' | 'frequency' | 'time_of_day' | 'weekday' | 'day_of_month' | 'destination' | 'keep_last'>;
export interface McpClientStatus {
  id: string; name: string; configPath: string; appFound: boolean; configured: boolean; upToDate: boolean; error: string | null;
}
export interface McpSetup { command: string; args: string[]; dataDir: string; }
export interface McpPermissions {
  mode: 'read_only' | 'review' | 'direct'; allow_artworks: boolean; allow_collectors: boolean;
  allow_contacts: boolean; allow_sales: boolean; allow_certificates: boolean; allow_photos: boolean;
  allow_mail_read: boolean; allow_mail_send: boolean; allow_analysis_save: boolean;
}
export interface McpRequest {
  id: string; operation: 'create' | 'update' | 'collector_create' | 'collector_update' | 'sale' | 'receipt' | 'certificate' | 'mail_send' | 'analysis_save';
  target_id: string | null; expected_revision: string | null;
  changes: Record<string, unknown>; submitted_mode: 'review' | 'direct';
  status: 'pending' | 'sending' | 'applied' | 'rejected' | 'failed'; result: Record<string, unknown> | null;
  error: string | null; created_at: string; updated_at: string; before: Record<string, unknown> | null; conflict: boolean;
  target_label: string | null; related_label: string | null; outstanding_cents: number | null; preview_hash: string;
}
export interface McpHistory {
  request_id: string; category: 'artwork' | 'collector' | 'sale' | 'receipt' | 'certificate';
  operation: 'create' | 'update' | 'issue'; target_id: string;
  before: Record<string, unknown> | null; after: Record<string, unknown>;
  result: Record<string, unknown>; created_at: string;
}


export interface UpdateReply {
  status: 'available' | 'current' | 'not_configured' | 'check_failed' | 'invalid_release' | 'incompatible_archive' | 'unverified_archive' | 'busy' | 'stale'
    | 'backup_failed' | 'download_failed' | 'signature_invalid' | 'install_failed' | 'installing';
  currentVersion: string; version: string | null; notes: string | null; date: string | null;
}
export interface DownloadProgress { downloaded: number; total: number | null; }
