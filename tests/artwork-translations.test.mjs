import test from 'node:test';
import assert from 'node:assert/strict';
import { artworkMaterials, changedArtworkTexts, isArtworkLanguage, normalizedTranslations, translatedArtwork, validateTranslations } from '../src/app/artwork-translations.ts';

const artwork = { title: 'Titolo', description: 'Descrizione', title_en: 'Title', description_en: null,
  translations: [{ language: 'fr', title: 'Titre', description: 'Description française' },
    { language: 'pt-br', title: null, description: 'Descrição' }] };

test('additional translations normalize without changing the English fields or the draft', () => {
  const rows = artwork.translations.map(row => ({ ...row }));
  rows[0].title = 'Modifié';
  assert.equal(artwork.translations[0].title, 'Titre');
  rows.push({ language: ' DE ', title: ' Titel ', description: null });
  assert.equal(validateTranslations(rows), null);
  assert.deepEqual(normalizedTranslations(rows).at(-1), { language: 'de', title: 'Titel', description: null });
  assert.equal(rows.at(-1).title, ' Titel ');
  assert.equal(artwork.title_en, 'Title');
});

test('language codes are checked, duplicate codes are rejected case-insensitively and one field is required', () => {
  assert.equal(validateTranslations([{ language: 'fr_FR', title: 'A', description: null }]), 'language');
  assert.equal(validateTranslations([{ language: 'x', title: 'A', description: null }]), 'language');
  assert.equal(validateTranslations([{ language: 'x-local', title: 'A', description: null }]), null);
  assert.equal(validateTranslations([{ language: 'EN', title: 'A', description: null }]), 'english');
  assert.equal(validateTranslations([{ language: 'FR', title: 'A', description: null }, { language: 'fr', title: 'B', description: null }]), 'duplicate');
  assert.equal(validateTranslations([{ language: 'pt-BR', title: null, description: '   ' }]), 'empty');
  assert.equal(validateTranslations([{ language: 'pt-BR', title: null, description: 'Texto' }]), null);
  assert.equal(validateTranslations([{ language: 'fr', title: '🎨'.repeat(240), description: null }]), null);
  assert.equal(validateTranslations([{ language: 'fr', title: '🎨'.repeat(241), description: null }]), 'length');
  assert.equal(isArtworkLanguage(' PT-br '), true);
  assert.equal(isArtworkLanguage('pt_BR'), false);
});

test('bilingual text updates distinguish blank, cleared and untouched fields', () => {
  const saved = new Map([
    ['fr', { language: 'fr', subtitle: 'Sous-titre', poeticText: 'Un poème' }],
    ['en', { language: 'en', subtitle: 'Subtitle', poeticText: null }],
  ]);
  const draft = new Map([
    ['fr', { language: 'fr', subtitle: ' Sous-titre ', poeticText: '' }],
    ['en', { language: 'en', subtitle: 'Subtitle', poeticText: ' A poem ' }],
    ['de', { language: 'de', subtitle: '', poeticText: ' ' }],
  ]);
  assert.deepEqual(changedArtworkTexts(saved, draft), [
    { language: 'fr', poeticText: null },
    { language: 'en', poeticText: 'A poem' },
  ]);
});

test('English technical fields fall back independently to the original', () => {
  const work = { ...artwork, technique: 'Acrylique', support: 'Bois', technique_en: 'Acrylic', support_en: null };
  assert.deepEqual(artworkMaterials(work, 'en'), ['Acrylic', 'Bois']);
  assert.deepEqual(artworkMaterials(work, 'fr'), ['Acrylique', 'Bois']);
});

test('document language selects exact translation and falls back per field', () => {
  assert.deepEqual(translatedArtwork(artwork, 'en'), { title: 'Title', description: 'Descrizione' });
  assert.deepEqual(translatedArtwork(artwork, 'FR'), { title: 'Titre', description: 'Description française' });
  assert.deepEqual(translatedArtwork(artwork, 'pt-BR'), { title: 'Titolo', description: 'Descrição' });
  assert.deepEqual(translatedArtwork(artwork, 'pt'), { title: 'Titolo', description: 'Descrizione' });
  assert.deepEqual(translatedArtwork({ ...artwork, translations: [{ language: 'it', title: 'Titolo italiano', description: null }] }, 'it'),
    { title: 'Titolo italiano', description: 'Descrizione' });
});
