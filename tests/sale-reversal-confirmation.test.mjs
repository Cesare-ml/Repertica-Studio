import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const handler = source.match(/  async deleteSale\(sale: Sale\): Promise<void> \{[\s\S]*?\n  \}/)?.[0];
assert.ok(handler);
const compile = api => new Function('confirmed', 'api',
  'return ({' + handler.replace('sale: Sale', 'sale').replace(': Promise<void>', '') + '})'
)(confirmed, api).deleteSale;

test('sale reversal locks confirmation, rejects stale records and never deletes registered receipts', async () => {
  for (const scenario of ['accept', 'duplicate', 'cancel', 'reject', 'busy', 'loading',
    'uninitialized', 'wrong-section', 'modal-open', 'missing-sale', 'existing-receipt',
    'section-change', 'modal-change', 'refresh-sales', 'refresh-receipts', 'sale-mutation',
    'sale-removed', 'receipt-added', 'plan-replaced', 'plan-mutated', 'ipc-error', 'refresh-error']) {
    const sale = { id: 'synthetic-sale', artwork_title: 'Fixture', amount_cents: 500 };
    const plan = [{ id: 'synthetic-plan', amount_cents: 500 }];
    const calls = [];
    let answer, reject, prompts = 0, refreshed = 0;
    const context = {
      busy: scenario === 'busy', loading: scenario === 'loading',
      initialized: scenario !== 'uninitialized',
      section: scenario === 'wrong-section' ? 'overview' : 'sales',
      selectedReceiptSale: scenario === 'modal-open' ? sale : null,
      sales: scenario === 'missing-sale' ? [] : [sale],
      receipts: scenario === 'existing-receipt' ? [{ sale_id: sale.id }] : [],
      installmentsBySale: { [sale.id]: plan },
      change: { detectChanges() {} }, tr: key => key, error: String,
      refresh: async () => {
        assert.equal(context.busy, true, scenario);
        refreshed++;
        if (scenario === 'refresh-error') throw Error('refresh error');
      }
    };
    globalThis.window = { confirm: message => {
      assert.match(message, /Fixture/);
      prompts++;
      return new Promise((resolve, fail) => { answer = resolve; reject = fail; });
    } };
    context.deleteSale = compile({ deleteSale: async id => {
      assert.equal(context.busy, true, scenario);
      calls.push(id);
      if (scenario === 'ipc-error') throw Error('IPC error');
    } });
    try {
      const pending = context.deleteSale(sale);
      assert.deepEqual(calls, [], scenario);
      if (['busy', 'loading', 'uninitialized', 'wrong-section', 'modal-open', 'missing-sale', 'existing-receipt'].includes(scenario)) {
        await pending;
        assert.equal(prompts, 0, scenario);
        assert.equal(context.busy, scenario === 'busy', scenario);
        if (scenario === 'existing-receipt') assert.match(context.errorMessage, /incassi registrati/);
        continue;
      }
      assert.equal(prompts, 1, scenario);
      assert.equal(context.busy, true, scenario);
      if (scenario === 'duplicate') {
        await context.deleteSale(sale);
        assert.equal(prompts, 1);
      }
      if (scenario === 'section-change') context.section = 'overview';
      if (scenario === 'modal-change') context.selectedReceiptSale = sale;
      if (scenario === 'refresh-sales') context.sales = [...context.sales];
      if (scenario === 'refresh-receipts') context.receipts = [...context.receipts];
      if (scenario === 'sale-mutation') sale.amount_cents++;
      if (scenario === 'sale-removed') context.sales.splice(0, 1);
      if (scenario === 'receipt-added') context.receipts.push({ sale_id: sale.id });
      if (scenario === 'plan-replaced') context.installmentsBySale[sale.id] = [...plan];
      if (scenario === 'plan-mutated') plan[0].amount_cents++;
      if (scenario === 'reject') reject(Error('permission denied'));
      else answer(scenario !== 'cancel');
      await pending;
      const writes = ['accept', 'duplicate', 'ipc-error', 'refresh-error'].includes(scenario);
      assert.deepEqual(calls, writes ? [sale.id] : [], scenario);
      assert.equal(refreshed, writes && scenario !== 'ipc-error' ? 1 : 0, scenario);
      assert.equal(context.busy, false, scenario);
      if (scenario === 'ipc-error' || scenario === 'refresh-error') assert.match(context.errorMessage, /error/);
    } finally { delete globalThis.window; }
  }
});
