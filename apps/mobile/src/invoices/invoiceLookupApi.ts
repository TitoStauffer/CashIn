import type { ApiClient } from '../api/client'
import type { ExpenseItem } from '../expenses/expenseApi'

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

/**
 * Reading an NFC-e from its QR code (DEV-169), in the active wallet. The API validates what the code holds,
 * reads the invoice in the background and answers with a draft; nothing is entered until the person
 * confirms it with `POST /expenses`.
 */
export function createInvoiceLookupApi(request: ApiClient) {
  return {
    create: (qrCode: string) => request<InvoiceLookup>('/invoice-lookups', { method: 'POST', body: { qrCode } }),
    get: (lookupId: string) => request<InvoiceLookup>(`/invoice-lookups/${encodeURIComponent(lookupId)}`),
  }
}

export type InvoiceLookupApi = ReturnType<typeof createInvoiceLookupApi>
