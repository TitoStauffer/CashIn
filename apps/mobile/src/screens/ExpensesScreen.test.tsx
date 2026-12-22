import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { Alert } from 'react-native'

import { ApiError } from '../api/client'
import type { CatalogApi, Category, PaymentMethod } from '../catalog/catalogApi'
import type { CreditCard, Expense, ExpenseApi } from '../expenses/expenseApi'
import { CARD_PAYMENT_SHORTCUT, CARD_PAYMENT_WARNING, DESCRIPTION_CHECK_DELAY_MS } from '../expenses/ExpenseForm'
import type { InvoiceLookup, InvoiceLookupApi } from '../invoices/invoiceLookupApi'
import { ENTERED_FROM_INVOICE, ExpensesScreen, ITEMS_FAILED } from './ExpensesScreen'

// The camera itself is tested in QrScanner.test.tsx; here a button stands for a code read by it.
jest.mock('../invoices/QrScanner', () => {
  const { Pressable, Text } = jest.requireActual('react-native')
  return {
    QrScanner: ({ onScanned }: { onScanned(data: string): void }) => (
      <Pressable accessibilityRole="button" accessibilityLabel="Leitor simulado" onPress={() => onScanned('https://nfce.example/qrcode?p=1')}>
        <Text>câmera</Text>
      </Pressable>
    ),
  }
})

const NOW = new Date(2026, 10, 18)
const MARKET: Category = { id: 'c-market', name: 'Mercado', nature: 'expense', subcategories: [] }
const PIX: PaymentMethod = { id: 'p-pix', name: 'Pix', nature: 'immediate', isActive: true }
const CREDIT: PaymentMethod = { id: 'p-credit', name: 'Crédito', nature: 'credit_card', isActive: true }
const GOLD: CreditCard = { id: 'card-gold', nickname: 'Gold', closingDay: 10, dueDay: 20, isActive: true }
const GROCERIES: Expense = {
  id: 'e-1',
  amount: '89.90',
  date: '2026-11-10',
  description: 'Feira',
  categoryId: 'c-market',
  categoryName: 'Mercado',
  subcategoryId: null,
  subcategoryName: null,
  paymentMethodId: 'p-credit',
  paymentMethodName: 'Crédito',
  paymentMethodNature: 'credit_card',
  creditCardId: 'card-gold',
  creditCardName: 'Gold',
}
const COFFEE: Expense = { ...GROCERIES, id: 'e-2', amount: '7.50', date: '2026-11-10', description: null, paymentMethodId: 'p-pix', paymentMethodName: 'Pix', paymentMethodNature: 'immediate', creditCardId: null, creditCardName: null }

function fakeExpenseApi(overrides: Partial<ExpenseApi> = {}): ExpenseApi {
  return {
    list: jest.fn(async () => ({ items: [GROCERIES, COFFEE] })),
    create: jest.fn(async () => COFFEE),
    update: jest.fn(async () => COFFEE),
    remove: jest.fn(async () => undefined),
    listCreditCards: jest.fn(async () => ({ items: [GOLD] })),
    checkDescription: jest.fn(async () => ({ looksLikeCardPayment: false })),
    ...overrides,
  } as unknown as ExpenseApi
}

function fakeCatalogApi(): CatalogApi {
  return {
    listCategories: jest.fn(async () => ({ items: [MARKET] })),
    listPaymentMethods: jest.fn(async () => ({ items: [PIX, CREDIT] })),
  } as unknown as CatalogApi
}

async function mount(expenseApi = fakeExpenseApi(), walletId = 'personal', catalogApi = fakeCatalogApi(), onOpenCardPayment?: () => void) {
  const view = await render(<ExpensesScreen walletId={walletId} expenseApi={expenseApi} catalogApi={catalogApi} now={NOW} onOpenCardPayment={onOpenCardPayment} />)
  return { expenseApi, view, catalogApi }
}

const confirmAlert = async (alert: jest.SpyInstance) => {
  const buttons = (alert.mock.calls.at(-1)?.[2] ?? []) as { text: string; onPress?: () => void }[]
  await act(async () => { buttons.find((button) => button.text === 'Excluir')?.onPress?.() })
}

describe('ExpensesScreen', () => {
  it('lists the expenses of the month with payment method and card', async () => {
    const { expenseApi } = await mount()
    expect(await screen.findByText('R$ 89,90')).toBeTruthy()
    expect(screen.getByText('10/11/2026 · Mercado · Crédito · Gold')).toBeTruthy()
    expect(screen.getByText('10/11/2026 · Mercado · Pix')).toBeTruthy()
    expect(expenseApi.list).toHaveBeenCalledWith('2026-11-01', '2026-11-30')
  })

  it('reads the chosen month', async () => {
    const { expenseApi } = await mount()
    await screen.findByText('R$ 89,90')
    await fireEvent.press(screen.getByRole('link', { name: 'Mês anterior' }))
    expect(await screen.findByText('Outubro de 2026')).toBeTruthy()
    expect(expenseApi.list).toHaveBeenLastCalledWith('2026-10-01', '2026-10-31')
  })

  it('creates an expense and reads the list again', async () => {
    const { expenseApi } = await mount()
    await screen.findByText('R$ 89,90')
    await fireEvent.press(screen.getByRole('button', { name: 'Nova despesa' }))
    await fireEvent.changeText(screen.getByLabelText('Valor (R$)'), '0,10')
    await fireEvent.press(screen.getByRole('radio', { name: 'Mercado' }))
    await fireEvent.press(screen.getByRole('radio', { name: 'Pix' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Salvar despesa' }))
    expect(await screen.findByText('Despesa registrada.')).toBeTruthy()
    expect(expenseApi.create).toHaveBeenCalledWith(expect.objectContaining({ amount: '0.10', paymentMethodId: 'p-pix', creditCardId: null }))
    expect(expenseApi.list).toHaveBeenCalledTimes(2)
    expect(screen.queryByLabelText('Valor (R$)')).toBeNull()
  })

  it('asks the API about the description and offers the statement payment, still saving if the person keeps it', async () => {
    jest.useFakeTimers()
    try {
      const checkDescription = jest.fn(async () => ({ looksLikeCardPayment: true }))
      const onOpenCardPayment = jest.fn()
      const { expenseApi } = await mount(fakeExpenseApi({ checkDescription }), 'personal', fakeCatalogApi(), onOpenCardPayment)
      await screen.findByText('R$ 89,90')
      await fireEvent.press(screen.getByRole('button', { name: 'Nova despesa' }))
      await fireEvent.changeText(screen.getByLabelText('Descrição (opcional)'), 'Pagamento fatura Nubank')
      await act(async () => { jest.advanceTimersByTime(DESCRIPTION_CHECK_DELAY_MS) })
      expect(checkDescription).toHaveBeenCalledWith('Pagamento fatura Nubank')
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
      await fireEvent.press(screen.getByRole('link', { name: CARD_PAYMENT_SHORTCUT }))
      expect(onOpenCardPayment).toHaveBeenCalledTimes(1)

      await fireEvent.changeText(screen.getByLabelText('Valor (R$)'), '1200')
      await fireEvent.press(screen.getByRole('radio', { name: 'Mercado' }))
      await fireEvent.press(screen.getByRole('button', { name: 'Salvar despesa' }))
      expect(await screen.findByText('Despesa registrada.')).toBeTruthy()
      expect(expenseApi.create).toHaveBeenCalledWith(expect.objectContaining({ amount: '1200.00', description: 'Pagamento fatura Nubank' }))
    } finally {
      jest.useRealTimers()
    }
  })

  it('shows the message of the form and of the API, keeping the form open', async () => {
    const update = jest.fn(async () => { throw new ApiError('Não é possível alterar uma compra de fatura já paga.', 409) })
    await mount(fakeExpenseApi({ update }))
    await screen.findByText('R$ 89,90')
    await fireEvent.press(screen.getByRole('link', { name: 'Editar despesa de R$ 89,90 em 10/11/2026 (Mercado)' }))
    await fireEvent.changeText(screen.getByLabelText('Valor (R$)'), '')
    await fireEvent.press(screen.getByRole('button', { name: 'Salvar despesa' }))
    expect(await screen.findByText('Informe o valor.')).toBeTruthy()

    await fireEvent.changeText(screen.getByLabelText('Valor (R$)'), '95')
    await fireEvent.press(screen.getByRole('button', { name: 'Salvar despesa' }))
    expect(await screen.findByText('Não é possível alterar uma compra de fatura já paga.')).toBeTruthy()
    expect(update).toHaveBeenCalledWith('e-1', expect.objectContaining({ amount: '95.00', paymentMethodId: 'p-credit', creditCardId: 'card-gold' }))
    expect(screen.getByLabelText('Valor (R$)')).toBeTruthy()
  })

  it('removes after confirmation and closes the editor of the removed expense only', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    const { expenseApi } = await mount()
    await screen.findByText('R$ 89,90')
    await fireEvent.press(screen.getByRole('link', { name: 'Editar despesa de R$ 7,50 em 10/11/2026 (Mercado)' }))
    await fireEvent.press(screen.getByRole('link', { name: 'Excluir despesa de R$ 89,90 em 10/11/2026 (Mercado)' }))
    expect(expenseApi.remove).not.toHaveBeenCalled()
    await confirmAlert(alert)
    expect(expenseApi.remove).toHaveBeenCalledWith('e-1')
    expect(await screen.findByText('Despesa excluída.')).toBeTruthy()
    expect(screen.getByLabelText('Valor (R$)').props.value).toBe('7,50')

    await fireEvent.press(screen.getByRole('link', { name: 'Excluir despesa de R$ 7,50 em 10/11/2026 (Mercado)' }))
    await confirmAlert(alert)
    expect(screen.queryByLabelText('Valor (R$)')).toBeNull()
    alert.mockRestore()
  })

  it('reads the new wallet without showing the old list, and drops the open form', async () => {
    let resolveSecond: (value: { items: Expense[] }) => void = () => undefined
    const list = jest.fn()
      .mockResolvedValueOnce({ items: [GROCERIES] })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve }))
    const expenseApi = fakeExpenseApi({ list })
    const catalogApi = fakeCatalogApi()
    const { view } = await mount(expenseApi, 'personal', catalogApi)
    await screen.findByText('R$ 89,90')
    await fireEvent.press(screen.getByRole('button', { name: 'Nova despesa' }))

    // The same API instances: only the wallet changes, so only the wallet can trigger the new read.
    await view.rerender(<ExpensesScreen walletId="house" expenseApi={expenseApi} catalogApi={catalogApi} now={NOW} />)
    expect(screen.queryByText('R$ 89,90')).toBeNull()
    expect(screen.getByText('Carregando despesas…')).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(2)

    await act(async () => { resolveSecond({ items: [{ ...COFFEE, id: 'e-9', amount: '12.00' }] }) })
    expect(screen.getByText('R$ 12,00')).toBeTruthy()
    expect(screen.queryByLabelText('Valor (R$)')).toBeNull()
  })

  it('shows a retryable error when the expenses cannot be read', async () => {
    const list = jest.fn()
      .mockRejectedValueOnce(new ApiError('Não foi possível conectar à API. Verifique sua conexão.', 0))
      .mockResolvedValue({ items: [GROCERIES] })
    await mount(fakeExpenseApi({ list }))
    expect(await screen.findByText('Não foi possível conectar à API. Verifique sua conexão.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText('R$ 89,90')).toBeTruthy()
  })
})

describe('ExpensesScreen invoice entry (DEV-172)', () => {
  const ITEMS = [{ description: 'ARROZ 5KG', quantity: '2.0000', unit: 'UN', unitAmount: '25.90', totalAmount: '51.80' }]
  const READY: InvoiceLookup = {
    id: 'lookup-1',
    status: 'ready',
    message: null,
    draft: { invoiceAccessKey: '35261112345678000190650010000012341000012345', establishmentName: 'Mercado Bom Preço', establishmentTaxId: null, issuedOn: '2026-11-15', totalAmount: '51.80', items: ITEMS },
    suggestedCategoryId: 'c-market',
    existingExpenseId: null,
    expiresAt: '2026-12-22T12:00:00.000Z',
  }
  const FROM_INVOICE: Expense = { ...COFFEE, id: 'e-nota', amount: '51.80', date: '2026-11-15', description: 'Mercado Bom Preço', itemCount: 1 }

  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((res) => { resolve = res })
    return { promise, resolve }
  }

  async function mountWithInvoice(expenseApi: ExpenseApi, lookup: InvoiceLookup = READY, walletId = 'personal') {
    const invoiceLookupApi = { create: jest.fn(async () => lookup), get: jest.fn(async () => lookup) } as InvoiceLookupApi
    const catalogApi = fakeCatalogApi()
    const element = (wallet: string) => (
      <ExpensesScreen walletId={wallet} expenseApi={expenseApi} catalogApi={catalogApi} invoiceLookupApi={invoiceLookupApi} now={NOW} />
    )
    const view = await render(element(walletId))
    await screen.findByText('Despesas')
    await screen.findAllByRole('link', { name: /^Editar despesa/ })
    return { invoiceLookupApi, view, rerender: (wallet: string) => view.rerender(element(wallet)) }
  }

  it('offers scanning only when the screen can read invoices', async () => {
    await mount()
    await screen.findByText('R$ 89,90')
    expect(screen.queryByRole('link', { name: 'Escanear nota fiscal' })).toBeNull()
  })

  it('enters the expense read from the invoice, says so, reads the list again and opens its items', async () => {
    const list = jest.fn().mockResolvedValueOnce({ items: [GROCERIES] }).mockResolvedValue({ items: [GROCERIES, FROM_INVOICE] })
    const expenseApi = fakeExpenseApi({ list, create: jest.fn(async () => FROM_INVOICE), get: jest.fn(async () => ({ ...FROM_INVOICE, items: ITEMS })) } as Partial<ExpenseApi>)
    await mountWithInvoice(expenseApi)
    await fireEvent.press(screen.getByRole('link', { name: 'Escanear nota fiscal' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Leitor simulado' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Lançar despesa' }))

    expect(await screen.findByText(ENTERED_FROM_INVOICE)).toBeTruthy()
    expect(expenseApi.create).toHaveBeenCalledWith(expect.objectContaining({ items: ITEMS, invoiceAccessKey: READY.draft!.invoiceAccessKey }))
    expect(list).toHaveBeenCalledTimes(2)
    expect(await screen.findByLabelText('ARROZ 5KG, 2 UN, R$ 51,80')).toBeTruthy()
    expect(expenseApi.get).toHaveBeenCalledWith('e-nota')
    expect(screen.queryByText('Revise a despesa')).toBeNull()
  })

  it('does not open the items of an expense entered in another month than the one shown', async () => {
    const elsewhere = { ...FROM_INVOICE, date: '2026-10-30' }
    const expenseApi = fakeExpenseApi({ create: jest.fn(async () => elsewhere), get: jest.fn(async () => ({ ...elsewhere, items: ITEMS })) } as Partial<ExpenseApi>)
    await mountWithInvoice(expenseApi)
    await fireEvent.press(screen.getByRole('link', { name: 'Escanear nota fiscal' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Leitor simulado' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Lançar despesa' }))
    expect(await screen.findByText(ENTERED_FROM_INVOICE)).toBeTruthy()
    expect(expenseApi.get).not.toHaveBeenCalled()
  })

  it('shows and hides the items of an expense entered from an invoice', async () => {
    const get = jest.fn(async () => ({ ...FROM_INVOICE, items: ITEMS }))
    await mountWithInvoice(fakeExpenseApi({ list: jest.fn(async () => ({ items: [FROM_INVOICE, COFFEE] })), get } as Partial<ExpenseApi>))
    // Only the expense with items offers them.
    expect(screen.getAllByRole('link', { name: /itens da nota/ })).toHaveLength(1)
    const label = 'Ver itens da nota (1) da despesa de R$ 51,80 em 15/11/2026 (Mercado)'
    await fireEvent.press(screen.getByRole('link', { name: label }))
    expect(await screen.findByLabelText('ARROZ 5KG, 2 UN, R$ 51,80')).toBeTruthy()
    await fireEvent.press(screen.getByRole('link', { name: 'Ocultar itens da nota (1) da despesa de R$ 51,80 em 15/11/2026 (Mercado)' }))
    expect(screen.queryByLabelText('ARROZ 5KG, 2 UN, R$ 51,80')).toBeNull()
  })

  it.each([
    [new ApiError('Não foi possível conectar à API. Verifique sua conexão.', 0), ITEMS_FAILED],
    [new ApiError('Não encontramos o que você procurava.', 404), 'Esta despesa não existe mais.'],
  ])('says why the items could not be read', async (error, message) => {
    const get = jest.fn(async () => { throw error })
    await mountWithInvoice(fakeExpenseApi({ list: jest.fn(async () => ({ items: [FROM_INVOICE] })), get } as Partial<ExpenseApi>))
    await fireEvent.press(screen.getByRole('link', { name: /Ver itens da nota/ }))
    expect(await screen.findByText(message)).toBeTruthy()
  })

  it('does not show the last read of the items while they are read again', async () => {
    const reread = deferred<Expense & { items: typeof ITEMS }>()
    const get = jest.fn().mockRejectedValueOnce(new ApiError('Sem conexão.', 0)).mockReturnValueOnce(reread.promise)
    await mountWithInvoice(fakeExpenseApi({ list: jest.fn(async () => ({ items: [FROM_INVOICE] })), get } as Partial<ExpenseApi>))
    await fireEvent.press(screen.getByRole('link', { name: /Ver itens da nota/ }))
    expect(await screen.findByText(ITEMS_FAILED)).toBeTruthy()
    await fireEvent.press(screen.getByRole('link', { name: /Ocultar itens da nota/ }))
    await fireEvent.press(screen.getByRole('link', { name: /Ver itens da nota/ }))
    expect(screen.queryByText(ITEMS_FAILED)).toBeNull()
    expect(screen.getByText('Carregando itens…')).toBeTruthy()
    await act(async () => { reread.resolve({ ...FROM_INVOICE, items: ITEMS }) })
    expect(screen.getByLabelText('ARROZ 5KG, 2 UN, R$ 51,80')).toBeTruthy()
  })

  it('opens the expense already entered from the invoice, in its month', async () => {
    const list = jest.fn(async (from: string) => ({ items: from.startsWith('2026-10') ? [{ ...FROM_INVOICE, date: '2026-10-30' }] : [GROCERIES] }))
    const get = jest.fn(async () => ({ ...FROM_INVOICE, items: ITEMS }))
    await mountWithInvoice(fakeExpenseApi({ list, get } as Partial<ExpenseApi>), { ...READY, existingExpenseId: 'e-nota', draft: { ...READY.draft!, issuedOn: '2026-10-30' } })
    await fireEvent.press(screen.getByRole('link', { name: 'Escanear nota fiscal' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Leitor simulado' }))
    await fireEvent.press(screen.getByRole('link', { name: 'Ver despesa lançada' }))
    expect(await screen.findByText('Outubro de 2026')).toBeTruthy()
    expect(await screen.findByLabelText('ARROZ 5KG, 2 UN, R$ 51,80')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('e-nota')
  })

  it('goes from the reading to the manual form', async () => {
    await mountWithInvoice(fakeExpenseApi())
    await fireEvent.press(screen.getByRole('link', { name: 'Escanear nota fiscal' }))
    await fireEvent.press(screen.getByRole('link', { name: 'Lançar manualmente' }))
    expect(screen.getByLabelText('Valor (R$)')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Leitor simulado' })).toBeNull()
  })

  it('does not report a confirmation from the previous wallet in the new one', async () => {
    const confirmation = deferred<Expense>()
    const expenseApi = fakeExpenseApi({ create: jest.fn(() => confirmation.promise), get: jest.fn(async () => ({ ...FROM_INVOICE, items: ITEMS })) } as Partial<ExpenseApi>)
    const { rerender } = await mountWithInvoice(expenseApi)
    await fireEvent.press(screen.getByRole('link', { name: 'Escanear nota fiscal' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Leitor simulado' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Lançar despesa' }))

    await rerender('family')
    expect(await screen.findByText('R$ 89,90')).toBeTruthy()
    expect(expenseApi.list).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Revise a despesa')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Leitor simulado' })).toBeNull()
    await act(async () => { confirmation.resolve(FROM_INVOICE) })
    expect(screen.queryByText(ENTERED_FROM_INVOICE)).toBeNull()
    expect(expenseApi.get).not.toHaveBeenCalled()
  })
})
