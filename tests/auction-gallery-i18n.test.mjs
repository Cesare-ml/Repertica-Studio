import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translate } from '../src/app/i18n.ts';

const keys = [
  'Questa vecchia richiesta è conservata, ma non identifica l’account originario. Verifica prima l’asta online.',
  'Accedi con l’account che ha avviato la modifica: la richiesta rimane conservata.',
  'Questa vecchia richiesta non identifica l’account originario. Controlla prima online se la modifica è stata applicata.',
  'Rimuovi richiesta locale',
  'Hai verificato l’asta online? Rimuovere questa richiesta elimina solo il promemoria locale: non annulla né modifica ciò che il server potrebbe aver già applicato.',
  'Richiesta locale rimossa.',
  'Per questa asta precedente, le immagini non possono ancora essere modificate: serve prima verificare la pubblicazione originale.',
  'Gestisci le fotografie pubblicate',
  'Scegli la copertina e le fotografie da mantenere online. Le modifiche non cambiano le offerte. Per una nuova foto, aggiungila prima alla galleria qui sopra.',
  'Questa asta ha ricevuto offerte: puoi aggiungere fotografie, ma non sostituire la copertina o rimuovere quelle già pubblicate.',
  'Sono già state ricevute offerte: questa modifica non è consentita. Puoi comunque aggiungere fotografie.',
  'Per questa asta con immagini collegate a Studio Online la modifica non è ancora disponibile: devono essere rispettate le autorizzazioni delle immagini.',
  'Caricamento delle fotografie…',
  'Togli dalla pubblicazione',
  'Salva fotografie online',
  'Confermi le modifiche alle fotografie online? Le offerte e il risultato dell’asta non cambiano.',
  'Fotografie rimosse',
  'Fotografie online aggiornate.',
];

test('published-gallery and local-journal messages have Spanish, French and German translations', () => {
  for (const key of keys) {
    assert.equal(translate(key,'it'),key);
    const english=translate(key,'en');
    assert.notEqual(english,key);
    for (const language of ['es','fr','de']) {
      assert.notEqual(translate(key,language),english,`${language}: ${key}`);
      assert.notEqual(translate(key,language),key,`${language}: ${key}`);
    }
  }
});
