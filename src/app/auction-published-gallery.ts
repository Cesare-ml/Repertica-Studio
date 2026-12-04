import { MAX_AUCTION_GALLERY, publicAuctionTitleEn } from './auction-preview';

/** Validate the authenticated gallery response before showing or changing an auction. */
export interface PublishedGallery { readonly auctionId:string; readonly version:number; readonly images:readonly string[] }
export interface GallerySession { readonly revision:number; readonly tenantId:string|null }
/** Guard every asynchronous confirmation or readback against an account/profile change. */
export function requireGallerySession(expected:GallerySession, current:GallerySession, canPublish:boolean):void {
  if (!expected.tenantId || expected.revision !== current.revision || expected.tenantId !== current.tenantId || !canPublish)
    throw new Error('tenant_changed');
}
const id = (v:unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function parsePublishedGallery(input:unknown, auctionId:string):PublishedGallery {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_response');
  const o = input as Record<string,unknown>, photos = o['images'];
  if (o['auctionId'] !== auctionId || !Number.isSafeInteger(o['version']) || (o['version'] as number) < 0
      || !Array.isArray(photos) || photos.length < 1 || photos.length > MAX_AUCTION_GALLERY + 1) throw new Error('invalid_response');
  const images = photos.map((photo, position) => {
    if (!photo || typeof photo !== 'object' || Array.isArray(photo)) throw new Error('invalid_response');
    const p = photo as Record<string,unknown>;
    if (!id(p['imageId']) || p['position'] !== position) throw new Error('invalid_response');
    return p['imageId'];
  });
  if (new Set(images).size !== images.length) throw new Error('invalid_response');
  return {auctionId, version:o['version'] as number, images};
}

/** A gallery always retains exactly one cover, and never accepts unknown IDs. */
export function galleryEditBody(original:PublishedGallery, auctionId:string, cover:string, gallery:readonly string[]) {
  const images = [cover,...gallery];
  if (original.auctionId !== auctionId || images.some(image => !original.images.includes(image))) throw new Error('invalid_gallery');
  return archiveGalleryEditBody(original.version, cover, gallery);
}

/** Staged IDs returned by the authenticated upload can replace the existing selection atomically. */
export function archiveGalleryEditBody(version: number, cover: string, gallery: readonly string[], titleEn?: string | null) {
  const images = [cover, ...gallery];
  if (!Number.isSafeInteger(version) || version < 0 || gallery.length > MAX_AUCTION_GALLERY
      || images.some(image => !id(image)) || new Set(images).size !== images.length) throw new Error('invalid_gallery');
  return { expectedVersion: version, main: cover, gallery: [...gallery],
    ...(titleEn !== undefined ? { titleEn: publicAuctionTitleEn(titleEn) } : {}) };
}
