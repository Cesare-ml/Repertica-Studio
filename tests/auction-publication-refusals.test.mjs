import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicationRefusal } from '../src/app/auction-publication-refusals.ts';

test('legacy reconciliation and fictional test refusals explain the required action in every supported language', () => {
  const codes=['artwork_reconciliation_required','fictional_test_declaration_required','artwork_auction_overlap'];
  for (const code of codes) {
    const italian=publicationRefusal(code,'it');
    assert.notEqual(italian,code);
    for (const language of ['en','es','fr','de']) {
      const message=publicationRefusal(code,language);
      assert.notEqual(message,italian,`${code}: missing ${language} translation`);
      assert.notEqual(message,code);
      assert.ok(message.length>20);
    }
  }
  assert.match(publicationRefusal('artwork_reconciliation_required','it'),/Collega.*aste attive/);
  assert.match(publicationRefusal('fictional_test_declaration_required','it'),/interamente fittizia/);
  assert.match(publicationRefusal('artwork_auction_overlap','it'),/non è disponibile/);
});

test('existing refusals and unknown-code fallback remain available', () => {
  assert.match(publicationRefusal('tenant_access_denied','it'),/Non sei autorizzato/);
  assert.equal(publicationRefusal('unknown_code','it'),'unknown_code');
});
