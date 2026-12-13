import { accountKey } from './account-scope';

/**
 * Graphic templates and paper formats of the printed certificate. The layout is only the way the
 * frozen certificate is drawn: it never changes its data, serial or SHA-256, so it is a preference
 * of this computer (kept per certificate) and not part of the archive record.
 */
export type CertificateTemplateId = 'pergamena' | 'filigrana' | 'velluto' | 'liberty' | 'classico' | 'galleria' | 'cornice' | 'notte' | 'editoriale' | 'atelier' | 'deco' | 'acquerello';
export type CertificateFormatId = 'a3' | 'a4' | 'a5' | 'a6' | 'letter' | '20x30' | '13x18' | 'q21' | 'q30';
export type CertificateOrientation = 'portrait' | 'landscape';
export type CertificateShape = CertificateOrientation | 'square';

export interface CertificateLayout {
  template: CertificateTemplateId;
  format: CertificateFormatId;
  orientation: CertificateOrientation;
}
/** `vintage` templates are listed first, as the precious ones. */
export interface CertificateTemplate { id: CertificateTemplateId; name: string; description: string; vintage: boolean; }
export interface CertificateFormat { id: CertificateFormatId; name: string; width: number; height: number; }

/** Names and descriptions are Italian UI keys, translated by the interface. */
export const CERTIFICATE_TEMPLATES: readonly CertificateTemplate[] = [
  { id: 'pergamena', vintage: true, name: 'Pergamena antica', description: 'Carta invecchiata, titolo in calligrafia, fregi a inchiostro e sigillo di ceralacca.' },
  { id: 'filigrana', vintage: true, name: 'Filigrana', description: 'Bordo a trama finissima e rosette, come un titolo d’epoca stampato a incisione.' },
  { id: 'velluto', vintage: true, name: 'Velluto reale', description: 'Bordeaux profondo, oro, cornice dorata attorno all’opera. Da stampare in tipografia o in PDF.' },
  { id: 'liberty', vintage: true, name: 'Liberty', description: 'Stile floreale di inizio Novecento: tralci, fiori e opera sotto un arco.' },
  { id: 'cornice', vintage: true, name: 'Cornice d’oro', description: 'Doppia cornice dorata con fregi agli angoli e sigillo con le iniziali.' },
  { id: 'deco', vintage: true, name: 'Art Déco', description: 'Geometrie nere e oro, ventagli agli angoli.' },
  { id: 'classico', vintage: false, name: 'Classico', description: 'Il certificato di sempre: avorio, filetti oro e opera in grande.' },
  { id: 'galleria', vintage: false, name: 'Galleria bianca', description: 'Bianco, essenziale e arioso, come il catalogo di una galleria.' },
  { id: 'notte', vintage: false, name: 'Notte', description: 'Fondo blu notte e dettagli oro. Usa molto inchiostro: ideale in PDF o in tipografia.' },
  { id: 'editoriale', vintage: false, name: 'Editoriale', description: 'Titolo grande e accento terracotta, con il ritmo di una rivista d’arte.' },
  { id: 'atelier', vintage: false, name: 'Atelier', description: 'Fascia verde laterale con il titolo in verticale.' },
  { id: 'acquerello', vintage: false, name: 'Acquerello', description: 'Velature di colore tenui, angoli morbidi e firma in corsivo.' },
];

/** Sizes in millimetres, upright (portrait). */
export const CERTIFICATE_FORMATS: readonly CertificateFormat[] = [
  { id: 'a4', name: 'A4 · 21 × 29,7 cm', width: 210, height: 297 },
  { id: 'a3', name: 'A3 · 29,7 × 42 cm', width: 297, height: 420 },
  { id: 'a5', name: 'A5 · 14,8 × 21 cm', width: 148, height: 210 },
  { id: 'a6', name: 'A6 · 10,5 × 14,8 cm', width: 105, height: 148 },
  { id: 'letter', name: 'US Letter · 21,6 × 27,9 cm', width: 215.9, height: 279.4 },
  { id: '20x30', name: '20 × 30 cm', width: 200, height: 300 },
  { id: '13x18', name: '13 × 18 cm', width: 130, height: 180 },
  { id: 'q21', name: '21 × 21 cm', width: 210, height: 210 },
  { id: 'q30', name: '30 × 30 cm', width: 300, height: 300 },
];

export const DEFAULT_CERTIFICATE_LAYOUT: CertificateLayout = { template: 'classico', format: 'a4', orientation: 'portrait' };

export function certificateFormat(id: CertificateFormatId): CertificateFormat {
  return CERTIFICATE_FORMATS.find(format => format.id === id) ?? CERTIFICATE_FORMATS[0];
}
export function isSquareFormat(id: CertificateFormatId): boolean {
  const format = certificateFormat(id);
  return format.width === format.height;
}

export function normalizeLayout(value: unknown): CertificateLayout {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const template = CERTIFICATE_TEMPLATES.find(item => item.id === raw['template'])?.id ?? DEFAULT_CERTIFICATE_LAYOUT.template;
  const format = CERTIFICATE_FORMATS.find(item => item.id === raw['format'])?.id ?? DEFAULT_CERTIFICATE_LAYOUT.format;
  return { template, format, orientation: raw['orientation'] === 'landscape' && !isSquareFormat(format) ? 'landscape' : 'portrait' };
}

export interface CertificatePaper {
  /** Size of the paper in millimetres, already oriented. */
  width: number; height: number;
  shape: CertificateShape;
  /** Scale from the drawing canvas to the paper. */
  scale: number;
}

/**
 * The sheet is drawn on a canvas and scaled to the paper. Around A4 the canvas is the paper itself;
 * larger sheets are enlarged, smaller ones are reduced less than proportionally so text stays legible.
 */
export function certificatePaper(layout: CertificateLayout): CertificatePaper {
  const format = certificateFormat(layout.format);
  const square = format.width === format.height;
  const landscape = !square && layout.orientation === 'landscape';
  const width = landscape ? format.height : format.width;
  const height = landscape ? format.width : format.height;
  const short = Math.min(width, height);
  const canvasShort = square ? 240 : short > 220 ? 210 : short >= 200 ? short : short > 135 ? 176 : 164;
  return { width, height, shape: square ? 'square' : landscape ? 'landscape' : 'portrait', scale: short / canvasShort };
}

/** Canvas size in millimetres. One millimetre is kept free at the foot so printing never adds a blank page. */
export function certificateCanvas(paper: CertificatePaper, fit = 1): { width: number; height: number; scale: number } {
  const scale = paper.scale * fit;
  return { width: paper.width / scale, height: (paper.height - 1) / scale, scale };
}

/** Initials for the seal of the framed templates ("Maria Rossi" → "MR"). */
export function certificateInitials(name: string): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const picked = words.length === 1 ? [words[0]] : [words[0], words[words.length - 1]];
  return picked.map(word => Array.from(word)[0]?.toLocaleUpperCase() ?? '').join('');
}

export interface CertificateLayoutStore {
  /** Last layout chosen: proposed for the certificates that have none of their own. */
  last: CertificateLayout;
  byId: Record<string, CertificateLayout>;
}

export function parseLayoutStore(raw: string | null | undefined): CertificateLayoutStore {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>;
  } catch { /* a damaged preference falls back to the classic sheet */ }
  const entries = data['byId'] && typeof data['byId'] === 'object' ? Object.entries(data['byId'] as Record<string, unknown>) : [];
  return { last: normalizeLayout(data['last']), byId: Object.fromEntries(entries.map(([id, value]) => [id, normalizeLayout(value)])) };
}

export function layoutFor(store: CertificateLayoutStore, certificateId: string): CertificateLayout {
  return Object.prototype.hasOwnProperty.call(store.byId, certificateId) ? store.byId[certificateId] : store.last;
}

export function rememberLayout(store: CertificateLayoutStore, certificateId: string, layout: CertificateLayout): CertificateLayoutStore {
  const value = normalizeLayout(layout);
  return { last: value, byId: { ...store.byId, [certificateId]: value } };
}

const STORAGE_KEY = 'repertica-certificate-layout';
export function loadLayoutStore(): CertificateLayoutStore {
  try { return parseLayoutStore(globalThis.localStorage?.getItem(accountKey(STORAGE_KEY))); }
  catch { return parseLayoutStore(null); }
}
export function saveLayoutStore(store: CertificateLayoutStore): void {
  try { globalThis.localStorage?.setItem(accountKey(STORAGE_KEY), JSON.stringify(store)); } catch { /* the preference is optional */ }
}
