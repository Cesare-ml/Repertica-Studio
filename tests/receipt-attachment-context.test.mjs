import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const compile = (api, open, save) => {
  const handlers = ['receiptFileContext', 'attachReceiptFile', 'viewReceiptImage', 'exportReceiptFile'].map(name => {
    const body = source.match(new RegExp('  (?:private )?(?:async )?' + name + '\\([^\\n]*[\\s\\S]*?\\n  \\}'))?.[0];
    assert.ok(body, name);
    return body.replace('private ', '').replace('receipt: SaleReceipt', 'receipt')
      .replace('file: ReceiptAttachment | null', 'file').replace('file: ReceiptAttachment', 'file')
      .replace(': (() => boolean) | null', '').replace(': Promise<void>', '');
  });
  return new Function('api', 'open', 'save', 'return ({' + handlers.join(',') + '})')(api, open, save);
};
for (const kind of ['attach', 'export', 'view']) {
  for (const scenario of ['normal', 'busy', 'loading', 'uninitialized', 'unknown', 'wrong-sale', 'missing-receipt',
    'navigation', 'reopen', 'file-change', 'duplicate', 'read-mismatch', 'ipc-error', 'cancel']) {
    if (kind === 'view' && scenario === 'cancel') continue;
    test(kind + ' / ' + scenario, async () => {
      const sale = { id: 'sale-A' }, receipt = { id: 'receipt-A', sale_id: sale.id };
      const file = { receipt_id: receipt.id, mime_type: 'image/png', original_name: 'proof.png' };
      const initial = kind === 'attach' ? null : file;
      let persisted = initial, pickerResolve, readResolve, pickerCount = 0, writes = 0, reads = 0, reloads = 0;
      const ctx = {
        busy: scenario === 'busy', loading: scenario === 'loading', initialized: scenario !== 'uninitialized',
        selectedReceiptSale: scenario === 'wrong-sale' ? { id: 'sale-B' } : sale,
        receipts: scenario === 'missing-receipt' ? [] : [receipt],
        receiptAttachmentLoadVersion: 1, csvExportContext: 1, receiptAttachmentsLoading: false,
        receiptAttachments: scenario === 'unknown' ? {} : { [receipt.id]: initial },
        receiptPreview: null, notice: '', errorMessage: '', tr: x => x, error: String, change: { detectChanges() {} },
        loadReceiptAttachments: async () => { reloads++; ctx.receiptAttachments = { [receipt.id]: persisted }; }
      };
      const picker = () => { pickerCount++; return new Promise(resolve => { pickerResolve = resolve; }); };
      const api = {
        getReceiptAttachment: async () => {
          reads++;
          if (kind === 'view' && reads === 1) return new Promise(resolve => { readResolve = resolve; });
          return scenario === 'read-mismatch' ? (kind === 'attach' ? file : null) : persisted;
        },
        attachReceiptFile: async () => { writes++; persisted = file; if (scenario === 'ipc-error') throw Error('lost IPC'); return file; },
        exportReceiptAttachment: async () => { writes++; if (scenario === 'ipc-error') throw Error('lost IPC'); return 'saved'; },
        receiptAttachmentData: async () => { writes++; if (scenario === 'ipc-error') throw Error('lost IPC'); return 'data:image/png;base64,AA=='; }
      };
      Object.assign(ctx, compile(api, picker, picker));
      const invoke = () => kind === 'attach' ? ctx.attachReceiptFile(receipt) :
        kind === 'export' ? ctx.exportReceiptFile(receipt, file) : ctx.viewReceiptImage(receipt, file);
      const pending = invoke();
      const blocked = ['busy', 'loading', 'uninitialized', 'unknown', 'wrong-sale', 'missing-receipt'].includes(scenario);
      if (blocked) {
        pickerResolve?.(null); readResolve?.(null);
        await pending;
        assert.equal(pickerCount + reads + writes, 0);
        return;
      }
      assert.equal(ctx.busy, true);
      if (scenario === 'duplicate') { await invoke(); assert.equal(pickerCount + (kind === 'view' ? reads : 0), 1); }
      if (scenario === 'navigation') ctx.csvExportContext += 2;
      if (scenario === 'reopen') ctx.receiptAttachmentLoadVersion++;
      if (scenario === 'file-change') ctx.receiptAttachments[receipt.id] = kind === 'attach' ? file : { ...file };
      if (kind === 'view') readResolve(scenario === 'read-mismatch' ? null : persisted);
      else pickerResolve(scenario === 'cancel' ? null : '/synthetic/proof.png');
      await pending;
      const success = ['normal', 'duplicate'].includes(scenario);
      assert.equal(writes, success || scenario === 'ipc-error' ? 1 : 0);
      assert.equal(ctx.busy, false);
      if (kind === 'attach' && success) assert.equal(ctx.receiptAttachments[receipt.id], file);
      if (kind === 'attach' && scenario === 'ipc-error') {
        assert.equal(reloads, 1); assert.equal(ctx.receiptAttachments[receipt.id], file); assert.equal(ctx.notice, '');
      }
      if (kind === 'view') assert.equal(!!ctx.receiptPreview, success);
      if (kind === 'export') assert.equal(!!ctx.notice, success);
    });
  }
}
