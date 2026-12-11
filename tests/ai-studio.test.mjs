import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ASSET_LABELS, ASSET_STATE_LABELS, EFFORT_LABELS, EPISTEMIC_LABELS, ERROR_MESSAGES, OPERATION_LABELS,
  analysisApprovalLabel, dataLines, errorCode, errorKey, formatUsd, isActive, replacesText, textOf, validLanguage, wordCount } from '../src/app/ai-studio.ts';
import { AI_DICTIONARY, aiText } from '../src/app/ai-i18n.ts';
import { translate } from '../src/app/i18n.ts';

const source = name => readFileSync(new URL(`../src/app/${name}`, import.meta.url), 'utf8');

test('automatically approved MCP analyses are distinguished from human-approved analyses', () => {
  assert.equal(analysisApprovalLabel({ automatic: true }), 'Approvata automaticamente');
  assert.equal(analysisApprovalLabel({ automatic: false }), 'Approvata');
  assert.equal(analysisApprovalLabel(null), 'Approvata');
  for (const language of ['en', 'es', 'fr', 'de']) assert.notEqual(aiText(language, 'Approvata automaticamente'), 'Approvata automaticamente');
});

test('errors keep only safe codes and always have a readable message', () => {
  assert.equal(errorCode('monthly_budget_exceeded'), 'monthly_budget_exceeded');
  assert.equal(errorCode(new Error('sign_in_required')), 'sign_in_required');
  assert.equal(errorCode('Errore del disco: spazio esaurito'), '');
  assert.equal(errorKey('openai_credit_exhausted'), 'Il credito API di OpenAI è esaurito.');
  assert.equal(errorKey('something_new'), 'Operazione non riuscita.');
});

test('costs, words, languages and overwrite checks', () => {
  assert.equal(formatUsd(88_100, 'en'), '$0.0881');
  assert.equal(formatUsd(90_000_000, 'en'), '$90.00');
  assert.equal(formatUsd(null, 'en'), '—');
  assert.equal(wordCount('  La luce\n resta '), 3);
  assert.ok(validLanguage('pt-br') && validLanguage('en'));
  assert.ok(!validLanguage('english') && !validLanguage(''));
  assert.equal(replacesText([['', 'new'], [null, 'x'], ['same', 'same ']]), false);
  assert.equal(replacesText([['old', 'new']]), true);
  assert.equal(replacesText([['old', '']]), false, 'an empty field changes nothing');
  assert.equal(isActive({ status: 'uncertain' }), true);
  assert.equal(isActive({ status: 'completed' }), false);
  assert.deepEqual(textOf([{ language: 'EN', subtitle: 's', poeticText: null }], 'en').subtitle, 's');
  assert.deepEqual(dataLines({ colori_dominanti: ['blu', 'oro'] }), [{ key: 'colori dominanti', value: 'blu, oro' }]);
});

test('every text of the AI screens is translated into the four other languages', () => {
  const keys = new Set([ERROR_MESSAGES, ASSET_LABELS, ASSET_STATE_LABELS, EFFORT_LABELS, EPISTEMIC_LABELS, OPERATION_LABELS]
    .flatMap(Object.values));
  for (const file of ['ai-assistant.component.ts', 'ai-costs.component.ts']) {
    for (const match of source(file).matchAll(/\bt\('((?:\\.|[^'\\])+)'\)/g)) keys.add(match[1]);
  }
  for (const match of source('ai-costs.component.ts').matchAll(/(?:sending|uncertain|queued|running|completed|failed|unknown): '([^']+)'/g)) keys.add(match[1]);
  for (const key of ['Costi', 'Avvia l’analisi', 'Scrivi una poesia', 'Traduci', 'Scartato', 'Approvata', 'Salvato', 'Da rivedere', 'Invio in corso…',
    'Completa l’accesso nel browser…', 'Accedi con Repertica', 'Approva le sezioni scelte', 'Salva nell’opera', 'Operazione non riuscita.']) keys.add(key);
  assert.ok(keys.size > 100, `found ${keys.size}`);
  for (const key of keys) {
    for (const language of ['en', 'es', 'fr', 'de']) {
      assert.ok(AI_DICTIONARY[key] || translate(key, language) !== key, `${language}: ${key}`);
    }
  }
  for (const [key, variants] of Object.entries(AI_DICTIONARY)) assert.ok(variants.length === 4 && variants.every(Boolean), key);
  assert.equal(aiText('it', 'Costi'), 'Costi');
  assert.equal(aiText('de', 'Costi'), 'Kosten');
});

test('the webview never calls the AI service itself and the buttons need an enabled account', () => {
  for (const file of ['ai-studio.ts', 'ai-studio.service.ts', 'ai-assistant.component.ts', 'ai-costs.component.ts']) {
    assert.doesNotMatch(source(file), /fetch\(|XMLHttpRequest|api\.openai\.com|Bearer/, file);
  }
  const html = source('app.component.html');
  assert.match(html, /\*ngIf="ai\.ready" \(click\)="openAi\(a\)"/);
  assert.match(html, /\[aiAvailable\]="ai\.ready"/);
});
