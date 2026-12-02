import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { translate } from '../src/app/i18n.ts';
import { MAX_IMPORT_BYTES, readImportFile, importErrorParts, batchImportErrorMessage } from '../src/app/artwork-metadata-import.ts';

test('explicit file selection accepts UTF-8 and refuses malformed bytes', async () => {
  assert.equal(await readImportFile(new Blob(['{"title":"Étude"}'])), '{"title":"Étude"}');
  await assert.rejects(readImportFile(new Blob([Uint8Array.of(0xc3,0x28)])), /format/);
});
test('size checked both before and after read', async () => {
  await assert.rejects(readImportFile({size:MAX_IMPORT_BYTES+1,arrayBuffer:async()=>{throw Error('must not read');}}), /size/);
  await assert.rejects(readImportFile({size:1,arrayBuffer:async()=>new ArrayBuffer(MAX_IMPORT_BYTES+1)}), /size/);
});
test('native import errors expose only known codes and bounded row numbers', () => {
  assert.deepEqual(importErrorParts('duplicate:42'), {key:'duplicate',row:'42'});
  assert.deepEqual(importErrorParts(new Error('format')), {key:'format',row:''});
  assert.deepEqual(importErrorParts('unknown:private details'), {key:'database',row:''});
  assert.deepEqual(importErrorParts('invalid_row:99999'), {key:'invalid_row',row:''});
});

 test('relational import errors remain distinguishable without leaking details', () => {
  assert.deepEqual(importErrorParts('relations'), {key:'relations',row:''});
  assert.deepEqual(importErrorParts('collector_conflict'), {key:'collector_conflict',row:''});
  assert.deepEqual(importErrorParts(new Error('private source value')), {key:'database',row:''});
});

test('receipt label is declared once in each translated dictionary', () => {
  const source = readFileSync(new URL('../src/app/i18n.ts', import.meta.url), 'utf8');
  for (const lang of ['EN','ES','FR','DE']) {
    const start = source.indexOf('const ' + lang + ':');
    assert.ok(start >= 0);
    const end = source.indexOf('\n};', start);
    assert.ok(end > start);
    const dictionary = source.slice(start, end);
    assert.equal(dictionary.match(/^\s*"Incassi registrati":/gm)?.length, 1, lang);
    assert.notEqual(translate('Incassi registrati', lang.toLowerCase()), 'Incassi registrati');
  }
});

test('read-only batch conflict diagnostics locate original package and row without leaking error text', () => {
  const tr = x => x;
  const fallback = batchImportErrorMessage('unexpected', tr);
  assert.match(batchImportErrorMessage('batch_artwork_conflict:2:1', tr), /Pacchetto: 2 · Riga: 1$/);
  assert.match(batchImportErrorMessage('batch_artwork_conflict:1000:1000', tr), /Pacchetto: 1000 · Riga: 1000$/);
  assert.match(batchImportErrorMessage('batch_duplicate:3', tr), /Pacchetto: 3$/);
  assert.match(batchImportErrorMessage('batch_collector_conflict:4', tr), /Pacchetto: 4$/);
  assert.match(batchImportErrorMessage('duplicate:5', tr), /Riga: 5$/);
  assert.match(batchImportErrorMessage(new Error('collector_conflict'), tr), /nessuna fusione automatica/);
  for (const raw of ['batch_artwork_conflict:0:1','batch_artwork_conflict:2:1001','batch_duplicate:01',
    'batch_duplicate:2\\n','batch_duplicate:2\\u2028','duplicate:1:private','batch_collector_conflict:private',
    'batch_artwork_conflict:2:1:private','batch_duplicate:1001', 'database', null, {message:'duplicate:1'}]) {
    assert.equal(batchImportErrorMessage(raw, tr), fallback);
  }
  for (const lang of ['en','es','fr','de']) {
    const message = batchImportErrorMessage('batch_artwork_conflict:2:1', key => translate(key, lang));
    assert.notEqual(message, batchImportErrorMessage('batch_artwork_conflict:2:1', tr), lang);
    assert.match(message, /2 · .*1$/);
  }
});
