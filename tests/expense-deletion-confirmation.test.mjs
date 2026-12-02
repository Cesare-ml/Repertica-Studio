import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const compile = api => {
  const match = source.match(/  async deleteExpense\(e: Expense\): Promise<void> \{[\s\S]*?\n  \}/);
  assert.ok(match);
  const method = match[0].replace('e: Expense', 'e').replace(': Promise<void>', '');
  return new Function('confirmed', 'api', 'return ({' + method + '})')(confirmed, api).deleteExpense;
};

for (const scenario of ['accept', 'duplicate', 'cancel', 'denied', 'busy', 'loading',
    'uninitialized', 'wrong-section', 'dialog-open', 'missing', 'navigate', 'list-replaced',
    'edited', 'removed', 'year', 'search', 'category', 'fund', 'from', 'to', 'dialog-changed',
    'ipc-error', 'refresh-error', 'refresh-rejected', 'blocked', 'empty-id', 'duplicate-id',
    'navigate-return', 'blocked-after-consent', 'duplicate-after-consent', 'target-remains', 'same-list',
    'other-missing', 'duplicate-readback', 'ipc-and-read-error']) {
  test('expense deletion: ' + scenario, async () => {
    const a = { id: 'a', description: 'Synthetic paint', amount_cents: 1234, expense_date: '2026-11-30' };
    const b = { ...a, id: 'b' };
    if (scenario === 'empty-id') a.id = '';
    const calls = [];
    let prompts = 0, refreshed = 0, answer, reject;
    const ctx = {
      busy: scenario === 'busy', loading: scenario === 'loading', initialized: scenario !== 'uninitialized',
      section: scenario === 'wrong-section' ? 'overview' : 'finance', expenseDialog: scenario === 'dialog-open',
      expenses: scenario === 'missing' ? [b] : scenario === 'duplicate-id' ? [a, {...a}, b] : [a, b],
      archiveRecoveryError: scenario === 'blocked' ? 'blocked' : '', csvExportContext: 1,
      financeYear: 2026, expenseSearch: '', expenseCategoryFilter: null, expenseFundFilter: undefined,
      expenseFrom: '', expenseTo: '', notice: '', errorMessage: '',
      get visibleExpenses() { return this.expenses; },
      change: { detectChanges() {} }, tr: String, date: String, euros: String, error: String,
      refresh: async () => {
        assert.equal(ctx.busy, true);
        refreshed++;
        if (['refresh-error','ipc-and-read-error'].includes(scenario)) { ctx.errorMessage = 'Refresh failed'; return; }
        if (scenario === 'refresh-rejected') throw Error('Refresh failed');
        if (scenario === 'same-list') { ctx.expenses.splice(0, 1); return; }
        ctx.expenses = scenario === 'target-remains' ? [a,b] :
          scenario === 'other-missing' ? [] : scenario === 'duplicate-readback' ? [b,{...b}] : [b];
      }
    };
    globalThis.window = { confirm: message => {
      assert.match(message, /Synthetic paint.*2026-11-30.*1234/);
      prompts++;
      return new Promise((resolve, fail) => { answer = resolve; reject = fail; });
    } };
    ctx.deleteExpense = compile({ deleteExpense: async id => {
      assert.equal(ctx.busy, true);
      calls.push(id);
      if (['ipc-error','ipc-and-read-error'].includes(scenario)) throw Error('IPC failed');
    } });
    try {
      const pending = ctx.deleteExpense(a);
      assert.deepEqual(calls, [], scenario);
      if (['busy','loading','uninitialized','wrong-section','dialog-open','missing','blocked','empty-id','duplicate-id'].includes(scenario)) {
        if (answer) answer(false); // settle unexpected consent rather than hang on a regression
        await pending;
        assert.equal(prompts, 0, scenario);
        assert.equal(ctx.busy, scenario === 'busy', scenario);
        return;
      }
      assert.equal(prompts, 1, scenario);
      assert.equal(ctx.busy, true, scenario);
      if (scenario === 'duplicate') {
        await ctx.deleteExpense(b);
        assert.equal(prompts, 1);
      }
      if (scenario === 'navigate') ctx.section = 'overview';
      if (scenario === 'navigate-return') ctx.csvExportContext += 2;
      if (scenario === 'blocked-after-consent') ctx.archiveRecoveryError = 'blocked';
      if (scenario === 'duplicate-after-consent') ctx.expenses.push({...a});
      if (scenario === 'list-replaced') ctx.expenses = [...ctx.expenses];
      if (scenario === 'edited') a.amount_cents++;
      if (scenario === 'removed') ctx.expenses.splice(0, 1);
      if (scenario === 'year') ctx.financeYear--;
      if (scenario === 'search') ctx.expenseSearch = 'paint';
      if (scenario === 'category') ctx.expenseCategoryFilter = 'paint';
      if (scenario === 'fund') ctx.expenseFundFilter = null;
      if (scenario === 'from') ctx.expenseFrom = '2026-11-01';
      if (scenario === 'to') ctx.expenseTo = '2026-11-30';
      if (scenario === 'dialog-changed') ctx.expenseDialog = true;
      if (scenario === 'denied') reject(Error('permission denied'));
      else answer(scenario !== 'cancel');
      await pending;
      const success = ['accept','duplicate'].includes(scenario);
      const attempted = success || ['ipc-error','refresh-error','refresh-rejected','target-remains','same-list','other-missing','duplicate-readback','ipc-and-read-error'].includes(scenario);
      assert.deepEqual(calls, attempted ? ['a'] : [], scenario);
      assert.equal(refreshed, attempted ? 1 : 0, scenario);
      assert.equal(ctx.busy, false, scenario);
      assert.equal(ctx.notice, success ? 'Elimina' : '', scenario);
      if (['ipc-error','ipc-and-read-error'].includes(scenario)) assert.match(ctx.errorMessage, /IPC failed/);
      if (scenario.startsWith('refresh-') || scenario === 'ipc-and-read-error') assert.match(ctx.errorMessage, /Refresh failed/);
      if (attempted && !success) {
        assert.equal(ctx.initialized,false,scenario);
        assert.match(ctx.archiveRecoveryError,/non verificabile/);
        await ctx.deleteExpense(b);
        assert.deepEqual(calls,['a'],scenario);
        assert.equal(prompts,1,scenario);
      } else {
        assert.equal(ctx.initialized,true,scenario);
      }
    } finally { delete globalThis.window; }
  });
}
