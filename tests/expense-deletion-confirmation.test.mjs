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

test('expense deletion holds the lock from consent through refresh and rejects stale context', async () => {
  for (const scenario of ['accept', 'duplicate', 'cancel', 'denied', 'busy', 'loading',
    'uninitialized', 'wrong-section', 'dialog-open', 'missing', 'navigate', 'list-replaced',
    'edited', 'removed', 'year', 'search', 'category', 'fund', 'from', 'to', 'dialog-changed',
    'ipc-error', 'refresh-error', 'refresh-rejected']) {
    const a = { id: 'a', description: 'Synthetic paint', amount_cents: 1234, expense_date: '2026-11-30' };
    const b = { ...a, id: 'b' };
    const calls = [];
    let prompts = 0, refreshed = 0, answer, reject;
    const ctx = {
      busy: scenario === 'busy', loading: scenario === 'loading', initialized: scenario !== 'uninitialized',
      section: scenario === 'wrong-section' ? 'overview' : 'finance', expenseDialog: scenario === 'dialog-open',
      expenses: scenario === 'missing' ? [b] : [a, b],
      financeYear: 2026, expenseSearch: '', expenseCategoryFilter: null, expenseFundFilter: undefined,
      expenseFrom: '', expenseTo: '', notice: '', errorMessage: '',
      get visibleExpenses() { return this.expenses; },
      change: { detectChanges() {} }, tr: String, date: String, euros: String, error: String,
      refresh: async () => {
        assert.equal(ctx.busy, true);
        refreshed++;
        if (scenario === 'refresh-error') ctx.errorMessage = 'Refresh failed';
        if (scenario === 'refresh-rejected') throw Error('Refresh failed');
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
      if (scenario === 'ipc-error') throw Error('IPC failed');
    } });
    try {
      const pending = ctx.deleteExpense(a);
      assert.deepEqual(calls, [], scenario);
      if (['busy','loading','uninitialized','wrong-section','dialog-open','missing'].includes(scenario)) {
        await pending;
        assert.equal(prompts, 0, scenario);
        assert.equal(ctx.busy, scenario === 'busy', scenario);
        continue;
      }
      assert.equal(prompts, 1, scenario);
      assert.equal(ctx.busy, true, scenario);
      if (scenario === 'duplicate') {
        await ctx.deleteExpense(b);
        assert.equal(prompts, 1);
      }
      if (scenario === 'navigate') ctx.section = 'overview';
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
      const attempted = success || ['ipc-error','refresh-error','refresh-rejected'].includes(scenario);
      assert.deepEqual(calls, attempted ? ['a'] : [], scenario);
      assert.equal(refreshed, attempted ? 1 : 0, scenario);
      assert.equal(ctx.busy, false, scenario);
      assert.equal(ctx.notice, success ? 'Elimina' : '', scenario);
      if (scenario === 'ipc-error') assert.match(ctx.errorMessage, /IPC failed/);
      if (scenario.startsWith('refresh-')) assert.match(ctx.errorMessage, /Refresh failed/);
    } finally { delete globalThis.window; }
  }
});
