import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translate } from '../src/app/i18n.ts';

test('local website indicators and the non-publication explanation are available in every interface language', () => {
  const keys = [
    'Indicazione per il sito (solo archivio)',
    'Indicazione video per il sito (solo archivio)',
    'L’indicazione sul sito è locale e può non essere aggiornata. Modificarla non pubblica né modifica l’opera sul sito.',
  ];
  for (const language of ['en', 'es', 'fr', 'de']) {
    for (const key of keys) {
      const localized = translate(key, language);
      assert.ok(localized.length > 10, `${language}: ${key}`);
      assert.notEqual(localized, key, `${language}: ${key}`);
    }
  }
});
