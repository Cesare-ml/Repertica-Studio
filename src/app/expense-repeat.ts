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
