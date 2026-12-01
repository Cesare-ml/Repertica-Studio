import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseBreakdown, expenseTotalLabel, filterExpenses } from '../src/app/expense-repeat.ts';

const rows = Object.freeze([
  Object.freeze({ category: 'paint', fund: 'legacy', amount_cents: 10, description: 'Oil', expense_date: '2026-01-01' }),
  Object.freeze({ category: 'paint', fund: null, amount_cents: 20, description: 'Oil', expense_date: '2026-01-02' }),
  Object.freeze({ category: 'canvas', fund: 'legacy', amount_cents: 100, description: 'Canvas', expense_date: '2026-01-03' }),
  Object.freeze({ category: 'custom', fund: 'null', amount_cents: 1, description: 'Paper', expense_date: '2026-01-04' }),
]);
const label = code => code === null ? 'Unassigned' : code;
const money = (language, cents) => expenseTotalLabel([{ amount_cents: cents }], language);
const breakdown = (selection, language = 'en') => expenseBreakdown(selection, language, label, label);

test('each grouping partitions exactly the filtered rows without mutating them', () => {
  const visible = filterExpenses(rows, 'oil', null, label, '2026-01-01', '2026-01-02');
  const summary = breakdown(visible);
  assert.deepEqual(summary.byCategory, [{ code: 'paint', label: 'paint', count: 2, totalLabel: money('en', 30) }]);
  assert.deepEqual(summary.byFund.map(({ code, count, totalLabel }) => [code, count, totalLabel]),
    [['legacy', 1, money('en', 10)], [null, 1, money('en', 20)]]);
  assert.equal(rows.length, 4);
  assert.strictEqual(visible[0], rows[0]);
});

test('historical codes and unassigned funds stay distinct even with identical labels', () => {
  const summary = expenseBreakdown(rows, 'en', () => 'same', () => 'same');
  assert.deepEqual(summary.byCategory.map(row => [row.code, row.count]), [['canvas', 1], ['custom', 1], ['paint', 2]]);
  assert.deepEqual(summary.byFund.map(row => [row.code, row.count]), [[null, 1], ['legacy', 2], ['null', 1]]);
  assert.equal(summary.byFund[1].totalLabel, money('en', 110));
});

test('empty results have no groups; any invalid amount rejects the whole breakdown', () => {
  assert.deepEqual(breakdown([]), { byCategory: [], byFund: [] });
  for (const amount_cents of [0, -1, 1.5, NaN, Infinity, '10', 100_000_000_001]) {
    assert.equal(breakdown([...rows, { category: 'other', fund: null, amount_cents }]), null);
  }
});

test('both groupings retain exact localized cents, including totals beyond safe integer range', () => {
  for (const language of ['it', 'en', 'es', 'fr', 'de']) {
    const result = breakdown(rows.slice(0, 2), language);
    assert.equal(result.byCategory[0].totalLabel, money(language, 30));
    assert.equal(result.byFund.find(row => row.code === null).totalLabel, money(language, 20));
  }
  const large = { category: 'paint', fund: null, amount_cents: 100_000_000_000 };
  const many = [...Array(100_000).fill(large), { ...large, amount_cents: 1 }];
  const result = breakdown(many);
  assert.equal(result.byCategory[0].totalLabel, '€100,000,000,000,000.01');
  assert.equal(result.byFund[0].totalLabel, result.byCategory[0].totalLabel);
});
