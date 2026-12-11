import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GalleryPreviewQueue } from '../src/app/gallery-preview-queue.ts';

test('all gallery thumbnails load with bounded concurrency and a failure can be retried', async () => {
  let active = 0, peak = 0, badAttempts = 0;
  const images = [], errors = [];
  let resolveFirst, resolveRetry;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  const retry = new Promise(resolve => { resolveRetry = resolve; });
  const queue = new GalleryPreviewQueue(async item => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    if (item.id === 'bad' && badAttempts++ === 0) throw new Error('missing');
    return `thumb-${item.id}`;
  }, (item, image) => {
    images.push([item.id, image]);
    if (images.length + errors.length === 26) resolveFirst();
    if (item.id === 'bad') resolveRetry();
  }, item => {
    errors.push(item.id);
    if (images.length + errors.length === 26) resolveFirst();
  }, 3);
  const items = Array.from({ length: 25 }, (_, i) => ({ id: String(i), path: `${i}.png` }));
  queue.enqueue([...items, { id: 'bad', path: 'bad.png' }]);
  queue.enqueue(items);
  await first;
  assert.equal(peak, 3);
  assert.equal(images.length, 25);
  assert.deepEqual(errors, ['bad']);
  assert.ok(images.some(([id]) => id === '24'));
  await new Promise(resolve => setImmediate(resolve));
  queue.enqueue([{ id: 'bad', path: 'bad.png' }]);
  await retry;
  assert.ok(images.some(([id, image]) => id === 'bad' && image === 'thumb-bad'));
});

test('closing or switching galleries cancels pending work and ignores old results', async () => {
  let releaseOld, done;
  const old = new Promise(resolve => { releaseOld = resolve; });
  const finished = new Promise(resolve => { done = resolve; });
  const loaded = [], published = [];
  const queue = new GalleryPreviewQueue(async item => {
    loaded.push(item.id);
    if (item.id === 'old-active') await old;
    return item.path;
  }, (item, value) => { published.push([item.id, value]); done(); }, () => assert.fail('unexpected error'), 1);
  queue.enqueue([{ id: 'old-active', path: 'old' }, { id: 'old-pending', path: 'old' }]);
  queue.reset();
  queue.enqueue([{ id: 'new', path: 'new' }]);
  releaseOld();
  await finished;
  assert.deepEqual(loaded, ['old-active', 'new']);
  assert.deepEqual(published, [['new', 'new']]);
});
