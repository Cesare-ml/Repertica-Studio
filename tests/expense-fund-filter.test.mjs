import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseFundCodes, filterExpenses, expenseTotalLabel } from '../src/app/expense-repeat.ts';

const rows = Object.freeze([
  Object.freeze({ id: 'a', expense_date: '2026-01-01', category: 'paint', description: 'Olio', supplier: 'Café', fund: 'legacy', amount_cents: 1200 }),
  Object.freeze({ id: 'b', expense_date: '2026-01-02', category: 'paint', description: 'Olio', supplier: 'Café', fund: null, amount_cents: 250 }),
  Object.freeze({ id: 'c', expense_date: '2026-01-03', category: 'tools', description: 'Brush', fund: 'all', amount_cents: 300 }),
  Object.freeze({ id: 'd', expense_date: '2026-01-04', category: 'paint', description: 'Olio', fund: 'legacy', amount_cents: 500 }),
]);
const selected = (fund, query = '', category = null, from = '', to = '') => filterExpenses(rows, query, category, code => code, from, to, fund);
const ids = result => result.map(e => e.id);

test('distinguishes all funds, unassigned, historical IDs and literal all ID', () => {
  assert.deepEqual(ids(selected(undefined)), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(selected(null)), ['b']);
  assert.deepEqual(ids(selected('legacy')), ['a', 'd']);
  assert.deepEqual(ids(selected('all')), ['c']);
  assert.deepEqual(ids(selected('missing')), []);
});

test('combines fund, dates, category and search without changing records or visible total', () => {
  const result = selected('legacy', 'cafe', 'paint', '2026-01-01', '2026-01-03');
  assert.deepEqual(ids(result), ['a']);
  assert.equal(expenseTotalLabel(result, 'en-IE'), expenseTotalLabel([rows[0]], 'en-IE'));
  assert.deepEqual(ids(selected('legacy', '', 'paint', '2026-01-03', '2026-01-01')), []);
  assert.strictEqual(result[0], rows[0]);
  assert.equal(rows.length, 4);
});

test('fund options retain historical IDs, deduplicate and preserve a stale selection', () => {
  assert.deepEqual(expenseFundCodes(rows, undefined), ['legacy', 'all']);
  assert.deepEqual(expenseFundCodes(rows, null), ['legacy', 'all']);
  assert.deepEqual(expenseFundCodes(rows, 'legacy'), ['legacy', 'all']);
  assert.deepEqual(expenseFundCodes(rows, 'missing'), ['legacy', 'all', 'missing']);
  assert.deepEqual(expenseFundCodes([], 'missing'), ['missing']);
});
