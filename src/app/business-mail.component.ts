import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import { api } from './api';
import { ImageDropDirective } from './image-drop.directive';
import { confirmed } from './confirm-dialog';
import type { AppLanguage } from './i18n';
import type {
  Collector, MailAccount, MailAccountInput, MailAttachment, MailDetail, MailDraft, MailDraftInput, MailFolder, MailForwardAttachment, MailHeader,
  MailList, MailOverview, MailSentCopyStatus, MailSentCopyUpdate, MailSyncState,
} from './models';
import { MailIconComponent } from './mail-icons';
import { MailHtmlComponent } from './mail-html.component';
import { mailErrorText, mailText } from './mail-i18n';
import type { WinnerMailDraft } from './auction-winner-mail';
import { appendOlderMail, badgeText, filterMessages, folderLabel, inboxStamp, messageDate, messageKey, refreshRecentMail, senderName, splitFolders, splitInbox, type LoadedMailList } from './mail-sync';

type MailView = 'mail' | 'drafts' | 'settings';
type ComposeMode = 'normal' | 'minimized' | 'expanded';
type Composer = {
  id: string | null; revision: number | null; to: string; cc: string; bcc: string;
  subject: string; body: string; attachments: string[]; deliveryUncertain?: boolean;
  forwardedAttachments?: MailForwardAttachment[];
  inReplyTo?: string | null;
  references?: string[];
  sourcePreviewLimited?: boolean;
};
type ListRequest = { accountId: string; folder: string | null; overview: boolean; version: number };
type Delivery = { requestId: string; accepted: boolean; copy: MailSentCopyStatus; draftCleanupFailed: boolean };
const blankComposer = (): Composer => ({ id:null,revision:null,to:'',cc:'',bcc:'',subject:'',body:'',attachments:[] });
const freshAccount = (): MailAccountInput => ({
  id:null,email:'',display_name:'',imap_host:'',imap_port:993,imap_username:'',
  smtp_host:'',smtp_port:465,smtp_username:'',sent_folder:'',signature:'',
  imap_password:'',smtp_password:''
});
/**
 * What was last loaded for each mailbox (headers only, in memory, never written to disk): the section shows it
 * at once when it is opened again, and refreshes it in the background.
 */
interface MailMemory { folders: MailFolder[]; lists: Map<string, LoadedMailList>; }
const mailMemory = new Map<string, MailMemory>();
const remember = (account: string): MailMemory => {
  let entry = mailMemory.get(account);
  if (!entry) { entry = { folders: [], lists: new Map() }; mailMemory.set(account, entry); }
  return entry;
};
const errText = (err: unknown) => typeof err === 'string' ? err : err instanceof Error ? err.message : 'Operation failed';
/** The open folder is refreshed in the background this often (the inbox is also refreshed when new mail is reported). */
const REFRESH_MS = 60_000;

/**
 * A personal mail client, laid out like the Gestionale Opere's: folders on the left, messages split into
 * "still to read" and the rest, a reader, and a floating compose window.
 * Everything is synchronised automatically: the list refreshes by itself, opening a message marks it as read,
 * and the unread counter in the menu and the system notifications come from the background watcher.
 * The HTML reader isolates email markup and prevents remote loads. Outgoing mail requires explicit confirmation.
 */
@Component({
  selector:'rp-business-mail', standalone:true,
  imports:[CommonModule,FormsModule,MailIconComponent,MailHtmlComponent,ImageDropDirective],
  templateUrl:'./business-mail.component.html',
  styleUrls:['./business-mail.component.css']
})
export class BusinessMailComponent implements OnInit, OnChanges, OnDestroy {
  @Input() language: AppLanguage = 'en';
  @Input() active = true;
  @Input() collectors: Collector[] = [];
  /** Figures from the background watcher (unread counters, new mail). */
  @Input() sync: MailSyncState | null = null;
  /** Show a system notification when new mail arrives (setting saved by the application). */
  @Input() notifications = true;
  @Output() notificationsChange = new EventEmitter<boolean>();
  /** A draft prepared elsewhere (e-mail to an auction winner): opened in the compose window, never sent by itself. */
  @Input() prefill: WinnerMailDraft | null = null;
  @Output() prefillUsed = new EventEmitter<void>();

  accounts: MailAccount[] = [];
  accountsLoading = true;
  selectedId = '';
  folders: MailFolder[] = [];
  selectedFolder = 'INBOX';
  listing: LoadedMailList | null = null;
  message: MailDetail | null = null;
  messageMode: 'html' | 'text' = 'html';
  /** The body of the open message is being fetched (its header is already shown). */
  messageLoading = false;
  messageError = '';
  savingAttachment: MailAttachment | null = null;
  private messageVersion = 0;
  private seenChanges = new Set<string>();
  drafts: MailDraft[] = [];
  composer: Composer = blankComposer();
  composeOpen = false;
  composeMode: ComposeMode = 'normal';
  showCc = false;
  showBcc = false;
  private originalComposer = '';
  accountForm: MailAccountInput | null = null;
  view: MailView = 'mail';
  query = '';
  searchResults: LoadedMailList | null = null;
  searchError = '';
  searching = false;
  private searchVersion = 0;
  collapsed = { unread: false, rest: false };
  otherFoldersOpen = false;
  /** An operation started by the user (sending, saving…) is running. */
  busy = false;
  sending = false;
  sendError = '';
  delivery: Delivery | null = null;
  private unlistenSentCopy: UnlistenFn | null = null;
  private sendConfirmationPending = false;
  private discardConfirmationPending = false;
  private destroyed = false;
  /** The first load of the folders and messages is running. */
  loading = false;
  /** A refresh is running in the background (the list on screen is the previous one). */
  syncing = false;
  listError = '';
  historyError = '';
  notice = '';
  error = '';
  lastSyncAt: Date | null = null;
  private loadVersion = 0;
  private olderVersion: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStamp = '';
  private listRequestRunning = false;
  private pendingList: ListRequest | null = null;
  private inboxRefreshPending = false;

  constructor(private readonly change: ChangeDetectorRef) {}

  get selected():MailAccount | undefined { return this.accounts.find(x=>x.id===this.selectedId); }
  get hasUnsavedComposer():boolean {
    return this.composeOpen && JSON.stringify(this.composer)!==this.originalComposer;
  }
  t(key:string):string { return mailText(this.language,key); }
  get fromCollectors():{name:string;email:string}[] {
    return this.collectors.filter(c=>Boolean(c.email)).map(c=>({name:c.name,email:c.email!})).slice(0,300);
  }
  // ---- folders and lists as shown
  get folderGroups() { return splitFolders(this.folders); }
  get currentFolder(): MailFolder | undefined { return this.folders.find(f=>f.name===this.selectedFolder); }
  get isInbox(): boolean { return (this.currentFolder?.role ?? (this.selectedFolder==='INBOX'?'inbox':'')) === 'inbox'; }
  get folderTitle(): string { const f=this.currentFolder; return f ? this.label(f) : this.t('Inbox'); }
  label(folder: MailFolder): string { return folderLabel(folder, k=>this.t(k)); }
  icon(folder: MailFolder): string {
    return ({inbox:'inbox',sent:'send',trash:'trash',junk:'junk',archive:'archive',drafts:'drafts'} as Record<string,string>)[folder.role] ?? 'folder';
  }
  private get syncAccount() { return this.sync?.accounts.find(a => a.account_id === this.selectedId); }
  folderUnread(folder: MailFolder): number {
    return (folder.role === 'inbox' ? this.syncAccount?.unread : folder.unread) ?? 0;
  }
  get syncFailed(): boolean { return Boolean(this.listError || this.syncAccount?.error); }
  badge(n: number): string { return badgeText(n); }
  get displayedListing(): LoadedMailList | null { return this.searchResults ?? this.listing; }
  get visibleItems(): MailHeader[] { return this.searchResults?.items ?? filterMessages(this.listing?.items ?? [], this.query); }
  get searchErrorMessage(): string { return mailErrorText(this.language, this.searchError); }
  get loadingOlder(): boolean { return this.olderVersion === this.loadVersion; }
  get historyErrorMessage(): string { return mailErrorText(this.language, this.historyError); }
  get sections() { return splitInbox(this.visibleItems); }
  trackMessage(_index: number, row: MailHeader): string { return messageKey(row); }
  sender(row: MailHeader): string { return senderName(row.from) || this.t('Unknown sender'); }
  when(row: MailHeader): Date | null { return messageDate(row); }
  initial(row: MailHeader): string { return (this.sender(row).trim().charAt(0) || '?').toUpperCase(); }
  get syncLabel(): string {
    if (this.syncing) return this.t('Updating…');
    if (this.syncFailed) return this.t('Waiting for the mail server');
    return this.t('Automatic updates');
  }
  get deliveryNotice(): string {
    const delivery = this.delivery;
    if (!delivery?.accepted) return '';
    const copyText = {
      pending: 'Saving a copy in Sent…',
      saved: 'A copy was stored in Sent.',
      not_saved: 'Unable to confirm the copy in Sent.',
      not_configured: '',
    }[delivery.copy];
    return [
      this.t('SMTP accepted the message.'),
      copyText && this.t(copyText),
      delivery.draftCleanupFailed && this.t('The local draft could not be removed.'),
    ].filter(Boolean).join(' ');
  }

  async ngOnInit():Promise<void>{
    void listen<MailSentCopyUpdate>('mail-sent-copy', ({ payload }) => {
      if (this.destroyed || this.delivery?.requestId !== payload.request_id) return;
      this.delivery.copy = payload.status;
      if (payload.status === 'saved' && this.currentFolder?.role === 'sent') void this.autoRefresh();
      this.change.detectChanges();
    }).then(unlisten => {
      if (this.destroyed) unlisten();
      else this.unlistenSentCopy = unlisten;
    }).catch(() => undefined);
    await this.loadAccounts();
    if (this.destroyed) return;
    this.accountsLoading = false;
    void this.connect();
    if (this.prefill) void this.applyPrefill();
    this.timer = setInterval(()=>void this.autoRefresh(), REFRESH_MS);
  }
  ngOnDestroy():void {
    this.destroyed = true;
    this.pendingList = null;
    this.unlistenSentCopy?.();
    if (this.timer) clearInterval(this.timer);
  }
  /** Opens the compose window with the draft; the artist reads, edits and sends it as any other message. */
  private async applyPrefill():Promise<void>{
    const draft=this.prefill;
    if (!draft || this.destroyed || !this.active || this.accountsLoading || this.busy
      || this.sendConfirmationPending || this.discardConfirmationPending) return;
    if (!this.selectedId) {
      this.prefillUsed.emit();
      this.error=this.t('To write to the winner, first add a mail account.');
      return;
    }
    const allowed = await this.canLeave();
    if (this.prefill !== draft) {
      void this.applyPrefill();
      return;
    }
    this.prefillUsed.emit();
    if (!allowed) return;
    const signature=this.selected?.signature??'';
    this.composer={...blankComposer(),to:draft.to,subject:draft.subject,body:(signature?signature+'\n\n':'')+draft.body};
    this.openComposer();
  }
  ngOnChanges(changes: SimpleChanges):void {
    if ((changes['prefill'] || changes['active']) && this.prefill) void this.applyPrefill();
    if (changes['active'] && !changes['active'].firstChange && this.active) void this.autoRefresh();
    if (!changes['sync'] || !this.selectedId || this.syncAccount?.error) return;
    const stamp = inboxStamp(this.sync, this.selectedId);
    if (stamp && stamp !== this.lastStamp) {
      const previous = this.lastStamp;
      this.lastStamp = stamp;
      if (previous) void this.autoRefresh(true);
    }
  }

  private clearStatus():void{this.notice='';this.error='';}
  private fail(error:unknown):void{this.error=mailErrorText(this.language,errText(error));this.notice='';}
  private async operation(fn:()=>Promise<void>):Promise<void> {
    if(this.busy)return;
    this.busy=true;this.clearStatus();
    try { await fn(); } catch (error) { this.fail(error); } finally {
      this.busy = false;
      if (this.prefill) void this.applyPrefill();
    }
  }
  async loadAccounts():Promise<void> {
    await this.operation(async()=>{
      this.accounts=await api.mailListAccounts();
      if(!this.accounts.some(x=>x.id===this.selectedId)){
        this.selectedId=this.accounts[0]?.id??'';
        this.resetMailbox();
      }
      if(this.selectedId)await this.loadDraftsCore();
    });
  }
  async selectAccount(id:string):Promise<void>{
    if(id===this.selectedId||!(await this.canLeave()))return;
    this.selectedId=id;this.resetMailbox();
    this.accountForm=null;this.view='mail';this.drafts=[];
    if(id){
      await this.operation(()=>this.loadDraftsCore());
      await this.connect();
    }
  }
  private resetMailbox():void {
    this.closeMessage();
    this.setSearchQuery('');
    ++this.loadVersion;
    this.pendingList = null;
    this.inboxRefreshPending = false;
    this.folders = [];
    this.listing = null;
    this.selectedFolder = 'INBOX';
    this.lastStamp = inboxStamp(this.sync, this.selectedId);
    this.lastSyncAt = null;
    this.loading = this.syncing = false;
    this.listError = '';
    this.historyError = '';
  }
  private async loadDraftsCore():Promise<void>{
    this.drafts=await api.mailListDrafts(this.selectedId);
  }
  async loadDrafts():Promise<void>{
    if(!this.selectedId)return;
    await this.operation(()=>this.loadDraftsCore());
  }
  // ---- synchronisation (automatic)
  /** Load folders and the inbox: runs by itself when the section opens or the account changes. */
  async connect():Promise<void>{
    if (!this.selectedId || this.destroyed) return;
    const account=this.selectedId;
    const known=remember(account);
    // What was loaded before appears immediately; the server only confirms and updates it.
    if(known.folders.length){
      this.folders=known.folders;
      const inbox=known.folders.find(f=>f.role==='inbox')??known.folders[0];
      if(!known.folders.some(f=>f.name===this.selectedFolder))this.selectedFolder=inbox?.name??'INBOX';
      this.listing=known.lists.get(this.selectedFolder)??null;
    }
    if (!this.syncAccount || this.syncAccount.error) void api.mailSyncNow().catch(() => undefined);
    await this.updateList(known.folders.length ? this.selectedFolder : null, true);
  }
  private applyOverview(account:string,overview:MailOverview):void{
    const known=remember(account);
    known.folders=overview.folders;
    this.folders=overview.folders;
    if(overview.listing){
      this.applyRecentList(account, overview.listing);
      if (this.selectedFolder !== overview.listing.folder) {
        this.closeMessage();
        this.setSearchQuery('');
        this.selectedFolder=overview.listing.folder;
      }
    } else this.listing = null;
  }
  private applyRecentList(accountId: string, listing: MailList): void {
    const known = remember(accountId);
    this.listing = refreshRecentMail(known.lists.get(listing.folder), listing);
    known.lists.set(listing.folder, this.listing);
    if (this.searchResults?.folder === listing.folder && this.searchResults.uid_validity !== listing.uid_validity) {
      ++this.searchVersion;
      this.searchResults = null;
      this.searchError = 'mail_search_changed';
    }
  }
  /** Background refresh of the folder counters and the open list; never interrupts reading or writing. */
  async autoRefresh(inboxOnly=false):Promise<void>{
    if (!this.active || !this.selectedId || this.view !== 'mail' || this.accountForm || (inboxOnly && !this.isInbox)) return;
    if (this.syncing || this.loadingOlder) {
      this.inboxRefreshPending ||= inboxOnly;
      return;
    }
    await this.updateList(this.selectedFolder, true);
  }
  async openFolder(folder=this.selectedFolder):Promise<void>{
    if(!this.selectedId)return;
    this.view='mail';this.closeMessage();this.setSearchQuery('');this.selectedFolder=folder;
    this.listing=remember(this.selectedId).lists.get(folder)??null;
    this.historyError = '';
    this.inboxRefreshPending = false;
    await this.updateList(folder, false);
  }
  async retryList(): Promise<void> {
    if (!this.syncing && this.selectedId) await this.updateList(this.selectedFolder, true);
  }

  async loadOlder(): Promise<void> {
    if (this.searchResults) {
      await this.searchFolder(true);
      return;
    }
    const list = this.listing;
    const cursor = list?.items.at(-1);
    if (!this.selectedId || this.syncing || this.loadingOlder || !list?.has_older || !cursor) return;

    const account = this.selectedId;
    const version = this.loadVersion;
    const current = () => !this.destroyed && version === this.loadVersion && this.listing === list;
    this.olderVersion = version;
    this.historyError = '';
    try {
      const page = await api.mailListMessages(account, list.folder, {before_uid: cursor.uid, uid_validity: list.uid_validity});
      if (!current()) return;
      const updated = appendOlderMail(list, page);
      if (!updated) {
        this.historyError = 'mail_history_changed';
        return;
      }
      this.listing = updated;
      remember(account).lists.set(list.folder, updated);
    } catch (error) {
      if (current()) this.historyError = errText(error);
    } finally {
      if (this.olderVersion === version) this.olderVersion = null;
      if (!this.destroyed && version === this.loadVersion && this.inboxRefreshPending) {
        this.inboxRefreshPending = false;
        if (this.historyError !== 'mail_history_changed') void this.autoRefresh(true);
      }
    }
  }

  async reloadRecent(): Promise<void> {
    if (this.syncing || this.loadingOlder || !this.selectedId) return;
    remember(this.selectedId).lists.delete(this.selectedFolder);
    this.historyError = '';
    await this.updateList(this.selectedFolder, true);
  }

  setSearchQuery(query: string): void {
    this.query = query;
    ++this.searchVersion;
    this.searchResults = null;
    this.searchError = '';
  }

  async searchFolder(older = false): Promise<void> {
    const query = this.query.trim();
    const account = this.selectedId;
    const folder = this.selectedFolder;
    if (!account || !query || this.searching || this.view !== 'mail') return;

    const previous = older ? this.searchResults : null;
    const oldest = previous?.items.at(-1);
    if (older && (!previous?.has_older || !oldest)) return;
    const cursor = oldest && previous ? { before_uid: oldest.uid, uid_validity: previous.uid_validity } : undefined;
    const version = ++this.searchVersion;
    const current = () => !this.destroyed && version === this.searchVersion &&
      this.selectedId === account && this.selectedFolder === folder;
    this.searching = true;
    this.searchError = '';
    if (!older) {
      this.closeMessage();
      this.searchResults = null;
    }
    try {
      const recent = await api.mailSearchMessages(account, folder, query, cursor);
      if (!current()) return;
      if (previous) {
        const merged = appendOlderMail(previous, { ...recent, exists: previous.items.length + recent.exists });
        if (!merged) {
          this.searchError = 'mail_history_changed';
          return;
        }
        this.searchResults = merged;
      } else {
        this.searchResults = recent;
      }
    } catch (error) {
      if (current()) this.searchError = errText(error);
    } finally {
      this.searching = false;
    }
  }

  private async updateList(folder: string | null, overview: boolean): Promise<void> {
    this.pendingList = { accountId: this.selectedId, folder, overview, version: ++this.loadVersion };
    this.loading = !this.listing;
    this.syncing = true;
    this.listError = '';
    // At most one list request runs. Rapid folder changes replace the waiting request.
    if (this.listRequestRunning) return;
    this.listRequestRunning = true;
    try {
      while (this.pendingList) {
        const request = this.pendingList;
        this.pendingList = null;
        const current = () => !this.destroyed && request.version === this.loadVersion;
        try {
          if (request.overview) {
            const result = await api.mailOverview(request.accountId, request.folder);
            if (current()) this.applyOverview(request.accountId, result);
          } else {
            const listing = await api.mailListMessages(request.accountId, request.folder ?? 'INBOX');
            if (current()) this.applyRecentList(request.accountId, listing);
          }
          if (current()) this.lastSyncAt = new Date();
        } catch (error) {
          if (current()) this.listError = mailErrorText(this.language, errText(error));
        } finally {
          if (current()) this.loading = this.syncing = false;
        }
      }
    } finally {
      this.listRequestRunning = false;
      if (this.inboxRefreshPending) {
        this.inboxRefreshPending = false;
        void this.autoRefresh(true);
      }
    }
  }
  toggleSection(kind:'unread'|'rest'):void{this.collapsed={...this.collapsed,[kind]:!this.collapsed[kind]};}

  // ---- reading
  async read(item:MailHeader):Promise<void>{
    const accountId = this.selectedId;
    if (!accountId) return;
    const version = ++this.messageVersion;
    const current = () => !this.destroyed && version === this.messageVersion;
    // The reader opens at once with the header we already have; the body follows.
    this.message={header:{...item},reply_to:[],to_addresses:[],message_id:null,references:[],
      body:'',html:null,inline_images:[],attachment_count:0,attachments:[],preview_limited:false};
    this.messageMode = 'html';
    this.messageLoading=true;
    this.messageError = '';
    try{
      const detail=await api.mailReadMessage(accountId,item.folder,item.uid,item.uid_validity);
      if (!current()) return;
      this.message = detail;
      if (!detail.header.seen) void this.markSeen(detail.header, true);
    }catch(error){
      if (current()) this.messageError = mailErrorText(this.language,errText(error));
    } finally {
      if (current()) this.messageLoading = false;
    }
  }
  /** Opening a message marks it as read on the server and in the list, and refreshes the menu counter. */
  async markSeen(item:MailHeader,seen:boolean):Promise<void>{
    const account = this.selected;
    if (!account) return;
    const key = messageKey(item);
    const change = account.id + '/' + account.updated_at + '/' + key;
    if (this.seenChanges.has(change)) return;
    this.seenChanges.add(change);
    const currentAccount = () => !this.destroyed && this.selected?.id === account.id &&
      this.selected.updated_at === account.updated_at;
    const openHeader = () => this.message && messageKey(this.message.header) === key ? this.message.header : null;
    try{
      await api.mailSetSeen(account.id,item.folder,item.uid,item.uid_validity,seen);
      if (currentAccount()) {
        const row = remember(account.id).lists.get(item.folder)?.items.find(candidate => messageKey(candidate) === key);
        const match = this.searchResults?.items.find(candidate => messageKey(candidate) === key);
        const header = openHeader();
        if (row) row.seen = seen;
        if (match) match.seen = seen;
        if (header) header.seen = seen;
      }
      void api.mailSyncNow().catch(()=>undefined);
    } catch (error) {
      if (currentAccount() && openHeader()) this.fail(error);
    } finally {
      this.seenChanges.delete(change);
    }
  }
  closeMessage():void {
    ++this.messageVersion;
    this.message = null;
    this.messageLoading = false;
    this.messageError = '';
  }
  async openMessageLink(url: string): Promise<void> {
    try { await api.mailOpenLink(url); } catch (error) { this.fail(error); }
  }
  async saveAttachment(attachment: MailAttachment): Promise<void> {
    const account = this.selected;
    const header = this.message?.header;
    if (!account || !header || this.savingAttachment) return;
    this.savingAttachment = attachment;
    this.clearStatus();
    try {
      const destination = await save({title: this.t('Save attachment'), defaultPath: attachment.name});
      if (typeof destination !== 'string' || this.destroyed) return;
      if (this.selected?.id !== account.id || this.selected.updated_at !== account.updated_at) {
        this.fail('mail_attachment_account_changed');
        return;
      }
      await api.mailSaveAttachment({
        account_id: account.id, folder: header.folder, uid: header.uid, uid_validity: header.uid_validity,
        part: attachment.part, destination,
      });
      if (!this.destroyed) this.notice = this.t('Attachment saved.');
    } catch (error) {
      if (!this.destroyed) this.fail(error);
    } finally {
      this.savingAttachment = null;
    }
  }
  get changingSeen(): boolean {
    const account = this.selected;
    return Boolean(account && this.message &&
      this.seenChanges.has(account.id + '/' + account.updated_at + '/' + messageKey(this.message.header)));
  }
  async toggleSeen():Promise<void>{
    if (!this.message || this.messageLoading) return;
    const header = this.message.header;
    await this.markSeen(header,!header.seen);
  }

  // ---- compose (floating window)
  async startCompose():Promise<void>{
    if(!this.selectedId||!(await this.canLeave()))return;
    this.composer={...blankComposer(),body:this.selected?.signature??''};
    this.openComposer();
  }
  async reply(forward=false):Promise<void> {
    // The message clicked on: the confirmation is asynchronous and the reader may change meanwhile.
    const message=this.message;
    const accountId = this.selectedId;
    if(!this.selectedId||!message||this.messageLoading||this.messageError||!(await this.canLeave()))return;
    if (this.message !== message || this.selectedId !== accountId || this.messageLoading || this.messageError) return;
    const header=message.header;
    const fallback=/<([^<>\s]+@[^<>\s]+)>/.exec(header.from)?.[1]??header.from.trim();
    const recipient = this.currentFolder?.role === 'sent' && message.to_addresses?.length
      ? message.to_addresses.join(', ') : message.reply_to ? message.reply_to.join(', ') : fallback;
    const prefix=forward?'Fwd: ':'Re: ';
    const messageSubject=header.subject.trim();
    const subject = messageSubject.toLowerCase().startsWith(prefix.toLowerCase())
      ? messageSubject : prefix + messageSubject;
    const heading = [
      this.t('Original message'),
      header.from && this.t('From') + ': ' + header.from,
      header.date && this.t('Date') + ': ' + header.date,
      header.subject && this.t('Subject') + ': ' + header.subject,
    ].filter(Boolean).join('\n');
    const quote = forward ? message.body : message.body.split('\n').map(line=>'> '+line).join('\n');
    const signature=this.selected?.signature??'';
    const forwardedAttachments = forward ? (message.attachments ?? []).map(attachment => ({
      folder: header.folder, uid: header.uid, uid_validity: header.uid_validity,
      part: [...attachment.part], name: attachment.name,
    })) : [];
    this.composer={
      ...blankComposer(),to:forward?'':recipient,subject,
      body:(signature ? signature+'\n\n' : '') + heading + '\n\n' + quote,
      forwardedAttachments,
      inReplyTo: forward ? null : message.message_id ?? null,
      references: forward ? [] : [...(message.references ?? [])],
      sourcePreviewLimited: message.preview_limited,
    };
    this.openComposer();
  }
  async openDraft(draft:MailDraft):Promise<void>{
    if(!(await this.canLeave()))return;
    this.composer={id:draft.id,revision:draft.revision,to:draft.to,
      cc:draft.cc,bcc:draft.bcc,subject:draft.subject,body:draft.body,attachments:[...(draft.attachments??[])],
      forwardedAttachments: (draft.forwarded_attachments ?? []).map(attachment => ({...attachment, part: [...attachment.part]})),
      inReplyTo: draft.in_reply_to ?? null, references: [...(draft.references ?? [])],
      sourcePreviewLimited: draft.source_preview_limited ?? false,
      deliveryUncertain:draft.delivery_uncertain};
    this.openComposer();
  }
  private openComposer():void{
    this.originalComposer=JSON.stringify(this.composer);
    this.showCc=Boolean(this.composer.cc);this.showBcc=Boolean(this.composer.bcc);
    this.composeOpen=true;this.composeMode='normal';this.sendError='';this.clearStatus();
  }
  /** Close the window; unsaved changes are confirmed first. */
  async closeCompose():Promise<void>{
    if(!(await this.canLeave()))return;
    this.composeOpen=false;this.composer=blankComposer();this.originalComposer=JSON.stringify(this.composer);
  }
  minimizeCompose():void{this.composeMode=this.composeMode==='minimized'?'normal':'minimized';}
  expandCompose():void{this.composeMode=this.composeMode==='expanded'?'normal':'expanded';}
  /** True when nothing unsaved would be lost, or the person agrees to discard it. Always await it. */
  private async canLeave():Promise<boolean>{
    return await this.confirmDiscard(this.t('Discard unsaved changes to this message?'), this.hasUnsavedComposer);
  }
  /** Consent is scoped to this editor/account, not to changes made while the native dialog is open. */
  private async confirmDiscard(message:string, ask=true):Promise<boolean>{
    if(this.destroyed||this.busy||this.discardConfirmationPending||this.sendConfirmationPending)return false;
    if(!ask)return true;
    const account=this.selectedId, composer=this.composer, opened=this.composeOpen;
    const snapshot=JSON.stringify(composer);
    this.discardConfirmationPending=true;
    try{
      if(!(await confirmed(message)))return false;
      return !this.destroyed&&!this.busy&&this.selectedId===account&&this.composer===composer&&
        this.composeOpen===opened&&JSON.stringify(this.composer)===snapshot;
    }finally{this.discardConfirmationPending=false;}
  }
  // ---- views
  showMail():void{
    this.view='mail';this.accountForm=null;this.clearStatus();
    void this.autoRefresh();
  }
  showDrafts():void{
    if(!this.selectedId)return;
    this.view='drafts';this.closeMessage();this.clearStatus();
    void this.loadDrafts();
  }
  toggleSettings():void{
    if(this.view==='settings'){this.showMail();return;}
    this.view='settings';this.accountForm=null;this.clearStatus();
  }
  // ---- accounts and settings
  editAccount(account?:MailAccount):void {
    const copy=account??freshAccount();
    this.accountForm={...copy,imap_password:'',smtp_password:''};
    this.view='settings';this.clearStatus();
  }
  cancelAccount():void{this.accountForm=null;}
  async saveAccount():Promise<void>{
    if(!this.accountForm)return;
    let saved=false;
    await this.operation(async()=>{
      const account=await api.mailSaveAccount(this.accountForm!);
      this.accountForm!.imap_password='';
      this.accountForm!.smtp_password='';
      this.accountForm=null;
      this.accounts=await api.mailListAccounts();
      this.selectedId=account.id;
      mailMemory.delete(account.id);
      this.resetMailbox();
      await this.loadDraftsCore();
      this.notice=this.t('Account saved. Password is stored in the system keychain.');
      saved=true;
    });
    if(saved){this.view='mail';await this.connect();}
  }
  async removeAccount(account:MailAccount):Promise<void>{
    if(!(await confirmed(this.t('Remove this account and its local drafts? Remote mail will not be deleted.'))))return;
    await this.operation(async()=>{
      await api.mailRemoveAccount(account.id);
      mailMemory.delete(account.id);
      this.accounts=await api.mailListAccounts();
      this.selectedId=this.accounts[0]?.id??'';
      this.accountForm=null;this.drafts=[];
      this.resetMailbox();
      this.composeOpen = false;
      this.composer = blankComposer();
      this.delivery = null;
      if(this.selectedId)await this.loadDraftsCore();
      this.notice=this.t('Account removed.');
    });
    void api.mailSyncNow().catch(()=>undefined);
    if(this.selectedId)await this.connect();
  }
  async testAccount(account:MailAccount):Promise<void>{
    await this.operation(async()=>{
      const checked=await api.mailTestAccount(account.id);
      const imap = checked.imap_error
        ? this.t('Incoming mail (IMAP)') + ' · ' + mailErrorText(this.language, checked.imap_error)
        : this.t('IMAP connection successful:') + ' ' + checked.folders + ' ' + this.t('folders');
      const smtp = checked.smtp_error
        ? this.t('Outgoing mail (SMTP)') + ' · ' + mailErrorText(this.language, checked.smtp_error)
        : this.t('SMTP login successful.');
      if (checked.ok) this.notice = imap + '\n' + smtp;
      else this.error = imap + '\n' + smtp;
    });
  }
  setNotifications(on:boolean):void{this.notifications=on;this.notificationsChange.emit(on);}

  // ---- compose actions
  attachmentName(path:string):string { return path.split(/[\\/]/).pop()??path; }
  async addAttachments(droppedPaths?: string[]):Promise<void>{
    if(this.busy)return;
    const composer = this.composer;
    try{
      const selection=droppedPaths ?? await open({multiple:true,title:this.t('Choose attachments (max 5 files)')});
      if (this.destroyed || this.busy || this.composer !== composer) return;
      const paths=typeof selection==='string'?[selection]:Array.isArray(selection)?selection:[];
      const merged=[...new Set([...this.composer.attachments,...paths])];
      if(merged.length+(this.composer.forwardedAttachments?.length??0)>5){this.error=this.t('You can attach up to five files.');return;}
      this.composer.attachments=merged;
      this.error='';
    }catch(error){this.fail(error);}
  }
  removeAttachment(path:string):void{
    this.composer.attachments=this.composer.attachments.filter(p=>p!==path);
  }
  removeForwardedAttachment(index: number): void {
    this.composer.forwardedAttachments = this.composer.forwardedAttachments?.filter((_, position) => position !== index) ?? [];
  }
  async saveDraft():Promise<void>{
    if(!this.selectedId)return;
    await this.operation(async()=>{
      const saved = await this.persistComposer(this.selectedId, this.composer);
      this.adoptSavedDraft(saved);
      this.sendError = '';
      this.notice=this.t('Local draft saved.');
    });
  }

  private persistComposer(accountId: string, composer: Composer): Promise<MailDraft> {
    const input: MailDraftInput = {
      id: composer.id, revision: composer.revision, account_id: accountId,
      to: composer.to, cc: composer.cc, bcc: composer.bcc, subject: composer.subject,
      body: composer.body, attachments: [...composer.attachments],
      forwarded_attachments: (composer.forwardedAttachments ?? []).map(attachment => ({...attachment, part: [...attachment.part]})),
      in_reply_to: composer.inReplyTo ?? null, references: [...(composer.references ?? [])],
      source_preview_limited: composer.sourcePreviewLimited ?? false,
    };
    return api.mailSaveDraft(input);
  }

  private adoptSavedDraft(draft: MailDraft): void {
    this.composer.id = draft.id;
    this.composer.revision = draft.revision;
    this.composer.deliveryUncertain = draft.delivery_uncertain;
    this.originalComposer = JSON.stringify(this.composer);
    this.drafts = [draft, ...this.drafts.filter(item => item.id !== draft.id)];
  }

  private async recoverSendDraft(saved: MailDraft, editor: Composer): Promise<void> {
    const current = () => !this.destroyed && this.selectedId === saved.account_id && this.composer === editor;
    try {
      const drafts = await api.mailListDrafts(saved.account_id);
      if (!current()) return;
      this.drafts = drafts;
      const draft = drafts.find(item => item.id === saved.id);
      if (!draft) {
        // The submission may have succeeded before the IPC result was lost.
        editor.id = null;
        editor.revision = null;
        editor.deliveryUncertain = true;
      } else if (draft.to === editor.to && draft.cc === editor.cc && draft.bcc === editor.bcc
          && draft.subject === editor.subject && draft.body === editor.body
          && JSON.stringify(draft.attachments) === JSON.stringify(editor.attachments)
          && JSON.stringify(draft.forwarded_attachments ?? []) === JSON.stringify(editor.forwardedAttachments ?? [])
          && (draft.in_reply_to ?? null) === (editor.inReplyTo ?? null)
          && JSON.stringify(draft.references ?? []) === JSON.stringify(editor.references ?? [])
          && (draft.source_preview_limited ?? false) === (editor.sourcePreviewLimited ?? false)) {
        this.adoptSavedDraft(draft);
      } else {
        this.sendError = mailErrorText(this.language, 'mail_draft_conflict');
      }
    } catch {
      if (current()) editor.deliveryUncertain = true;
    }
  }
  async removeDraft(draft:MailDraft):Promise<void>{
    const account=this.selectedId;
    if(!account||draft.account_id!==account)return;
    const composer=this.composer, snapshot=JSON.stringify(composer);
    if(!(await this.confirmDiscard(this.t('Delete the selected local draft?'))))return;
    if(this.selectedId!==account)return;
    await this.operation(async()=>{
      await api.mailRemoveDraft(account,draft.id,draft.revision);
      if(this.destroyed||this.selectedId!==account)return;
      this.drafts=this.drafts.filter(d=>d.id!==draft.id);
      if(this.composer.id===draft.id&&this.composer.revision===draft.revision){
        if(this.composer===composer&&JSON.stringify(this.composer)===snapshot){
          this.composer=blankComposer();this.originalComposer=JSON.stringify(this.composer);this.composeOpen=false;
        }else{
          // The persisted draft was deleted, but new edits must be saveable as a new draft.
          this.composer={...this.composer,id:null,revision:null};
        }
      }
      this.notice=this.t('Draft deleted.');
    });
  }
  /** Throw the open message away (and its saved draft, if any). */
  async discardCompose():Promise<void>{
    const draft=this.composer.id?this.drafts.find(d=>d.id===this.composer.id):undefined;
    if(draft){await this.removeDraft(draft);return;}
    if(!(await this.canLeave()))return;
    this.composeOpen=false;this.composer=blankComposer();this.originalComposer=JSON.stringify(this.composer);
  }
  async send():Promise<void>{
    if(this.destroyed||this.busy||this.sendConfirmationPending||this.discardConfirmationPending||!this.selectedId)return;
    const accountId=this.selectedId;
    const accountVersion=this.selected?.updated_at;
    const editor = this.composer;
    const current={
      ...editor,
      attachments:[...editor.attachments],
      ...(editor.forwardedAttachments && {forwardedAttachments: editor.forwardedAttachments.map(item => ({...item,part:[...item.part]}))}),
      ...(editor.references && {references: [...editor.references]}),
    };
    const snapshot=JSON.stringify(current);
    const sameEditor = () => !this.destroyed && this.selectedId === accountId &&
      this.selected?.updated_at === accountVersion && this.composer === editor;
    const unchanged = () => sameEditor() && JSON.stringify(editor) === snapshot;
    this.sendConfirmationPending=true;
    try{
      const approved = current.deliveryUncertain
        ? await confirmed(this.t('Check Sent for the previous delivery before sending this message again. Send again?'))
        : await confirmed(this.t('Send this email now? This action cannot be undone.'));
      if (!approved) return;
      // Never send a different account or message than the one awaiting confirmation.
      if(this.busy||!unchanged())return;
      await this.operation(async()=>{
        this.sendError = '';
        this.sending = true;
        let savedDraft = null;
        try {
          // Persist the approved message before any SMTP submission, so a stopped app can recover it.
          const saved = await this.persistComposer(accountId, current);
          if (!unchanged()) return;
          this.adoptSavedDraft(saved);
          if (saved.delivery_uncertain && !current.deliveryUncertain) {
            this.sendError = this.t('Verify the previous delivery in Sent before sending again.');
            return;
          }
          const sentSnapshot = JSON.stringify(editor);
          const requestId = crypto.randomUUID();
          this.delivery = { requestId, accepted: false, copy: 'pending', draftCleanupFailed: false };
          const delivery = this.delivery;
          savedDraft = saved;
          const result=await api.mailSend({
            account_id:accountId,draft_id:saved.id,draft_revision:saved.revision,
            request_id:requestId,confirm:true,confirm_uncertain:!!current.deliveryUncertain
          });
          // A fast archive response can arrive before the send IPC response.
          if (result.sent_copy !== 'pending') delivery.copy = result.sent_copy;
          delivery.accepted = true;
          delivery.draftCleanupFailed = result.draft_cleanup_failed;
          if (delivery.copy !== 'pending' && this.currentFolder?.role === 'sent') void this.autoRefresh();
          if (sameEditor()) {
            if (JSON.stringify(editor) === sentSnapshot) {
              this.composer=blankComposer();this.originalComposer=JSON.stringify(this.composer);
              this.composeOpen=false;
            } else {
              editor.id = null;
              editor.revision = null;
              editor.deliveryUncertain = false;
            }
          }
          if (result.draft_cleanup_failed) {
            if (this.selectedId === accountId) await this.loadDraftsCore().catch(() => undefined);
          } else {
            this.drafts = this.drafts.filter(draft => draft.id !== saved.id);
          }
        } catch (error) {
          this.delivery = null;
          this.sendError = mailErrorText(this.language,errText(error));
          if (savedDraft) await this.recoverSendDraft(savedDraft, editor);
        } finally {
          this.sending = false;
        }
      });
    } finally {
      this.sendConfirmationPending=false;
      if (this.prefill) void this.applyPrefill();
    }
  }
}
