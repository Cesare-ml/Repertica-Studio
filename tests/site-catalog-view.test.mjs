import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SiteCatalogView, livePresence, siteCatalogLabel } from '../src/app/site-catalog-view.ts';

function fixture(request) {
  const context = { signedIn: true, online: true, revision: 1 };
  const view = new SiteCatalogView(request, () => context);
  return { view, context };
}
const snapshot = { states: { a: { state: 'selected', hasMainImage: true, revision: 'r' } } };

test('no column or data until fresh server authorization; unknown stays unknown', async () => {
  const { view } = fixture(async () => snapshot);
  assert.equal(view.ready, false);
  assert.equal(view.status('a').state, 'unknown');
  await view.refresh();
  assert.equal(view.ready, true);
  assert.equal(view.status('a').state, 'selected');
  assert.equal(view.status('missing').state, 'unknown');
  assert.equal(view.status('__proto__').state, 'unknown');
});
test('offline and anonymous mode never request or expose catalog', async () => {
  let calls = 0;
  const { view, context } = fixture(async () => { calls++; return snapshot; });
  context.signedIn = false;
  await view.refresh();
  context.signedIn = true;
  context.online = false;
  await view.refresh();
  assert.equal(calls, 0);
  assert.equal(view.ready, false);
});
test('late response after logout cannot restore access', async () => {
  let finish;
  const { view, context } = fixture(() => new Promise(resolve => { finish = resolve; }));
  const pending = view.refresh();
  await Promise.resolve();
  context.signedIn = false;
  context.revision++;
  view.invalidate();
  finish(snapshot);
  await pending;
  assert.equal(view.ready, false);
  assert.equal(view.status('a').state, 'unknown');
});
test('a different account cannot inherit a grant or in-flight response', async () => {
  let finish;
  let calls = 0;
  const { view, context } = fixture(() => ++calls === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.reject(Error('denied')));
  const first = view.refresh();
  await Promise.resolve();
  context.revision++;
  await view.refresh();
  finish(snapshot);
  await first;
  assert.equal(view.ready, false);
});
test('a denied recheck clears the previously visible catalog', async () => {
  let allowed = true;
  const { view } = fixture(async () => { if (!allowed) throw Error('denied'); return snapshot; });
  await view.refresh();
  allowed = false;
  await view.refresh();
  assert.equal(view.ready, false);
  assert.equal(view.status('a').state, 'unknown');
});
test('invalid responses cannot enable the private feature', async () => {
  for (const bad of [null, {}, { states: [] }, { states: {a: {state: 'published'}} }]) {
    const { view } = fixture(async () => bad);
    await view.refresh();
    assert.equal(view.ready, false);
  }
});
test('column and row cells are structurally hidden; selection is not live publication', () => {
  const html = readFileSync(new URL('../src/app/app.component.html', import.meta.url), 'utf8');
  assert.match(html, /<th \*ngIf="siteCatalog.ready"[^>]*>{{ tr\('Sito artista'\)/);
  assert.match(html, /<td \*ngIf="siteCatalog.ready">/);
  assert.match(html, /La selezione non conferma la pubblicazione online/);
});

test('live presence and selection are independent; only a fresh observed true means published', () => {
  const now=Date.parse('2026-12-03T12:00:30.000Z');
  const observed={livePresent:true,liveObservedAt:'2026-12-03T12:00:00.000Z'};
  const selected={state:'selected',hasMainImage:true,revision:'r'};
  const unselected={state:'notSelected',revision:'r'};
  assert.equal(siteCatalogLabel({...selected,...observed},now),'Pubblicata sul sito');
  assert.equal(siteCatalogLabel({...unselected,...observed},now),'Online, non selezionata');
  assert.equal(siteCatalogLabel({...selected,...observed,livePresent:false},now),'Selezionata, non online');
  assert.equal(siteCatalogLabel({...unselected,...observed,livePresent:false},now),'Non pubblicata');
  assert.equal(siteCatalogLabel(selected,now),'Selezionata per il sito');
  assert.equal(siteCatalogLabel({state:'unknown'},now),'Stato sito sconosciuto');
  assert.equal(siteCatalogLabel({...selected,...observed,livePresent:false,hasMainImage:false},now),'Selezionata: foto mancante');
  assert.equal(siteCatalogLabel({...selected,...observed},now+120_001),'Selezionata per il sito');
  for(const time of [null,'invalid','2026-12-03T12:01:00Z']) {
    assert.equal(livePresence({...selected,...observed,liveObservedAt:time},now),null);
  }
  assert.equal(livePresence({...selected,...observed,livePresent:null},now),null);
  assert.equal(livePresence({...selected,...observed,livePresent:false},now),false);
});
