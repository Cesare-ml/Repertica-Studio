import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

// Execute the actual component methods with deferred confirmation and synthetic IPC.
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const method = name => source.match(new RegExp('  (?:private )?async ' + name + '\\([^\\n]*[\\s\\S]*?\\n  \\}'))?.[0];
const compile = api => {
  const handlers = ['deleteSaleReceipt', 'removeReceiptFile', 'confirmReceiptRemoval'].map(name => {
    const body = method(name);
    assert.ok(body);
    return body.replace('private async ', 'async ').replace('receipt: SaleReceipt', 'receipt')
      .replace(', documentOnly: boolean', ', documentOnly').replace(': Promise<void>', '');
  });
  return new Function('confirmed', 'api', 'return ({' + handlers.join(',') + '})')(confirmed, api);
};

test('receipt and attachment removal bind consent to the displayed record and hold the archive lock', async () => {
  for (const documentOnly of [false, true]) {
    for (const scenario of ['accept', 'duplicate', 'cancel', 'reject', 'busy', 'loading', 'attachments-loading',
      'uninitialized', 'unknown-file', 'wrong-file-state', 'wrong-sale', 'missing-receipt',
      'switch-sale', 'close', 'section', 'reload', 'receipt-replaced', 'receipt-mutated',
      'file-changed', 'file-mutated', 'ipc-error', 'switch-during-write']) {
      if (!documentOnly && scenario === 'file-mutated') continue;
      const sale = { id: 'synthetic-sale-A' };
      const receipt = { id: 'synthetic-receipt', sale_id: sale.id, amount_cents: 500 };
      const file = { id: 'synthetic-file', original_name: 'proof.pdf' };
      const calls = [];
      let answer, reject, prompts = 0, refreshed = 0, reloaded = 0;
      globalThis.window = { confirm: () => {
        prompts++;
        return new Promise((resolve, fail) => { answer = resolve; reject = fail; });
      } };
      const ctx = {
        busy: scenario === 'busy', loading: scenario === 'loading',
        initialized: scenario !== 'uninitialized', section: 'sales',
        selectedReceiptSale: scenario === 'wrong-sale' ? { id: 'other' } : sale,
        receipts: scenario === 'missing-receipt' ? [] : [receipt],
        receiptAttachmentsLoading: scenario === 'attachments-loading',
        receiptAttachmentLoadVersion: 1,
        receiptAttachments: scenario === 'unknown-file' ? {} : {
          [receipt.id]: (documentOnly !== (scenario === 'wrong-file-state')) ? file : null
        },
        receiptPreview: { name: 'preview' },
        tr: value => value, error: String, change: { detectChanges() {} },
        refresh: async () => { assert.equal(ctx.busy, true, scenario); refreshed++; },
        loadReceiptAttachments: async id => { assert.equal(ctx.busy, true, scenario); assert.equal(id, sale.id); reloaded++; }
      };
      const write = async (operation, id) => {
        assert.equal(ctx.busy, true, scenario);
        calls.push([operation, id]);
        if (scenario === 'ipc-error') throw Error('synthetic IPC failure');
        if (scenario === 'switch-during-write') ctx.selectedReceiptSale = { id: 'other' };
      };
      Object.assign(ctx, compile({
        deleteSaleReceipt: id => write('receipt', id),
        removeReceiptAttachment: id => write('file', id)
      }));
      const remove = () => documentOnly ? ctx.removeReceiptFile(receipt) : ctx.deleteSaleReceipt(receipt);
      try {
        const pending = remove();
        assert.deepEqual(calls, [], scenario);
        const blocked = ['busy', 'loading', 'attachments-loading', 'uninitialized', 'unknown-file',
          'wrong-file-state', 'wrong-sale', 'missing-receipt'].includes(scenario);
        if (blocked) {
          await pending;
          assert.equal(prompts, 0, scenario);
          assert.equal(ctx.busy, scenario === 'busy', scenario);
          continue;
        }
        assert.equal(prompts, 1, scenario);
        assert.equal(ctx.busy, true, scenario);
        if (scenario === 'duplicate') {
          await remove();
          assert.equal(prompts, 1, scenario);
          assert.equal(ctx.busy, true, scenario);
        }
        if (scenario === 'switch-sale') ctx.selectedReceiptSale = { id: 'other' };
        if (scenario === 'close') ctx.selectedReceiptSale = null;
        if (scenario === 'section') ctx.section = 'overview';
        if (scenario === 'reload') ctx.receiptAttachmentLoadVersion++;
        if (scenario === 'receipt-replaced') ctx.receipts = [{ ...receipt }];
        if (scenario === 'receipt-mutated') receipt.amount_cents++;
        if (scenario === 'file-changed') ctx.receiptAttachments[receipt.id] = documentOnly ? { ...file } : file;
        if (scenario === 'file-mutated') file.original_name = 'other.pdf';
        if (scenario === 'reject') reject(Error('permission denied'));
        else answer(scenario !== 'cancel');
        await pending;
        const success = ['accept', 'duplicate', 'switch-during-write'].includes(scenario);
        assert.deepEqual(calls, success || scenario === 'ipc-error' ? [[documentOnly ? 'file' : 'receipt', receipt.id]] : [], scenario);
        assert.equal(refreshed, success ? 1 : 0, scenario);
        assert.equal(reloaded, success && scenario !== 'switch-during-write' ? 1 : 0, scenario);
        assert.equal(ctx.receiptPreview === null, documentOnly && success && scenario !== 'switch-during-write', scenario);
        assert.equal(ctx.busy, false, scenario);
        if (scenario === 'ipc-error') assert.match(ctx.errorMessage, /synthetic IPC failure/);
      } finally { delete globalThis.window; }
    }
  }
});
