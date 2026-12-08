export const PUBLIC_AUCTION_LANGUAGES = ['it', 'en', 'es', 'fr'] as const;
export type PublicAuctionLanguage = typeof PUBLIC_AUCTION_LANGUAGES[number];
export interface PublicTextDraft { title: string; description: string }
export interface AuctionTranslationsDraft {
  sourceLanguage: PublicAuctionLanguage | '';
  translations: Record<PublicAuctionLanguage, PublicTextDraft>;
}
export function newAuctionTranslations(): AuctionTranslationsDraft {
  return {sourceLanguage:'', translations:{it:{title:'',description:''}, en:{title:'',description:''},
    es:{title:'',description:''}, fr:{title:'',description:''}}};
}
export function isAuctionTranslationsDraft(value: unknown): value is AuctionTranslationsDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>, source = d['sourceLanguage'];
  if (source !== '' && !(PUBLIC_AUCTION_LANGUAGES as readonly unknown[]).includes(source)) return false;
  if (!d['translations'] || typeof d['translations'] !== 'object' || Array.isArray(d['translations'])) return false;
  const entries = d['translations'] as Record<string, unknown>;
  return PUBLIC_AUCTION_LANGUAGES.every(lang => {
    const item = entries[lang];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const field = item as Record<string,unknown>;
    return typeof field['title'] === 'string' && field['title'].length <= 160
      && typeof field['description'] === 'string' && field['description'].length <= 1500;
  });
}

/** Include only deliberately entered public text; private archive descriptions are never copied. */
export function publicAuctionTranslations(draft: AuctionTranslationsDraft | undefined): {
  sourceLanguage: PublicAuctionLanguage | null; translations: Partial<Record<PublicAuctionLanguage, {title?:string; description?:string}>>;
} | null {
  if (draft === undefined) return null;
  if (!isAuctionTranslationsDraft(draft)) throw new Error('invalid_translations');
  const translations: Partial<Record<PublicAuctionLanguage, {title?:string; description?:string}>> = {};
  for (const language of PUBLIC_AUCTION_LANGUAGES) {
    if (language === draft.sourceLanguage) continue;
    const title = draft.translations[language].title.trim(), description = draft.translations[language].description.trim();
    if (/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(title) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u.test(description)) throw new Error('invalid_translations');
    if (title || description) translations[language] = { ...(title ? {title} : {}), ...(description ? {description} : {}) };
  }
  return draft.sourceLanguage || Object.keys(translations).length ? {sourceLanguage:draft.sourceLanguage || null, translations} : null;
}

export interface PublicTranslationSnapshot { readonly revision:number; readonly sourceLanguage:string|null; readonly translations:Record<PublicAuctionLanguage,PublicTextDraft> }
export function parsePublicTranslationSnapshot(auction:Record<string,unknown>): PublicTranslationSnapshot {
  const revision=auction['contentRevision'] ?? 0;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision<0) throw new Error('invalid_response');
  const localized=auction['localizedContent'];
  if (localized !== undefined && localized !== null && (typeof localized !== 'object' || Array.isArray(localized))) throw new Error('invalid_response');
  const content=(localized ?? {}) as Record<string,unknown>, source=content['sourceLanguage'] ?? null, variants=content['translations'] ?? {};
  if (source !== null && (typeof source !== 'string' || source.length>64)) throw new Error('invalid_response');
  if (!variants || typeof variants !== 'object' || Array.isArray(variants)) throw new Error('invalid_response');
  const translations=newAuctionTranslations().translations, raw=variants as Record<string,unknown>;
  for (const language of PUBLIC_AUCTION_LANGUAGES) {
    const item=raw[language];
    if (item === undefined) continue;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid_response');
    const fields=item as Record<string,unknown>;
    if ((fields['title'] != null && (typeof fields['title'] !== 'string' || fields['title'].length>160))
      || (fields['description'] != null && (typeof fields['description'] !== 'string' || fields['description'].length>1500))) throw new Error('invalid_response');
    translations[language]={title:(fields['title'] as string | null | undefined) ?? '', description:(fields['description'] as string | null | undefined) ?? ''};
  }
  if (auction['titleEn'] != null) {
    if (typeof auction['titleEn'] !== 'string' || auction['titleEn'].length>160) throw new Error('invalid_response');
    translations.en.title=auction['titleEn'];
  }
  return {revision,sourceLanguage:source as string|null,translations};
}

export function translationEditBody(revision:number, language:PublicAuctionLanguage, text:PublicTextDraft): object {
  if (!Number.isSafeInteger(revision) || revision<0 || !(PUBLIC_AUCTION_LANGUAGES as readonly string[]).includes(language)) throw new Error('invalid_response');
  const draft=newAuctionTranslations();
  draft.translations[language]={...text};
  publicAuctionTranslations(draft); // applies the same text limits and validation used at publication
  return {expectedContentRevision:revision, translation:{language,title:text.title.trim(),description:text.description.trim()}};
}
