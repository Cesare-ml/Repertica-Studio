import { parseAuction, type AuctionSummary } from './auction-contract';

/** Last verified summaries, never credentials, participant identities or bid details. */
const KEY = 'repertica-auction-summaries-v1';
export interface AuctionCache { tenantId: string; checkedAt: string; auctions: AuctionSummary[]; }
type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function readAuctionCache(store: Store): AuctionCache | null {
  try {
    const raw = store.getItem(KEY); if (!raw || raw.length > 2_000_000) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value.tenantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value.tenantId)
        || typeof value.checkedAt !== 'string' || !Number.isFinite(Date.parse(value.checkedAt))
        || !Array.isArray(value.auctions) || value.auctions.length > 2000) return null;
    const auctions = value.auctions.map((a: unknown) => parseAuction(a));
    if (auctions.some((a: AuctionSummary) => a.tenantId !== value.tenantId)) return null;
    return { tenantId: value.tenantId, checkedAt: value.checkedAt, auctions };
  } catch { return null; }
}

export function saveAuctionCache(store: Store, tenantId: string, auctions: AuctionSummary[], now = new Date()): AuctionCache {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(tenantId) || auctions.length > 2000 || auctions.some(a => a.tenantId !== tenantId))
    throw new Error('invalid_auction_cache');
  const value = { tenantId, checkedAt: now.toISOString(), auctions: auctions.map(a => ({ ...a, currency: 'EUR',
    closedAt: a.closedAt ?? undefined })) };
  store.setItem(KEY, JSON.stringify(value));
  const result = readAuctionCache(store); if (!result) throw new Error('invalid_auction_cache');
  return result;
}
export function clearAuctionCache(store: Store): void { store.setItem(KEY, ''); }
