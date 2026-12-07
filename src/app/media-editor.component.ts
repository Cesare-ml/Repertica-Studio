import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild, ViewEncapsulation } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { api } from './api';
import { AppLanguage, translate } from './i18n';
import {
  buildOperations, clamp01, clampPan, cropForRatio, defaultCrop, defaultPerspective, defaultSharpening, defaultEffects, emptyEditState,
  lensOperations, moveCropCorner, neutralColorMix, neutralGrade, readAdjustments, readSnapshot, zoomAt,
  type ArtworkDimensions, type ColorMixControl, type EditorResult, type EditorSnapshot, type EditorTool, type EditState, type GradeControl, type PerspectiveMode, type Pt, type PhotoAdjustments, type PhotoGroup,
} from './image-edit';
import type { ColorBand, EditOperation, PhotoCameraMetadata, PhotoEffects, PhotoSharpening, PreviewData } from './models';
import { cameraMounts, lensesForCamera, matchPhotoMetadata, matchesLensSearch, profileAtFocal, readLensSelection, type LensCamera, type LensCatalogue, type LensEntry, type LensSelection } from './lens-profiles';

type Drag = { kind: 'pan'; id: number; anchor: Pt } | { kind: 'crop' | 'perspective'; id: number; index: number; offset: Pt };
type LivePreview = { version: number; operations: EditOperation[]; maxSide: number } &
  ({ kind: 'adjust' } | { kind: 'lens'; key: string });

const STAGE_PADDING = 12;
const COLOR_PREVIEW_DELAY = 150;
const MAX_ZOOM = 8;

@Component({
  selector: 'rp-media-editor',
  standalone: true,
  imports: [CommonModule, FormsModule],
  encapsulation: ViewEncapsulation.None,
  templateUrl: './media-editor.component.html',
  styleUrl: './media-editor.component.css',
})
export class MediaEditorComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) src!: string;
  @Input() imageWidth = 1;
  @Input() imageHeight = 1;
  @Input() artworkDimensions: ArtworkDimensions | null = null;
  @Input() language: AppLanguage = 'it';
  @Input() applying = false;
  @Input() previewFn: ((operations: EditOperation[], maxSide?: number) => Promise<PreviewData>) | null = null;
  @Input() initialSnapshot: EditorSnapshot | null = null;
  @Input() cameraMetadata: PhotoCameraMetadata | null = null;
  @Input() sessionToken: unknown = null;
  @Input() canRestoreSource = false;
  @Input() legacySources: { id: string; number: number; original: boolean }[] = [];
  @Output() applied = new EventEmitter<EditorResult>();
  @Output() restartFromOriginal = new EventEmitter<void>();
  @Output() recoverLegacy = new EventEmitter<string>();
  @Output() cancelled = new EventEmitter<void>();
  @ViewChild('stage') stage!: ElementRef<HTMLElement>;
  @ViewChild('frame') frame!: ElementRef<HTMLElement>;

  readonly tools: { key: EditorTool; label: string }[] = [
    { key: 'crop', label: 'Ritaglia' }, { key: 'perspective', label: 'Correggi prospettiva' },
    { key: 'adjust', label: 'Regolazioni foto' },
  ];
  readonly corners = [0, 1, 2, 3];
  readonly ratios = [
    { label: '1:1', value: 1 }, { label: '4:5', value: 4 / 5 }, { label: '3:2', value: 3 / 2 }, { label: '16:9', value: 16 / 9 },
  ];
  readonly toneControls: { field: GradeControl; label: string }[] = [
    { field: 'exposure', label: 'Esposizione' }, { field: 'contrast', label: 'Contrasto' },
    { field: 'highlights', label: 'Alte luci' }, { field: 'shadows', label: 'Ombre' },
    { field: 'whites', label: 'Bianchi' }, { field: 'blacks', label: 'Neri' },
  ];
  readonly colorControls: { field: GradeControl; label: string }[] = [
    { field: 'temperature', label: 'Temperatura' }, { field: 'tint', label: 'Tinta' },
    { field: 'vibrance', label: 'Vividezza' }, { field: 'saturation', label: 'Saturazione' },
  ];
  readonly bands: { key: ColorBand; label: string; color: string }[] = [
    { key: 'red', label: 'Rosso', color: '#cf4548' },
    { key: 'orange', label: 'Arancione', color: '#df7c35' },
    { key: 'yellow', label: 'Giallo', color: '#dbaf34' },
    { key: 'green', label: 'Verde', color: '#63924b' },
    { key: 'aqua', label: 'Acquamarina', color: '#3a9d97' },
    { key: 'blue', label: 'Blu', color: '#4c77c6' },
    { key: 'purple', label: 'Viola', color: '#8663ad' },
    { key: 'magenta', label: 'Magenta', color: '#bd5892' },
  ];
  readonly mixerControls: { field: ColorMixControl; label: string }[] = [
    { field: 'hue', label: 'Tonalità' }, { field: 'saturation', label: 'Saturazione' },
    { field: 'luminance', label: 'Luminanza' },
  ];
  readonly sharpeningControls: { field: keyof PhotoSharpening; label: string; min: number; max: number; step: number }[] = [
    { field: 'amount', label: 'Quantità', min: 0, max: 150, step: 1 },
    { field: 'radius', label: 'Raggio', min: 0.5, max: 3, step: 0.1 },
    { field: 'detail', label: 'Dettaglio', min: 0, max: 100, step: 1 },
    { field: 'masking', label: 'Mascheratura', min: 0, max: 100, step: 1 },
  ];
  readonly effectControls: { field: keyof PhotoEffects; label: string; min: number }[] = [
    { field: 'texture', label: 'Texture', min: -100 },
    { field: 'clarity', label: 'Chiarezza', min: -100 },
    { field: 'dehaze', label: 'Rimozione foschia', min: -100 },
    { field: 'noise', label: 'Riduzione rumore', min: 0 },
    { field: 'moire', label: 'Moiré', min: 0 },
  ];
  readonly legacyControls: { field: 'exposure' | 'contrast' | 'saturation'; label: string }[] = [
    { field: 'exposure', label: 'Esposizione' }, { field: 'contrast', label: 'Contrasto' }, { field: 'saturation', label: 'Saturazione' },
  ];
  readonly builtinPresets: { id: string; label: string; settings: Partial<PhotoAdjustments> }[] = [
    { id: 'builtin:neutral', label: 'Riproduzione neutra', settings: { mixerVersion: 2, sharpening: { amount: 40, radius: 1, detail: 25, masking: 35 } } },
    { id: 'builtin:soft', label: 'Luce morbida', settings: { mixerVersion: 2, grade: { ...neutralGrade(), highlights: -12, shadows: 12, contrast: -5 }, sharpening: { amount: 35, radius: 1, detail: 25, masking: 30 } } },
    { id: 'builtin:detail', label: 'Dettagli accentuati', settings: { mixerVersion: 2, effects: { ...defaultEffects(), texture: 18, clarity: 8 }, sharpening: { amount: 65, radius: 1, detail: 35, masking: 45 } } },
    { id: 'builtin:mono', label: 'Bianco e nero', settings: { mixerVersion: 2, grade: { ...neutralGrade(), saturation: -100, contrast: 8 }, sharpening: { amount: 45, radius: 1, detail: 25, masking: 30 } } },
  ];

  tool: EditorTool = 'crop';
  state: EditState = emptyEditState();
  zoom = 1;
  pan: Pt = { x: 0, y: 0 };
  activeBand = this.bands[0];
  resultPreview: PreviewData | null = null;
  colorPreview: PreviewData | null = null;
  showLensGrid = false;
  lensCatalogue: LensCatalogue | null = null;
  lensCatalogueLoading = false;
  lensCatalogueError = false;
  cameraSearch = '';
  lensSearch = '';
  filteredCameras: LensCamera[] = [];
  filteredLenses: LensEntry[] = [];
  selectedCamera: LensCamera | null = null;
  selectedLens: LensEntry | null = null;
  lensFocal: number | null = null;
  lensEnabled = true;
  metadataDetected = false;
  photoPresets: { id: string; name: string; settings: unknown }[] = [];
  selectedPreset = '';
  presetName = '';
  presetMessage = '';
  presetBusy = false;
  selectedLegacySource = '';
  showOriginal = false;
  previewUpdating = false;
  error = '';
  busy = false;

  private drag: Drag | null = null;
  private lensPreview: { key: string; image: PreviewData } | null = null;
  private pendingLensSelection: LensSelection | null = null;
  private pendingPhotoMetadata: PhotoCameraMetadata | null = null;
  private metadataFocal: number | null = null;
  private previewVersion = 0;
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingLive: LivePreview | null = null;
  private liveInFlight = false;
  private destroyed = false;

  constructor(private readonly change: ChangeDetectorRef) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['src'] && !changes['sessionToken']) return;
    const restored = readSnapshot(this.initialSnapshot, this.artworkDimensions);
    this.state = restored?.state ?? emptyEditState(this.artworkDimensions);
    this.clearPreview();
    this.cancelLive();
    this.colorPreview = null;
    this.lensPreview = null;
    this.pendingLensSelection = restored?.lensSelection ?? null;
    this.pendingPhotoMetadata = restored ? null : this.cameraMetadata;
    this.metadataFocal = this.pendingPhotoMetadata?.focal_length ?? null;
    this.selectedCamera = null;
    this.selectedLens = null;
    this.cameraSearch = '';
    this.lensSearch = '';
    this.lensFocal = null;
    this.lensEnabled = restored?.lensSelection ? !!this.state.lensProfile : true;
    this.metadataDetected = false;
    this.selectedLegacySource = '';
    this.filteredCameras = this.lensCatalogue?.cameras ?? [];
    this.filteredLenses = [];
    this.showLensGrid = false;
    this.showOriginal = false;
    this.tool = restored?.tool ?? 'crop';
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.activeBand = this.bands[0];
    this.drag = null;
    this.restoreLensSelection();
    if (this.pendingPhotoMetadata?.model) void this.loadLensCatalogue();
    if (restored) { this.scheduleLive(); if (this.tool === 'adjust') void this.loadPhotoPresets(); }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.cancelLive();
  }

  tr(key: string): string { return translate(key, this.language); }

  private get lensKey(): string { return JSON.stringify(lensOperations(this.state)); }
  private get correctedInput(): PreviewData | null {
    return this.lensPreview?.key === this.lensKey ? this.lensPreview.image : null;
  }
  get lensPending(): boolean { return this.tool !== 'adjust' && lensOperations(this.state).length > 0 && !this.correctedInput; }
  get zoomable(): boolean { return !this.resultPreview && !this.lensPending; }
  get editingGeometry(): boolean { return this.tool !== 'adjust' && this.zoomable; }
  get panning(): boolean { return this.drag?.kind === 'pan'; }
  get displayedPreview(): PreviewData | null {
    if (this.tool === 'adjust' && this.showOriginal) return null;
    return this.resultPreview ?? (this.tool === 'adjust' ? this.colorPreview : this.correctedInput);
  }
  get displayedAspectRatio(): number {
    const preview = this.displayedPreview;
    return (preview?.width ?? this.imageWidth) / (preview?.height ?? this.imageHeight);
  }
  get viewportTransform(): string | null {
    return this.zoomable ? 'translate(' + this.pan.x + 'px, ' + this.pan.y + 'px) scale(' + this.zoom + ')' : null;
  }
  get zoomPercent(): number { return Math.round(this.zoom * 100); }
  get canZoomIn(): boolean { return this.zoom < MAX_ZOOM; }
  get polygon(): string { return this.state.perspective.map(point => (point.x * 100) + ',' + (point.y * 100)).join(' '); }
  get gridLines(): { x1: number; y1: number; x2: number; y2: number }[] {
    const [a, b, c, d] = this.state.perspective;
    const mix = (p: Pt, q: Pt, t: number) => ({ x: (p.x + (q.x - p.x) * t) * 100, y: (p.y + (q.y - p.y) * t) * 100 });
    return [1 / 3, 2 / 3].flatMap(t => {
      const top = mix(a, b, t), bottom = mix(d, c, t), left = mix(a, d, t), right = mix(b, c, t);
      return [{ x1: top.x, y1: top.y, x2: bottom.x, y2: bottom.y }, { x1: left.x, y1: left.y, x2: right.x, y2: right.y }];
    });
  }

  setTool(tool: EditorTool): void {
    if (tool === this.tool || this.applying) return;
    if (tool === 'adjust' || this.tool === 'adjust') this.fitImage();
    this.tool = tool;
    if (tool === 'crop' || tool === 'perspective') this.state.geometryTool = tool;
    if (tool === 'adjust') void this.loadPhotoPresets();
    this.drag = null;
    this.clearPreview();
    this.showOriginal = false;
    this.scheduleLive();
  }

  ratio(value: number): void {
    this.state.crop = cropForRatio(value, this.imageWidth, this.imageHeight);
    this.clearPreview();
  }
  resetCrop(): void {
    this.state.crop = defaultCrop();
    this.clearPreview();
  }
  setPerspectiveMode(mode: PerspectiveMode): void {
    this.state.perspectiveMode = mode;
    this.clearPreview();
  }
  setCustomDimension(key: 'customWidth' | 'customHeight', value: number | null): void {
    this.state[key] = value;
    this.clearPreview();
  }
  resetPerspective(): void {
    const defaults = emptyEditState(this.artworkDimensions);
    this.state.perspective = defaultPerspective();
    this.state.perspectiveMode = defaults.perspectiveMode;
    this.state.customWidth = defaults.customWidth;
    this.state.customHeight = defaults.customHeight;
    this.clearPreview();
  }

  private boundPan(pan: Pt, zoom: number): Pt {
    const stage = this.stage.nativeElement;
    const frame = this.frame.nativeElement;
    return clampPan(pan, { width: frame.offsetWidth, height: frame.offsetHeight }, {
      width: stage.clientWidth - 2 * STAGE_PADDING, height: stage.clientHeight - 2 * STAGE_PADDING,
    }, zoom);
  }
  resizeViewport(): void {
    if (this.zoomable && this.stage && this.frame) this.pan = this.boundPan(this.pan, this.zoom);
  }
  changeZoom(factor: number, anchor: Pt = { x: 0, y: 0 }): void {
    if (!this.zoomable || this.applying) return;
    const previousSize = this.livePreviewSize;
    const next = Math.min(MAX_ZOOM, Math.max(1, this.zoom * factor));
    this.pan = this.boundPan(zoomAt(this.pan, anchor, this.zoom, next), next);
    this.zoom = next;
    if (this.tool === 'adjust' && previousSize !== this.livePreviewSize) {
      this.previewVersion++;
      this.scheduleLive();
    }
  }
  fitImage(): void {
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
  }
  zoomWithWheel(event: WheelEvent): void {
    if (!this.zoomable || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const rect = this.stage.nativeElement.getBoundingClientRect();
    this.changeZoom(event.deltaY < 0 ? 1.2 : 1 / 1.2, {
      x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2,
    });
  }

  private pointOnImage(event: PointerEvent): Pt {
    const rect = this.frame.nativeElement.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  }
  cornerPoint(kind: 'crop' | 'perspective', index: number): Pt {
    if (kind === 'perspective') return this.state.perspective[index];
    const { x, y, width, height } = this.state.crop;
    return { x: index === 0 || index === 3 ? x : x + width, y: index < 2 ? y : y + height };
  }
  private moveCorner(kind: 'crop' | 'perspective', index: number, point: Pt): void {
    if (kind === 'crop') this.state.crop = moveCropCorner(this.state.crop, index, point);
    else this.state.perspective[index] = { x: clamp01(point.x), y: clamp01(point.y) };
    this.clearPreview();
  }
  nudgeCorner(event: KeyboardEvent, kind: 'crop' | 'perspective', index: number): void {
    const direction: Record<string, Pt> = {
      ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
    };
    const delta = direction[event.key];
    if (!delta || this.applying) return;
    event.preventDefault();
    const point = this.cornerPoint(kind, index);
    const step = event.shiftKey ? 10 : 1;
    this.moveCorner(kind, index, { x: point.x + delta.x * step / this.imageWidth, y: point.y + delta.y * step / this.imageHeight });
  }
  startCorner(event: PointerEvent, kind: 'crop' | 'perspective', index: number): void {
    if (event.button !== 0 || this.drag || this.applying) return;
    event.stopPropagation();
    const pointer = this.pointOnImage(event);
    const point = this.cornerPoint(kind, index);
    this.drag = { kind, id: event.pointerId, index, offset: { x: pointer.x - point.x, y: pointer.y - point.y } };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  startPan(event: PointerEvent): void {
    if (event.button !== 0 || this.drag || !this.zoomable || this.zoom <= 1 || this.applying) return;
    this.drag = { kind: 'pan', id: event.pointerId, anchor: { x: event.clientX - this.pan.x, y: event.clientY - this.pan.y } };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    if (drag.kind === 'pan') {
      this.pan = this.boundPan({ x: event.clientX - drag.anchor.x, y: event.clientY - drag.anchor.y }, this.zoom);
    } else {
      const point = this.pointOnImage(event);
      this.moveCorner(drag.kind, drag.index, { x: point.x - drag.offset.x, y: point.y - drag.offset.y });
    }
  }
  stopDrag(event: PointerEvent): void {
    if (this.drag?.id === event.pointerId) this.drag = null;
  }

  gradeValue(field: GradeControl): number { return this.state.grade[field]; }
  changeGrade(field: GradeControl, value: number): void {
    this.state.grade[field] = value;
    this.adjustmentsChanged();
  }
  mixValue(field: ColorMixControl): number {
    return this.state.mixer[this.activeBand.key]?.[field] ?? 0;
  }
  changeMix(field: ColorMixControl, value: number): void {
    this.state.mixerVersion = 2;
    const band = this.activeBand.key;
    const mix = this.state.mixer[band] ?? neutralColorMix();
    mix[field] = value;
    this.state.mixer[band] = mix;
    this.adjustmentsChanged();
  }
  resetMix(): void {
    this.state.mixerVersion = 2;
    delete this.state.mixer[this.activeBand.key];
    this.adjustmentsChanged();
  }
  resetGrade(): void {
    this.state.grade = neutralGrade();
    this.state.legacyAdjust = null;
    this.state.mixer = {};
    this.state.mixerVersion = 2;
    this.adjustmentsChanged();
  }
  changeSharpening(field: keyof PhotoSharpening, value: number): void {
    this.state.sharpening[field] = value;
    this.adjustmentsChanged();
  }
  resetSharpeningSlider(field: keyof PhotoSharpening): void {
    this.changeSharpening(field, defaultSharpening()[field]);
  }
  resetSharpening(): void {
    this.state.sharpening = defaultSharpening();
    this.adjustmentsChanged();
  }
  changeEffect(field: keyof PhotoEffects, value: number): void {
    this.state.effects[field] = value;
    this.adjustmentsChanged();
  }
  resetEffects(): void {
    this.state.effects = defaultEffects();
    this.adjustmentsChanged();
  }
  private currentAdjustments(): PhotoAdjustments {
    const { grade, legacyAdjust, mixer, mixerVersion, sharpening, effects, lensProfile, lensDistortion, enabledGroups } = this.state;
    return { grade, legacyAdjust, mixer, mixerVersion, sharpening, effects, lensProfile, lensDistortion, enabledGroups };
  }
  async loadPhotoPresets(): Promise<void> {
    try { this.photoPresets = await api.photoPresetList(); }
    catch (error) { this.error = typeof error === 'string' ? error : 'Operazione non riuscita'; }
    if (!this.destroyed) this.change.detectChanges();
  }
  async savePhotoPreset(): Promise<void> {
    if (this.presetBusy || !this.presetName.trim()) return;
    this.presetBusy = true; this.presetMessage = ''; this.error = '';
    try {
      await api.photoPresetSave(this.presetName.trim(), { ...this.currentAdjustments(), lensSelection: this.currentLensSelection() });
      await this.loadPhotoPresets();
      this.selectedPreset = this.photoPresets.find(item => item.name === this.presetName.trim())?.id ?? '';
      this.presetName = '';
      this.presetMessage = 'Profilo salvato';
    } catch (error) { this.error = typeof error === 'string' ? error : 'Operazione non riuscita'; }
    finally { this.presetBusy = false; if (!this.destroyed) this.change.detectChanges(); }
  }
  get isBuiltinPreset(): boolean { return this.builtinPresets.some(item => item.id === this.selectedPreset); }
  applyPhotoPreset(): void {
    const builtin = this.builtinPresets.find(item => item.id === this.selectedPreset);
    const preset = builtin ?? this.photoPresets.find(item => item.id === this.selectedPreset);
    const settings = readAdjustments(preset?.settings);
    if (!settings) { this.error = 'Profilo non valido'; return; }
    const optics = { lensProfile: this.state.lensProfile, lensDistortion: this.state.lensDistortion };
    const previousGroups = this.state.enabledGroups;
    Object.assign(this.state, settings);
    // Presets do not change the photograph's geometry; keep the orientation switch too.
    this.state.enabledGroups.orientation = previousGroups.orientation;
    if (builtin) {
      Object.assign(this.state, optics);
      this.state.enabledGroups.lens = previousGroups.lens;
    } else {
      this.selectedCamera = null; this.selectedLens = null; this.lensFocal = null;
      this.cameraSearch = ''; this.lensSearch = '';
      this.pendingLensSelection = readLensSelection((preset?.settings as { lensSelection?: unknown })?.lensSelection);
      this.lensEnabled = this.pendingLensSelection ? !!settings.lensProfile : true;
      this.metadataDetected = false;
      this.restoreLensSelection();
      this.filterCameras();
    }
    this.presetMessage = 'Profilo applicato';
    this.adjustmentsChanged();
  }
  async deletePhotoPreset(): Promise<void> {
    if (this.presetBusy || !this.selectedPreset || this.isBuiltinPreset) return;
    this.presetBusy = true; this.presetMessage = ''; this.error = '';
    try {
      await api.photoPresetDelete(this.selectedPreset);
      this.selectedPreset = '';
      await this.loadPhotoPresets();
      this.presetMessage = 'Profilo eliminato';
    } catch (error) { this.error = typeof error === 'string' ? error : 'Operazione non riuscita'; }
    finally { this.presetBusy = false; if (!this.destroyed) this.change.detectChanges(); }
  }
  removeLensProfile(): void {
    this.selectedLens = null; this.lensFocal = null; this.state.lensProfile = null; this.pendingLensSelection = null;
    this.adjustmentsChanged();
  }

  commitNumber(event: Event, current: number, min: number, max: number, update: (value: number) => void): void {
    const input = event.target as HTMLInputElement;
    const parsed = input.value.trim() ? Number(input.value) : current;
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : current;
    input.value = String(value);
    update(value);
  }
  commitGrade(event: Event, field: GradeControl): void {
    const exposure = field === 'exposure';
    this.commitNumber(event, this.gradeValue(field) / (exposure ? 100 : 1), exposure ? -3 : -100, exposure ? 3 : 100,
      value => this.changeGrade(field, exposure ? Math.round(value * 100) : Math.round(value)));
  }
  commitSharpening(event: Event, field: keyof PhotoSharpening, min: number, max: number): void {
    this.commitNumber(event, this.state.sharpening[field], min, max, value => this.changeSharpening(field, field === 'radius' ? value : Math.round(value)));
  }
  commitEffect(event: Event, field: keyof PhotoEffects, min: number): void {
    this.commitNumber(event, this.state.effects[field], min, 100, value => this.changeEffect(field, Math.round(value)));
  }
  commitMix(event: Event, field: ColorMixControl): void {
    this.commitNumber(event, this.mixValue(field), -100, 100, value => this.changeMix(field, Math.round(value)));
  }
  commitLens(event: Event): void {
    this.commitNumber(event, this.state.lensDistortion, -100, 100, value => this.changeLensDistortion(Math.round(value)));
  }
  changeLegacy(field: 'exposure' | 'contrast' | 'saturation', value: number): void {
    if (!this.state.legacyAdjust) return;
    this.state.legacyAdjust[field] = value;
    this.adjustmentsChanged();
  }
  commitLegacy(event: Event, field: 'exposure' | 'contrast' | 'saturation'): void {
    this.commitNumber(event, this.state.legacyAdjust?.[field] ?? 0, -100, 100, value => this.changeLegacy(field, Math.round(value)));
  }
  changeLensDistortion(value: number): void {
    this.state.lensDistortion = value;
    this.adjustmentsChanged();
  }
  setGroupEnabled(group: PhotoGroup, enabled: boolean): void {
    this.state.enabledGroups[group] = enabled;
    this.adjustmentsChanged();
  }

  async loadLensCatalogue(): Promise<void> {
    if (this.lensCatalogue) { this.applyPhotoMetadata(); return; }
    if (this.lensCatalogueLoading) return;
    this.lensCatalogueLoading = true;
    this.lensCatalogueError = false;
    try {
      this.lensCatalogue = JSON.parse(await api.lensProfiles()) as LensCatalogue;
      this.restoreLensSelection();
      this.applyPhotoMetadata();
      this.filterCameras();
    } catch {
      this.lensCatalogueError = true;
    } finally {
      this.lensCatalogueLoading = false;
      if (!this.destroyed) this.change.detectChanges();
    }
  }

  filterCameras(): void {
    this.filteredCameras = (this.lensCatalogue?.cameras ?? []).filter(camera =>
      matchesLensSearch(`${camera.label} ${camera.display ?? ''} ${camera.variant} ${camera.search} ${camera.mount}`, this.cameraSearch));
  }
  filterLenses(): void {
    const catalogue = this.lensCatalogue, camera = this.selectedCamera;
    if (!catalogue || !camera) { this.filteredLenses = []; return; }
    this.filteredLenses = lensesForCamera(catalogue, camera, true).filter(lens =>
      matchesLensSearch(`${lens.label} ${lens.search} ${lens.mounts.join(' ')}`, this.lensSearch));
  }
  selectCamera(camera: LensCamera | null): void {
    this.pendingLensSelection = null;
    this.pendingPhotoMetadata = null; this.metadataDetected = false; this.lensEnabled = true;
    this.selectedCamera = camera;
    this.selectedLens = null;
    this.lensSearch = '';
    this.lensFocal = null;
    this.filterCameras();
    this.filterLenses();
    this.updateLensProfile();
  }
  selectLens(lens: LensEntry | null): void {
    this.pendingLensSelection = null;
    this.pendingPhotoMetadata = null; this.metadataDetected = false; this.lensEnabled = true;
    this.selectedLens = lens;
    this.lensFocal = lens ? (this.metadataFocal ?? (lens.samples[0].focal === lens.samples[lens.samples.length - 1].focal ? lens.samples[0].focal : null)) : null;
    this.filterLenses();
    this.updateLensProfile();
  }
  get focalRange(): string {
    if (!this.selectedLens) return '';
    const samples = this.selectedLens.samples;
    return samples[0].focal === samples[samples.length - 1].focal
      ? `${samples[0].focal} mm` : `${samples[0].focal}–${samples[samples.length - 1].focal} mm`;
  }
  get incompatibleLens(): boolean {
    return !!this.selectedCamera && !!this.selectedLens && this.selectedCamera.crop / this.selectedLens.crop < 0.96;
  }
  get unlistedMount(): boolean {
    if (!this.selectedCamera || !this.selectedLens || !this.lensCatalogue) return false;
    const mounts = cameraMounts(this.selectedCamera, this.lensCatalogue);
    return !this.selectedLens.mounts.some(mount => mounts.has(mount));
  }
  get focalOutsideCalibration(): boolean {
    if (!this.selectedLens || this.lensFocal === null || this.lensFocal <= 0) return false;
    const samples = this.selectedLens.samples;
    return this.lensFocal < samples[0].focal || this.lensFocal > samples[samples.length - 1].focal;
  }
  updateLensProfile(): void {
    const camera = this.selectedCamera, lens = this.selectedLens, focal = this.lensFocal;
    this.state.lensProfile = this.lensEnabled && camera && lens && focal !== null ? profileAtFocal(camera, lens, focal) : null;
    this.adjustmentsChanged();
  }
  private applyPhotoMetadata(): void {
    const catalogue = this.lensCatalogue, metadata = this.pendingPhotoMetadata;
    if (!catalogue || !metadata || this.selectedCamera || this.state.lensProfile) return;
    this.pendingPhotoMetadata = null;
    const match = matchPhotoMetadata(catalogue, metadata);
    if (!match.camera) return;
    this.selectedCamera = match.camera;
    this.selectedLens = match.lens;
    this.lensFocal = match.lens ? match.focal : null;
    this.metadataDetected = true;
    this.filterCameras();
    this.filterLenses();
    if (this.selectedLens && this.lensFocal !== null) this.updateLensProfile();
  }
  private currentLensSelection(): LensSelection | null {
    const camera = this.selectedCamera, lens = this.selectedLens;
    if (!camera || !lens) return this.pendingLensSelection;
    return { camera: { label: camera.label, variant: camera.variant, mount: camera.mount, crop: camera.crop },
      lens: { label: lens.label, mounts: [...lens.mounts], crop: lens.crop }, focal: this.lensFocal };
  }
  private restoreLensSelection(): void {
    const catalogue = this.lensCatalogue, selection = this.pendingLensSelection;
    if (!catalogue || !selection) return;
    const camera = catalogue.cameras.find(item => item.label === selection.camera.label && item.variant === selection.camera.variant
      && item.mount === selection.camera.mount && item.crop === selection.camera.crop);
    const lens = catalogue.lenses.find(item => item.label === selection.lens.label && item.crop === selection.lens.crop
      && item.mounts.join('|') === selection.lens.mounts.join('|'));
    if (!camera || !lens) return;
    this.selectedCamera = camera; this.selectedLens = lens; this.lensFocal = selection.focal;
    this.pendingLensSelection = null;
    this.filterCameras(); this.filterLenses();
  }
  retryLensPreview(): void {
    this.clearPreview();
    this.scheduleLive();
  }
  adjustmentsChanged(): void {
    this.clearPreview();
    this.showOriginal = false;
    this.scheduleLive();
  }

  private clearPreview(): void {
    this.previewVersion++;
    this.resultPreview = null;
    this.error = '';
  }
  private cancelLive(): void {
    if (this.liveTimer !== null) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    this.pendingLive = null;
    this.previewUpdating = false;
  }

  private get livePreviewSize(): number { return this.zoom >= 2.5 ? 2200 : this.zoom >= 1.5 ? 1400 : 900; }

  private scheduleLive(): void {
    this.cancelLive();
    if (!this.previewFn) return;
    const version = this.previewVersion;
    let request: LivePreview;
    if (this.tool === 'adjust') {
      const built = buildOperations(this.state);
      if (!built.ok) {
        this.colorPreview = null;
        return;
      }
      request = { kind: 'adjust', version, operations: built.operations, maxSide: this.livePreviewSize };
    } else {
      const operations = lensOperations(this.state);
      if (!operations.length || !this.lensPending) return;
      request = { kind: 'lens', key: this.lensKey, version, operations, maxSide: 2400 };
    }
    this.previewUpdating = true;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      this.pendingLive = request;
      void this.renderLive();
    }, request.kind === 'adjust' ? COLOR_PREVIEW_DELAY : 0);
  }
  private async renderLive(): Promise<void> {
    const request = this.pendingLive;
    const render = this.previewFn;
    if (this.liveInFlight || !request || !render) return;
    this.pendingLive = null;
    this.liveInFlight = true;
    const isCurrent = () => !this.destroyed && request.version === this.previewVersion;
    try {
      const preview = await render(request.operations, request.maxSide);
      if (isCurrent()) {
        if (request.kind === 'lens') this.lensPreview = { key: request.key, image: preview };
        else this.colorPreview = preview;
      }
    } catch (error) {
      if (isCurrent()) this.error = typeof error === 'string' ? error : 'Operazione non riuscita';
    } finally {
      this.liveInFlight = false;
      if (isCurrent()) {
        this.previewUpdating = false;
        this.change.detectChanges();
      }
      if (!this.destroyed && this.pendingLive) void this.renderLive();
    }
  }

  async preview(): Promise<void> {
    if (this.busy || this.applying || this.lensPending || !this.previewFn) return;
    const built = buildOperations(this.state, this.tool);
    if (!built.ok) { this.error = built.error; return; }
    this.clearPreview();
    this.cancelLive();
    this.showOriginal = false;
    const version = this.previewVersion;
    this.busy = true;
    try {
      const result = await this.previewFn(built.operations, this.state.sharpening.amount ? 2400 : undefined);
      if (version === this.previewVersion && !this.destroyed) this.resultPreview = result;
    } catch (error) {
      if (version === this.previewVersion && !this.destroyed) this.error = typeof error === 'string' ? error : 'Operazione non riuscita';
    } finally {
      this.busy = false;
      if (!this.destroyed) this.change.detectChanges();
    }
  }
  leaveResult(): void {
    this.resultPreview = null;
    this.scheduleLive();
  }
  apply(): void {
    if (this.busy || this.applying || this.lensPending) return;
    const built = buildOperations(this.state, this.tool);
    if (!built.ok) {
      if (built.error === 'Nessuna modifica da applicare' && Object.values(this.state.enabledGroups).some(enabled => !enabled)) {
        this.error = '';
        this.applied.emit({ operations: [], snapshot: structuredClone({ state: this.state, tool: this.tool, lensSelection: this.currentLensSelection(), preserve_empty: true }) });
      } else if (built.error === 'Nessuna modifica da applicare' && this.canRestoreSource) {
        this.error = '';
        this.applied.emit({ operations: [], snapshot: structuredClone({ state: this.state, tool: this.tool, lensSelection: this.currentLensSelection() }) });
      } else this.error = built.error;
      return;
    }
    this.error = '';
    this.applied.emit({ operations: built.operations, snapshot: structuredClone({ state: this.state, tool: this.tool, lensSelection: this.currentLensSelection() }) });
  }
}
