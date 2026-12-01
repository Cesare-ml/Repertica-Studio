import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const compile = (api, open) => {
  const match = source.match(/  private async changeRaw\(artworkId: string, removing: boolean\): Promise<void> \{[\s\S]*?\n  \}/);
  assert.ok(match);
  const method = match[0].replace('private async', 'async').replace('artworkId: string, removing: boolean', 'artworkId, removing')
    .replace(': Promise<void>', '').replace('selected: string | null', 'selected');
  return new Function('confirmed', 'api', 'open', 'return ({' + method + '})')(confirmed, api, open).changeRaw;
};

test('RAW mutation binds the active artwork and attachment across picker and consent', async () => {
  for (const scenario of ['remove','replace','attach','cancel-remove','denied-remove','cancel-replace',
    'picker-cancel','picker-error','stale-picker','stale-confirm','raw-changed','raw-index-changed',
    'draft-reopened','artworks-replaced','closed','duplicate','busy','loading','uninitialized',
    'missing-artwork','wrong-id','no-raw-remove','ipc-error','refresh-error','refresh-rejected']) {
    const artwork = { id: 'a' }, raw = { artwork_id: 'a', original_name: 'old.dng', sha256: 'a'.repeat(64) };
    const removing = !['replace','attach','cancel-replace','picker-cancel','picker-error','stale-picker'].includes(scenario);
    const ctx = {
      busy: scenario === 'busy', loading: scenario === 'loading', initialized: scenario !== 'uninitialized',
      artworkDialog: true, artworkDraft: { id: scenario === 'wrong-id' ? 'b' : 'a' },
      artworks: scenario === 'missing-artwork' ? [] : [artwork],
      get editingArtwork() { return this.artworks.find(a => a.id === this.artworkDraft.id) ?? null; },
      rawByArtwork: ['attach','no-raw-remove'].includes(scenario) ? {} : { a: raw },
      section: 'artworks', rawExtensions: ['dng'], errorMessage: '', notice: '',
      tr: String, error: String, fileName: p => p.split('/').pop(), change: { detectChanges() {} },
      async refresh() {
        assert.equal(this.busy, true); refreshes++;
        if (scenario === 'refresh-error') this.errorMessage = 'Refresh failed';
        if (scenario === 'refresh-rejected') throw Error('Refresh failed');
      }
    };
    let prompts = 0, picks = 0, refreshes = 0, answer, deny, pick, rejectPick;
    const calls = [];
    globalThis.window = { confirm: message => {
      assert.match(message, /old\.dng/);
      if (!removing) assert.match(message, /new\.dng/);
      prompts++;
      return new Promise((resolve, reject) => { answer = resolve; deny = reject; });
    } };
    ctx.changeRaw = compile({
      removeArtworkRaw: async id => { assert.equal(ctx.busy, true); calls.push(['remove', id]); if (scenario === 'ipc-error') throw Error('IPC failed'); },
      attachArtworkRaw: async (id, path) => { assert.equal(ctx.busy, true); calls.push(['attach', id, path]); }
    }, () => { picks++; return new Promise((resolve, reject) => { pick = resolve; rejectPick = reject; }); });
    try {
      const pending = ctx.changeRaw('a', removing);
      assert.deepEqual(calls, [], scenario);
      if (['busy','loading','uninitialized','missing-artwork','wrong-id','no-raw-remove'].includes(scenario)) {
        await pending; assert.equal(prompts + picks, 0, scenario);
        assert.equal(ctx.busy, scenario === 'busy'); continue;
      }
      assert.equal(ctx.busy, true);
      if (!removing) {
        assert.equal(picks, 1);
        if (scenario === 'stale-picker') ctx.section = 'overview';
        if (scenario === 'picker-error') rejectPick(Error('Picker failed'));
        else pick(scenario === 'picker-cancel' ? null : '/synthetic/new.dng');
        await Promise.resolve();
        if (['replace','cancel-replace'].includes(scenario)) {
          assert.equal(prompts, 1);
          assert.deepEqual(calls, []);
          answer(scenario === 'replace');
        }
      } else {
        assert.equal(prompts, 1);
        if (scenario === 'duplicate') { await ctx.changeRaw('a', false); assert.equal(picks, 0); assert.equal(prompts, 1); }
        if (scenario === 'stale-confirm') ctx.section = 'overview';
        if (scenario === 'raw-changed') raw.sha256 = 'b'.repeat(64);
        if (scenario === 'raw-index-changed') ctx.rawByArtwork = { ...ctx.rawByArtwork };
        if (scenario === 'draft-reopened') ctx.artworkDraft = { ...ctx.artworkDraft };
        if (scenario === 'artworks-replaced') ctx.artworks = [...ctx.artworks];
        if (scenario === 'closed') ctx.artworkDialog = false;
        if (scenario === 'denied-remove') deny(Error('Permission denied'));
        else answer(scenario !== 'cancel-remove');
      }
      await pending;
      const success = ['remove','replace','attach','duplicate'].includes(scenario);
      const attempted = success || ['ipc-error','refresh-error','refresh-rejected'].includes(scenario);
      assert.deepEqual(calls, attempted ? [removing ? ['remove','a'] : ['attach','a','/synthetic/new.dng']] : [], scenario);
      assert.equal(refreshes, attempted ? 1 : 0, scenario);
      assert.equal(ctx.busy, false, scenario);
      assert.equal(ctx.notice, success ? (removing ? 'File RAW rimosso' : 'File RAW allegato') : '', scenario);
      if (scenario === 'ipc-error') assert.match(ctx.errorMessage, /IPC failed/);
      if (scenario.startsWith('refresh-')) assert.match(ctx.errorMessage, /Refresh failed/);
      if (scenario === 'picker-error') assert.match(ctx.errorMessage, /Picker failed/);
    } finally { delete globalThis.window; }
  }
});
