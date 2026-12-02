import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

// Execute the actual component method and confirmation helper, with no Angular, IPC or network.
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const method = source.match(/  async removePlan\(sale: Sale\): Promise<void> \{[\s\S]*?\n  \}/)?.[0];
assert.ok(method);
const compile = api => new Function('confirmed', 'api',
  'return ({' + method.replace('removePlan(sale: Sale): Promise<void>', 'removePlan(sale)') + '}).removePlan')(confirmed, api);

for (const scenario of ['accept','cancel','reject','duplicate','busy','loading','blocked','uninitialized',
    'wrong-section','wrong-sale','empty','missing-balance','missing-sale','duplicate-sale','duplicate-plan',
    'wrong-plan-sale','duplicate-receipt','other-sale','closed','section','navigate-return','reopen',
    'plan-replaced','plan-mutated','receipt-mutated','sale-mutated','balance-mutated','editing',
    'blocked-after-confirm','ipc-error','refresh-error','refresh-rejected','both-errors','target-remains',
    'stale-index','stale-list','other-plan-lost','other-plan-altered','receipt-lost','receipt-altered',
    'balance-altered','sale-lost','switch-during-write','derived-status-change','reordered-receipts']) {
  test('local plan removal: ' + scenario, async () => {
    const sale = { id: 'a', amount_cents: 1000, artwork_title: 'Synthetic' };
    const plan = [{ id: 'p', sale_id: 'a', position: 1, due_date: '2026-12-01',
      amount_cents: 500, notes: null, paid_cents: 200, status: 'PARTIAL' },
      { id: 'q', sale_id: 'a', position: 2, due_date: '2027-01-01', amount_cents: 500, notes: null, paid_cents: 0, status: 'DUE' }];
    const other = { ...plan[0], id: 'r', sale_id: 'b' };
    const receipts = [{ id: 'receipt-a', sale_id: 'a', amount_cents: 200, reference: 'synthetic' },
      { id: 'receipt-b', sale_id: 'b', amount_cents: 300, reference: null }];
    const balance = { sale_id: 'a', sale_cents: 1000, received_cents: 200, outstanding_cents: 800 };
    if (scenario === 'duplicate-plan') plan[1].id = plan[0].id;
    if (scenario === 'wrong-plan-sale') plan[0].sale_id = 'b';
    if (scenario === 'duplicate-receipt') receipts.push({...receipts[0]});
    const calls = [];
    let answer, reject, prompts = 0, refreshed = 0;
    globalThis.window = { confirm: () => {
      prompts++;
      return new Promise((resolve, fail) => { answer = resolve; reject = fail; });
    } };
    const ctx = {
      busy: scenario === 'busy', loading: scenario === 'loading', initialized: scenario !== 'uninitialized',
      archiveRecoveryError: scenario === 'blocked' ? 'blocked' : '',
      section: scenario === 'wrong-section' ? 'overview' : 'sales',
      selectedReceiptSale: scenario === 'wrong-sale' ? {id:'b'} : sale,
      csvExportContext: 1, receiptAttachmentLoadVersion: 1, planEditing: false,
      sales: scenario === 'missing-sale' ? [] : scenario === 'duplicate-sale' ? [sale, {...sale}] : [sale],
      installments: scenario === 'empty' ? [other] : [...plan, other],
      installmentsBySale: { a: scenario === 'empty' ? [] : plan, b: [other] },
      receipts, balancesBySale: scenario === 'missing-balance' ? {} : {a:balance},
      notice: '', errorMessage: '', tr: String, error: String, change: { detectChanges() {} },
      refresh: async () => {
        assert.equal(ctx.busy, true, scenario);
        refreshed++;
        if (scenario === 'refresh-error' || scenario === 'both-errors') { ctx.errorMessage = 'Refresh failed'; return; }
        if (scenario === 'refresh-rejected') throw Error('Refresh failed');
        const otherRead = {...other};
        if (scenario === 'other-plan-altered') otherRead.amount_cents++;
        if (scenario === 'derived-status-change') otherRead.status = 'OVERDUE';
        ctx.sales = scenario === 'sale-lost' ? [] : [{...sale}];
        if (scenario !== 'stale-list') ctx.installments = scenario === 'target-remains' ? [...plan,otherRead] :
          scenario === 'other-plan-lost' ? [] : [otherRead];
        ctx.installmentsBySale = scenario === 'stale-index' ? {a:plan,b:[otherRead]} : {b:[otherRead]};
        ctx.receipts = receipts.map(item => ({...item}));
        if (scenario === 'receipt-lost') ctx.receipts.pop();
        if (scenario === 'receipt-altered') ctx.receipts[0].reference = 'changed';
        if (scenario === 'reordered-receipts') ctx.receipts.reverse();
        ctx.balancesBySale = {a:{...balance}};
        if (scenario === 'balance-altered') ctx.balancesBySale.a.received_cents++;
      }
    };
    const remove = compile({ saveSaleInstallments: async (id, items) => {
      assert.equal(ctx.busy, true, scenario);
      calls.push([id, items]);
      if (scenario === 'ipc-error' || scenario === 'both-errors') throw Error('IPC failed');
      if (scenario === 'switch-during-write') ctx.selectedReceiptSale = {id:'b'};
    } });
    try {
      const pending = remove.call(ctx, sale);
      assert.deepEqual(calls, [], scenario);
      const initiallyBlocked = ['busy','loading','blocked','uninitialized','wrong-section','wrong-sale',
        'empty','missing-balance','missing-sale','duplicate-sale','duplicate-plan','wrong-plan-sale','duplicate-receipt'].includes(scenario);
      if (initiallyBlocked) {
        if (answer) answer(false); // settle unexpected consent rather than hang on a regression
        await pending;
        assert.equal(prompts, 0, scenario);
        assert.equal(ctx.busy, scenario === 'busy', scenario);
        return;
      }
      assert.equal(prompts, 1, scenario);
      assert.equal(ctx.busy, true, scenario);
      if (scenario === 'duplicate') {
        await remove.call(ctx, sale);
        assert.equal(prompts, 1);
      }
      if (scenario === 'other-sale') ctx.selectedReceiptSale = {id:'b'};
      if (scenario === 'closed') ctx.selectedReceiptSale = null;
      if (scenario === 'section') ctx.section = 'overview';
      if (scenario === 'navigate-return') ctx.csvExportContext += 2;
      if (scenario === 'reopen') ctx.receiptAttachmentLoadVersion++;
      if (scenario === 'plan-replaced') ctx.installmentsBySale.a = plan.map(item => ({...item}));
      if (scenario === 'plan-mutated') plan[0].amount_cents++;
      if (scenario === 'receipt-mutated') receipts[0].reference = 'edited';
      if (scenario === 'sale-mutated') sale.amount_cents++;
      if (scenario === 'balance-mutated') balance.received_cents++;
      if (scenario === 'editing') ctx.planEditing = true;
      if (scenario === 'blocked-after-confirm') ctx.archiveRecoveryError = 'blocked';
      if (scenario === 'reject') reject(Error('permission denied'));
      else answer(scenario !== 'cancel');
      await pending;
      const success = ['accept','duplicate','switch-during-write','derived-status-change','reordered-receipts'].includes(scenario);
      const uncertain = ['ipc-error','refresh-error','refresh-rejected','both-errors','target-remains','stale-index',
        'stale-list','other-plan-lost','other-plan-altered','receipt-lost','receipt-altered','balance-altered','sale-lost'].includes(scenario);
      assert.deepEqual(calls, success || uncertain ? [['a',[]]] : [], scenario);
      assert.equal(refreshed, success || uncertain ? 1 : 0, scenario);
      assert.equal(ctx.busy, false, scenario);
      assert.equal(ctx.notice, success ? 'Piano rateale rimosso' : '', scenario);
      if (uncertain) {
        assert.equal(ctx.initialized,false,scenario);
        assert.match(ctx.archiveRecoveryError,/non verificabile/);
        if (['ipc-error','both-errors'].includes(scenario)) assert.match(ctx.errorMessage,/IPC failed/);
        if (['refresh-error','refresh-rejected','both-errors'].includes(scenario)) assert.match(ctx.errorMessage,/Refresh failed/);
        await remove.call(ctx,sale);
        assert.deepEqual(calls,[['a',[]]],scenario);
        assert.equal(prompts,1,scenario);
      } else assert.equal(ctx.initialized,true,scenario);
    } finally { delete globalThis.window; }
  });
}
