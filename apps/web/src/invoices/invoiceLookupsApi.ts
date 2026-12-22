import { createApiRequest } from '../api/request'
import type { ExpenseItem } from '../expenses/expensesApi'

export type InvoiceLookupStatus = 'pending' | 'ready' | 'failed' | 'limit_reached'

export type InvoiceDraft = {
  invoiceAccessKey: string
  establishmentName: string
  establishmentTaxId: string | null
  issuedOn: string
  totalAmount: string
  items: ExpenseItem[]
}

export type InvoiceLookup = {
  id: string
  status: InvoiceLookupStatus
  message: string | null
  draft: InvoiceDraft | null
  suggestedCategoryId: string | null
  existingExpenseId: string | null
  expiresAt: string
}

export class InvoiceLookupApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'InvoiceLookupApiError'
    this.status = status
  }
}

const request = createApiRequest(InvoiceLookupApiError)

export const invoiceLookupsApi = {
  /** Sends what the invoice's QR code holds; the API validates it and reads the invoice in the background. */
  create(qrCode: string) {
    return request<InvoiceLookup>('/invoice-lookups', { method: 'POST', body: JSON.stringify({ qrCode }) })
  },

  get(lookupId: string, signal?: AbortSignal) {
    return request<InvoiceLookup>(`/invoice-lookups/${encodeURIComponent(lookupId)}`, { signal })
  },
}
