import type { Artwork, ArtworkTranslation } from './models';

/** Editing rows include English, which is stored in dedicated legacy fields. */
export function translationRows(artwork: Pick<Artwork, 'title_en' | 'description_en' | 'translations'>): ArtworkTranslation[] {
  const rows = (artwork.translations ?? []).map(row => ({ ...row }));
  if (artwork.title_en || artwork.description_en) {
    rows.unshift({ language: 'en', title: artwork.title_en, description: artwork.description_en });
  }
  return rows;
}

export type TranslationError = 'language' | 'duplicate' | 'empty' | 'limit' | 'length';
export function validateTranslations(rows: ArtworkTranslation[]): TranslationError | null {
  if (rows.length > 101) return 'limit';
  const languages = new Set<string>();
  for (const row of rows) {
    const language = row.language.trim().toLowerCase();
    if (language.length > 63 || !/^(?:[a-z]{2,8}(?:-[a-z0-9]{1,8})*|x(?:-[a-z0-9]{1,8})+)$/.test(language)) return 'language';
    if (languages.has(language)) return 'duplicate';
    languages.add(language);
    if (!row.title?.trim() && !row.description?.trim()) return 'empty';
    if ([...(row.title ?? '')].length > 240 || [...(row.description ?? '')].length > 40000) return 'length';
  }
  if (rows.length - Number(languages.has('en')) > 100) return 'limit';
  return null;
}

export function splitTranslations(rows: ArtworkTranslation[]): {
  title_en: string | null; description_en: string | null; translations: ArtworkTranslation[];
} {
  const normalized = rows.map(row => ({ language: row.language.trim().toLowerCase(),
    title: row.title?.trim() || null, description: row.description?.trim() || null }));
  const english = normalized.find(row => row.language === 'en');
  return { title_en: english?.title ?? null, description_en: english?.description ?? null,
    translations: normalized.filter(row => row.language !== 'en') };
}

/** Pick the exact document language, retaining each original field independently. */
export function translatedArtwork(artwork: Artwork, language: string): { title: string; description: string } {
  const code = language.toLowerCase();
  const translation = code === 'en'
    ? { title: artwork.title_en, description: artwork.description_en }
    : artwork.translations?.find(row => row.language.toLowerCase() === code);
  return { title: translation?.title?.trim() ? translation.title : artwork.title,
    description: translation?.description?.trim() ? translation.description : artwork.description || '' };
}
