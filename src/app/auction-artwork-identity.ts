export interface AuctionArtworkIdentity { localId:string; onlineId:string|null }

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/** Native code resolves legacy keys to persistent UUID aliases; the original key stays local. */
export function validateAuctionArtworkIdentity(value:unknown, artworkId:string):AuctionArtworkIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof artworkId !== 'string' || !artworkId) throw new Error('archive_unavailable');
  const identity=value as Record<string,unknown>, local=identity['localId'], online=identity['onlineId'];
  if (typeof local !== 'string' || !UUID.test(local)
      || (UUID.test(artworkId.toLowerCase()) && local !== artworkId.toLowerCase())
      || (online !== null && (typeof online !== 'string' || !/^[1-9]\d{0,9}$/.test(online) || Number(online)>2147483647)))
    throw new Error('archive_unavailable');
  return {localId:local,onlineId:online as string|null};
}
