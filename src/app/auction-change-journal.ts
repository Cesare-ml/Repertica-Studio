/** Durable retry of a single artist action: only public auction fields, never credentials or contacts. */
export interface PendingAuctionChange {
  readonly tenantId: string;
  readonly auctionId: string;
  readonly kind: 'edit' | 'close-without-award' | 'gallery' | 'gallery/edit' | 'artwork-reference' | 'fictional-test' | 'delivery' | 'translation' | 'visibility';
  readonly key: string;
  readonly body: string;
  /** Opaque account binding for gallery edits; old records may lack it and remain pending. */
  readonly accountBinding?: string | null;
}
interface Store { getItem(key:string):string|null; setItem(key:string,value:string):void }
const STORAGE = 'repertica-auction-change-v1';
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const KEY = /^[A-Za-z0-9_-]{16,96}$/;
export const isAccountBoundChange = (kind:PendingAuctionChange['kind']):boolean => ['gallery','gallery/edit','delivery','translation','visibility','close-without-award'].includes(kind);
export function readAuctionChange(store: Store): PendingAuctionChange | null {
  try {
    const raw=store.getItem(STORAGE); if (!raw || raw.length > 12000) return null;
    const entry:unknown=JSON.parse(raw);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const e=entry as Record<string,unknown>;
    if (typeof e['tenantId']!=='string' || !ID.test(e['tenantId']) || typeof e['auctionId']!=='string' || !ID.test(e['auctionId'])
      || (e['kind']!=='edit' && e['kind']!=='close-without-award' && e['kind']!=='gallery' && e['kind']!=='gallery/edit' && e['kind']!=='artwork-reference' && e['kind']!=='fictional-test' && e['kind']!=='delivery' && e['kind']!=='translation' && e['kind']!=='visibility') || typeof e['key']!=='string' || !KEY.test(e['key'])
      || typeof e['body']!=='string' || e['body'].length > 8192) return null;
    const body:unknown=JSON.parse(e['body']);
    if (!body || typeof body!=='object' || Array.isArray(body)) return null;
    const binding=typeof e['accountBinding']==='string' && /^[a-f0-9]{64}$/.test(e['accountBinding']) ? e['accountBinding'] : null;
    return { tenantId:e['tenantId'], auctionId:e['auctionId'], kind:e['kind'], key:e['key'], body:e['body'],
      ...(isAccountBoundChange(e['kind'] as PendingAuctionChange['kind']) ? {accountBinding:binding} : {}) };
  } catch { return null; }
}
export function saveAuctionChange(store: Store, change: PendingAuctionChange): void {
  if (readAuctionChange(store)) throw new Error('change_pending');
  if (isAccountBoundChange(change.kind) && (typeof change.accountBinding!=='string' || !/^[a-f0-9]{64}$/.test(change.accountBinding))) throw new Error('account_binding_unavailable');
  store.setItem(STORAGE, JSON.stringify(change));
  if (!readAuctionChange(store)) throw new Error('storage_unavailable');
}
/** Fail closed without removing the journal, including records from older builds. */
export function requirePendingGalleryAccount(change:PendingAuctionChange, accountBinding:string):void {
  if (!isAccountBoundChange(change.kind)) return;
  if (!change.accountBinding) throw new Error('account_binding_unavailable');
  if (change.accountBinding!==accountBinding) throw new Error('account_binding_mismatch');
}
export function clearAuctionChange(store: Store): void { store.setItem(STORAGE, ''); }
/** Local-only resolution for one explicitly reviewed legacy record; no server action. */
export function clearUnboundGalleryChange(store:Store, expected:PendingAuctionChange):void {
  const current=readAuctionChange(store);
  if (!current || !isAccountBoundChange(current.kind) || current.accountBinding ||
      current.kind!==expected.kind || current.key!==expected.key || current.tenantId!==expected.tenantId ||
      current.auctionId!==expected.auctionId || current.body!==expected.body) throw new Error('change_unconfirmed');
  clearAuctionChange(store);
}
