import type { GalleryChoice } from './auction-gallery-selector.component';
import { parsePublishedGallery, type PublishedGallery } from './auction-published-gallery';
import { isLocalGalleryImageId } from './auction-gallery';
/**
 * Shared state of the optional Auctions connection: sign-in status, selected artist profile, the operation
 * manager over the native transport, and the journal of unconfirmed publications.
 * Every figure comes from the server; nothing here computes leaders, minimums or results.
 */
import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { invoke } from '@tauri-apps/api/core';
import { parseAuction, parseTenants, type ArtistTenant, type AuctionSummary } from './auction-contract';
import { clearAuctionCache, readAuctionCache, saveAuctionCache, type AuctionCache } from './auction-cache';
import { parseBidSnapshot, type BidSnapshot } from './auction-bid-snapshot';
import { createArtistV1Transport } from './auction-http-transport';
import { createAuctionManager, type AuctionManager, type PublicationOutcome } from './auction-manager';
import { createNativeConnection, parseTestCapability, type ConnectionStatus, type NativeConnection } from './auction-native';
import { MAX_AUCTION_GALLERY, publicationChannel, preparePreview, publicArtworkFrom, type AuctionDestination, type AuctionDraft } from './auction-preview';
import { dropPublication, loadPublications, newIdempotencyKey, recordPublication, type KeyValueStore,
  type PendingPublication } from './auction-publications';
import { clearAuctionChange, clearUnboundGalleryChange, isAccountBoundChange, readAuctionChange, saveAuctionChange, requirePendingGalleryAccount, type PendingAuctionChange } from './auction-change-journal';
import type { SiteCertificate } from './models';
import { advertisedAuctionCurrencies, type AuctionCurrency } from './auction-currency';
import { auctionVideoUrl } from './auction-public-details';
import { parseDeliverySnapshot } from './auction-public-details';
import { parsePublicTranslationSnapshot } from './auction-translations';
import { parseAuctionAnalytics, type AnalyticsDays } from './auction-analytics';
import { parseTelegramLink, parseTelegramStatus, type TelegramLink, type TelegramStatus } from './auction-telegram';

const OFFLINE: ConnectionStatus = { available: false, signedIn: false, expiresInSeconds: null, development: false, signingIn: false };

@Injectable({ providedIn: 'root' })
export class AuctionOnlineService {
  private readonly native: NativeConnection = createNativeConnection((command, args) => invoke(command, args));
  readonly manager: AuctionManager;
  status: ConnectionStatus = OFFLINE;
  tenants: ArtistTenant[] = [];
  tenantId: string | null = null;
  /** null until the server confirms the signed-in account's test-auction permission. */
  testCapability: boolean | null = null;
  publicationCurrencies: AuctionCurrency[] = ['EUR'];
  readonly testCapabilityChanges = new Subject<void>();
  publications: PendingPublication[] = [];
  pendingChange: PendingAuctionChange | null = null;
  cache: AuctionCache | null = null;
  siteCertificates: SiteCertificate[] = [];
  siteCertificateError = '';
  private started = false;
  private offlineMode = false;
  sessionRevision = 0;
  readonly sessionChanges = new Subject<void>();
  private clearPermissions(): void {
    this.tenants = []; this.tenantId = null; this.testCapability = null; this.publicationCurrencies = ['EUR'];
  }
  private invalidateSession(): void { this.sessionRevision++; this.clearPermissions(); this.sessionChanges.next(); }
  private checking = false;
  private syncingBids = false;
  private syncingCertificates = false;

  constructor() {
    const transport = createArtistV1Transport(this.native.port, () => this.tenantId);
    this.manager = createAuctionManager(transport, () => typeof navigator === 'undefined' || navigator.onLine);
    const store = this.store;
    this.publications = store ? loadPublications(store) : [];
    this.pendingChange = store ? readAuctionChange(store) : null;
    this.cache = store ? readAuctionCache(store) : null;
  }

  /** Keep the last verified view and check automatically while the app is open. */
  initialize(): void {
    if (this.started) return;
    this.started = true;
    void this.loadLocalSiteCertificates();
    void this.checkOnline();
    setInterval(() => void this.checkOnline(), 60_000);
    if (typeof window !== 'undefined') window.addEventListener('online', () => void this.checkOnline());
  }

  private async checkOnline(): Promise<void> {
    if (this.checking || this.offlineMode || this.status.signingIn) return;
    this.checking = true;
    try {
      await this.refreshStatus();
      if (!this.status.signedIn) return;
      await this.loadTenants();
      if (this.tenantId) await this.loadAuctions();
      void this.syncSiteCertificates();
    } catch { /* Offline or unavailable: retain the dated snapshot, not permissions. */ }
    finally { this.checking = false; }
  }

  private get store(): KeyValueStore | null {
    try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
  }

  get selectedTenant(): ArtistTenant | null { return this.tenants.find(t => t.id === this.tenantId) ?? null; }
  get canPublish(): boolean { return this.status.signedIn && this.selectedTenant?.canPublish === true; }
  get canPublishPersonalSite(): boolean { return this.canPublish && !!this.selectedTenant?.personalSite; }
  get canPublishSiteCertificates(): boolean { return this.canPublishPersonalSite && this.selectedTenant?.personalSite?.slug === 'mirko-lancerotto'; }

  async refreshStatus(): Promise<ConnectionStatus> {
    if (this.offlineMode || this.status.signingIn) return this.status;
    const revision = this.sessionRevision;
    const status = await this.native.status();
    if (revision !== this.sessionRevision || this.offlineMode) return this.status;
    const changed = status.signedIn !== this.status.signedIn;
    this.status = status;
    if (changed) this.invalidateSession();
    else if (!status.signedIn) this.clearPermissions();
    this.sessionChanges.next();
    return this.status;
  }

  async signIn(): Promise<void> {
    if (this.status.signingIn || this.status.signedIn) return;
    this.offlineMode = false;
    this.status = { ...this.status, signedIn: false, signingIn: true };
    this.invalidateSession();
    const revision = this.sessionRevision;
    try {
      const status = await this.native.signIn();
      if (revision !== this.sessionRevision) return;
      this.status = status;
    } finally {
      if (revision === this.sessionRevision) {
        if (this.status.signingIn) this.status = { ...this.status, signingIn: false };
        this.sessionChanges.next();
      }
    }
    if (revision === this.sessionRevision && this.status.signedIn) await this.loadTenants();
    if (revision === this.sessionRevision && this.status.signedIn) void this.syncSiteCertificates();
  }

  async signOut(): Promise<void> {
    this.offlineMode = true;
    this.status = { ...this.status, signedIn: false, signingIn: false, expiresInSeconds: null };
    this.invalidateSession();
    const revision = this.sessionRevision;
    const status = await this.native.signOut();
    if (revision === this.sessionRevision) this.status = { ...status, signedIn: false, signingIn: false };
    this.sessionChanges.next();
  }

  async openManagement(): Promise<void> { await this.native.openManagement(); }
  async openSharing(auction:AuctionSummary):Promise<void> {
    if (!this.canPublish || auction.tenantId!==this.tenantId) throw new Error('tenant_changed');
    await this.native.openSharing(auction.auctionId);
  }

  async accountSessionContext(tenant:string, revision:number):Promise<{nativeRevision:number;accountBinding:string}> {
    const native=await invoke<unknown>('auction_gallery_session');
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.status.signedIn) throw new Error('sign_in_required');
    if (!native || typeof native!=='object' || Array.isArray(native)) throw new Error('invalid_response');
    const value=native as Record<string,unknown>, n=value['revision'], binding=value['accountBinding'];
    if (typeof n!=='number' || !Number.isSafeInteger(n) || n<0 || typeof binding!=='string' || !/^[a-f0-9]{64}$/.test(binding)) throw new Error('invalid_response');
    return {nativeRevision:n,accountBinding:binding};
  }
  async gallerySessionContext(tenant:string, revision:number):Promise<{nativeRevision:number;accountBinding:string}> {
    const context=await this.accountSessionContext(tenant,revision);
    if (!this.canPublish) throw new Error('sign_in_required');
    return context;
  }

  async publishedGallery(auctionId:string):Promise<PublishedGallery & {nativeRevision:number;accountBinding:string}> {
    const tenant=this.tenantId, revision=this.sessionRevision;
    if (!tenant || !this.canPublish) throw new Error('sign_in_required');
    const context=await this.gallerySessionContext(tenant,revision);
    const response=await this.native.port({method:'GET',path:`/api/artist/auctions/${auctionId}/gallery`,headers:{Accept:'application/json'},expectedSessionRevision:context.nativeRevision,expectedAccountBinding:context.accountBinding});
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.canPublish) throw new Error('sign_in_required');
    if (response.status===401) throw new Error('sign_in_required');
    if (response.status!==200) throw new Error('service_unavailable');
    return {...parsePublishedGallery(response.body,auctionId),...context};
  }

  async setAuctionVideo(auction:AuctionSummary, input:string):Promise<string|null> {
    const tenant=this.tenantId, revision=this.sessionRevision;
    if (!tenant || tenant!==auction.tenantId || !this.canPublish) throw new Error('tenant_changed');
    const videoUrl=auctionVideoUrl(input);
    const context=await this.gallerySessionContext(tenant,revision);
    const response=await this.native.port({method:'POST',path:`/api/artist/auctions/${auction.auctionId}/video`,
      headers:{Accept:'application/json','Content-Type':'application/json','Idempotency-Key':newIdempotencyKey()},
      body:JSON.stringify({videoUrl}), expectedSessionRevision:context.nativeRevision, expectedAccountBinding:context.accountBinding});
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.canPublish) throw new Error('sign_in_required');
    if (response.status===401) throw new Error('sign_in_required');
    if (response.status!==200) {
      const body=response.body as Record<string,unknown> | null;
      throw new Error(typeof body?.['error']==='string' ? body['error'] as string : 'service_unavailable');
    }
    const value=response.body as Record<string,unknown> | null;
    const video=value?.['video'] as Record<string,unknown> | null;
    if (value?.['auctionId']!==auction.auctionId || (videoUrl === null ? video!==null : video?.['url']!==videoUrl)) throw new Error('change_unconfirmed');
    return videoUrl;
  }

  async publicAuctionDetails(auctionId:string) {
    const tenant=this.tenantId, revision=this.sessionRevision;
    if (!tenant || !this.canPublish) throw new Error('sign_in_required');
    const context=await this.gallerySessionContext(tenant,revision);
    const response=await this.native.port({method:'GET',path:`/api/artist/auctions/${auctionId}`,headers:{Accept:'application/json'},
      expectedSessionRevision:context.nativeRevision,expectedAccountBinding:context.accountBinding});
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.canPublish) throw new Error('sign_in_required');
    if (response.status===401) throw new Error('sign_in_required');
    if (response.status!==200 || !response.body || typeof response.body!=='object' || Array.isArray(response.body)) throw new Error('service_unavailable');
    const raw=(response.body as Record<string,unknown>)['auction'];
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw new Error('invalid_response');
    const fields=raw as Record<string,unknown>, auction=parseAuction(fields);
    if (auction.auctionId!==auctionId || auction.tenantId!==tenant) throw new Error('invalid_response');
    return {auction, delivery:parseDeliverySnapshot(fields['delivery']), translations:parsePublicTranslationSnapshot(fields),...context};
  }

  async auctionAnalytics(auction:AuctionSummary, days:AnalyticsDays) {
    const tenant=this.tenantId, revision=this.sessionRevision;
    if (!tenant || tenant!==auction.tenantId || !this.canPublish || auction.test || ![7,30,90].includes(days)) throw new Error('tenant_changed');
    const context=await this.gallerySessionContext(tenant,revision);
    const response=await this.native.port({method:'GET',path:`/api/artist/auctions/${auction.auctionId}/analytics?days=${days}`,
      headers:{Accept:'application/json'},expectedSessionRevision:context.nativeRevision,expectedAccountBinding:context.accountBinding});
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.canPublish) throw new Error('sign_in_required');
    if (response.status===401) throw new Error('sign_in_required');
    if (response.status!==200) throw new Error('service_unavailable');
    return parseAuctionAnalytics(response.body,days);
  }

  private async telegramRequest(action:'status'|'link'|'confirm'|'disconnect', confirmationId?:string):Promise<unknown> {
    const tenant=this.tenantId, revision=this.sessionRevision;
    if (!tenant || !this.canPublish) throw new Error('sign_in_required');
    if (action==='confirm' && (!confirmationId || !/^[A-Za-z0-9_-]{32}$/.test(confirmationId))) throw new Error('invalid_response');
    const context=await this.gallerySessionContext(tenant,revision);
    const method=action==='status' ? 'GET' : 'POST';
    const response=await this.native.port({method,path:`/api/artist/telegram${action==='status' ? '' : '/'+action}`,
      headers:method==='GET' ? {Accept:'application/json'} : {Accept:'application/json','Content-Type':'application/json','Idempotency-Key':newIdempotencyKey()},
      ...(method==='POST' ? {body:JSON.stringify(action==='confirm' ? {confirmationId} : {})} : {}),
      expectedSessionRevision:context.nativeRevision,expectedAccountBinding:context.accountBinding});
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.canPublish) throw new Error('sign_in_required');
    if (response.status===401) throw new Error('sign_in_required');
    if (response.status!==200) {
      const body=response.body as Record<string,unknown> | null, error=body?.['error'];
      throw new Error(typeof error==='string' && /^[a-z_]{3,64}$/.test(error) ? error : 'service_unavailable');
    }
    return response.body;
  }
  async telegramStatus():Promise<TelegramStatus> {return parseTelegramStatus(await this.telegramRequest('status'));}
  async startTelegramLink():Promise<TelegramLink> {return parseTelegramLink(await this.telegramRequest('link'));}
  async confirmTelegramLink(id:string):Promise<TelegramStatus> {
    const status=parseTelegramStatus(await this.telegramRequest('confirm',id));
    if (!status.linked || status.pending) throw new Error('invalid_response');
    return status;
  }
  async disconnectTelegram():Promise<TelegramStatus> {
    const status=parseTelegramStatus(await this.telegramRequest('disconnect'));
    if (status.linked || status.pending) throw new Error('invalid_response');
    return status;
  }
  async openTelegram(link:TelegramLink):Promise<void> {
    if (link.expiresAt<=Date.now()) throw new Error('telegram_link_unavailable');
    parseTelegramLink(link);
    await this.native.openTelegram(link.url);
  }

  async publishedImage(auctionId:string,imageId:string,nativeRevision:number,accountBinding:string):Promise<string> {
    const tenant=this.tenantId, revision=this.sessionRevision;
    if (!tenant || !this.canPublish) throw new Error('sign_in_required');
    const value=await invoke<unknown>('auction_published_image',{auctionId,imageId,expectedSessionRevision:nativeRevision,expectedAccountBinding:accountBinding});
    if (revision!==this.sessionRevision || tenant!==this.tenantId || !this.canPublish) throw new Error('sign_in_required');
    if (typeof value!=='string' || !/^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(value)) throw new Error('invalid_response');
    return value;
  }

  async refreshTestCapability(): Promise<boolean> {
    if (!this.status.signedIn || this.offlineMode) throw new Error('sign_in_required');
    const revision = this.sessionRevision;
    this.testCapability = null;
    this.publicationCurrencies = ['EUR'];
    const response = await this.native.port({ method:'GET', path:'/api/artist/test-capability', headers:{ Accept:'application/json' } });
    const allowed = parseTestCapability(response);
    if (!this.status.signedIn || revision !== this.sessionRevision) throw new Error('sign_in_required');
    this.testCapability = allowed;
    this.publicationCurrencies = advertisedAuctionCurrencies((response.body as Record<string, unknown>)['currencies']);
    this.testCapabilityChanges.next();
    return allowed;
  }

  siteCertificate(id:string):SiteCertificate|null { return this.siteCertificates.find(c=>c.certificateId===id) ?? null; }

  async loadLocalSiteCertificates():Promise<void> {
    try { this.siteCertificates=await invoke<SiteCertificate[]>('site_certificate_list'); }
    catch { /* Existing certificates and archive remain usable without online state. */ }
  }

  async queueSiteCertificate(id:string):Promise<void> {
    const tenantId=this.tenantId;
    if(!this.canPublishSiteCertificates || !tenantId) throw new Error('tenant_access_denied');
    await invoke('site_certificate_prepare',{certificateId:id,tenantId});
    await this.loadLocalSiteCertificates();
    await this.syncSiteCertificates();
  }

  async syncSiteCertificates():Promise<void> {
    if(this.syncingCertificates || !this.canPublishSiteCertificates || !this.tenantId)return;
    const tenantId=this.tenantId;this.syncingCertificates=true;
    try {
      let records=await invoke<SiteCertificate[]>('site_certificate_list');
      if(this.tenantId!==tenantId)return;
      this.siteCertificates=records;
      for(const certificate of records.filter(c=>c.state==='pending' && c.tenantId===tenantId)) {
        if(!this.canPublishSiteCertificates || this.tenantId!==tenantId)break;
        try { await invoke('site_certificate_publish',{certificateId:certificate.certificateId}); this.siteCertificateError=''; }
        catch(error) { this.siteCertificateError=typeof error==='string'?error:'certificate_service_unavailable'; break; }
      }
      records=await invoke<SiteCertificate[]>('site_certificate_list');
      if(this.tenantId===tenantId)this.siteCertificates=records;
    } catch { this.siteCertificateError='certificate_service_unavailable'; }
    finally { this.syncingCertificates=false; }
  }

  async loadTenants(): Promise<ArtistTenant[]> {
    if (!this.status.signedIn || this.offlineMode) throw new Error('sign_in_required');
    const revision = this.sessionRevision;
    try {
      const response = await this.native.port({ method: 'GET', path: '/api/artist/tenants', headers: { Accept: 'application/json' } });
      if (revision !== this.sessionRevision || !this.status.signedIn) throw new Error('sign_in_required');
      if (response.status === 401) { await this.refreshStatus(); throw new Error('sign_in_required'); }
      if (response.status !== 200) throw new Error('service_unavailable');
      this.tenants = parseTenants(response.body);
    } catch (error) {
      if (revision === this.sessionRevision) this.clearPermissions();
      throw error;
    }
    if (this.cache && !this.tenants.some(t => t.id === this.cache!.tenantId)) {
      const store = this.store; if (store) clearAuctionCache(store);
      this.cache = null;
    }
    if (!this.tenants.some(t => t.id === this.tenantId)) this.tenantId = this.tenants[0]?.id ?? null;
    try { await this.refreshTestCapability(); } catch { /* Normal auctions stay available; test permission remains unknown. */ }
    return this.tenants;
  }

  async loadAuctions(): Promise<AuctionSummary[]> {
    const tenantId = this.tenantId, revision=this.sessionRevision;
    if (!tenantId || !this.status.signedIn) throw new Error('sign_in_required');
    const auctions = await this.manager.loadAuctions();
    if (revision!==this.sessionRevision || this.tenantId !== tenantId || !this.status.signedIn || auctions.some(a => a.tenantId !== tenantId))
      throw new Error('tenant_changed');
    const store = this.store;
    try { this.cache = store ? saveAuctionCache(store, tenantId, auctions) : { tenantId, checkedAt:new Date().toISOString(), auctions }; }
    catch { this.cache = { tenantId, checkedAt:new Date().toISOString(), auctions }; }
    void this.syncBidSnapshots(tenantId,auctions,revision);
    return auctions;
  }

  async savedBids(tenantId:string,auctionId:string):Promise<BidSnapshot|null> {
    return parseBidSnapshot(await invoke('auction_bid_snapshot_get',{tenantId,auctionId}),tenantId,auctionId);
  }

  private async syncBidSnapshots(tenantId:string,auctions:AuctionSummary[],revision:number):Promise<void> {
    if (this.syncingBids) return;
    this.syncingBids=true;
    try {
      // Sequential requests keep background checks gentle on the service.
      for (const auction of auctions) {
        if (revision!==this.sessionRevision || !this.status.signedIn || this.tenantId!==tenantId) break;
        let saved:BidSnapshot|null=null;
        try { saved=await this.savedBids(tenantId,auction.auctionId); } catch { /* re-fetch malformed local cache */ }
        if (revision!==this.sessionRevision || !this.status.signedIn || this.tenantId!==tenantId) break;
        if (saved && saved.auctionVersion>=auction.version) continue;
        try {
          const bids=await this.manager.loadBids(auction.auctionId);
          const current=this.cache?.tenantId===tenantId && this.cache.auctions.find(a=>a.auctionId===auction.auctionId);
          if (revision!==this.sessionRevision || !this.status.signedIn || this.tenantId!==tenantId || !current || current.version!==auction.version) continue;
          await invoke('auction_bid_snapshot_save',{tenantId,auctionId:auction.auctionId,auctionVersion:auction.version,bids});
        } catch { /* A failed check never replaces the previous verified copy. */ }
      }
    } finally { this.syncingBids=false; }
  }

  /**
   * Freezes the reviewed draft into the exact request, journals it, then sends it. The journal entry is kept
   * until the server list shows the auction, so a later retry (even after a restart) reuses key and body.
   */
  async publish(draft: AuctionDraft, title: string, artwork: Parameters<typeof publicArtworkFrom>[0],
    target: { destination: AuctionDestination; siteSlug: string | null }, galleryIds: readonly GalleryChoice[] = [],
    titleEn: string | null = null): Promise<PublicationOutcome> {
    const tenantId = this.tenantId;
    if (!this.canPublish || !tenantId) throw new Error('tenant_not_selected');
    if (draft.test === true || (draft.currency ?? 'EUR') !== 'EUR') {
      const testAllowed = await this.refreshTestCapability();
      if (draft.test === true && !testAllowed) throw new Error('test_auction_not_authorized');
      if (!this.publicationCurrencies.includes(draft.currency ?? 'EUR')) throw new Error('auction_currency_unavailable');
    }
    if (!this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    const grantedSite = this.selectedTenant?.personalSite?.slug ?? null;
    // The target must be explicit, including the reviewed site capability for Auctions-only.
    const personalSite = publicationChannel(target, grantedSite);
    const identity = await this.native.artworkIdentity(draft.artworkId);
    if (!this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    // Gestionale Opere: a main image is required. It is uploaded first (re-encoded natively, staged 24 hours);
    // the publication then names it, and a retry of the same publication reuses the same request.
    const main = await this.uploadCover(draft.artworkId, tenantId);
    const gallery = await this.uploadGallery(draft.artworkId, galleryIds, tenantId, main);
    // Do not publish under a different profile or capability if it changed while the image was uploaded.
    if (!this.canPublish || this.tenantId !== tenantId || (this.selectedTenant?.personalSite?.slug ?? null) !== grantedSite)
      throw new Error('tenant_changed');
    const prepared = preparePreview(draft, tenantId, newIdempotencyKey(), Date.now(),
      { mainImageId: main, galleryImageIds: gallery, artwork: publicArtworkFrom(artwork), titleEn }, personalSite, identity);
    return this.send({ artworkId: draft.artworkId, tenantId, title, prepared, operation: null });
  }

  async uploadCover(artworkId: string, tenantId: string, expectedDigest?: string, context?:{nativeRevision:number;accountBinding:string}): Promise<string> {
    const revision=this.sessionRevision;
    if (!this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    const upload = await this.native.uploadArtworkImage(artworkId, expectedDigest, context);
    if (revision !== this.sessionRevision || !this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    if (upload.status === 401) { await this.refreshStatus(); throw new Error('sign_in_required'); }
    if (!upload.imageId) throw new Error(upload.error ?? 'image_upload_failed');
    if (!this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    return upload.imageId;
  }

  /** Stage exactly the local gallery chosen for review, excluding duplicate image bytes. */
  async uploadGallery(artworkId:string, ids:readonly GalleryChoice[], tenantId:string, mainId?:string,
    existingContext?:{nativeRevision:number;accountBinding:string}):Promise<string[]> {
    if (!Array.isArray(ids) || ids.length > MAX_AUCTION_GALLERY
        || ids.some(item => !item || !isLocalGalleryImageId(item.id) || !/^[a-f0-9]{64}$/.test(item.digest))
        || new Set(ids.map(item=>item.id)).size !== ids.length) throw new Error('gallery_capacity_reached');
    const revision=this.sessionRevision;
    if (!this.canPublish || this.tenantId!==tenantId) throw new Error('tenant_changed');
    if (!ids.length) return [];
    const context=existingContext ?? await this.gallerySessionContext(tenantId,revision);
    if (revision!==this.sessionRevision || !this.canPublish || this.tenantId!==tenantId) throw new Error('tenant_changed');
    const seen = new Set(mainId ? [mainId] : []), result:string[]=[];
    for (const id of ids) {
      if (revision!==this.sessionRevision || !this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
      const upload=await this.native.uploadGalleryImage(artworkId,id.id,id.digest,context.nativeRevision,context.accountBinding);
      if (revision!==this.sessionRevision || !this.canPublish || this.tenantId!==tenantId) throw new Error('tenant_changed');
      if (upload.status===401) { await this.refreshStatus(); throw new Error('sign_in_required'); }
      if (!upload.imageId) throw new Error(upload.error ?? 'image_upload_failed');
      if (!seen.has(upload.imageId)) { seen.add(upload.imageId); result.push(upload.imageId); }
    }
    if (revision!==this.sessionRevision || !this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    return result;
  }

  /** Resolve locally; caller must still check that the reviewed auction and artwork are unchanged. */
  async artworkIdentityForReference(artworkId:string, tenantId:string):Promise<{localId:string;onlineId:string|null}> {
    if (!this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    const identity = await this.native.artworkIdentity(artworkId);
    if (!this.canPublish || this.tenantId !== tenantId) throw new Error('tenant_changed');
    return identity;
  }

  async retryPublication(entry: PendingPublication): Promise<PublicationOutcome> {
    if (entry.tenantId !== this.tenantId) throw new Error('tenant_changed');
    // A refusal is final for this request: the artist corrects the draft and publishes anew.
    if (entry.operation.state === 'rejected') throw new Error('not_retryable');
    const body = JSON.parse(entry.prepared.body) as { terms?: { test?: boolean } };
    if (body.terms?.test === true && !(await this.refreshTestCapability())) throw new Error('test_auction_not_authorized');
    if (entry.tenantId !== this.tenantId || !this.canPublish) throw new Error('tenant_changed');
    return this.send(entry);
  }

  discardPublication(entry: PendingPublication): void {
    const store = this.store;
    if (store) this.publications = dropPublication(store, entry.prepared.idempotencyKey);
  }

  async changeAuction(auctionId: string, kind: PendingAuctionChange['kind'], body: object, nativeRevision?:number, accountBinding?:string): Promise<{ status:number; error:string|null; version:number|null; revision:number|null }> {
    const store = this.store;
    if (!store || !this.tenantId || !this.canPublish || (!['gallery','gallery/edit','artwork-reference','fictional-test','delivery','translation','visibility','close-without-award'].includes(kind) && !this.selectedTenant?.personalSite)) throw new Error('storage_unavailable');
    if (kind === 'fictional-test' && this.testCapability !== true) throw new Error('test_auction_not_authorized');
    if (isAccountBoundChange(kind) && (!Number.isSafeInteger(nativeRevision) || nativeRevision! < 0 || !accountBinding || !/^[a-f0-9]{64}$/.test(accountBinding))) throw new Error('sign_in_required');
    if (this.pendingChange) throw new Error('change_pending');
    const entry:PendingAuctionChange = { tenantId:this.tenantId, auctionId, kind, key:newIdempotencyKey(), body:JSON.stringify(body),
      ...(isAccountBoundChange(kind) ? {accountBinding} : {}) };
    saveAuctionChange(store, entry);
    this.pendingChange = entry;
    return this.retryChange(nativeRevision,accountBinding);
  }

  async retryChange(nativeRevision?:number, accountBinding?:string): Promise<{ status:number; error:string|null; version:number|null; revision:number|null }> {
    const entry = this.pendingChange, store = this.store;
    if (!entry || !store) throw new Error('storage_unavailable');
    if (entry.kind === 'fictional-test' && !(await this.refreshTestCapability())) throw new Error('test_auction_not_authorized');
    if (entry.tenantId !== this.tenantId || !this.canPublish || (!['gallery','gallery/edit','artwork-reference','fictional-test','delivery','translation','visibility','close-without-award'].includes(entry.kind) && !this.selectedTenant?.personalSite)) throw new Error('tenant_changed');
    const revision=this.sessionRevision;
    // A manually retried pending edit obtains a fresh native binding; an initial
    // edit must carry the binding captured when its gallery was loaded.
    let context:{nativeRevision:number;accountBinding:string}|undefined;
    if (isAccountBoundChange(entry.kind)) {
      if (!entry.accountBinding) throw new Error('account_binding_unavailable');
      context=nativeRevision===undefined || accountBinding===undefined
        ? await this.gallerySessionContext(entry.tenantId,revision) : {nativeRevision,accountBinding};
      requirePendingGalleryAccount(entry,context.accountBinding);
    }
    if (revision!==this.sessionRevision || entry.tenantId!==this.tenantId || !this.canPublish) throw new Error('tenant_changed');
    const endpoint=entry.kind==='delivery' || entry.kind==='translation' ? 'edit' : entry.kind;
    const response = await this.native.port({ method:'POST', path:`/api/artist/auctions/${entry.auctionId}/${endpoint}`,
      headers:{ 'Content-Type':'application/json', Accept:'application/json', 'Idempotency-Key':entry.key }, body:entry.body,
      ...(context ? {expectedSessionRevision:context.nativeRevision,expectedAccountBinding:context.accountBinding} : {}) });
    if (isAccountBoundChange(entry.kind) && (revision!==this.sessionRevision || entry.tenantId!==this.tenantId || !this.canPublish)) throw new Error('tenant_changed');
    const value = response.body && typeof response.body === 'object' && !Array.isArray(response.body)
      ? response.body as Record<string,unknown> : {};
    const error = typeof value['error'] === 'string' ? value['error'] : null;
    let version:number|null = null, detailRevision:number|null = null;
    if (response.status === 200 || response.status === 201) {
      if (value['auctionId'] !== entry.auctionId || typeof value['version'] !== 'number'
          || !Number.isSafeInteger(value['version']) || value['version'] < 0) throw new Error('invalid_response');
      version = value['version'];
      if (entry.kind==='delivery' || entry.kind==='translation') {
        const key=entry.kind==='delivery' ? 'deliveryRevision' : 'contentRevision', returned=value[key];
        if (typeof returned!=='number' || !Number.isSafeInteger(returned) || returned<(entry.kind==='delivery' ? 1 : 0)) throw new Error('invalid_response');
        detailRevision=returned;
      }
    }
    if (response.status >= 400 && response.status < 500 && ![401,408,429].includes(response.status)) {
      clearAuctionChange(store); this.pendingChange = null;
    }
    return { status:response.status, error, version, revision:detailRevision };
  }

  confirmChange(): void {
    const store=this.store; if (!store) throw new Error('storage_unavailable');
    clearAuctionChange(store); this.pendingChange=null;
  }

  /** Resolve an unverifiable legacy journal only after the artist's explicit warning/confirmation. */
  discardUnboundGalleryChange(entry:PendingAuctionChange):void {
    const store=this.store;
    if (!store || this.pendingChange!==entry || !isAccountBoundChange(entry.kind) || entry.accountBinding) throw new Error('change_unconfirmed');
    clearUnboundGalleryChange(store,entry); this.pendingChange=null;
  }

  private async send(entry: Omit<PendingPublication, 'operation'> & { operation: PendingPublication['operation'] | null }): Promise<PublicationOutcome> {
    const store = this.store;
    if (!store) throw new Error('storage_unavailable');
    // Journal before sending: if the app stops now, the next attempt reuses the same identity.
    const journaled = { ...entry, operation: entry.operation ?? { id: `publish:${entry.prepared.idempotencyKey}`, kind: 'publish' as const,
      target: (JSON.parse(entry.prepared.body) as { auction: { id: string } }).auction.id, idempotencyKey: entry.prepared.idempotencyKey,
      body: entry.prepared.body, state: 'pending_confirmation' as const, reason: null, attempts: 0 } };
    this.publications = recordPublication(store, journaled);
    const outcome = await this.manager.publish(entry.prepared, journaled.operation.attempts > 0 ? journaled.operation : undefined);
    this.publications = recordPublication(store, { ...entry, operation: outcome.operation });
    if (outcome.needsSignIn) await this.refreshStatus();
    return outcome;
  }
}
