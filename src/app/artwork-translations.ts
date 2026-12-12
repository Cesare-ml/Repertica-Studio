import { APP_LANGUAGES, type AppLanguage } from './i18n';
import type { Artwork, ArtworkText, ArtworkTextEdit, ArtworkTranslation } from './models';

export function artworkLanguageCode(language: string): string {
  return language.trim().toLowerCase();
}

export function isArtworkLanguage(language: string): boolean {
  const code = artworkLanguageCode(language);
  return code.length <= 63 && /^(?:[a-z]{2,8}(?:-[a-z0-9]{1,8})*|[xi](?:-[a-z0-9]{1,8})+)$/.test(code);
}

export function artworkLanguageName(language: string): string {
  const code = artworkLanguageCode(language);
  if (Object.hasOwn(APP_LANGUAGES, code)) return APP_LANGUAGES[code as AppLanguage];
  try {
    return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export type TranslationError = 'language' | 'english' | 'duplicate' | 'empty' | 'limit' | 'length';
export function validateTranslations(rows: ArtworkTranslation[]): TranslationError | null {
  if (rows.length > 100) return 'limit';
  const languages = new Set<string>();
  for (const row of rows) {
    const language = artworkLanguageCode(row.language);
    if (!isArtworkLanguage(language)) return 'language';
    if (language === 'en') return 'english';
    if (languages.has(language)) return 'duplicate';
    languages.add(language);
    if (!row.title?.trim() && !row.description?.trim()) return 'empty';
    if ([...(row.title ?? '')].length > 240 || [...(row.description ?? '')].length > 40000) return 'length';
  }
  return null;
}

export function normalizedTranslations(rows: ArtworkTranslation[]): ArtworkTranslation[] {
  return rows.map(row => ({ language: artworkLanguageCode(row.language),
    title: row.title?.trim() || null, description: row.description?.trim() || null }));
}

/** Leave fields that were untouched in the editor out of the save request. */
export function changedArtworkTexts(saved: ReadonlyMap<string, ArtworkText>, draft: ReadonlyMap<string, ArtworkText>): ArtworkTextEdit[] {
  const edits: ArtworkTextEdit[] = [];
  for (const [language, row] of draft) {
    const previous = saved.get(language);
    const subtitle = row.subtitle?.trim() || null;
    const poeticText = row.poeticText?.trim() || null;
    const edit: ArtworkTextEdit = { language };
    if (subtitle !== (previous?.subtitle?.trim() || null)) edit.subtitle = subtitle;
    if (poeticText !== (previous?.poeticText?.trim() || null)) edit.poeticText = poeticText;
    if ('subtitle' in edit || 'poeticText' in edit) edits.push(edit);
  }
  return edits;
}

/** Pick the exact document language, retaining each original field independently. */
export function translatedArtwork(artwork: Artwork, language: string): { title: string; description: string } {
  const code = artworkLanguageCode(language);
  const translation = code === 'en'
    ? { title: artwork.title_en, description: artwork.description_en }
    : artwork.translations?.find(row => row.language.toLowerCase() === code);
  return { title: translation?.title?.trim() ? translation.title : artwork.title,
    description: translation?.description?.trim() ? translation.description : artwork.description || '' };
}

export function artworkMaterials(artwork: Artwork, language: string): [string | null, string | null] {
  const english = language === 'en';
  return [
    (english && artwork.technique_en?.trim()) || artwork.technique,
    (english && artwork.support_en?.trim()) || artwork.support,
  ];
}
