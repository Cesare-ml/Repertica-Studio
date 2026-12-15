import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as collections from '../src/app/site-collections.ts';

const { CollectionEditor, publicUrl, searchWorks, slugFor } = collections;
const works = [
  { id: 8, slug: 'frutta', title: {it: 'Una pèsca', en: 'One peach'}, year: 2020, thumbnail: 'https://artist-assets-service.mirkolancerotto.workers.dev/one.jpg' },
  { id: 9, slug: 'sole', title: {it: 'Risuonatore solare', en: ''}, year: null, thumbnail: 'https://artist-assets-service.mirkolancerotto.workers.dev/two.jpg' },
];
const index = new Map(works.map(work => [work.id, work]));

function sample(live = false) {
  const editor = new CollectionEditor();
  editor.title('Frutta');
  editor.toggle(8);
  const draft = editor.draft;
  return { id: 6, revision: 3, draft, published: live ? structuredClone(draft) : null, publishedAt: null };
}

test('collection URLs follow the initial title until customized, then stay stable after saving', () => {
  const editor = new CollectionEditor();
  editor.title('  Città, Frutta e Fiòri! ');
  assert.equal(editor.draft.slug, 'citta-frutta-e-fiori');
  editor.slug('frutti');
  editor.title('Pesche');
  assert.equal(editor.draft.slug, 'frutti');
  editor.slug();
  assert.equal(editor.draft.slug, 'pesche');
  assert.equal(slugFor('P'.repeat(79) + ' a'), 'p'.repeat(79));
  const saved = new CollectionEditor(sample());
  saved.title('Cambio');
  saved.slug('cambio');
  assert.equal(saved.draft.slug, 'frutta');
  assert.equal(publicUrl(saved.draft.slug, 'it'), 'https://www.mirkolancerotto.it/it/collezioni/frutta');
  assert.equal(publicUrl(saved.draft.slug, 'en'), 'https://www.mirkolancerotto.it/en/collections/frutta');
});

test('selection, ordering, cover fallback and bilingual search use the public work IDs', () => {
  assert.deepEqual(searchWorks(works, 'PeSCa 2020'), [works[0]]);
  assert.deepEqual(searchWorks(works, 'peach'), [works[0]]);
  assert.deepEqual(searchWorks(works, '#9 sole'), [works[1]]);
  const editor = new CollectionEditor();
  editor.toggle(8);
  editor.toggle(9);
  editor.move(1, -1);
  editor.move(0, -1);
  assert.deepEqual(editor.draft.artworkIds, [9, 8]);
  assert.equal(editor.draft.coverId, 8);
  editor.toggle(8);
  assert.equal(editor.draft.coverId, 9);
  editor.toggle(9);
  assert.equal(editor.draft.coverId, null);
  for (let id = 1; id <= 251; id++) editor.toggle(id);
  assert.equal(editor.draft.artworkIds.length, 250);
});

test('empty drafts are allowed, incomplete publications and stale catalogue IDs are blocked', () => {
  const editor = new CollectionEditor();
  assert.equal(editor.request('save', index), null);
  editor.title('Frutta');
  const save = editor.request('save', index);
  assert.equal(save.id, null);
  assert.equal(save.revision, 0);
  assert.equal(editor.request('publish', index), null);
  editor.toggle(8);
  editor.draft.title.en = 'Fruit';
  assert.deepEqual(save.draft.artworkIds, []);
  assert.equal(save.draft.title.en, '');
  assert.equal(editor.issue('publish', index), null);
  editor.draft.coverId = 9;
  assert.equal(editor.issue('publish', index), 'cover');
  editor.toggle(42);
  assert.equal(editor.issue('publish', index), 'missing_work');
  editor.toggle(42);
  editor.draft.coverId = 8;
  for (const slug of ['a-', '-b', 'C', 'a--b', '../bad', 'x'.repeat(81)]) {
    editor.slug(slug);
    assert.equal(editor.request('save', index), null);
  }
  editor.slug();
  for (const [field, limit] of [['title',120],['subtitle',200],['description',3000]]) {
    editor.draft[field].en = 'x'.repeat(limit + 1);
    assert.equal(editor.issue('save', index), 'length');
    editor.draft[field].en = '';
  }
});

// Isolate the actual Angular event handlers from the native dialog and IPC.
const source = readFileSync(new URL('../src/app/site-collections.component.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
}).outputText;
async function setup(record = sample()) {
  const harness = { calls: [], answer: async () => true, respond: async () => ({ collections: [record], works }) };
  const decorator = () => () => {};
  const imports = {
    '@angular/common': {}, '@angular/forms': {},
    '@angular/core': {
      Component: decorator, Input: decorator, Output: decorator, HostListener: decorator,
      EventEmitter: class { emitted = false; emit() { this.emitted = true; } },
    },
    '@tauri-apps/api/core': { invoke(name, {request}) {
      assert.equal(name, 'site_collections');
      harness.calls.push(request);
      return harness.respond(request);
    } },
    './confirm-dialog': { confirmed: question => harness.answer(question) },
    './site-collections': collections,
  };
  const exports = {};
  new Function('require', 'exports', compiled)(name => imports[name], exports);
  const view = new exports.SiteCollectionsComponent({ detectChanges() {} },
    {nativeElement: {querySelector: () => null, scrollIntoView() {}}});
  await view.refresh();
  assert.deepEqual(harness.calls, [{action: 'list'}]);
  view.open(record);
  return Object.assign(harness, {view, record});
}

test('saving edits keeps the live snapshot unchanged, publishing requires preview and explicit approval', async () => {
  const h = await setup(sample(true));
  const { view, record } = h;
  view.editor.toggle(9);
  assert.deepEqual(record.published.artworkIds, [8]);
  assert.deepEqual(record.draft.artworkIds, [8]);
  h.respond = async req => ({ works, collections: [{...record, draft: req.draft, revision: 4}] });
  await view.store('save');
  assert.equal(view.dirty, false);
  assert.equal(view.editor.changedForSite, true);
  assert.equal(h.calls[1].revision, 3);
  assert.equal(h.calls[1].id, 6);
  await view.store('publish');
  view.show('preview');
  h.answer = async () => false;
  await view.store('publish');
  assert.equal(h.calls.length, 2);
  h.answer = async question => question.includes('frutta');
  await view.store('publish');
  assert.equal(h.calls[2].action, 'publish');
  assert.equal(h.calls[2].revision, 4);
  assert.equal(view.editor, null);
});

test('failed save preserves unsaved edits, blocks stale writes and allows a separate copy', async () => {
  const h = await setup();
  const { view } = h;
  view.editor.title('Fragole');
  h.respond = async () => { throw 'conflict'; };
  await view.store('save');
  assert.equal(view.error, 'conflict');
  await view.store('save');
  assert.equal(h.calls.length, 2);
  h.answer = async () => false;
  assert.equal(await view.mayNavigate(), false);
  await view.back();
  assert.equal(view.editor.draft.title.it, 'Fragole');
  view.recover();
  assert.equal(view.editor.record, null);
  assert.equal(view.editor.draft.title.it, 'Fragole');
  assert.notEqual(view.editor.draft.slug, 'frutta');
  assert.equal(view.dirty, true);
});

test('withdraw only published records, delete only drafts, and abort when the session closes', async () => {
  for (const action of ['withdraw', 'delete']) {
    const h = await setup(sample(action === 'withdraw'));
    await h.view.remove(action === 'withdraw' ? 'delete' : 'withdraw');
    assert.equal(h.calls.length, 1);
    h.answer = async () => false;
    await h.view.remove(action);
    assert.equal(h.calls.length, 1);
    h.answer = async () => true;
    await h.view.remove(action);
    assert.deepEqual(h.calls[1], {action, id: 6, revision: 3});
  }
  const h = await setup();
  h.answer = async () => { h.view.ngOnDestroy(); return true; };
  await h.view.remove('delete');
  assert.equal(h.calls.length, 1);
});

test('a denied response clears all user data and closes the editor', async () => {
  const h = await setup();
  h.view.editor.toggle(9);
  h.respond = async () => { throw 'denied'; };
  await h.view.store('save');
  assert.equal(h.view.closed.emitted, true);
  assert.equal(h.view.editor, null);
  assert.equal(h.view.snapshot, null);
  assert.equal(h.view.works.size, 0);
  assert.deepEqual(h.view.matches, []);
});

test('snapshot rejects ambiguous IDs, malformed texts and unrelated image hosts', () => {
  const item = sample(true);
  const input = {works, collections: [item]};
  assert.equal(collections.readSnapshot(input), input);
  assert.throws(() => collections.readSnapshot({...input, works: [works[0], works[0]]}));
  assert.throws(() => collections.readSnapshot({...input, works: [{...works[0], thumbnail: 'https://other.invalid/img.jpg'}]}));
  assert.throws(() => collections.readSnapshot({...input, collections: [item, item]}));
  item.draft.title.it = null;
  assert.throws(() => collections.readSnapshot(input));
});

test('a background check cannot drop pending edits in the same session or retain them on account switch', async () => {
  const { SessionMenuAccess } = await import('../src/app/session-menu-access.ts');
  const changes = [];
  let allowed = true;
  const access = new SessionMenuAccess(async () => allowed, visible => changes.push(visible));
  await access.refresh(1, true);
  allowed = false;
  const pending = access.refresh(1, true);
  await access.refresh(1, true, true);
  await pending;
  assert.deepEqual(changes, [true]);
  await access.refresh(2, true, true);
  assert.deepEqual(changes, [true, false]);
  allowed = true;
  await access.refresh(3, true);
  await access.refresh(3, false, true);
  assert.deepEqual(changes, [true, false, true, false]);
});
