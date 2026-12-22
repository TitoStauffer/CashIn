import { createApiRequest } from '../api/request'

export type Expense = {
  id: string
  amount: string
  date: string
  description: string | null
  categoryId: string
  categoryName: string
  subcategoryId: string | null
  subcategoryName: string | null
  paymentMethodId: string | null
  paymentMethodName: string | null
  paymentMethodNature: import('../paymentMethods/paymentMethodsApi').PaymentMethodNature | null
  creditCardId?: string | null
  creditCardStatementId?: string | null
  creditCardName?: string | null
  /** The NFC-e access key the expense was entered from (DEV-168), and how many of the invoice's items it keeps. */
  invoiceAccessKey?: string | null
  itemCount?: number
  createdAt: string
  updatedAt: string
}

export type ExpenseItem = {
  description: string
  quantity: string
  unit: string | null
  unitAmount: string
  totalAmount: string
}

export type ExpenseDetail = Expense & { items: ExpenseItem[] }

export type ExpenseInput = {
  amount: string
  date: string
  description?: string | null
  categoryId: string
  subcategoryId?: string | null
  paymentMethodId?: string | null
  creditCardId?: string | null
  invoiceAccessKey?: string | null
  items?: ExpenseItem[]
}

type ExpenseListResponse = { items: Expense[] }

export type ExpenseDescriptionCheck = { looksLikeCardPayment: boolean }

export class ExpenseApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ExpenseApiError'
    this.status = status
  }
}

const request = createApiRequest(ExpenseApiError)

function expensePath(expenseId: string) {
  return `/expenses/${encodeURIComponent(expenseId)}`
}

export const expensesApi = {
  list(from: string, to: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ from, to })
    return request<ExpenseListResponse>(`/expenses?${query.toString()}`, { signal })
  },

  create(input: ExpenseInput) {
    return request<Expense>('/expenses', { method: 'POST', body: JSON.stringify(input) })
  },

  get(expenseId: string, signal?: AbortSignal) {
    return request<ExpenseDetail>(expensePath(expenseId), { signal })
  },

  update(expenseId: string, input: ExpenseInput) {
    return request<Expense>(expensePath(expenseId), { method: 'PUT', body: JSON.stringify(input) })
  },

  remove(expenseId: string) {
    return request<void>(expensePath(expenseId), { method: 'DELETE' })
  },

  /** Asks the API whether a description reads like a card statement payment; the rule lives only there. */
  checkDescription(description: string, signal?: AbortSignal) {
    return request<ExpenseDescriptionCheck>('/expenses/description-check', { method: 'POST', body: JSON.stringify({ description }), signal })
  },
}
