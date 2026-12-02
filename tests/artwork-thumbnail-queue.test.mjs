import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ArtworkThumbnailQueue } from '../src/app/artwork-thumbnail-queue.ts';

test('loads more than 35 thumbnails with limited concurrency and continues after an error', async () => {
  let active = 0, peak = 0;
  const published = [];
  const q = new ArtworkThumbnailQueue(async (id) => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    if (id === 'bad') throw Error('missing');
    return `thumb-${id}`;
  }, id => published.push(id), 3);
  q.enqueue(Array.from({ length: 45 }, (_, i) => ({ id: String(i), path: `${i}.jpg` })).concat({ id:'bad', path:'bad.jpg' }));
  await q.whenIdle();
  assert.equal(peak, 3);
  assert.equal(published.length, 45);
  assert.ok(published.includes('44'));
});

test('a newly searched artwork is moved ahead of the remaining background work', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  const q = new ArtworkThumbnailQueue(async id => {
    calls.push(id);
    if (id === 'a') await gate;
    return id;
  }, () => {}, 1);
  q.enqueue(['a','b','c'].map(id => ({ id, path: id })));
  q.enqueue([{ id:'c', path:'c' }], true);
  release();
  await q.whenIdle();
  assert.deepEqual(calls, ['a','c','b']);
});
