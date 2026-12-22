import { afterEach, describe, expect, it, vi } from 'vitest'
import { expensesApi } from '../expenses/expensesApi'
import { InvoiceLookupApiError, invoiceLookupsApi } from './invoiceLookupsApi'

const lookup = { id: 'lookup /1', status: 'pending', message: null, draft: null, suggestedCategoryId: null, existingExpenseId: null, expiresAt: '2026-12-22T12:00:00Z' }

describe('invoiceLookupsApi', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends the QR code content and reads the consultation by its encoded id', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 202, json: async () => lookup })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => lookup })
    vi.stubGlobal('fetch', fetchMock)
    const signal = new AbortController().signal

    await expect(invoiceLookupsApi.create('https://nfce.example/qrcode?p=1')).resolves.toEqual(lookup)
    await invoiceLookupsApi.get('lookup /1', signal)
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/invoice-lookups', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ qrCode: 'https://nfce.example/qrcode?p=1' }), credentials: 'include',
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/invoice-lookups/lookup%20%2F1', expect.objectContaining({ signal }))
  })

  it('carries the API message and status on a refusal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ message: 'QR code inválido.' }) }))
    const error = await invoiceLookupsApi.create('x').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(InvoiceLookupApiError)
    expect(error).toMatchObject({ message: 'QR code inválido.', status: 400, name: 'InvoiceLookupApiError' })
  })

  it('reads one expense with its invoice items', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'expense-1', items: [] }) })
    vi.stubGlobal('fetch', fetchMock)
    await expect(expensesApi.get('expense /1')).resolves.toEqual({ id: 'expense-1', items: [] })
    expect(fetchMock).toHaveBeenCalledWith('/api/expenses/expense%20%2F1', expect.any(Object))
  })
})
