import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterExpenses } from '../src/app/expense-repeat.ts';

const expenses = Object.freeze([
  Object.freeze({ id: 'one', category: 'painting-materials', description: 'Toile préparée', supplier: 'École Art', purchase_url: 'https://example.test/toile', notes: 'Lot 2026' }),
  Object.freeze({ id: 'two', category: 'legacy', description: 'Paint', supplier: null, purchase_url: null, notes: null }),
  Object.freeze({ id: 'three', category: 'all', description: 'Brush', supplier: 'École Art', purchase_url: null, notes: null }),
]);
const label = code => code === 'painting-materials' ? 'Matériaux de peinture' : code;
const ids = (query, category = null) => filterExpenses(expenses, query, category, label).map(e => e.id);

test('purchase search is accent-insensitive, ANDs words across fields and includes translated categories', () => {
  assert.deepEqual(ids('  ECOLE   preparee  '), ['one']);
  assert.deepEqual(ids('materiaux lot'), ['one']);
  assert.deepEqual(ids('example.test'), ['one']);
  assert.deepEqual(ids('ecole nonexistent'), []);
});

test('category filter is exact, including historical codes and a literal all code', () => {
  assert.deepEqual(ids('', 'legacy'), ['two']);
  assert.deepEqual(ids('', 'all'), ['three']);
  assert.deepEqual(ids('ecole', 'legacy'), []);
});

test('blank search preserves order and does not mutate or hide records with missing optional fields', () => {
  assert.deepEqual(ids('  '), ['one', 'two', 'three']);
  assert.deepEqual(ids('paint'), ['one', 'two']);
  assert.equal(expenses[0].description, 'Toile préparée');
});
