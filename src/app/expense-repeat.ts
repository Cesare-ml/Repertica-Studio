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
  categoryLabel: (code: string) => string, from = '', to = ''): Expense[] {
  if (from && to && from > to) return [];
  const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const terms = fold(query).trim().split(/\s+/u).filter(Boolean);
  return expenses.filter(expense => {
    if (category !== null && expense.category !== category) return false;
    // Canonical YYYY-MM-DD dates compare in calendar order, without timezone conversion.
    if ((from && expense.expense_date < from) || (to && expense.expense_date > to)) return false;
    if (!terms.length) return true;
    const fields = [expense.description, expense.supplier, expense.purchase_url, expense.notes,
      expense.category, categoryLabel(expense.category)].map(value => fold(value ?? ''));
    return terms.every(term => fields.some(field => field.includes(term)));
  });
}
