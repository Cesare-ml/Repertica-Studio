import test from 'node:test';
import assert from 'node:assert/strict';
import { splitTranslations, translatedArtwork, translationRows, validateTranslations } from '../src/app/artwork-translations.ts';

const artwork = { title: 'Titolo', description: 'Descrizione', title_en: 'Title', description_en: null,
  translations: [{ language: 'fr', title: 'Titre', description: 'Description française' },
    { language: 'pt-br', title: null, description: 'Descrição' }] };

test('English and additional languages can be edited together without changing the saved record', () => {
  const rows = translationRows(artwork);
  assert.deepEqual(rows.map(row => row.language), ['en', 'fr', 'pt-br']);
  rows[1].title = 'Modifié';
  assert.equal(artwork.translations[0].title, 'Titre');
  rows.push({ language: ' DE ', title: ' Titel ', description: null });
  assert.equal(validateTranslations(rows), null);
  const saved = splitTranslations(rows);
  assert.equal(saved.title_en, 'Title');
  assert.deepEqual(saved.translations.at(-1), { language: 'de', title: 'Titel', description: null });
  assert.equal(splitTranslations(rows.filter(row => row.language !== 'en')).title_en, null);
});

test('language codes are checked, duplicate codes are rejected case-insensitively and one field is required', () => {
  assert.equal(validateTranslations([{ language: 'fr_FR', title: 'A', description: null }]), 'language');
  assert.equal(validateTranslations([{ language: 'x', title: 'A', description: null }]), 'language');
  assert.equal(validateTranslations([{ language: 'x-local', title: 'A', description: null }]), null);
  assert.equal(validateTranslations([{ language: 'EN', title: 'A', description: null }, { language: 'en', title: 'B', description: null }]), 'duplicate');
  assert.equal(validateTranslations([{ language: 'pt-BR', title: null, description: '   ' }]), 'empty');
  assert.equal(validateTranslations([{ language: 'pt-BR', title: null, description: 'Texto' }]), null);
  assert.equal(validateTranslations([{ language: 'fr', title: '🎨'.repeat(240), description: null }]), null);
  assert.equal(validateTranslations([{ language: 'fr', title: '🎨'.repeat(241), description: null }]), 'length');
});

test('document language selects exact translation and falls back per field', () => {
  assert.deepEqual(translatedArtwork(artwork, 'en'), { title: 'Title', description: 'Descrizione' });
  assert.deepEqual(translatedArtwork(artwork, 'FR'), { title: 'Titre', description: 'Description française' });
  assert.deepEqual(translatedArtwork(artwork, 'pt-BR'), { title: 'Titolo', description: 'Descrição' });
  assert.deepEqual(translatedArtwork(artwork, 'pt'), { title: 'Titolo', description: 'Descrizione' });
  assert.deepEqual(translatedArtwork({ ...artwork, translations: [{ language: 'it', title: 'Titolo italiano', description: null }] }, 'it'),
    { title: 'Titolo italiano', description: 'Descrizione' });
});
