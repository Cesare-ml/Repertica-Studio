import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatExpenseDraft } from '../src/app/expense-repeat.ts';

const expense = Object.freeze({ id: 'old', expense_date: '2025-01-02', category: 'custom', description: 'Canvas', amount_cents: 12345, fund: 'materials', supplier: 'Shop', purchase_url: 'https://example.com/canvas', notes: 'Old invoice number', created_at: 'old', updated_at: 'old' });
const part = { id: 'materials', active: true, pays_expenses: true };

test('repeat uses a fresh date and purchase details, not the historical identity or notes', () => {
  const draft = repeatExpenseDraft(expense, '2026-11-29', [part]);
  assert.deepEqual(draft, { id: undefined, expense_date: '2026-11-29', category: 'custom', description: 'Canvas', amount_eur: 123.45, fund: 'materials', supplier: 'Shop', purchase_url: 'https://example.com/canvas', notes: null });
  draft.description = 'New canvas';
  assert.equal(expense.description, 'Canvas');
  assert.equal(expense.notes, 'Old invoice number');
  assert.equal(Math.round(draft.amount_eur * 100), expense.amount_cents);
});

test('repeat never silently assigns missing, inactive or ineligible funds', () => {
  for (const parts of [[], [{ ...part, active: false }], [{ ...part, pays_expenses: false }], [{ ...part, id: 'other' }]]) {
    assert.equal(repeatExpenseDraft(expense, '2026-11-29', parts).fund, null);
  }
  assert.equal(repeatExpenseDraft({ ...expense, fund: null }, '2026-11-29', [part]).fund, null);
});
