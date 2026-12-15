import { readAftercare, validAfterAction, type AfterState, type AfterCommand, type AfterAction } from './shop-returns';
import { returnText } from './shop-returns-text';
import { shippingAccess } from './shop-shipping-access';
import { shippingText } from './shop-shipping-text';
import { readShipping, validAction, type ShippingAction, type ShippingState, type ShippingCommand } from './shop-shipping';
import { shopReviewText } from './shop-review-text';
import { reviewIssue, type ReviewInput } from './shop-review';
import { matchLine, readShopPage, type OrderCommand, type ShopPage, type ShopLine, type ShopOrder } from './shop-orders';
import { shopInboxText } from './shop-inbox-text';
import type { Artwork } from './models';
import type { OrderArtwork } from './shop-orders';
import type { AppLanguage } from './i18n';
import { siteText, type SiteLabel } from './site-publisher-text';

export const optionKeys = ['includeDescription', 'includePrice', 'includeStatus', 'includeGallery', 'includeTranslations'] as const;
type FieldOptions = Record<typeof optionKeys[number], boolean>;
export type PublicationOptions = FieldOptions & { collections?: string[] };
const defaults: PublicationOptions = {
  includeDescription: false, includePrice: false, includeGallery: false, includeStatus: false, includeTranslations: false
};
const labels = {
  private: 'private', published: 'published', 'pending-publish': 'publishPending',
  'pending-remove': 'removalPending', conflict: 'conflict', invalid: 'invalidWork'
} as const;
type SiteRow = {
  artworkId: string; publicId: string; revision: number; state: keyof typeof labels;
  visible: boolean; options: PublicationOptions | null
};
type Snapshot = { session: string; siteId: string | null; origin: string | null; rows: SiteRow[]; error: string | null; shop?:unknown };
type Context = { currentSale?:(id:string)=>boolean; signedIn: boolean; revision: number; tester: boolean | null; online: boolean; language: AppLanguage };
type Action = {action: 'status' | 'sync' | 'disconnect'}
  | {action: 'orders'; command: OrderCommand}
  | {action: 'connect'; origin: string; token: string}
  | {action: 'set'; artworkId: string; options: PublicationOptions | null};
type Bridge = (request: Action & { session?: string }) => Promise<unknown>;
export type Review = {
  artwork: Artwork; options: FieldOptions; conflict: boolean; update: boolean;
  collections: string[]; suggestions: string[]
};

function validCollections(names: unknown): names is string[] {
  return Array.isArray(names) && names.length <= 8 && new Set(names).size === names.length
    && names.every(name => typeof name === 'string' && !!name && name.trim() === name
      && !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(name) && [...name].length <= 80);
}

function originOf(address: string): string | null {
  // Also reject normalized traversal, credentials, fragments and trailing query delimiters.
  if (!/^https:\/\/[a-zA-Z0-9.-]+\/?$/.test(address)) return null;
  try {
    const url = new URL(address);
    return url.hostname.includes('.') && !url.hostname.endsWith('.') ? url.origin : null;
  } catch { return null; }
}

// The native session selects the site. Its identifier is data, never a hostname.
export function validPrivateShopTarget(origin: unknown, siteId: unknown): boolean {
  return origin === 'http://127.0.0.1:13781' && typeof siteId === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(siteId);
}

function parseSnapshot(raw: unknown, privateShop: boolean): Snapshot {
  const x = raw as Snapshot;
  if (!x || typeof x.session !== 'string' || !x.session || !Array.isArray(x.rows)
      || (privateShop ? !validPrivateShopTarget(x.origin, x.siteId)
          : x.origin === null ? x.siteId !== null || x.rows.length !== 0
          : typeof x.origin !== 'string' || originOf(x.origin) !== x.origin
            || typeof x.siteId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(x.siteId))
      || (x.error !== null && typeof x.error !== 'string')) throw Error('invalid_snapshot');
  const seen = new Set<string>();
  for (const row of x.rows) {
    if (!row || !row.artworkId || typeof row.artworkId !== 'string' || seen.has(row.artworkId)
        || typeof row.publicId !== 'string' || !/^[a-f0-9]{32}$/.test(row.publicId)
        || typeof row.state !== 'string' || !Object.hasOwn(labels, row.state) || typeof row.visible !== 'boolean'
        || !Number.isSafeInteger(row.revision) || row.revision < 0
        || (row.options !== null && (!row.options || optionKeys.some(k => typeof row.options![k] !== 'boolean')
          || (row.options.collections !== undefined && !validCollections(row.options.collections)))))
      throw Error('invalid_snapshot');
    seen.add(row.artworkId);
  }
  return x;
}

/** The native pilot checks its own authorization. Never persist a grant or a publishing key here. */
export class SitePublisher {
  private readonly send: Bridge;
  private readonly context: () => Context;
  private readonly changed: () => void;
  private readonly confirmed: (message: string) => Promise<boolean>;
  private readonly clock: () => number;
  private rows = new Map<string, SiteRow>();
  private snapshot: Snapshot | null = null;
  private epoch = 0;
  private sessionRevision = -1;
  private deadline = 0;
  private lastCheck = 0;
  private syncing = false;
  private resync = false;
  private destroyed = false;
  private retryAt = 0;
  private failures = 0;
  private expiry?: ReturnType<typeof setTimeout>;
  review: Review | null = null;
  error: SiteLabel | null = null;
  busy = false;
  pendingCount = 0;
  conflicts: SiteRow[] = [];
  address = '';
  readonly keys = optionKeys;
  readonly privateShop: boolean;

  constructor(send: Bridge, context: () => Context, changed: () => void,
    confirmed: (message: string) => Promise<boolean>, clock = () => Date.now(), privateShop = false) {
    this.privateShop = privateShop;
    this.send = send;
    this.context = context;
    this.changed = changed;
    this.confirmed = confirmed;
    this.clock = clock;
  }

  text(key: SiteLabel): string { return siteText(key, this.context().language); }
  get ready(): boolean {
    const c = this.context();
    return !this.destroyed && !!this.snapshot && c.signedIn && c.revision === this.sessionRevision
      && c.tester !== false && this.clock() < this.deadline;
  }
  get origin(): string | null { return this.ready ? this.snapshot!.origin : null; }
  /** Never put the key or the private archive ID in a browser URL. */
  publishedUrl(id: string): string | null {
    const origin = this.origin, row = this.rows.get(id);
    return origin && row?.visible && row.state === 'published' ? origin + '/opere/' + row.publicId : null;
  }
  selected(id: string): boolean { return this.ready && this.rows.get(id)?.visible === true; }
  status(id: string): string {
    const state = this.ready ? this.rows.get(id)?.state : null;
    return state ? this.text(labels[state]) : this.text('private');
  }
  conflict(id: string): boolean { return this.ready && this.rows.get(id)?.state === 'conflict'; }
  get collectionsValid(): boolean { return !!this.review && validCollections(this.review.collections); }
  get progress(): boolean { return this.syncing; }

  shop: ShopPage|null = null;
  shopError: string|null = null;
  shopBusy = false;
  reviewError: {orderId:string; code:string}|null = null;
  shipping:ShippingState|null=null;
  shippingError:{orderId:string;code:string}|null=null;
  aftercare:AfterState|null=null;
  returnsError:{orderId:string;code:string}|null=null;
  private readonly cancelledOrders=new Set<string>();
  isCancelled(order:ShopOrder) { return this.cancelledOrders.has(order.orderId); }
  private nextShopCheck = 0;
  private confirmingOrder = false;

  private clearShop(): void {
    this.aftercare=null;
    this.returnsError=null;
    this.cancelledOrders.clear();
    this.shipping=null;
    this.shippingError=null;
    this.shop = null;
    this.reviewError = null;
    this.shopError = null;
    this.shopBusy = false;
    this.nextShopCheck = 0;
  }

  orderArtwork(line: ShopLine, artworks: OrderArtwork[]) {
    return matchLine(line, this.ready ? this.snapshot!.siteId : null,
      this.rows.values(), artworks, this.context().currentSale);
  }

  async connectOrders(field: HTMLInputElement): Promise<void> {
    const key = field.value.trim();
    field.value = '';
    const {origin,epoch} = this;
    const session = this.snapshot?.session;
    if (!origin || this.busy || this.shop?.connected || this.review) return;
    if (!/^[0-9a-f]{64}$/.test(key)) { this.shopError = 'shop_key'; return; }
    if (!await this.confirmed(shopInboxText('confirm', this.context().language) + '\n' + origin) ||
        this.epoch !== epoch || this.origin !== origin || this.snapshot?.session !== session ||
        this.busy || this.shop || this.review) return;
    await this.run({action:'orders',command:{op:'connect',key}});
  }

  async disconnectOrders(): Promise<void> {
    const {origin,epoch} = this;
    const session = this.snapshot?.session;
    if (!origin || !this.shop || this.busy || this.review) return;
    if (!await this.confirmed(shopInboxText('forget', this.context().language) + '\n' + origin) ||
        this.epoch !== epoch || this.origin !== origin || this.snapshot?.session !== session ||
        this.busy || !this.shop || this.review) return;
    await this.run({action:'orders',command:{op:'disconnect'}});
  }

  async recordOrder(order:ShopOrder, input:ReviewInput):Promise<void> {
    const {origin,epoch,shop} = this;
    const session = this.snapshot?.session;
    if (!origin || !shop?.reviews || !shop.connected || this.shopError || this.busy || this.review ||
        this.confirmingOrder ||
        !shop.events.includes(order) || shop.reviews.entries.some(e=>e.orderId===order.orderId)) return;
    const {orderId,seq}=order;
    const issue=!this.context().online || this.context().tester!==true ? 'review_failed' : reviewIssue(input,shop.reviews.samples);
    if (issue) { this.reviewError={orderId,code:issue}; this.changed(); return; }
    // Snapshot only the review fields. No client amounts for the order itself
    // and no collector profile may cross the native boundary.
    const {collectorId,sampleId,fee,postage}=input;
    const language=this.context().language;
    const net=new Intl.NumberFormat(language,{style:'currency',currency:'EUR'})
      .format((order.total-fee-postage)/100);
    const prompt=[shopReviewText('confirm',language),origin,order.reference,
      shopReviewText('net',language)+' · '+net].join('\n');
    this.confirmingOrder=true;
    let yes=false;
    try { yes=await this.confirmed(prompt); }
    catch {
      if (this.epoch===epoch && this.shop===shop) {
        this.reviewError={orderId,code:'review_failed'};
        this.changed();
      }
    }
    finally { this.confirmingOrder=false; }
    if (!yes || this.epoch!==epoch || this.origin!==origin || this.snapshot?.session!==session ||
        this.busy || this.review || this.shop!==shop || this.shopError ||
        !this.context().online || this.context().tester!==true) return;
    this.reviewError=null;
    await this.run({action:'orders',command:{op:'record',before:shop.before,orderId,seq,
      input:{collectorId,sampleId,fee,postage,confirmed:true}}});
  }

  async connectShipping(order:ShopOrder,field:HTMLInputElement):Promise<void> {
    const key=field.value.trim();
    field.value='';
    if (this.isCancelled(order) || !this.origin || this.shop?.shippingConnected!==false) return;
    if (!/^[0-9a-f]{64}$/.test(key)) {
      this.shippingError={orderId:order.orderId,code:'ship_key'};
      this.changed();
      return;
    }
    await this.shipCommand(order,{op:'shippingConnect',orderId:order.orderId,before:this.shop.before,key});
  }

  async disconnectShipping(order:ShopOrder):Promise<void> {
    if (!this.shop?.shippingConnected) return;
    await this.shipCommand(order,{op:'shippingDisconnect',orderId:order.orderId,before:this.shop.before});
  }

  async shipment(order:ShopOrder,action:ShippingAction):Promise<void> {
    if (this.isCancelled(order) || !this.shop?.shippingConnected || !validAction(order,this.shipping,action)) return;
    await this.shipCommand(order,{op:'shipment',orderId:order.orderId,before:this.shop.before,
      request:structuredClone(action)});
  }

  private async shipCommand(order:ShopOrder,command:ShippingCommand):Promise<void> {
    const {origin,epoch,shop,shipping}=this;
    const session=this.snapshot?.session;
    const {orderId}=order;
    const forget=command.op==='shippingDisconnect';
    if (!origin || !shop?.reviews || !shop.connected || this.busy || this.confirmingOrder || this.review ||
        !shop.events.includes(order) || !shop.reviews.entries.some(e=>e.orderId===orderId)) return;
    const canSend=()=>forget || (this.context().online && this.context().tester===true && !this.shopError);
    if (!canSend()) {
      this.shippingError={orderId,code:'ship_failed'};
      this.changed();
      return;
    }
    const action=command.op==='shipment'?command.request:null;
    if (action?.op!=='read') {
      const lang=this.context().language;
      const prompt=[shippingAccess(forget?'forget':action?'confirm':'approve',lang),origin,order.reference];
      if (action) {
        prompt.push(shippingText(action.op,lang));
        if ('id' in action) prompt.push(shippingText('parcel',lang)+' '+action.id);
        if (action.op==='ship') prompt.push(action.carrier+' · '+action.trackingCode);
        if (action.op==='pack') prompt.push(shippingText('count',lang)+' · '+action.parcels.length);
      }
      this.confirmingOrder=true;
      let yes=false;
      try { yes=await this.confirmed(prompt.join('\n')); }
      catch {
        if (epoch===this.epoch && this.shop===shop) {
          this.shippingError={orderId,code:'ship_failed'};
          this.changed();
        }
      } finally { this.confirmingOrder=false; }
      if (!yes || this.epoch!==epoch || this.origin!==origin || this.snapshot?.session!==session ||
          this.busy || this.review || this.shop!==shop || this.shipping!==shipping || !canSend()) return;
    }
    this.shippingError=null;
    await this.run({action:'orders',command});
  }

  async connectReturns(order:ShopOrder,field:HTMLInputElement):Promise<void> {
    const key=field.value.trim();
    field.value='';
    if (!this.origin || this.shop?.returnsConnected!==false) return;
    if (!/^[a-f0-9]{64}$/.test(key)) {
      this.returnsError={orderId:order.orderId,code:'return_key'};
      this.changed();
      return;
    }
    await this.afterCommand(order,{op:'returnsConnect',orderId:order.orderId,before:this.shop.before,key});
  }

  async disconnectReturns(order:ShopOrder):Promise<void> {
    if (!this.shop?.returnsConnected) return;
    await this.afterCommand(order,{op:'returnsDisconnect',orderId:order.orderId,before:this.shop.before});
  }

  async returns(order:ShopOrder,action:AfterAction):Promise<void> {
    if (!this.shop?.returnsConnected || !validAfterAction(order,this.aftercare,action)) return;
    await this.afterCommand(order,{op:'aftercare',orderId:order.orderId,before:this.shop.before,
      request:structuredClone(action)});
  }

  private async afterCommand(order:ShopOrder,command:AfterCommand):Promise<void> {
    const {origin,epoch,shop,aftercare}=this;
    const session=this.snapshot?.session;
    const {orderId}=order;
    const forget=command.op==='returnsDisconnect';
    if (!origin || !shop?.reviews || !shop.connected || this.busy || this.confirmingOrder || this.review ||
        !shop.events.includes(order) || !shop.reviews.entries.some(e=>e.orderId===orderId)) return;
    const canSend=()=>forget || (this.context().online && this.context().tester===true && !this.shopError);
    if (!canSend()) {
      this.returnsError={orderId,code:'return_failed'};
      this.changed();
      return;
    }
    const action=command.op==='aftercare'?command.request:null;
    if (action?.op!=='read') {
      const lang=this.context().language;
      const prompt=[returnText(forget?'forget':action?'confirm':'approve',lang),origin,order.reference];
      if (action) {
        prompt.push(returnText(action.op,lang));
        const line=order.lines.find(l=>l.sku===action.sku);
        if (line) prompt.push(line.sku+' · '+action.unit+(line.editionSize?'/'+line.editionSize:''));
        else if (action.op==='refund') prompt.push(returnText('shipping',lang));
        if (action.op==='restock' && line?.kind==='original') prompt.push(returnText('inquiry',lang));
        if (action.op==='cancel' || action.op==='refund')
          prompt.push(new Intl.NumberFormat(lang,{style:'currency',currency:'EUR'}).format(action.cents/100));
      }
      this.confirmingOrder=true;
      let yes=false;
      try { yes=await this.confirmed(prompt.join('\n')); }
      catch {
        if (epoch===this.epoch && this.shop===shop) {
          this.returnsError={orderId,code:'return_failed'};
          this.changed();
        }
      } finally { this.confirmingOrder=false; }
      if (!yes || this.epoch!==epoch || this.origin!==origin || this.snapshot?.session!==session ||
          this.busy || this.review || this.shop!==shop || this.aftercare!==aftercare || !canSend()) return;
    }
    this.returnsError=null;
    await this.run({action:'orders',command});
  }

  async refreshOrders(): Promise<void> {
    if (!this.origin || !this.shop || this.busy || this.review) return;
    await this.run({action:'orders',command:{op:'refresh'}});
  }

  async orderPage(before: number): Promise<void> {
    if (!this.origin || !this.shop || this.busy || this.review ||
        !Number.isSafeInteger(before) || before<0 ||
        (before!==0 && (!this.shop.hasOlder || before!==this.shop.events.at(-1)?.seq))) return;
    await this.run({action:'orders',command:{op:'page',before}});
  }

  private applyShop(request: Action, data: Snapshot): void {
    if (request.action!=='orders') {
      if (request.action==='status' || !data.origin || data.siteId!==this.snapshot?.siteId ||
          data.origin!==this.snapshot?.origin) this.clearShop();
      if (request.action==='status' && data.shop && data.siteId) {
        try {
          this.shop = readShopPage(data.shop,data.siteId);
        } catch {
          // Preserve withdrawal and disconnect even if cached records are unreadable.
          this.shop = {connected:true,cursor:0,events:[],hasOlder:false,hasMore:false,before:0,syncedAt:null};
          this.shopError = 'storage_unavailable';
          this.nextShopCheck = this.clock()+50_000;
        }
      }
      return;
    }
    const {command} = request;
    if (!data.siteId || data.origin!==this.origin || data.siteId!==this.snapshot?.siteId ||
        data.session!==this.snapshot.session) throw Error('invalid_snapshot');
    if (command.op==='disconnect') {
      this.clearShop();
      return;
    }
    const shipping=command.op==='shipment'||command.op==='shippingConnect'||command.op==='shippingDisconnect';
    const returns=command.op==='aftercare'||command.op==='returnsConnect'||command.op==='returnsDisconnect';
    let raw=data.shop;
    let after:unknown;
    if (returns && command.op!=='returnsDisconnect') {
      const {aftercare,...rest}=(data.shop??{}) as {aftercare?:unknown};
      raw=rest;
      after=aftercare;
    }
    let state:unknown;
    if (shipping && command.op!=='shippingDisconnect') {
      const {shipment,...rest}=(data.shop??{}) as {shipment?:unknown};
      raw=rest;
      state=shipment;
    }
    const page = {...readShopPage(raw,data.siteId)};
    const local=command.op==='page' || command.op==='record' || shipping || returns;
    if (page.before!==(local ? command.before : 0) ||
        page.cursor<(this.shop?.cursor ?? 0)) throw Error('shop_conflict');
    if (command.op==='record') {
      const e=page.reviews?.entries.find(entry=>entry.orderId===command.orderId);
      const input=command.input;
      if (!e || e.postage!==input.postage || e.fee!==input.fee || e.collectorId!==input.collectorId ||
          (input.sampleId===0 ? e.sampleId===null : e.sampleId!==input.sampleId) ||
          !page.events.some(event=>event.orderId===command.orderId && event.seq===command.seq))
        throw Error('review_conflict');
    }
    if (shipping && command.op!=='shippingDisconnect') {
      const order=page.events.find(o=>o.orderId===command.orderId);
      if (!order || !page.shippingConnected || !page.reviews?.entries.some(e=>e.orderId===order.orderId))
        throw Error('ship_conflict');
      const next=readShipping(state,order,data.siteId,command.op==='shipment'?command.request:{op:'read'});
      if (this.shipping?.orderId===next.orderId && next.revision<this.shipping.revision)
        throw Error('ship_conflict');
      if (this.aftercare?.orderId===next.orderId) {
        if (this.aftercare.shippingRevision>next.revision) throw Error('ship_conflict');
        if (this.aftercare.shippingRevision!==next.revision) this.aftercare=null;
      }
      this.shipping=next;
      this.shippingError=null;
    } else if (command.op==='shippingDisconnect' && page.shippingConnected!==false) {
      throw Error('ship_conflict');
    }
    if (returns && command.op!=='returnsDisconnect') {
      const order=page.events.find(o=>o.orderId===command.orderId);
      if (!order || !page.returnsConnected || !page.reviews?.entries.some(e=>e.orderId===order.orderId))
        throw Error('return_conflict');
      const next=readAftercare(after,order,data.siteId,command.op==='aftercare'?command.request:{op:'read'},this.aftercare);
      if (!next.cancelled && this.isCancelled(order)) throw Error('return_conflict');
      if (this.shipping?.orderId===next.orderId) {
        if (this.shipping.revision>next.shippingRevision) throw Error('return_conflict');
        if (next.cancelled || this.shipping.revision!==next.shippingRevision) this.shipping=null;
      }
      if (next.cancelled) this.cancelledOrders.add(next.orderId);
      this.aftercare=next;
    } else if (command.op==='returnsDisconnect' && page.returnsConnected!==false) {
      throw Error('return_conflict');
    }
    if (!page.returnsConnected || !page.reviews?.entries.some(e=>e.orderId===this.aftercare?.orderId))
      this.aftercare=null;
    if (!page.reviews?.entries.some(e=>e.orderId===this.returnsError?.orderId) || returns)
      this.returnsError=null;
    if (!page.shippingConnected || !page.reviews?.entries.some(e=>e.orderId===this.shipping?.orderId))
      this.shipping=null;
    if (!page.reviews?.entries.some(e=>e.orderId===this.shippingError?.orderId) || shipping)
      this.shippingError=null;
    if (local && this.shop) {
      page.hasMore = this.shop.hasMore;
      page.syncedAt = this.shop.syncedAt;
    } else this.nextShopCheck = this.clock()+50_000;
    this.shop = page;
    this.reviewError = null;
    this.shopError = null;
  }

  invalidate(): void {
    this.clearShop();
    this.epoch++;
    clearTimeout(this.expiry);
    this.snapshot = null;
    this.rows.clear();
    this.conflicts = [];
    this.review = null;
    this.address = '';
    this.busy = this.syncing = this.resync = false;
    this.deadline = this.retryAt = this.pendingCount = this.lastCheck = this.failures = 0;
    this.error = null;
  }
  destroy(): void { this.destroyed = true; this.invalidate(); }

  /** A temporary null capability during a refresh cannot grant a new session. */
  sessionChanged(): void {
    if (this.destroyed) return;
    const c = this.context();
    if (this.sessionRevision !== c.revision || !c.signedIn || c.tester === false) {
      this.invalidate();
      this.sessionRevision = c.revision;
      this.changed();
    }
    if (c.signedIn && c.tester === true && !this.snapshot) void this.tick();
  }

  async tick(force = false): Promise<void> {
    const c = this.context();
    if (this.destroyed || !c.signedIn || !c.online || c.tester === false || this.busy || this.review) return;
    if (!this.ready && c.tester !== true) return;
    if (!force && this.clock() < this.retryAt) return;
    if (!this.ready || !this.origin) {
      if (!force && this.lastCheck && this.clock() - this.lastCheck < 50_000) return;
      if (!await this.run({ action: 'status' }) || !this.origin) return;
    }
    // Bound any one drain. Pending rows remaining after ten batches resume on the next tick.
    for (let n = 0; n < 10 && this.origin && this.context().online; n++) {
      const ok = await this.run({action: 'sync'});
      if (!ok || !this.pendingCount) break;
    }
    // Read at most one page per normal tick. Keep any older page being read
    // on screen until the tester chooses to return to the latest orders.
    if (!this.confirmingOrder && this.shop?.connected && !this.shop.before && this.context().online &&
        (force || this.clock() >= this.nextShopCheck)) await this.refreshOrders();
  }

  archiveChanged(): void {
    if (!this.origin) return;
    this.review = null;
    if (this.busy) this.resync = true;
    else void this.tick();
  }

  /** Handle only an explicit paste, never read the clipboard in the background. */
  pasteConnection(event: ClipboardEvent, field: HTMLInputElement): void {
    const text = event.clipboardData?.getData('text/plain').trim() ?? '';
    if (!text) return;
    event.preventDefault();
    if (!this.ready || this.busy || this.origin) return;
    const parts = text.split(/\r?\n/);
    const token = parts.at(-1)!;
    if (parts.length === 1 && /^[a-f0-9]{64}$/.test(token)) {
      field.value = token;
      this.error = null;
      return;
    }
    field.value = '';
    const origin = originOf(parts[0]);
    if (!origin) { this.error = 'invalidAddress'; return; }
    if (parts.length > 1) {
      if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(token)) { this.error = 'invalidKey'; return; }
      if (this.address.trim() && originOf(this.address.trim()) !== origin) {
        this.error = 'wrongWebsite';
        return;
      }
      field.value = token;
    }
    this.address = origin;
    this.error = null;
  }

  async connect(field: HTMLInputElement): Promise<void> {
    const token = field.value.trim();
    field.value = '';
    if (!this.ready || this.busy || this.origin) return;
    const origin = originOf(this.address.trim());
    if (!origin) { this.error = 'invalidAddress'; return; }
    if (!/^[a-f0-9]{64}$/.test(token)) { this.error = 'invalidKey'; return; }
    const epoch = this.epoch;
    if (!await this.confirmed(this.text('confirmTarget') + '\n' + origin)
        || epoch !== this.epoch || !this.ready || this.origin || origin !== originOf(this.address.trim())) return;
    if (await this.run({action:'connect', origin, token})) {
      this.address = '';
      await this.tick(true);
    }
  }
  async disconnect(): Promise<void> {
    const epoch = this.epoch;
    const origin = this.origin;
    if (!origin || this.busy || !await this.confirmed(origin + '\n\n' + this.text('disconnectHint'))
        || epoch !== this.epoch || origin !== this.origin) return;
    await this.run({action: 'disconnect'});
  }

  open(artwork: Artwork): void {
    if (!this.origin || this.busy) return;
    const row = this.rows.get(artwork.id);
    this.error = null;
    const {collections = [], ...options} = row?.visible && row.options ? row.options : defaults;
    // Only suggest names approved for this site's published works. Never import archive metadata.
    const names = new Set<string>();
    for (const item of this.rows.values()) {
      if (item.visible && item.state === 'published') {
        for (const name of item.options?.collections ?? []) names.add(name);
      }
    }
    this.review = { artwork, options, collections:[...collections], suggestions:[...names].sort(),
      conflict: row?.state === 'conflict', update: !!row?.visible };
  }
  async toggle(artwork: Artwork): Promise<void> {
    if (!this.origin || this.busy) return;
    if (!this.selected(artwork.id)) { this.open(artwork); return; }
    await this.remove(artwork.id);
  }
  async includeCopy(id:string):Promise<void> {
    if (!this.privateShop || !this.origin || this.busy || this.selected(id)) return;
    if (await this.run({action:'set',artworkId:id,options:{
      ...defaults,includePrice:true,includeStatus:true,includeTranslations:true
    }})) await this.tick(true);
  }
  async remove(id: string): Promise<void> {
    const epoch = this.epoch;
    const row = this.rows.get(id);
    if (!row || !this.origin || this.busy) return;
    if (row.state === 'conflict' && !await this.confirmed(this.origin + '\n' + row.publicId + '\n' + this.text('withdrawConflict'))) return;
    if (epoch !== this.epoch || !this.origin || row !== this.rows.get(id)) return;
    if (await this.run({action:'set', artworkId:id, options:null})) {
      this.review = null;
      await this.tick(true);
    }
  }
  async save(review: Review): Promise<void> {
    if (this.review !== review || this.busy || !this.origin || !review.artwork.image_path || !this.collectionsValid) return;
    if (review.conflict && !await this.confirmed(this.origin + '\n' + this.text('replaceConflict'))) return;
    if (!this.origin || this.review !== review || !this.collectionsValid) return;
    const options: PublicationOptions = {...review.options};
    if (review.collections.length) options.collections = [...review.collections];
    if (await this.run({action:'set', artworkId:review.artwork.id, options})) {
      this.review = null;
      await this.tick(true);
    }
  }

  private async run(request: Action): Promise<boolean> {
    const c = this.context(), epoch = this.epoch;
    const checking = request.action === 'status';
    const orders = request.action === 'orders';
    const receiving = orders && (request.command.op==='refresh' || request.command.op==='connect' ||
      request.command.op==='shipment' || request.command.op==='shippingConnect' ||
      request.command.op==='aftercare' || request.command.op==='returnsConnect');
    if (this.busy || this.destroyed || !c.signedIn || (checking ? c.tester !== true : !this.ready)) return false;
    const valid = () => !this.destroyed && epoch === this.epoch && c.revision === this.context().revision
      && this.context().signedIn && this.context().tester !== false;
    this.busy = true;
    this.shopBusy = orders;
    this.syncing = request.action === 'sync';
    this.changed();
    try {
      const raw = await this.send(checking ? request : {...request, session:this.snapshot!.session});
      if (!valid()) return false;
      const data = parseSnapshot(raw,this.privateShop);
      if (this.privateShop && this.snapshot &&
          (data.siteId !== this.snapshot.siteId || data.session !== this.snapshot.session)) {
        throw Error('session_changed');
      }
      this.applyShop(request,data);
      this.sessionRevision = c.revision;
      if (checking || this.syncing || request.action === 'connect' || receiving) {
        this.lastCheck = this.clock();
        this.deadline = this.lastCheck + 300_000;
        clearTimeout(this.expiry);
        this.expiry = setTimeout(() => {
          if (valid()) { this.invalidate(); this.changed(); }
        }, 300_000);
      }
      // Never retain the previous order page in the publication snapshot.
      this.snapshot = {...data,shop:undefined};
      this.rows = new Map(data.rows.map(row => [row.artworkId, row]));
      this.conflicts = data.rows.filter(row => row.state === 'conflict');
      this.pendingCount = data.rows.filter(row => row.state.startsWith('pending-')).length;
      if (orders) return true;
      if (data.error) throw data.error;
      this.error = null;
      this.retryAt = this.failures = 0;
      return true;
    } catch (e) {
      if (!valid()) return false;
      const code = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
      if (['pilot_denied', 'sign_in_required', 'session_changed', 'site_link_changed', 'invalid_snapshot'].includes(code)
          || (checking && code !== 'network_unavailable')) {
        this.invalidate();
      } else if (orders && (request.command.op==='aftercare' || request.command.op==='returnsConnect' ||
                 request.command.op==='returnsDisconnect')) {
        // The site may already have accepted the refund or cancellation.
        // Never retry or offer mutations based on an uncertain outcome.
        this.aftercare=null;
        if (this.shipping?.orderId===request.command.orderId) this.shipping=null;
        this.returnsError={orderId:request.command.orderId,
          code:['return_invalid','return_key','return_conflict'].includes(code)?code:'return_failed'};
      } else if (orders && (request.command.op==='shipment' || request.command.op==='shippingConnect' ||
                 request.command.op==='shippingDisconnect')) {
        // A lost response may follow a successful dispatch. Never retry the
        // command automatically or allow another write against stale data.
        this.shipping=null;
        if (this.aftercare?.orderId===request.command.orderId) this.aftercare=null;
        this.shippingError={orderId:request.command.orderId,
          code:['ship_invalid','ship_key','ship_conflict'].includes(code)?code:'ship_failed'};
      } else if (orders && request.command.op==='record' && code!=='shop_key' && code!=='shop_invalid') {
        this.reviewError={orderId:request.command.orderId,
          code:['review_changed','review_conflict','review_cost','review_collector'].includes(code)
            ? code : 'review_failed'};
        if (code==='review_changed') this.resync=true;
      } else if (orders) {
        // A failed order read must never hold up publication or withdrawal.
        this.nextShopCheck = this.clock()+50_000;
        this.shopError = code==='site_queue_unavailable' ? 'storage_unavailable'
          : ['storage_unavailable','shop_invalid','shop_key','shop_conflict','network_unavailable'].includes(code)
            ? code : 'shop_failed';
        if (this.shop && (code==='shop_key' || code==='shop_conflict' || code==='shop_invalid')) {
          this.shipping=null;
          this.shippingError=null;
          this.aftercare=null;
          this.returnsError=null;
          this.shop = {...this.shop,reviews:undefined,events:[],hasOlder:false,before:0,hasMore:false,syncedAt:null};
        }
      } else {
        this.error = code === 'site_conflict' ? 'conflict' : code === 'site_unauthorized' ? 'unauthorized'
          : ['invalid_artwork','artwork_not_found'].includes(code) ? 'invalidWork'
          : ['storage_unavailable','site_queue_unavailable'].includes(code) ? 'storage'
          : code === 'site_description_too_long' ? 'descriptionLong'
          : code === 'site_image_too_large' || code === 'site_body_too_large' ? 'imagesLarge'
          : code === 'network_unavailable' ? 'network'
          : code === 'site_recovery' ? 'recovery' : code === 'invalid_site' ? 'invalid' : 'failure';
        this.retryAt = this.clock() + Math.min(300_000, 15_000 * 2 ** Math.min(this.failures++, 5));
      }
      return false;
    } finally {
      if (valid()) {
        this.shopBusy = this.busy = this.syncing = false;
        this.changed();
        if (this.resync) { this.resync = false; queueMicrotask(() => void this.tick()); }
      } else if (!this.destroyed) {
        if (epoch === this.epoch) this.invalidate();
        this.changed();
      }
    }
  }
}
