import type { AllocationPart, Expense } from './models';

/** Reuse purchase details only; an earlier expense is never edited or saved implicitly. */
export function repeatExpenseDraft(expense: Expense, date: string, parts: readonly AllocationPart[]) {
  return {
    id: undefined as string | undefined,
    expense_date: date,
    category: expense.category,
    description: expense.description,
    amount_eur: expense.amount_cents / 100,
    fund: parts.some(part => part.id === expense.fund && part.active && part.pays_expenses)
      ? expense.fund : null,
    supplier: expense.supplier,
    purchase_url: expense.purchase_url,
    notes: null as string | null,
  };
}

/** Search registered purchases locally, preserving backend order and original records. */
export function filterExpenses(expenses: readonly Expense[], query: string, category: string | null,
  categoryLabel: (code: string) => string, from = '', to = '', fund: string | null | undefined = undefined): Expense[] {
  if (from && to && from > to) return [];
  const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const terms = fold(query).trim().split(/\s+/u).filter(Boolean);
  return expenses.filter(expense => {
    if (category !== null && expense.category !== category) return false;
    if (fund !== undefined && expense.fund !== fund) return false;
    // Canonical YYYY-MM-DD dates compare in calendar order, without timezone conversion.
    if ((from && expense.expense_date < from) || (to && expense.expense_date > to)) return false;
    if (!terms.length) return true;
    const fields = [expense.description, expense.supplier, expense.purchase_url, expense.notes,
      expense.category, categoryLabel(expense.category)].map(value => fold(value ?? ''));
    return terms.every(term => fields.some(field => field.includes(term)));
  });
}

/** Include historical fund IDs and keep the current selection even after its last expense disappears. */
export function expenseFundCodes(expenses: readonly Pick<Expense, 'fund'>[], selected: string | null | undefined): string[] {
  const codes = new Set<string>();
  for (const { fund } of expenses) if (fund !== null) codes.add(fund);
  if (typeof selected === 'string') codes.add(selected);
  return [...codes];
}

/** Sum the visible registered expenses in cents, rejecting invalid imported amounts. */
export function expenseTotalLabel(expenses: readonly Pick<Expense, 'amount_cents'>[], language: string): string | null {
  let cents = 0n;
  for (const { amount_cents } of expenses) {
    // Match the native save/report validation: positive integer, at most 100 billion cents.
    if (!Number.isSafeInteger(amount_cents) || amount_cents < 1 || amount_cents > 100_000_000_000) return null;
    cents += BigInt(amount_cents);
  }
  // Format the integer euros and the two remaining cents separately to avoid float rounding.
  const currency = new Intl.NumberFormat(language, { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fraction = new Intl.NumberFormat(language, { useGrouping: false, minimumIntegerDigits: 2 }).format(cents % 100n);
  return currency.formatToParts(cents / 100n).map(part => part.type === 'fraction' ? fraction : part.value).join('');
}

/** Group exactly the displayed expenses; never return a partial financial breakdown. */
export function expenseBreakdown(rows: readonly Pick<Expense, 'category' | 'fund' | 'amount_cents'>[], language: string,
  categoryLabel: (code: string) => string, fundLabel: (code: string | null) => string) {
  const categories = new Map<string, Pick<Expense, 'amount_cents'>[]>();
  const funds = new Map<string | null, Pick<Expense, 'amount_cents'>[]>();
  function add<K>(groups: Map<K, Pick<Expense, 'amount_cents'>[]>, key: K, row: Pick<Expense, 'amount_cents'>) {
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  for (const row of rows) {
    add(categories, row.category, row);
    add(funds, row.fund, row);
  }
  function summarize<K extends string | null>(groups: Map<K, Pick<Expense, 'amount_cents'>[]>, label: (code: K) => string) {
    const result: { code: K; label: string; count: number; totalLabel: string }[] = [];
    for (const [code, group] of groups) {
      const totalLabel = expenseTotalLabel(group, language);
      if (totalLabel === null) return null;
      result.push({ code, label: label(code), count: group.length, totalLabel });
    }
    return result.sort((a, b) => a.label.localeCompare(b.label, language) ||
      (a.code === b.code ? 0 : a.code === null ? -1 : b.code === null ? 1 : a.code < b.code ? -1 : 1));
  }
  const byCategory = summarize(categories, categoryLabel);
  if (byCategory === null) return null;
  const byFund = summarize(funds, fundLabel);
  return byFund === null ? null : { byCategory, byFund };
}
