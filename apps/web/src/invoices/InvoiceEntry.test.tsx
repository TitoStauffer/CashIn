import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expensesApi } from '../expenses/expensesApi'
import type { Expense } from '../expenses/expensesApi'
import { InvoiceEntry } from './InvoiceEntry'
import { InvoiceLookupApiError, invoiceLookupsApi } from './invoiceLookupsApi'
import type { InvoiceLookup } from './invoiceLookupsApi'

const KEY = '35261211222333000181650010000000011000079199'
const QR = `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${KEY}|2|1|1|ABC`
const market = { id: 'market', name: 'Mercado', nature: 'expense' as const, subcategories: [] }
const home = { id: 'home', name: 'Moradia', nature: 'expense' as const, subcategories: [] }
const draft = {
  invoiceAccessKey: KEY,
  establishmentName: 'Supermercado Bom Preço',
  establishmentTaxId: '11222333000181',
  issuedOn: '2026-12-20',
  totalAmount: '42.50',
  items: [
    { description: 'Arroz 5kg', quantity: '1.0000', unit: 'UN', unitAmount: '25.90', totalAmount: '25.90' },
    { description: 'Banana', quantity: '1.2350', unit: 'KG', unitAmount: '6.99', totalAmount: '8.63' },
    { description: 'Sacolas', quantity: '10', unit: null, unitAmount: '0.797', totalAmount: '7.97' },
  ],
}
const pending: InvoiceLookup = { id: 'lookup-1', status: 'pending', message: null, draft: null, suggestedCategoryId: null, existingExpenseId: null, expiresAt: '2026-12-22T12:00:00Z' }
const ready: InvoiceLookup = { ...pending, status: 'ready', draft, suggestedCategoryId: 'market' }
const created = { id: 'expense-new', amount: '42.50', date: '2026-12-20' } as Expense

function renderEntry(overrides: Partial<Parameters<typeof InvoiceEntry>[0]> = {}) {
  const props = {
    categories: [home, market],
    paymentMethods: [
      { id: 'pix', name: 'Pix', nature: 'immediate' as const, isActive: true },
      { id: 'credit', name: 'Crédito', nature: 'credit_card' as const, isActive: true },
    ],
    creditCards: [{ id: 'card-1', nickname: 'Principal', closingDay: 10, dueDay: 17, isActive: true }],
    onConfirmed: vi.fn(),
    onManualEntry: vi.fn(),
    onCancel: vi.fn(),
    pollIntervalMs: 5,
    ...overrides,
  }
  return { ...render(<InvoiceEntry {...props} />), props }
}

async function sendLink(text = QR) {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText(/Link do QR code/), text)
  await user.click(screen.getByRole('button', { name: 'Ler nota fiscal' }))
  return user
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('InvoiceEntry', () => {
  it('follows a pending consultation to the review and moves the focus there', async () => {
    const create = vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(pending)
    const get = vi.spyOn(invoiceLookupsApi, 'get').mockResolvedValueOnce(pending).mockResolvedValueOnce(ready)
    renderEntry()
    await sendLink()

    expect(create).toHaveBeenCalledWith(QR)
    expect(await screen.findByText('Lendo a nota fiscal. Isso costuma levar alguns segundos.')).toBeInTheDocument()
    const heading = await screen.findByRole('heading', { name: 'Revise a despesa' })
    expect(get).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByRole('status')).toHaveTextContent('Nota fiscal lida. Revise os dados antes de lançar.')
    expect(screen.getByText('Supermercado Bom Preço')).toBeInTheDocument()
    expect(screen.getByText('20/12/2026')).toBeInTheDocument()
    expect(screen.getByText('R$ 42,50')).toBeInTheDocument()
    // The suggested category is preselected and still editable.
    expect(screen.getByLabelText('Categoria *')).toHaveValue('market')
    expect(screen.getByText('Sugerida pela última despesa neste estabelecimento.')).toBeInTheDocument()
    const items = within(screen.getByRole('list', { name: '3 itens na nota' })).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual(['Arroz 5kg1 UNR$ 25,90', 'Banana1,235 KGR$ 8,63', 'Sacolas10R$ 7,97'])
  })

  it('confirms the draft as an expense with its items and access key', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(ready)
    const create = vi.spyOn(expensesApi, 'create').mockResolvedValue(created)
    const { props } = renderEntry()
    const user = await sendLink()
    await screen.findByRole('heading', { name: 'Revise a despesa' })
    await user.selectOptions(screen.getByLabelText('Categoria *'), 'home')
    await user.selectOptions(screen.getByLabelText(/Forma de pagamento/), 'pix')
    await user.click(screen.getByRole('button', { name: 'Lançar despesa' }))

    await waitFor(() => expect(props.onConfirmed).toHaveBeenCalledWith(created))
    expect(create).toHaveBeenCalledWith({
      amount: '42.50', date: '2026-12-20', description: 'Supermercado Bom Preço', categoryId: 'home', subcategoryId: null,
      paymentMethodId: 'pix', invoiceAccessKey: KEY, items: draft.items,
    })
  })

  it('asks for the card when the payment is by credit card', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(ready)
    const create = vi.spyOn(expensesApi, 'create').mockResolvedValue(created)
    renderEntry()
    const user = await sendLink()
    await screen.findByRole('heading', { name: 'Revise a despesa' })
    await user.selectOptions(screen.getByLabelText(/Forma de pagamento/), 'credit')
    const form = screen.getByRole('button', { name: 'Lançar despesa' }).closest('form')!
    form.noValidate = true
    await user.click(screen.getByRole('button', { name: 'Lançar despesa' }))
    expect(await screen.findByText('Selecione o cartão de crédito usado nesta despesa.')).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()

    await user.selectOptions(screen.getByLabelText('Cartão de crédito *'), 'card-1')
    await user.click(screen.getByRole('button', { name: 'Lançar despesa' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodId: 'credit', creditCardId: 'card-1' })))
  })

  it.each([
    ['an invalid link', new InvoiceLookupApiError('O QR code não é de uma nota fiscal de consumidor válida.', 400), 'O QR code não é de uma nota fiscal de consumidor válida.'],
    ['too many pending consultations', new InvoiceLookupApiError('Aguarde as notas em leitura antes de enviar outra.', 429), 'Aguarde as notas em leitura antes de enviar outra.'],
    ['reading switched off', new InvoiceLookupApiError('A leitura de notas fiscais está indisponível no momento.', 503), 'A leitura de notas fiscais está indisponível no momento.'],
  ])('shows the API message for %s and keeps the manual entry at hand', async (_case, error, message) => {
    vi.spyOn(invoiceLookupsApi, 'create').mockRejectedValue(error)
    const { props } = renderEntry()
    const user = await sendLink()
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText(/Link do QR code/)).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Lançar manualmente' }))
    expect(props.onManualEntry).toHaveBeenCalled()
  })

  it('asks for the link before sending anything', async () => {
    const create = vi.spyOn(invoiceLookupsApi, 'create')
    renderEntry()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Ler nota fiscal' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cole o link do QR code da nota fiscal.')
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['failed', 'Nota fiscal não encontrada na SEFAZ.'],
    ['limit_reached', 'A leitura automática de notas está indisponível neste mês. Lance a despesa manualmente.'],
  ] as const)('ends a %s consultation with the API message and the manual entry', async (status, message) => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(pending)
    vi.spyOn(invoiceLookupsApi, 'get').mockResolvedValue({ ...pending, status, message })
    const { props } = renderEntry()
    const user = await sendLink()
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    await user.click(screen.getByRole('button', { name: 'Lançar manualmente' }))
    expect(props.onManualEntry).toHaveBeenCalled()
  })

  it('ends an expired consultation asking for the link again', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(pending)
    vi.spyOn(invoiceLookupsApi, 'get').mockRejectedValue(new InvoiceLookupApiError('', 404))
    renderEntry()
    const user = await sendLink()
    expect(await screen.findByRole('alert')).toHaveTextContent('Esta consulta expirou ou não pertence à carteira selecionada. Cole o link da nota novamente.')
    await user.click(screen.getByRole('button', { name: 'Tentar outra nota' }))
    expect(screen.getByLabelText(/Link do QR code/)).toHaveValue('')
  })

  it('does not let an invoice already entered be entered again, and links to it', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue({ ...ready, existingExpenseId: 'expense-old' })
    vi.spyOn(expensesApi, 'get').mockResolvedValue({ ...created, id: 'expense-old', date: '2026-11-30', items: [] })
    const create = vi.spyOn(expensesApi, 'create')
    renderEntry()
    await sendLink()
    expect(await screen.findByText(/Esta nota fiscal já foi lançada nesta carteira\./)).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Ver despesa lançada' })).toHaveAttribute('href', '/expenses?month=2026-11&expenseId=expense-old')
    expect(screen.getByRole('button', { name: 'Lançar despesa' })).toBeDisabled()
    expect(create).not.toHaveBeenCalled()
  })

  it('blocks the confirmation when the invoice was entered meanwhile', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(ready)
    vi.spyOn(invoiceLookupsApi, 'get').mockResolvedValue({ ...ready, existingExpenseId: 'expense-old' })
    vi.spyOn(expensesApi, 'get').mockResolvedValue({ ...created, id: 'expense-old', date: '2026-12-20', items: [] })
    vi.spyOn(expensesApi, 'create').mockRejectedValue(Object.assign(new Error('Esta nota fiscal já foi lançada nesta carteira.'), { status: 409 }))
    const { props } = renderEntry()
    const user = await sendLink()
    await screen.findByRole('heading', { name: 'Revise a despesa' })
    await user.click(screen.getByRole('button', { name: 'Lançar despesa' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Esta nota fiscal já foi lançada nesta carteira.')
    expect(screen.getByRole('button', { name: 'Lançar despesa' })).toBeDisabled()
    expect(await screen.findByRole('link', { name: 'Ver despesa lançada' })).toBeInTheDocument()
    expect(props.onConfirmed).not.toHaveBeenCalled()
    // The conflict updates the draft on screen without pulling the focus back to the review title.
    expect(screen.getByRole('heading', { name: 'Revise a despesa' })).not.toHaveFocus()
  })

  it('stops following the consultation once it is closed', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(pending)
    const get = vi.spyOn(invoiceLookupsApi, 'get').mockResolvedValue(pending)
    const { unmount } = renderEntry({ pollIntervalMs: 20 })
    await sendLink()
    await waitFor(() => expect(get).toHaveBeenCalled())
    unmount()
    const calls = get.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(get).toHaveBeenCalledTimes(calls)
  })
})

describe('InvoiceEntry after a conflict whose consultation cannot be read again', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keeps the confirmation blocked', async () => {
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(ready)
    vi.spyOn(invoiceLookupsApi, 'get').mockRejectedValue(new InvoiceLookupApiError('', 500))
    const create = vi.spyOn(expensesApi, 'create').mockRejectedValue(Object.assign(new Error(''), { status: 409 }))
    renderEntry()
    const user = await sendLink()
    await screen.findByRole('heading', { name: 'Revise a despesa' })
    await user.click(screen.getByRole('button', { name: 'Lançar despesa' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Esta nota fiscal já foi lançada nesta carteira.')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Lançar despesa' })).toBeDisabled())
    expect(create).toHaveBeenCalledTimes(1)
  })
})
