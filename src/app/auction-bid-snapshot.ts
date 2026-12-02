import { parseBid, utcInstant, type AuctionBid } from './auction-contract';

export interface BidSnapshot { tenantId:string; auctionId:string; auctionVersion:number; checkedAt:string; bids:AuctionBid[]; }
/** Validate even locally stored data: damaged or modified archives never masquerade as server data. */
export function parseBidSnapshot(value:unknown, tenantId:string, auctionId:string):BidSnapshot|null {
  if (value===null) return null;
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('invalid_snapshot');
  const v=value as Record<string,unknown>;
  if (v['tenantId']!==tenantId || v['auctionId']!==auctionId || typeof v['auctionVersion']!=='number'
      || !Number.isSafeInteger(v['auctionVersion']) || v['auctionVersion']<0 || !Array.isArray(v['bids']) || v['bids'].length>10_000)
    throw new Error('invalid_snapshot');
  const bids=v['bids'].map(parseBid);
  if (new Set(bids.map(b=>b.bidId)).size!==bids.length) throw new Error('invalid_snapshot');
  return {tenantId,auctionId,auctionVersion:v['auctionVersion'],checkedAt:utcInstant(v['checkedAt']),bids};
}
