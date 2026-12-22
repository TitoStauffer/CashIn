import type { ApiClient, ApiRequestOptions } from '../api/client'
import { createInvoiceLookupApi } from './invoiceLookupApi'

function recordingClient() {
  const calls: { path: string; options?: ApiRequestOptions }[] = []
  const client = (async (path: string, options?: ApiRequestOptions) => {
    calls.push({ path, options })
    return {}
  }) as ApiClient
  return { api: createInvoiceLookupApi(client), calls }
}

// The contract is `docs/api.md`, section "Leitura de nota fiscal pelo QR code (NFC-e)"; both routes belong to the active wallet.
describe('createInvoiceLookupApi', () => {
  it('sends the content of the QR code to start a consultation', async () => {
    const { api, calls } = recordingClient()
    await api.create('https://nfce.example/qrcode?p=1')
    expect(calls).toEqual([{ path: '/invoice-lookups', options: { method: 'POST', body: { qrCode: 'https://nfce.example/qrcode?p=1' } } }])
  })

  it('reads a consultation by its id, encoded in the path', async () => {
    const { api, calls } = recordingClient()
    await api.get('lookup/1')
    expect(calls).toEqual([{ path: '/invoice-lookups/lookup%2F1', options: undefined }])
  })
})
