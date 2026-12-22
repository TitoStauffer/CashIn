import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { Pressable, Text } from 'react-native'

import { ApiError } from '../api/client'
import type { Category, PaymentMethod } from '../catalog/catalogApi'
import type { CreditCard, Expense, ExpenseApi } from '../expenses/expenseApi'
import type { ExpenseOptions } from '../expenses/ExpenseForm'
import { ALREADY_ENTERED, InvoiceEntry, READING } from './InvoiceEntry'
import type { InvoiceLookup, InvoiceLookupApi } from './invoiceLookupApi'
import type { QrScannerProps } from './QrScanner'

const QR = 'https://www.sefaz.example/nfce/qrcode?p=35261112345678000190650010000012341000012345|2|1|1|ABC'
const MARKET: Category = { id: 'c-market', name: 'Mercado', nature: 'expense', subcategories: [] }
const HOME: Category = { id: 'c-home', name: 'Casa', nature: 'expense', subcategories: [] }
const PIX: PaymentMethod = { id: 'p-pix', name: 'Pix', nature: 'immediate', isActive: true }
const CREDIT: PaymentMethod = { id: 'p-credit', name: 'Crédito', nature: 'credit_card', isActive: true }
const GOLD: CreditCard = { id: 'card-gold', nickname: 'Gold', closingDay: 10, dueDay: 20, isActive: true }
const OPTIONS: ExpenseOptions = { categories: [HOME, MARKET], paymentMethods: [PIX, CREDIT], creditCards: [GOLD] }
const KEY = '35261112345678000190650010000012341000012345'
const ITEMS = [
  { description: 'ARROZ 5KG', quantity: '2.0000', unit: 'UN', unitAmount: '25.90', totalAmount: '51.80' },
  { description: 'BANANA', quantity: '1.2500', unit: 'KG', unitAmount: '6.00', totalAmount: '7.50' },
]
const READY: InvoiceLookup = {
  id: 'lookup-1',
  status: 'ready',
  message: null,
  draft: { invoiceAccessKey: KEY, establishmentName: 'Mercado Bom Preço', establishmentTaxId: '12345678000190', issuedOn: '2026-11-15', totalAmount: '59.30', items: ITEMS },
  suggestedCategoryId: 'c-market',
  existingExpenseId: null,
  expiresAt: '2026-12-22T12:00:00.000Z',
}
const PENDING: InvoiceLookup = { ...READY, status: 'pending', draft: null, suggestedCategoryId: null }
const CREATED = { id: 'e-new', amount: '59.30', date: '2026-11-15' } as Expense

// Stands for the camera: one button reads the code, the other is the way out of a refused permission.
function FakeScanner({ onScanned, onPasteInstead }: QrScannerProps) {
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="Leitor simulado" onPress={() => onScanned(QR)}><Text>câmera</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Permissão negada, colar" onPress={onPasteInstead}><Text>colar</Text></Pressable>
    </>
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fakeLookupApi(overrides: Partial<InvoiceLookupApi> = {}): InvoiceLookupApi {
  return { create: jest.fn(async () => READY), get: jest.fn(async () => READY), ...overrides }
}

async function mount({ lookupApi = fakeLookupApi(), expenseApi = { create: jest.fn(async () => CREATED) } as unknown as ExpenseApi } = {}) {
  const handlers = { onConfirmed: jest.fn(), onManualEntry: jest.fn(), onCancel: jest.fn(), onOpenExisting: jest.fn() }
  const view = await render(
    <InvoiceEntry invoiceLookupApi={lookupApi} expenseApi={expenseApi} options={OPTIONS} pollIntervalMs={1} Scanner={FakeScanner} {...handlers} />,
  )
  return { lookupApi, expenseApi, view, ...handlers }
}

const readCode = () => fireEvent.press(screen.getByLabelText('Leitor simulado'))

describe('InvoiceEntry (DEV-172)', () => {
  it('takes the code read by the camera to the review and enters the expense with its items and key', async () => {
    const lookupApi = fakeLookupApi({ create: jest.fn(async () => PENDING), get: jest.fn(async () => READY) })
    const { expenseApi, onConfirmed } = await mount({ lookupApi })
    await readCode()
    expect(lookupApi.create).toHaveBeenCalledWith(QR)

    expect(await screen.findByText('Mercado Bom Preço')).toBeOnTheScreen()
    expect(lookupApi.get).toHaveBeenCalledWith('lookup-1')
    expect(screen.getByText('15/11/2026 · R$ 59,30')).toBeOnTheScreen()
    expect(screen.getByText('2 itens na nota')).toBeOnTheScreen()
    expect(screen.getByLabelText('ARROZ 5KG, 2 UN, R$ 51,80')).toBeOnTheScreen()
    expect(screen.getByLabelText('BANANA, 1,25 KG, R$ 7,50')).toBeOnTheScreen()
    // The category suggested by the API is chosen, and said to be a suggestion.
    expect(screen.getByLabelText('Mercado').props.accessibilityState).toMatchObject({ selected: true })
    expect(screen.getByText('Sugerida pela última despesa neste estabelecimento.')).toBeOnTheScreen()

    await fireEvent.press(screen.getByLabelText('Pix'))
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    expect(expenseApi.create).toHaveBeenCalledWith({
      amount: '59.30',
      date: '2026-11-15',
      description: 'Mercado Bom Preço',
      categoryId: 'c-market',
      subcategoryId: null,
      paymentMethodId: 'p-pix',
      creditCardId: null,
      invoiceAccessKey: KEY,
      items: ITEMS,
    })
    expect(onConfirmed).toHaveBeenCalledWith(CREATED)
  })

  it('keeps asking while the consultation is pending', async () => {
    const get = jest.fn().mockResolvedValueOnce(PENDING).mockResolvedValueOnce(PENDING).mockResolvedValue(READY)
    await mount({ lookupApi: fakeLookupApi({ create: jest.fn(async () => PENDING), get }) })
    await readCode()
    expect(screen.getByText(READING)).toBeOnTheScreen()
    expect(await screen.findByText('Mercado Bom Preço')).toBeOnTheScreen()
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('starts on the first category when the suggestion is not one of the wallet', async () => {
    await mount({ lookupApi: fakeLookupApi({ create: jest.fn(async () => ({ ...READY, suggestedCategoryId: 'c-gone' })) }) })
    await readCode()
    expect(screen.getByLabelText('Casa').props.accessibilityState).toMatchObject({ selected: true })
    expect(screen.queryByText('Sugerida pela última despesa neste estabelecimento.')).toBeNull()
  })

  it.each([
    ['failed', 'A Sefaz não respondeu. Lance a despesa manualmente.'],
    ['limit_reached', 'O limite mensal de leituras de nota fiscal foi atingido. Lance a despesa manualmente.'],
  ] as const)('shows the message of the API when the consultation ends %s, with the way out', async (status, message) => {
    const { onManualEntry } = await mount({ lookupApi: fakeLookupApi({ create: jest.fn(async () => ({ ...PENDING, status, message })) }) })
    await readCode()
    expect(screen.getByText(message)).toBeOnTheScreen()
    expect(screen.queryByLabelText('Lançar despesa')).toBeNull()
    await fireEvent.press(screen.getByLabelText('Lançar manualmente'))
    expect(onManualEntry).toHaveBeenCalledTimes(1)
  })

  it('falls back to its own message when an ended consultation brings none', async () => {
    await mount({ lookupApi: fakeLookupApi({ create: jest.fn(async () => ({ ...PENDING, status: 'failed' as const, message: null })) }) })
    await readCode()
    expect(screen.getByText('Não foi possível ler esta nota fiscal. Lance a despesa manualmente.')).toBeOnTheScreen()
  })

  it('shows the message of the API when it refuses the code, and lets the person try another one', async () => {
    const create = jest.fn().mockRejectedValueOnce(new ApiError('O QR code não é de uma NFC-e.', 400)).mockResolvedValue(READY)
    await mount({ lookupApi: fakeLookupApi({ create }) })
    await readCode()
    expect(screen.getByText('O QR code não é de uma NFC-e.')).toBeOnTheScreen()
    await fireEvent.press(screen.getByLabelText('Tentar outra nota'))
    await readCode()
    expect(screen.getByText('Mercado Bom Preço')).toBeOnTheScreen()
  })

  it('ends with a message when following the consultation fails', async () => {
    await mount({ lookupApi: fakeLookupApi({ create: jest.fn(async () => PENDING), get: jest.fn(async () => { throw new ApiError('Não foi possível conectar à API. Verifique sua conexão.', 0) }) }) })
    await readCode()
    expect(await screen.findByText('Não foi possível conectar à API. Verifique sua conexão.')).toBeOnTheScreen()
  })

  it('offers pasting the link instead of the camera, refusing an empty one and keeping a refused one to fix', async () => {
    const create = jest.fn().mockRejectedValueOnce(new ApiError('O QR code não é de uma NFC-e.', 400)).mockResolvedValue(READY)
    await mount({ lookupApi: fakeLookupApi({ create }) })
    await fireEvent.press(screen.getByLabelText('Permissão negada, colar'))

    await fireEvent.press(screen.getByLabelText('Ler nota fiscal'))
    expect(screen.getByText('Cole o link do QR code da nota fiscal.')).toBeOnTheScreen()
    expect(create).not.toHaveBeenCalled()

    await fireEvent.changeText(screen.getByLabelText('Link do QR code'), `  ${QR}  `)
    await fireEvent.press(screen.getByLabelText('Ler nota fiscal'))
    expect(create).toHaveBeenCalledWith(QR)
    expect(screen.getByText('O QR code não é de uma NFC-e.')).toBeOnTheScreen()
    expect(screen.getByLabelText('Link do QR code').props.value).toBe(`  ${QR}  `)

    await fireEvent.press(screen.getByLabelText('Ler nota fiscal'))
    expect(screen.getByText('Mercado Bom Preço')).toBeOnTheScreen()
  })

  it('goes back from the pasted link to the camera', async () => {
    await mount()
    await fireEvent.press(screen.getByLabelText('Permissão negada, colar'))
    await fireEvent.press(screen.getByLabelText('Ler nota fiscal'))
    await fireEvent.press(screen.getByLabelText('Usar a câmera'))
    expect(screen.getByLabelText('Leitor simulado')).toBeOnTheScreen()
    expect(screen.queryByText('Cole o link do QR code da nota fiscal.')).toBeNull()
  })

  it('does not enter an invoice already entered in the wallet, and opens the one that was', async () => {
    const { expenseApi, onOpenExisting } = await mount({ lookupApi: fakeLookupApi({ create: jest.fn(async () => ({ ...READY, existingExpenseId: 'e-old' })) }) })
    await readCode()
    expect(screen.getByText(ALREADY_ENTERED)).toBeOnTheScreen()
    expect(screen.queryByLabelText('Lançar despesa')).toBeNull()
    await fireEvent.press(screen.getByLabelText('Ver despesa lançada'))
    expect(onOpenExisting).toHaveBeenCalledWith('e-old', '2026-11-15')
    expect(expenseApi.create).not.toHaveBeenCalled()
  })

  it('blocks the confirmation when the invoice was entered meanwhile, even if reading it again fails', async () => {
    const get = jest.fn(async () => { throw new ApiError('Não foi possível conectar à API. Verifique sua conexão.', 0) })
    const expenseApi = { create: jest.fn(async () => { throw new ApiError('Esta nota fiscal já foi lançada nesta carteira.', 409) }) } as unknown as ExpenseApi
    const { onConfirmed } = await mount({ lookupApi: fakeLookupApi({ get }), expenseApi })
    await readCode()
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    expect(get).toHaveBeenCalledWith('lookup-1')
    expect(screen.getAllByText(ALREADY_ENTERED).length).toBeGreaterThan(0)
    expect(screen.queryByLabelText('Lançar despesa')).toBeNull()
    expect(screen.queryByLabelText('Ver despesa lançada')).toBeNull()
    expect(onConfirmed).not.toHaveBeenCalled()
  })

  it('links the expense entered meanwhile when reading the consultation again finds it', async () => {
    const get = jest.fn(async () => ({ ...READY, existingExpenseId: 'e-other' }))
    const expenseApi = { create: jest.fn(async () => { throw new ApiError('Esta nota fiscal já foi lançada nesta carteira.', 409) }) } as unknown as ExpenseApi
    const { onOpenExisting } = await mount({ lookupApi: fakeLookupApi({ get }), expenseApi })
    await readCode()
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    await fireEvent.press(screen.getByLabelText('Ver despesa lançada'))
    expect(onOpenExisting).toHaveBeenCalledWith('e-other', '2026-11-15')
  })

  it('shows the message of the API when the confirmation is refused, and lets the person try again', async () => {
    const expenseApi = { create: jest.fn().mockRejectedValueOnce(new ApiError('A fatura deste cartão já foi paga.', 422)).mockResolvedValue(CREATED) } as unknown as ExpenseApi
    const { onConfirmed } = await mount({ expenseApi })
    await readCode()
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    expect(screen.getByText('A fatura deste cartão já foi paga.')).toBeOnTheScreen()
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    expect(onConfirmed).toHaveBeenCalledWith(CREATED)
  })

  it('requires the card of a credit purchase and sends it', async () => {
    const { expenseApi } = await mount()
    await readCode()
    await fireEvent.press(screen.getByLabelText('Crédito'))
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    expect(screen.getByText('Selecione o cartão de crédito da compra.')).toBeOnTheScreen()
    expect(expenseApi.create).not.toHaveBeenCalled()
    await fireEvent.press(screen.getByLabelText('Gold'))
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    expect(expenseApi.create).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodId: 'p-credit', creditCardId: 'card-gold' }))
  })

  it('does not report a confirmation that ends after the entry left the screen', async () => {
    const confirmation = deferred<Expense>()
    const expenseApi = { create: jest.fn(() => confirmation.promise) } as unknown as ExpenseApi
    const { view, onConfirmed } = await mount({ expenseApi })
    await readCode()
    await fireEvent.press(screen.getByLabelText('Lançar despesa'))
    await view.unmount()
    await act(async () => { confirmation.resolve(CREATED) })
    expect(onConfirmed).not.toHaveBeenCalled()
  })

  it('cancels and goes to the manual form from the camera', async () => {
    const { onCancel, onManualEntry } = await mount()
    expect(screen.getByLabelText('Leitor simulado')).toBeOnTheScreen()
    await fireEvent.press(screen.getByLabelText('Cancelar'))
    await fireEvent.press(screen.getByLabelText('Lançar manualmente'))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onManualEntry).toHaveBeenCalledTimes(1)
  })
})
