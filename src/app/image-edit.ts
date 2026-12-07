/**
 * Pure rules of the image editor: default selections, dragging of crop and perspective handles,
 * and the conversion of what the user set into the list of operations the native engine applies.
 * Coordinates are relative to the image (0..1).
 */
import type { ColorBand, EditOperation, PhotoColorGrade, PhotoColorMix, PhotoEffects, PhotoLensProfile, PhotoSharpening } from './models';
import { readLensSelection, type LensSelection } from './lens-profiles';

export interface Box { x: number; y: number; width: number; height: number; }
export interface Pt { x: number; y: number; }
export type EditorTool = 'crop' | 'perspective' | 'adjust';
export type PerspectiveMode = 'auto' | 'artwork' | 'custom' | '1:1' | '4:5' | '3:2' | '16:9';
export interface ArtworkDimensions { width_cm: number | null; height_cm: number | null; }
export type GradeControl = keyof Omit<PhotoColorGrade, 'mixer' | 'mixer_version'>;
export type ColorMixControl = keyof Omit<PhotoColorMix, 'band'>;
export type PhotoGroup = 'legacy' | 'tone' | 'effects' | 'sharpening' | 'lens' | 'color' | 'mixer' | 'orientation';
export type PhotoGroups = Record<PhotoGroup, boolean>;

export interface EditState {
  crop: Box;
  perspective: Pt[];
  perspectiveMode: PerspectiveMode;
  geometryTool: 'crop' | 'perspective' | null;
  artworkRatio: number | null;
  customWidth: number | null;
  customHeight: number | null;
  rotation: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  grade: Omit<PhotoColorGrade, 'mixer' | 'mixer_version'>;
  legacyAdjust: { exposure: number; contrast: number; saturation: number } | null;
  mixer: Partial<Record<ColorBand, Omit<PhotoColorMix, 'band'>>>;
  mixerVersion: number;
  sharpening: PhotoSharpening;
  effects: PhotoEffects;
  lensProfile: PhotoLensProfile | null;
  lensDistortion: number;
  enabledGroups: PhotoGroups;
}

export const MIN_CROP = 0.03;
export const clamp01 = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

export const defaultCrop = (): Box => ({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
export const defaultPerspective = (): Pt[] => [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];

export const neutralGrade = (): EditState['grade'] => ({
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, tint: 0, vibrance: 0, saturation: 0,
});
export const neutralColorMix = () => ({ hue: 0, saturation: 0, luminance: 0 });
export const defaultSharpening = (): PhotoSharpening => ({ amount: 0, radius: 1, detail: 25, masking: 0 });
export const defaultEffects = (): PhotoEffects => ({ texture: 0, clarity: 0, dehaze: 0, noise: 0, moire: 0 });
export const defaultPhotoGroups = (): PhotoGroups => ({ legacy: true, tone: true, effects: true, sharpening: true, lens: true, color: true, mixer: true, orientation: true });

export type PhotoAdjustments = Pick<EditState, 'grade' | 'legacyAdjust' | 'mixer' | 'mixerVersion' | 'sharpening' | 'effects' | 'lensProfile' | 'lensDistortion' | 'enabledGroups'>;
export interface EditorSnapshot { state: EditState; tool: EditorTool; lensSelection?: LensSelection | null; preserve_empty?: boolean; }
export interface EditorResult { operations: EditOperation[]; snapshot: EditorSnapshot; }

/** Restore user presets and earlier snapshots with defaults for fields added later. */
export function readAdjustments(value: unknown): PhotoAdjustments | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<PhotoAdjustments>;
  const grade = neutralGrade(), sharpening = defaultSharpening(), effects = defaultEffects();
  const number = (candidate: unknown, fallback: number, min: number, max: number) =>
    typeof candidate === 'number' && Number.isFinite(candidate) ? Math.min(max, Math.max(min, candidate)) : fallback;
  for (const key of Object.keys(grade) as GradeControl[]) grade[key] = number(raw.grade?.[key], grade[key], key === 'exposure' ? -300 : -100, key === 'exposure' ? 300 : 100);
  for (const key of Object.keys(sharpening) as (keyof PhotoSharpening)[]) {
    sharpening[key] = number(raw.sharpening?.[key], sharpening[key], key === 'radius' ? 0.5 : 0, key === 'radius' ? 3 : key === 'amount' ? 150 : 100);
  }
  for (const key of Object.keys(effects) as (keyof PhotoEffects)[]) effects[key] = number(raw.effects?.[key], 0, key === 'noise' || key === 'moire' ? 0 : -100, 100);
  const mixer: EditState['mixer'] = {};
  for (const band of ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as ColorBand[]) {
    const mix = raw.mixer?.[band];
    if (mix) mixer[band] = { hue: number(mix.hue, 0, -100, 100), saturation: number(mix.saturation, 0, -100, 100), luminance: number(mix.luminance, 0, -100, 100) };
  }
  const lens = raw.lensProfile;
  const expected = lens?.model === 'poly3' ? 1 : lens?.model === 'poly5' ? 2 : lens?.model === 'ptlens' ? 3 : 0;
  const lensProfile = expected && Array.isArray(lens?.coefficients) && lens.coefficients.length === expected
    && lens.coefficients.every(v => Number.isFinite(v) && Math.abs(v) <= 2)
    && Number.isFinite(lens.calibration_crop) && Number.isFinite(lens.calibration_aspect) && Number.isFinite(lens.camera_crop)
    && lens.calibration_crop >= 0.1 && lens.calibration_crop <= 20 && lens.camera_crop >= 0.1 && lens.camera_crop <= 20
    && lens.camera_crop / lens.calibration_crop >= 0.96 && lens.calibration_aspect >= 1 && lens.calibration_aspect <= 4
    && (lens.model === 'poly5' || 1 - lens.coefficients.reduce((a, b) => a + b, 0) > 0.1) ? lens : null;
  const legacyAdjust = raw.legacyAdjust && typeof raw.legacyAdjust === 'object' ? {
    exposure: number(raw.legacyAdjust.exposure, 0, -100, 100), contrast: number(raw.legacyAdjust.contrast, 0, -100, 100),
    saturation: number(raw.legacyAdjust.saturation, 0, -100, 100),
  } : null;
  const mixerVersion = raw.mixerVersion === 2 ? 2 : 1;
  const enabledGroups = defaultPhotoGroups();
  for (const group of Object.keys(enabledGroups) as PhotoGroup[]) {
    if (typeof raw.enabledGroups?.[group] === 'boolean') enabledGroups[group] = raw.enabledGroups[group];
  }
  return { grade, legacyAdjust, mixer, mixerVersion, sharpening, effects, lensProfile, lensDistortion: number(raw.lensDistortion, 0, -100, 100), enabledGroups };
}

export function readSnapshot(value: unknown, dimensions?: ArtworkDimensions | null): EditorSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { state?: Partial<EditState>; tool?: EditorTool; lensSelection?: unknown };
  if (!raw.state || !['crop', 'perspective', 'adjust'].includes(raw.tool ?? '')) return null;
  const state = emptyEditState(dimensions);
  const adjustments = readAdjustments(raw.state);
  if (!adjustments) return null;
  Object.assign(state, adjustments);
  const box = raw.state.crop;
  const validPoint = (point: Pt) => point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
  if (!box || !validPoint(box) || !Number.isFinite(box.width) || !Number.isFinite(box.height)
    || box.width <= 0 || box.height <= 0 || box.x + box.width > 1.000001 || box.y + box.height > 1.000001) return null;
  if (!Array.isArray(raw.state.perspective) || raw.state.perspective.length !== 4 || !raw.state.perspective.every(validPoint)) return null;
  state.crop = { ...box };
  state.perspective = raw.state.perspective.map(point => ({ ...point }));
  const modes: PerspectiveMode[] = ['auto', 'artwork', 'custom', '1:1', '4:5', '3:2', '16:9'];
  if (!raw.state.perspectiveMode || !modes.includes(raw.state.perspectiveMode)) return null;
  state.perspectiveMode = raw.state.perspectiveMode;
  state.geometryTool = raw.state.geometryTool === 'crop' || raw.state.geometryTool === 'perspective' ? raw.state.geometryTool : null;
  state.artworkRatio = typeof raw.state.artworkRatio === 'number' && raw.state.artworkRatio >= 0.1 && raw.state.artworkRatio <= 10 ? raw.state.artworkRatio : null;
  state.customWidth = typeof raw.state.customWidth === 'number' && Number.isFinite(raw.state.customWidth) ? raw.state.customWidth : null;
  state.customHeight = typeof raw.state.customHeight === 'number' && Number.isFinite(raw.state.customHeight) ? raw.state.customHeight : null;
  state.rotation = [0, 90, 180, 270].includes(raw.state.rotation ?? -1) ? raw.state.rotation! : 0;
  state.flipHorizontal = raw.state.flipHorizontal === true;
  state.flipVertical = raw.state.flipVertical === true;
  return { state, tool: raw.tool!, lensSelection: readLensSelection(raw.lensSelection) };
}

/** Recover the editable controls for a legacy edit whose source is known. */
export function snapshotFromOperations(operations: EditOperation[], dimensions?: ArtworkDimensions | null): EditorSnapshot | null {
  const state = emptyEditState(dimensions);
  let tool: EditorTool = 'adjust';
  for (const operation of operations) {
    switch (operation.type) {
      case 'crop': state.crop = { x: operation.x, y: operation.y, width: operation.width, height: operation.height }; state.geometryTool = 'crop'; tool = 'crop'; break;
      case 'perspective':
        state.perspective = operation.points.map(point => ({ ...point }));
        state.geometryTool = 'perspective';
        state.perspectiveMode = operation.outputAspectRatio ? 'custom' : 'auto';
        state.customWidth = operation.outputAspectRatio; state.customHeight = operation.outputAspectRatio ? 1 : null;
        tool = 'perspective'; break;
      case 'rotate': state.rotation = ((operation.degrees % 360) + 360) % 360; break;
      case 'flip': state.flipHorizontal = operation.horizontal; state.flipVertical = operation.vertical; break;
      case 'adjust': state.legacyAdjust = { exposure: operation.exposure * 100, contrast: operation.contrast * 100, saturation: operation.saturation * 100 }; break;
      case 'lens_correction': state.lensDistortion = operation.distortion * 100; break;
      case 'lens_profile': state.lensProfile = operation.settings; break;
      case 'sharpen': state.sharpening = { ...operation.settings, amount: operation.settings.amount * 100, detail: operation.settings.detail * 100, masking: operation.settings.masking * 100 }; break;
      case 'photo_effects': state.effects = Object.fromEntries(Object.entries(operation.settings).map(([key, n]) => [key, n * 100])) as unknown as PhotoEffects; break;
      case 'color_grade': {
        const { mixer, mixer_version, ...grade } = operation.settings;
        state.mixerVersion = mixer_version === 2 ? 2 : 1;
        state.grade = Object.fromEntries(Object.entries(grade).map(([key, n]) => [key, n * 100])) as EditState['grade'];
        state.mixer = Object.fromEntries(mixer.map(mix => [mix.band, { hue: mix.hue * 100, saturation: mix.saturation * 100, luminance: mix.luminance * 100 }]));
        break;
      }
      default: return null;
    }
  }
  return readSnapshot({ state, tool }, dimensions);
}

export function lensOperation(value: number): Extract<EditOperation, { type: 'lens_correction' }> | null {
  return value === 0 ? null : { type: 'lens_correction', distortion: value / 100 };
}

export function lensOperations(state: EditState): EditOperation[] {
  const operations: EditOperation[] = [];
  if (!state.enabledGroups.lens) return operations;
  if (state.lensProfile) operations.push({ type: 'lens_profile', settings: state.lensProfile });
  const manual = lensOperation(state.lensDistortion);
  if (manual) operations.push(manual);
  return operations;
}

function measuredRatio(width: number | null, height: number | null): number | null {
  if (width === null || height === null || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  return ratio >= 0.1 && ratio <= 10 ? ratio : null;
}

export function emptyEditState(dimensions?: ArtworkDimensions | null): EditState {
  const customWidth = dimensions?.width_cm ?? null;
  const customHeight = dimensions?.height_cm ?? null;
  const artworkRatio = measuredRatio(customWidth, customHeight);
  return {
    crop: defaultCrop(), perspective: defaultPerspective(), perspectiveMode: artworkRatio ? 'artwork' : 'auto', geometryTool: null,
    artworkRatio, customWidth, customHeight, rotation: 0, flipHorizontal: false, flipVertical: false,
    grade: neutralGrade(), legacyAdjust: null, mixer: {}, mixerVersion: 2, sharpening: defaultSharpening(), effects: defaultEffects(), lensProfile: null, lensDistortion: 0,
    enabledGroups: defaultPhotoGroups(),
  };
}

export const cropChanged = (box: Box): boolean => {
  const d = defaultCrop();
  return (['x', 'y', 'width', 'height'] as const).some(k => Math.abs(box[k] - d[k]) > 1e-6);
};
export const perspectiveChanged = (points: Pt[]): boolean =>
  defaultPerspective().some((p, i) => Math.abs(p.x - points[i].x) > 1e-6 || Math.abs(p.y - points[i].y) > 1e-6);

/** The largest centred box with the given pixel aspect ratio (width / height). */
export function cropForRatio(ratio: number, imageWidth: number, imageHeight: number): Box {
  if (!(ratio > 0) || !(imageWidth > 0) || !(imageHeight > 0)) return defaultCrop();
  const widthPerHeight = (ratio * imageHeight) / imageWidth;   // normalised width / normalised height
  const width = widthPerHeight >= 1 ? 1 : widthPerHeight;
  const height = widthPerHeight >= 1 ? 1 / widthPerHeight : 1;
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}

/** Drag one corner (0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left) keeping the box inside the image. */
export function moveCropCorner(box: Box, corner: number, point: Pt): Box {
  const p = { x: clamp01(point.x), y: clamp01(point.y) };
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const left = Math.min(p.x, right - MIN_CROP);
  const top = Math.min(p.y, bottom - MIN_CROP);
  const newRight = Math.max(MIN_CROP + box.x, p.x);
  const newBottom = Math.max(MIN_CROP + box.y, p.y);
  switch (corner) {
    case 0: return { x: left, y: top, width: right - left, height: bottom - top };
    case 1: return { x: box.x, y: top, width: newRight - box.x, height: bottom - top };
    case 2: return { x: box.x, y: box.y, width: newRight - box.x, height: newBottom - box.y };
    default: return { x: left, y: box.y, width: right - left, height: newBottom - box.y };
  }
}

export function perspectiveRatio(state: EditState): number | null {
  const fixed: Record<string, number> = { '1:1': 1, '4:5': 4 / 5, '3:2': 3 / 2, '16:9': 16 / 9 };
  if (state.perspectiveMode === 'auto') return null;
  if (state.perspectiveMode === 'artwork') return state.artworkRatio;
  if (state.perspectiveMode !== 'custom') return fixed[state.perspectiveMode];
  return measuredRatio(state.customWidth, state.customHeight);
}

export type BuildResult = { ok: true; operations: EditOperation[] } | { ok: false; error: string };

export function buildOperations(state: EditState, tool?: EditorTool): BuildResult {
  const ratio = perspectiveRatio(state);
  if (state.perspectiveMode === 'custom' && !ratio) {
    const hasMeasures = (state.customWidth ?? 0) > 0 && (state.customHeight ?? 0) > 0;
    return { ok: false, error: hasMeasures ? 'Le proporzioni devono essere comprese tra 1:10 e 10:1.' : 'Inserisci larghezza e altezza dell’opera' };
  }
  const operations: EditOperation[] = lensOperations(state);
  // Prefilling an artwork's proportions must not turn a crop or colour edit into a perspective edit.
  const requestedRatio = ratio !== null && (state.perspectiveMode !== 'artwork' || tool === 'perspective' || state.geometryTool === 'perspective');
  const usePerspective = state.geometryTool === 'perspective' || (state.geometryTool === null && (perspectiveChanged(state.perspective) || requestedRatio));
  if (usePerspective && (perspectiveChanged(state.perspective) || requestedRatio)) {
    operations.push({ type: 'perspective', points: state.perspective.map(p => ({ x: clamp01(p.x), y: clamp01(p.y) })), outputAspectRatio: ratio });
  } else if (!usePerspective && cropChanged(state.crop)) {
    operations.push({ type: 'crop', ...state.crop });
  }
  if (state.enabledGroups.orientation && state.rotation) operations.push({ type: 'rotate', degrees: state.rotation });
  if (state.enabledGroups.orientation && (state.flipHorizontal || state.flipVertical)) operations.push({ type: 'flip', horizontal: state.flipHorizontal, vertical: state.flipVertical });
  if (state.enabledGroups.legacy && state.legacyAdjust && Object.values(state.legacyAdjust).some(value => value !== 0)) {
    operations.push({ type: 'adjust', exposure: state.legacyAdjust.exposure / 100, contrast: state.legacyAdjust.contrast / 100, saturation: state.legacyAdjust.saturation / 100 });
  }
  const mixer = (state.enabledGroups.mixer ? Object.entries(state.mixer) as [ColorBand, Omit<PhotoColorMix, 'band'>][] : []).flatMap(([band, mix]) =>
    mix.hue || mix.saturation || mix.luminance
      ? [{ band, hue: mix.hue / 100, saturation: mix.saturation / 100, luminance: mix.luminance / 100 }]
      : []);
  const { exposure, contrast, highlights, shadows, whites, blacks } = state.enabledGroups.tone ? state.grade : neutralGrade();
  const { temperature, tint, vibrance, saturation } = state.enabledGroups.color ? state.grade : neutralGrade();
  if (mixer.length || [exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, vibrance, saturation].some(value => value !== 0)) {
    operations.push({ type: 'color_grade', settings: {
      exposure: exposure / 100, contrast: contrast / 100, highlights: highlights / 100, shadows: shadows / 100,
      whites: whites / 100, blacks: blacks / 100, temperature: temperature / 100, tint: tint / 100,
      vibrance: vibrance / 100, saturation: saturation / 100, ...(mixer.length && state.mixerVersion === 2 ? { mixer_version: 2 } : {}), mixer,
    } });
  }
  const { texture, clarity, dehaze, noise, moire } = state.effects;
  if (state.enabledGroups.effects && [texture, clarity, dehaze, noise, moire].some(value => value !== 0)) {
    operations.push({ type: 'photo_effects', settings: { texture: texture / 100, clarity: clarity / 100, dehaze: dehaze / 100, noise: noise / 100, moire: moire / 100 } });
  }
  const { amount, radius, detail, masking } = state.sharpening;
  if (state.enabledGroups.sharpening && amount > 0) {
    operations.push({ type: 'sharpen', settings: { amount: amount / 100, radius, detail: detail / 100, masking: masking / 100 } });
  }
  return operations.length ? { ok: true, operations } : { ok: false, error: 'Nessuna modifica da applicare' };
}

/** Keep the same point under the cursor as the zoom changes. All values are relative to the viewport centre. */
export function zoomAt(pan: Pt, anchor: Pt, oldZoom: number, newZoom: number): Pt {
  const scale = newZoom / oldZoom;
  return { x: anchor.x + (pan.x - anchor.x) * scale, y: anchor.y + (pan.y - anchor.y) * scale };
}

export function clampPan(pan: Pt, image: { width: number; height: number }, viewport: { width: number; height: number }, zoom: number): Pt {
  const x = Math.max(0, (image.width * zoom - viewport.width) / 2);
  const y = Math.max(0, (image.height * zoom - viewport.height) / 2);
  return { x: Math.max(-x, Math.min(x, pan.x)), y: Math.max(-y, Math.min(y, pan.y)) };
}
