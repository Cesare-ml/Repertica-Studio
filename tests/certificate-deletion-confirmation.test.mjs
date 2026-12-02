import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';
import { bulkDeletionMessage } from '../src/app/deletion-impact.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const extract = name => {
  const match = source.match(new RegExp('  (?:private )?async ' + name + '\\([\\s\\S]*?\\n  \\}'));
  assert.ok(match, name);
  return match[0];
};
const compile = api => {
  const helper = extract('confirmCertificateDeletion')
    .replace(/private async confirmCertificateDeletion\([\s\S]*?\): Promise<void>/, 'async confirmCertificateDeletion(items, isCurrent, ask, success)')
    .replace('new Set<string>()', 'new Set()');
  const single = extract('deleteCertificate').replace('c: Certificate', 'c').replace(': Promise<void>', '');
  const bulk = extract('deleteSelectedCertificates').replace(': Promise<void>', '').replace('none: DeletionImpact', 'none');
  return new Function('confirmed', 'api', 'bulkDeletionMessage', 'return ({' + [helper, single, bulk].join(',') + '})')(confirmed, api, bulkDeletionMessage);
};

test('certificate deletion requires current consent and serializes both single and bulk operations', async () => {
  for (const mode of ['single', 'bulk']) {
    for (const scenario of ['accept', 'duplicate', 'cancel', 'reject', 'busy', 'loading',
      'uninitialized', 'wrong-section', 'missing', 'navigation', 'list-replaced', 'record-changed',
      'record-removed', 'preview-changed', 'preview-closed', 'selection-changed', 'ipc-error', 'partial']) {
      if (mode === 'single' && ['selection-changed', 'partial'].includes(scenario)) continue;
      const a = { id: 'a', serial: 'CERT-A', artwork_title: 'Fixture A' };
      const b = { id: 'b', serial: 'CERT-B', artwork_title: 'Fixture B' };
      const calls = [];
      let answer, reject, prompts = 0, refreshed = 0;
      const context = {
        busy: scenario === 'busy', loading: scenario === 'loading',
        initialized: scenario !== 'uninitialized',
        section: scenario === 'wrong-section' ? 'overview' : 'certificates',
        certificates: scenario === 'missing' ? [] : [a, b],
        selectedCertificateIds: new Set(['a', 'b']),
        selectedCertificate: a, selectedSnapshot: {}, certificatePreview: true,
        get pickedCertificates() { return this.certificates.filter(c => this.selectedCertificateIds.has(c.id)); },
        formatters: () => ({ t: key => key, money: String, date: String }),
        change: { detectChanges() {} }, tr: key => key, error: String,
        refresh: async () => { assert.equal(context.busy, true); refreshed++; }
      };
      globalThis.window = { confirm: message => {
        assert.match(message, /CERT-A/);
        if (mode === 'bulk') assert.match(message, /CERT-B/);
        prompts++;
        return new Promise((resolve, fail) => { answer = resolve; reject = fail; });
      } };
      Object.assign(context, compile({ deleteCertificate: async id => {
        assert.equal(context.busy, true);
        calls.push(id);
        if (scenario === 'ipc-error' || (scenario === 'partial' && id === 'b')) throw Error('IPC error');
      } }));
      const invoke = () => mode === 'single' ? context.deleteCertificate(a) : context.deleteSelectedCertificates();
      try {
        const pending = invoke();
        assert.deepEqual(calls, [], scenario);
        if (['busy', 'loading', 'uninitialized', 'wrong-section', 'missing'].includes(scenario)) {
          await pending;
          assert.equal(prompts, 0, scenario);
          assert.equal(context.busy, scenario === 'busy', scenario);
          continue;
        }
        assert.equal(prompts, 1, scenario);
        assert.equal(context.busy, true, scenario);
        if (scenario === 'duplicate') {
          await context.deleteCertificate(b);
          await context.deleteSelectedCertificates();
          assert.equal(prompts, 1);
        }
        if (scenario === 'navigation') context.section = 'overview';
        if (scenario === 'list-replaced') context.certificates = [...context.certificates];
        if (scenario === 'record-changed') a.serial = 'CHANGED';
        if (scenario === 'record-removed') context.certificates.splice(0, 1);
        if (scenario === 'preview-changed') context.selectedCertificate = b;
        if (scenario === 'preview-closed') context.certificatePreview = false;
        if (scenario === 'selection-changed') context.selectedCertificateIds.delete('b');
        if (scenario === 'reject') reject(Error('permission denied'));
        else answer(scenario !== 'cancel');
        await pending;
        const success = ['accept', 'duplicate'].includes(scenario);
        const attempted = success || ['ipc-error', 'partial'].includes(scenario);
        assert.deepEqual(calls, attempted ? mode === 'bulk' && scenario !== 'ipc-error' ? ['a', 'b'] : ['a'] : [], scenario);
        assert.equal(refreshed, attempted ? 1 : 0, scenario);
        assert.equal(context.busy, false, scenario);
        assert.equal(context.selectedCertificateIds.has('a'), !(success || scenario === 'partial'), scenario);
        assert.equal(context.selectedCertificateIds.has('b'), !(mode === 'bulk' && (success || scenario === 'selection-changed')), scenario);
        if (success || scenario === 'partial') {
          assert.equal(context.selectedCertificate, null);
          assert.equal(context.selectedSnapshot, null);
          assert.equal(context.certificatePreview, false);
        }
        if (scenario === 'ipc-error') assert.match(context.errorMessage, /IPC error/);
        if (scenario === 'partial') assert.match(context.errorMessage, /1\/2 eliminati:.*IPC error/);
      } finally { delete globalThis.window; }
    }
  }
});
