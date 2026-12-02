import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseSelectionCsv } from '../src/app/expense-selection-csv.ts';

const row = Object.freeze({ id: 'private-id', expense_date: '2026-11-29', category: 'paint', description: 'Oil paint',
  supplier: 'Shop', fund: 'studio', amount_cents: 1234, purchase_url: 'hidden-url', notes: 'hidden-notes',
  created_at: 'hidden-created', updated_at: 'hidden-updated' });
const csv = rows => expenseSelectionCsv(rows, code => code === 'paint' ? 'Paint' : code, code => code === 'studio' ? 'Studio' : code);

test('exports only selected list columns in supplied order, using integer cents', () => {
  const other = Object.freeze({ ...row, description: 'Canvas', category: 'legacy', amount_cents: 1, fund: null, supplier: null });
  const result = csv(Object.freeze([other, row]));
  assert.equal(result, 'expense_date;category;description;supplier;fund;amount_cents\r\n"2026-11-29";"legacy";"Canvas";"";"";1\r\n"2026-11-29";"Paint";"Oil paint";"Shop";"Studio";1234\r\n');
  for (const privateValue of ['private-id', 'hidden-url', 'hidden-notes', 'hidden-created', 'hidden-updated']) assert.ok(!result.includes(privateValue));
});

test('quotes separators, embedded quotes and multiline descriptions', () => {
  assert.ok(csv([{ ...row, description: 'Café; "oil"\nsecond line' }]).includes('"Café; ""oil""\nsecond line"'));
});

test('neutralizes spreadsheet formulas even in labels and after whitespace', () => {
  for (const value of ['=1+1', '  +SUM(A1)', '\ufeff-1', '@SUM(A1)', '\ttext', '\rtext', '\ntext', '＝1', '＋1', '－1', '＠text', ' \ufeff\u0085＝1', ' \ufeff\ttext', ' \r\ntext', ' \n', '\t']) {
    const escaped = '"\'' + value + '"';
    const result = expenseSelectionCsv([{ ...row, description: value, supplier: value }], () => value, () => value);
    assert.equal(result.split(escaped).length - 1, 4, JSON.stringify(value));
  }
});

test('ordinary leading whitespace and embedded newlines stay unchanged, existing apostrophes are not duplicated', () => {
  for (const value of [' ordinary', '\u0085ordinary', 'Café\nsecond line', "'=1"]) {
    const result = csv([{ ...row, description: value }]);
    assert.ok(result.includes(';"' + value + '";'), JSON.stringify(value));
  }
});

test('rejects empty selection, invalid dates and invalid cents without a partial CSV', () => {
  assert.equal(csv([]), null);
  for (const expense_date of ['2026-02-29', '2026-11-31', '2026-1-01', '0000-01-01', 'invalid']) assert.equal(csv([row, { ...row, expense_date }]), null);
  for (const amount_cents of [0, -1, 1.5, NaN, Infinity, 100_000_000_001, '123']) assert.equal(csv([row, { ...row, amount_cents }]), null);
  assert.ok(csv([{ ...row, expense_date: '2024-02-29', amount_cents: 100_000_000_000 }]));
});
