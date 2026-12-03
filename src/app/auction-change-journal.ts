/** Durable retry of a single artist action: only public auction fields, never credentials or contacts. */
export interface PendingAuctionChange {
  readonly tenantId: string;
  readonly auctionId: string;
  readonly kind: 'edit' | 'close-without-award' | 'gallery' | 'artwork-reference' | 'fictional-test';
  readonly key: string;
  readonly body: string;
}
interface Store { getItem(key:string):string|null; setItem(key:string,value:string):void }
const STORAGE = 'repertica-auction-change-v1';
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const KEY = /^[A-Za-z0-9_-]{16,96}$/;
export function readAuctionChange(store: Store): PendingAuctionChange | null {
  try {
    const raw=store.getItem(STORAGE); if (!raw || raw.length > 12000) return null;
    const entry:unknown=JSON.parse(raw);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const e=entry as Record<string,unknown>;
    if (typeof e['tenantId']!=='string' || !ID.test(e['tenantId']) || typeof e['auctionId']!=='string' || !ID.test(e['auctionId'])
      || (e['kind']!=='edit' && e['kind']!=='close-without-award' && e['kind']!=='gallery' && e['kind']!=='artwork-reference' && e['kind']!=='fictional-test') || typeof e['key']!=='string' || !KEY.test(e['key'])
      || typeof e['body']!=='string' || e['body'].length > 8192) return null;
    const body:unknown=JSON.parse(e['body']);
    if (!body || typeof body!=='object' || Array.isArray(body)) return null;
    return { tenantId:e['tenantId'], auctionId:e['auctionId'], kind:e['kind'], key:e['key'], body:e['body'] };
  } catch { return null; }
}
export function saveAuctionChange(store: Store, change: PendingAuctionChange): void {
  if (readAuctionChange(store)) throw new Error('change_pending');
  store.setItem(STORAGE, JSON.stringify(change));
  if (!readAuctionChange(store)) throw new Error('storage_unavailable');
}
export function clearAuctionChange(store: Store): void { store.setItem(STORAGE, ''); }

/** Preserve evidence before clearing an uncertain request; never create or send a replacement. */
export function archiveUncertainAuctionChange(store:Store, expected:PendingAuctionChange):void {
  const current=readAuctionChange(store);
  if (!current || current.kind!=='fictional-test' || current.tenantId!==expected.tenantId
      || current.auctionId!==expected.auctionId || current.kind!==expected.kind
      || current.key!==expected.key || current.body!==expected.body) throw new Error('change_pending');
  const archiveKey=`repertica-auction-change-abandoned-v1-${current.key}`;
  const existing=store.getItem(archiveKey);
  const evidence=JSON.stringify(current);
  if (existing!==null && existing!==evidence) throw new Error('storage_unavailable');
  store.setItem(archiveKey,evidence);
  if (store.getItem(archiveKey)!==evidence) throw new Error('storage_unavailable');
  clearAuctionChange(store);
  if (readAuctionChange(store)) throw new Error('storage_unavailable');
}
