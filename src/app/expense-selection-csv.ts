import type { Expense } from './models';

/** Copy only visible list columns, never hidden notes, URLs or timestamps. */
export function expenseSelectionCsv(rows: readonly Expense[], categoryLabel: (code: string) => string,
  fundLabel: (code: string | null) => string): string | null {
  if (!rows.length) return null;
  const cell = (value: string) => {
    // Quoting alone does not prevent spreadsheet formula evaluation.
    const trimmed = value.replace(/^[\p{White_Space}\uFEFF]+/u, '');
    const leading = value.slice(0, value.length - trimmed.length);
    const prefix = /[\t\r\n]/u.test(leading) || /^[=+\-@＝＋－＠]/u.test(trimmed) ? "'" : '';
    return '"' + prefix + value.replace(/"/g, '""') + '"';
  };
  const lines = ['expense_date;category;description;supplier;fund;amount_cents'];
  for (const row of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(row.expense_date) || row.expense_date.startsWith('0000')) return null;
    const date = new Date(row.expense_date + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== row.expense_date) return null;
    if (!Number.isSafeInteger(row.amount_cents) || row.amount_cents < 1 || row.amount_cents > 100_000_000_000) return null;
    lines.push([row.expense_date, categoryLabel(row.category), row.description, row.supplier ?? '',
      row.fund === null ? '' : fundLabel(row.fund)].map(cell).concat(String(row.amount_cents)).join(';'));
  }
  return lines.join('\r\n') + '\r\n';
}
