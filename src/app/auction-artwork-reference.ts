import { validateAuctionArtworkIdentity } from './auction-artwork-identity';

export interface ReviewedArtworkReference {
  tenantId:string; auctionId:string; version:number; artworkId:string; code:string; title:string;
}
export function referenceReviewIsCurrent(review:ReviewedArtworkReference, current: {
  tenantId:string|null; selectedArtworkId:string; canPublish:boolean; testCapability?:boolean|null;
  artwork:{id:string;code:string;title:string}|null;
  auction:{auctionId:string;tenantId:string;version:number;state:string;test:boolean;artworkReferenceBound:boolean|null;fictionalTestDeclared?:boolean|null}|null;
}):boolean {
  const { artwork, auction } = current;
  return current.canPublish && current.tenantId===review.tenantId && current.selectedArtworkId===review.artworkId
    && !!artwork && artwork.id===review.artworkId && artwork.code===review.code && artwork.title===review.title
    && !!auction && auction.auctionId===review.auctionId && auction.tenantId===review.tenantId
    && auction.version===review.version && (!auction.test || (current.testCapability===true && auction.fictionalTestDeclared===false)) && auction.artworkReferenceBound===false
    && (auction.state==='upcoming' || auction.state==='live');
}

/** Only opaque identity leaves the device; the original local database key stays local. */
export function artworkReferenceRequest(version: number, artworkId: string, value: unknown):
  { expectedVersion:number; localArtworkId:string; studioArtworkId?:string } {
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('invalid_response');
  const identity = validateAuctionArtworkIdentity(value, artworkId);
  return { expectedVersion:version, localArtworkId:identity.localId,
    ...(identity.onlineId ? { studioArtworkId:identity.onlineId } : {}) };
}
