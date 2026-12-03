import type { Artwork, GalleryImage } from './models';

/** Local database keys are not URLs or paths; legacy archives may use any bounded text key. */
export function isLocalGalleryImageId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/\p{Cc}/u.test(value)
    && new TextEncoder().encode(value).length <= 1024;
}

/** Freeze the local gallery reviewed by the artist; never send filesystem paths. */
export function auctionGallerySelection(artwork: Artwork, images: readonly GalleryImage[]): string[] {
  if (!artwork?.id || !Array.isArray(images)) throw new Error('invalid_response');
  const paths = new Set<string>();
  if (artwork.image_path) paths.add(artwork.image_path);
  const ids = new Set<string>();
  const selected: string[] = [];
  for (const image of images) {
    if (!image || image.artwork_id !== artwork.id || !isLocalGalleryImageId(image.id)
        || typeof image.image_path !== 'string' || !image.image_path) throw new Error('invalid_response');
    if (paths.has(image.image_path) || ids.has(image.id)) continue;
    paths.add(image.image_path); ids.add(image.id); selected.push(image.id);
  }
  return selected;
}

/** Local-only change detection; these paths are never put into a network request. */
export function auctionGalleryFingerprint(ids: readonly string[], images: readonly GalleryImage[]): string {
  return JSON.stringify(ids.map(id => { const photo=images.find(image=>image.id===id); if (!photo) throw new Error('review_changed'); return [id,photo.image_path]; }));
}

/** Hash the same local bytes we display, so native upload can reject a changed file. */
export async function auctionImageDigest(data: string): Promise<string> {
  const base64 = data.split(',')[1];
  if (!base64) throw new Error('artwork_image_missing');
  const raw = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
