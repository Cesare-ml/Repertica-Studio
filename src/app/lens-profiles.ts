import type { PhotoCameraMetadata, PhotoLensProfile } from './models';

export interface LensCamera { label: string; display?: string; maker?: string; models?: string[]; variant: string; search: string; mount: string; crop: number; }
export interface LensSample { focal: number; terms: number[]; }
export interface LensEntry {
  label: string;
  maker?: string;
  models?: string[];
  search: string;
  mounts: string[];
  crop: number;
  aspect: number;
  model: PhotoLensProfile['model'];
  samples: LensSample[];
}
export interface LensCatalogue {
  cameras: LensCamera[];
  lenses: LensEntry[];
  mounts: Record<string, string[]>;
}
export interface LensSelection {
  camera: Pick<LensCamera, 'label' | 'variant' | 'mount' | 'crop'>;
  lens: Pick<LensEntry, 'label' | 'mounts' | 'crop'>;
  focal: number | null;
}

export function readLensSelection(value: unknown): LensSelection | null {
  if (!value || typeof value !== 'object') return null;
  const selection = value as LensSelection;
  const camera = selection.camera, lens = selection.lens;
  if (!camera || !lens || typeof camera.label !== 'string' || typeof camera.variant !== 'string' || typeof camera.mount !== 'string'
    || !Number.isFinite(camera.crop) || typeof lens.label !== 'string' || !Number.isFinite(lens.crop)
    || !Array.isArray(lens.mounts) || !lens.mounts.every(mount => typeof mount === 'string')
    || !(selection.focal === null || (typeof selection.focal === 'number' && Number.isFinite(selection.focal) && selection.focal > 0))) return null;
  return selection;
}

/** Include mounts for which Lensfun lists an adapter, as well as the native mount. */
export function cameraMounts(camera: LensCamera, catalogue: LensCatalogue): Set<string> {
  return new Set([camera.mount, ...(catalogue.mounts[camera.mount] ?? [])]);
}

export function lensFitsCamera(lens: LensEntry, camera: LensCamera, mounts: Set<string>): boolean {
  return camera.crop / lens.crop >= 0.96 && lens.mounts.some(mount => mounts.has(mount));
}

/** Prefer the calibration made with the closest compatible sensor for each lens. */
export function lensesForCamera(catalogue: LensCatalogue, camera: LensCamera, showAll: boolean): LensEntry[] {
  const mounts = cameraMounts(camera, catalogue);
  const chosen = new Map<string, LensEntry>();
  const score = (lens: LensEntry) => {
    const ratio = camera.crop / lens.crop;
    return ratio >= 0.96 ? ratio : 100 + 1 / ratio;
  };
  for (const lens of catalogue.lenses) {
    if (!showAll && !lensFitsCamera(lens, camera, mounts)) continue;
    const key = JSON.stringify([lens.label, [...lens.mounts].sort()]);
    const current = chosen.get(key);
    if (!current || score(lens) < score(current)) chosen.set(key, lens);
  }
  return [...chosen.values()].sort((a, b) => Number(lensFitsCamera(b, camera, mounts)) - Number(lensFitsCamera(a, camera, mounts)));
}

/** Match all search words, regardless of order, punctuation or accents. */
export function matchesLensSearch(text: string, search: string): boolean {
  const normalize = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/α/g, 'alpha').replace(/[^\p{L}\p{N}]+/gu, ' ');
  const haystack = normalize(text);
  const compact = (value: string) => value.replace(/alpha/g, 'a').replace(/\s+/g, '');
  const compactHaystack = compact(haystack);
  return normalize(search).trim().split(/\s+/).every(word => !word || haystack.includes(word) || compactHaystack.includes(compact(word)));
}

/** Use only unambiguous EXIF matches; a missing lens remains a manual choice. */
export function matchPhotoMetadata(catalogue: LensCatalogue, metadata: PhotoCameraMetadata): { camera: LensCamera | null; lens: LensEntry | null; focal: number | null } {
  const key = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/α/g, 'alpha').replace(/[^\p{L}\p{N}]+/gu, '');
  const makerMatches = (a: string, b: string) => !a || !b || a.startsWith(b) || b.startsWith(a);
  const model = key(metadata.model ?? ''), make = key(metadata.make ?? '');
  const focal = typeof metadata.focal_length === 'number' && Number.isFinite(metadata.focal_length) && metadata.focal_length > 0 ? metadata.focal_length : null;
  if (!model) return { camera: null, lens: null, focal };
  const cameras = catalogue.cameras.filter(camera => {
    const maker = key(camera.maker ?? '');
    if (!makerMatches(make, maker)) return false;
    return [camera.label, ...(camera.models ?? [])].some(name => {
      const candidate = key(name);
      return candidate === model || (!!make && candidate === make + model) || (!!maker && (candidate === maker + model || maker + candidate === model));
    });
  });
  const cameraGroups = new Map(cameras.map(camera => [`${camera.mount}|${camera.crop}`, camera]));
  if (cameraGroups.size !== 1) return { camera: null, lens: null, focal };
  const camera = [...cameraGroups.values()][0];
  const lensName = key(metadata.lens_model ?? ''), lensMake = key(metadata.lens_make ?? '');
  if (!lensName) return { camera, lens: null, focal };
  const lenses = lensesForCamera(catalogue, camera, false).filter(lens => {
    const maker = key(lens.maker ?? '');
    if (!makerMatches(lensMake, maker)) return false;
    return [lens.label, ...(lens.models ?? [])].some(name => {
      const candidate = key(name);
      return candidate === lensName || (!!lensMake && candidate === lensMake + lensName) || (!!maker && (candidate === maker + lensName || maker + candidate === lensName));
    });
  });
  return { camera, lens: lenses.length === 1 ? lenses[0] : null, focal };
}

/** Interpolate calibrated coefficients over focal length, with nearest endpoints. */
export function profileAtFocal(camera: LensCamera, lens: LensEntry, focal: number): PhotoLensProfile | null {
  if (!Number.isFinite(focal) || focal <= 0 || camera.crop / lens.crop < 0.96 || !lens.samples.length) return null;
  const samples = lens.samples;
  const rightIndex = samples.findIndex(sample => sample.focal >= focal);
  let coefficients: number[];
  if (rightIndex === 0) {
    coefficients = [...samples[0].terms];
  } else if (rightIndex < 0) {
    coefficients = [...samples[samples.length - 1].terms];
  } else {
    const left = samples[rightIndex - 1], right = samples[rightIndex];
    const previous = samples[rightIndex - 2], next = samples[rightIndex + 1];
    const t = (focal - left.focal) / (right.focal - left.focal);
    const t2 = t * t, t3 = t2 * t;
    coefficients = left.terms.map((term, index) => {
      const y2 = term * left.focal, y3 = right.terms[index] * right.focal;
      const slope2 = previous ? (y3 - previous.terms[index] * previous.focal) / 2 : y3 - y2;
      const slope3 = next ? (next.terms[index] * next.focal - y2) / 2 : y3 - y2;
      return ((2 * t3 - 3 * t2 + 1) * y2 + (t3 - 2 * t2 + t) * slope2
        + (-2 * t3 + 3 * t2) * y3 + (t3 - t2) * slope3) / focal;
    });
  }
  return { model: lens.model, coefficients, calibration_crop: lens.crop, calibration_aspect: lens.aspect, camera_crop: camera.crop };
}
