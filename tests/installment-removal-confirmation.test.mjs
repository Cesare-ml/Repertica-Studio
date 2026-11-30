import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

// Use the real component method and confirmation helper, with no Angular, IPC or network.
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const method = source.match(/  async removePlan\(sale: Sale\): Promise<void> \{[\s\S]*?\n  \}/)?.[0];
assert.ok(method);
const compile = api => new Function('confirmed', 'api',
  'return ({' + method.replace('removePlan(sale: Sale): Promise<void>', 'removePlan(sale)') + '}).removePlan')(confirmed, api);

test('removing a local installment plan requires current consent and owns the archive lock', async () => {
  for (const scenario of ['accept', 'cancel', 'reject', 'duplicate', 'busy', 'other-sale', 'closed',
    'section', 'plan-replaced', 'plan-mutated', 'editing', 'uninitialized', 'empty', 'ipc-error']) {
    const sale = { id: 'synthetic-sale-A' };
    const plan = [{ id: 'synthetic-installment', amount_cents: 500 }];
    const calls = [];
    let answer, reject, prompts = 0, refreshed = 0;
    globalThis.window = { confirm: () => {
      prompts++;
      return new Promise((resolve, fail) => { answer = resolve; reject = fail; });
    } };
    const ctx = {
      busy: scenario === 'busy', initialized: true, section: 'sales', selectedReceiptSale: sale,
      planEditing: false, installmentsBySale: { [sale.id]: scenario === 'empty' ? [] : plan },
      tr: value => value, error: String, change: { detectChanges() {} },
      refresh: async () => { assert.equal(ctx.busy, true, scenario); refreshed++; }
    };
    const remove = compile({ saveSaleInstallments: async (id, items) => {
      assert.equal(ctx.busy, true, scenario);
      calls.push([id, items]);
      if (scenario === 'ipc-error') throw new Error('synthetic IPC failure');
    } });
    try {
      const pending = remove.call(ctx, sale);
      assert.deepEqual(calls, [], scenario);
      if (scenario === 'busy' || scenario === 'empty') {
        await pending;
        assert.equal(prompts, 0, scenario);
        assert.equal(ctx.busy, scenario === 'busy', scenario);
        continue;
      }
      assert.equal(prompts, 1, scenario);
      assert.equal(ctx.busy, true, scenario);
      if (scenario === 'duplicate') {
        await remove.call(ctx, sale);
        assert.equal(prompts, 1);
        assert.equal(ctx.busy, true);
      }
      if (scenario === 'other-sale') ctx.selectedReceiptSale = { id: 'synthetic-sale-B' };
      if (scenario === 'closed') ctx.selectedReceiptSale = null;
      if (scenario === 'section') ctx.section = 'overview';
      if (scenario === 'plan-replaced') ctx.installmentsBySale[sale.id] = [{ ...plan[0] }];
      if (scenario === 'plan-mutated') plan[0].amount_cents++;
      if (scenario === 'editing') ctx.planEditing = true;
      if (scenario === 'uninitialized') ctx.initialized = false;
      if (scenario === 'reject') reject(new Error('permission denied'));
      else answer(scenario !== 'cancel');
      await pending;
      const committed = ['accept', 'duplicate'].includes(scenario);
      assert.deepEqual(calls, committed || scenario === 'ipc-error' ? [[sale.id, []]] : [], scenario);
      assert.equal(refreshed, committed ? 1 : 0, scenario);
      assert.equal(ctx.busy, false, scenario);
      if (scenario === 'ipc-error') assert.match(ctx.errorMessage, /synthetic IPC failure/);
    } finally { delete globalThis.window; }
  }
});
