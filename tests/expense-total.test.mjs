import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseTotalLabel, filterExpenses } from '../src/app/expense-repeat.ts';

const rows = Object.freeze([
  Object.freeze({ expense_date: '2025-12-31', category: 'paint', description: 'Paint', amount_cents: 120 }),
  Object.freeze({ expense_date: '2026-01-01', category: 'paint', description: 'Paint', amount_cents: 10 }),
  Object.freeze({ expense_date: '2026-01-02', category: 'canvas', description: 'Canvas', amount_cents: 20 }),
]);
const money = (lang, value) => new Intl.NumberFormat(lang, { style: 'currency', currency: 'EUR' }).format(value);

test('total reflects exactly the filtered rows and preserves the archive', () => {
  const visible = filterExpenses(rows, 'paint', 'paint', code => code, '2026-01-01', '');
  assert.equal(expenseTotalLabel(visible, 'en'), money('en', 0.10));
  assert.equal(expenseTotalLabel(rows, 'en'), money('en', 1.50));
  assert.equal(rows.length, 3);
});

test('zero matches and small cent sums are localized in all five languages', () => {
  for (const lang of ['it', 'en', 'es', 'fr', 'de']) {
    assert.equal(expenseTotalLabel([], lang), money(lang, 0));
    assert.equal(expenseTotalLabel([{ amount_cents: 10 }, { amount_cents: 20 }], lang), money(lang, 0.30));
  }
});

test('invalid imported values fail closed rather than returning a partial total', () => {
  for (const amount_cents of [0, -1, 1.5, NaN, Infinity, 100_000_000_001, Number.MAX_SAFE_INTEGER, '10', null]) {
    assert.equal(expenseTotalLabel([{ amount_cents: 100 }, { amount_cents }], 'en'), null);
  }
});

test('large totals retain the exact last cent beyond Number.MAX_SAFE_INTEGER', () => {
  const large = Array(100_000).fill({ amount_cents: 100_000_000_000 });
  assert.equal(expenseTotalLabel([...large, { amount_cents: 1 }], 'en'), money('en', 100_000_000_000_000).replace(/00$/, '01'));
});
