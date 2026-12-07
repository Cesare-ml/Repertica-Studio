import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/app/api.ts';
import { openMediaEditSession, recoverLegacyEdit, restartMediaEdit } from '../src/app/media-edit-session.ts';
import { emptyEditState } from '../src/app/image-edit.ts';

test('original photos read camera metadata, while existing edits retain their saved recipe', async () => {
  const originalPreview = api.mediaPreview, originalMetadata = api.mediaCameraMetadata;
  const calls = [];
  const metadata = { make: 'SONY', model: 'ILCE-7M2', lens_make: 'Sony', lens_model: 'FE 28-70mm F3.5-5.6 OSS', focal_length: 35 };
  api.mediaPreview = async (id, maxSide, operations, revisionId) => ({ data_url: revisionId, width: 120, height: 80 });
  api.mediaCameraMetadata = async (id, revisionId) => { calls.push(revisionId); return metadata; };
  try {
    const original = { id: 'first', number: 1, kind: 'ORIGINAL' };
    const detail = { item: { current_revision_id: 'first' }, revisions: [original] };
    const initial = await openMediaEditSession('media', null, detail);
    assert.deepEqual(initial.cameraMetadata, metadata);
    const edited = { id: 'second', number: 2, kind: 'EDIT', operations_json: JSON.stringify({ version: 2, source_revision_id: 'first', snapshot: { state: emptyEditState(), tool: 'adjust' } }) };
    const resumed = await openMediaEditSession('media', null, { item: { current_revision_id: 'second' }, revisions: [edited, original] });
    assert.equal(resumed.sourceRevisionId, 'first');
    assert.equal(resumed.cameraMetadata, null);
    assert.equal((await restartMediaEdit('media', resumed)).cameraMetadata, null);
    assert.deepEqual(calls, ['first']);
    api.mediaCameraMetadata = async () => { throw new Error('EXIF unavailable'); };
    assert.equal((await openMediaEditSession('media', null, detail)).cameraMetadata, null);
  } finally {
    api.mediaPreview = originalPreview;
    api.mediaCameraMetadata = originalMetadata;
  }
});

test('a legacy edit with several possible parents lets the user choose its source', async () => {
  const originalPreview = api.mediaPreview;
  const calls = [];
  api.mediaPreview = async (id, maxSide, operations, revisionId) => {
    calls.push({ id, revisionId });
    return { data_url: revisionId, width: 120, height: 80 };
  };
  try {
    const detail = {
      item: { current_revision_id: 'third' },
      revisions: [
        { id: 'third', number: 3, kind: 'EDIT', operations_json: JSON.stringify([{ type: 'sharpen', settings: { amount: 0.8, radius: 1.6, detail: 0.25, masking: 0 } }]) },
        { id: 'second', number: 2, kind: 'EDIT' },
        { id: 'first', number: 1, kind: 'ORIGINAL' },
      ],
    };
    const session = await openMediaEditSession('media', null, detail);
    assert.equal(session.sourceRevisionId, 'third');
    assert.deepEqual(session.legacyRecovery.sources.map(source => source.id), ['second', 'first']);
    const recovered = await recoverLegacyEdit('media', session, 'second');
    assert.equal(recovered.sourceRevisionId, 'second');
    assert.equal(recovered.expectedRevisionId, 'third');
    assert.equal(recovered.snapshot.state.sharpening.amount, 80);
    assert.equal(recovered.snapshot.state.sharpening.radius, 1.6);
    await assert.rejects(() => recoverLegacyEdit('media', session, 'foreign'));
    const restarted = await restartMediaEdit('media', recovered);
    assert.equal(restarted.sourceRevisionId, 'first');
    assert.equal(restarted.snapshot, null);
    assert.deepEqual(calls.map(call => call.revisionId), ['third', 'second', 'first']);
  } finally {
    api.mediaPreview = originalPreview;
  }
});
