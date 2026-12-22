import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { categoriesApi } from '../categories/categoriesApi'
import { ExpensesPage } from './ExpensesPage'
import { expensesApi } from './expensesApi'
import { paymentMethodsApi } from '../paymentMethods/paymentMethodsApi'
import { WalletProvider } from '../wallets/WalletContext'
import { walletApi } from '../wallets/walletApi'
import { creditCardsApi } from '../creditCards/creditCardsApi'
import { invoiceLookupsApi } from '../invoices/invoiceLookupsApi'

const category = { id: 'expense-category', name: 'Moradia', nature: 'expense' as const, subcategories: [] }
const expense = {
  id: 'expense-1', amount: '1234.56', date: '2026-10-02', description: 'Aluguel',
  categoryId: category.id, categoryName: category.name, subcategoryId: null, subcategoryName: null,
  paymentMethodId: null, paymentMethodName: null, paymentMethodNature: null,
  createdAt: '2026-10-02T12:00:00.000Z', updatedAt: '2026-10-02T12:00:00.000Z',
}
const personalWallet = { id: 'wallet-personal', name: 'Pessoal', isPersonal: true, role: 'owner' as const }
async function renderPage() {
  const result = render(<WalletProvider userId="user-1"><ExpensesPage userEmail="tito@example.com" isLoggingOut={false} onLogout={vi.fn()} /></WalletProvider>)
  await screen.findByRole('combobox', { name: /Carteira ativa/ })
  return result
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

function stubPageApis() {
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false, media: '(max-width: 760px)', onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })))
  vi.spyOn(categoriesApi, 'list').mockResolvedValue({ items: [category] })
  vi.spyOn(walletApi, 'list').mockResolvedValue({ items: [personalWallet] })
  vi.spyOn(expensesApi, 'list').mockResolvedValue({ items: [expense] })
  vi.spyOn(paymentMethodsApi, 'list').mockResolvedValue({ items: [] })
  vi.spyOn(creditCardsApi, 'list').mockResolvedValue({ items: [] })
  vi.spyOn(expensesApi, 'create').mockResolvedValue(expense)
  vi.spyOn(expensesApi, 'update').mockResolvedValue(expense)
  vi.spyOn(expensesApi, 'checkDescription').mockResolvedValue({ looksLikeCardPayment: false })
}

function resetPage() {
  cleanup()
  window.history.replaceState({}, '', '/')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
}

describe('ExpensesPage currency input', () => {
  beforeEach(stubPageApis)
  afterEach(resetPage)

  it('opens the dashboard month and category, filters totals and allows all categories again', async () => {
    window.history.replaceState({}, '', '/expenses?month=2024-02&categoryId=expense-category')
    const other = { ...expense, id: 'other', categoryId: 'other-category', categoryName: 'Alimentação', description: 'Mercado', amount: '5.01' }
    vi.mocked(expensesApi.list).mockResolvedValue({ items: [expense, other] })
    await renderPage()
    expect(await screen.findByText('Aluguel')).toBeVisible()
    expect(expensesApi.list).toHaveBeenCalledWith('2024-02-01', '2024-02-29', expect.any(AbortSignal))
    expect(screen.getByLabelText('Selecionar mês e ano')).toHaveValue('2024-02')
    expect(screen.getByLabelText('Filtrar por categoria')).toHaveValue('expense-category')
    expect(screen.queryByText('Mercado')).not.toBeInTheDocument()
    expect(screen.getByText('Total').parentElement).toHaveTextContent('R$ 1.234,56')
    await userEvent.setup().selectOptions(screen.getByLabelText('Filtrar por categoria'), '')
    expect(screen.getByText('Mercado')).toBeVisible()
    expect(screen.getByText('Total').parentElement).toHaveTextContent('R$ 1.239,57')
  })

  it('does not silently remove an unknown category filter', async () => {
    window.history.replaceState({}, '', '/expenses?month=2026-10&categoryId=missing')
    await renderPage()
    expect(await screen.findByText('Nenhuma despesa nesta categoria e mês')).toBeVisible()
    expect(screen.getByRole('option', { name: 'Categoria vinculada' })).toBeVisible()
  })

  it('formats saved values, rejects invalid pasted values, and sends a canonical decimal on create', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))

    const amount = screen.getByLabelText('Valor *')
    fireEvent.change(amount, { target: { value: '1,239' } })
    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('duas casas decimais')
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))
    expect(expensesApi.create).not.toHaveBeenCalled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    fireEvent.change(amount, { target: { value: '1234,56' } })
    expect(amount).toHaveValue('1.234,56')
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))
    await waitFor(() => expect(expensesApi.create).toHaveBeenCalledWith(expect.objectContaining({ amount: '1234.56' })))
  })

  // The invalid flag has to describe what the field shows. `abc` is wholly discarded by the mask, so
  // the field goes back to empty — and flagging that put a format error ("use up to two decimals") on
  // a field with no value at all, announced to screen readers through `aria-describedby`.
  //
  // What answers for the empty field is the input's own `required`: constraint validation refuses the
  // submit before `handleSave` runs, which is why no application alert appears here. The ticket's
  // impact analysis expected the screen's "Informe um valor maior que zero" message instead, and that
  // is wrong for a field left empty — that message is reachable only for a value that survives the
  // mask and still does not parse, such as `0,00`. The flag was never what blocked the save.
  it('stops flagging the field as badly formatted when the mask discards the whole input', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))

    const amount = screen.getByLabelText('Valor *') as HTMLInputElement
    fireEvent.change(amount, { target: { value: 'abc' } })

    expect(amount).toHaveValue('')
    expect(amount).toHaveAttribute('aria-invalid', 'false')
    expect(amount).toHaveAttribute('aria-describedby', 'expense-amount-hint')
    expect(screen.queryByRole('alert')).toBeNull()

    // The missing required value is what the browser reports, and the expense is not created.
    expect(amount.validity.valueMissing).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))
    expect(expensesApi.create).not.toHaveBeenCalled()
  })

  // The screen's own missing-value message, for the input that does survive the mask and still does
  // not parse. This is the path the ticket attributed to the empty field.
  it('asks for a value greater than zero when the amount survives the mask but parses to nothing', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))

    const amount = screen.getByLabelText('Valor *')
    fireEvent.change(amount, { target: { value: '0,00' } })

    expect(amount).toHaveAttribute('aria-invalid', 'false')
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Informe um valor maior que zero')
    expect(expensesApi.create).not.toHaveBeenCalled()
  })

  // The other half of the same change: an invalid value that **survives** the mask must keep flagging
  // the field and refusing the save, which is what the flag is for.
  it('keeps flagging an invalid amount that survives the mask', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))

    const amount = screen.getByLabelText('Valor *')
    fireEvent.change(amount, { target: { value: '12,345' } })

    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(amount).toHaveAttribute('aria-describedby', 'expense-amount-hint expense-amount-error')
    expect(screen.getByRole('alert')).toHaveTextContent('duas casas decimais')

    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))
    expect(expensesApi.create).not.toHaveBeenCalled()
  })

  it('loads an existing amount into the edit field and updates it without losing cents', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: 'Editar despesa Aluguel' }))

    const amount = screen.getByLabelText('Valor *')
    expect(amount).toHaveValue('1.234,56')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Editar despesa Aluguel' }))
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => expect(expensesApi.update).toHaveBeenCalledWith('expense-1', expect.objectContaining({ amount: '1234.56' })))
  })

  it('shows a recoverable error when expenses cannot be loaded', async () => {
    const user = userEvent.setup()
    vi.mocked(expensesApi.list).mockRejectedValueOnce(new Error('offline'))
    await renderPage()

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar as despesas.')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    expect(await screen.findByText('Aluguel')).toBeVisible()
  })

  it('shows loading and mutation success states when creating an expense', async () => {
    const user = userEvent.setup()
    const initialLoad = deferred<{ items: Array<typeof expense> }>()
    const createRequest = deferred<typeof expense>()
    vi.mocked(expensesApi.list)
      .mockReturnValueOnce(initialLoad.promise)
      .mockResolvedValueOnce({ items: [expense] })
    vi.mocked(expensesApi.create).mockReturnValueOnce(createRequest.promise)
    await renderPage()

    expect(screen.getByRole('status')).toHaveTextContent('Carregando despesas')
    initialLoad.resolve({ items: [expense] })
    await screen.findByText('Aluguel')
    await user.click(screen.getByRole('button', { name: /Nova despesa/ }))
    fireEvent.change(screen.getByLabelText('Valor *'), { target: { value: '250,00' } })
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))

    expect(screen.getByRole('button', { name: 'Salvando…' })).toBeVisible()
    createRequest.resolve(expense)
    expect(await screen.findByRole('status')).toHaveTextContent('Despesa registrada.')
  })

  it('explains the expense-category prerequisite even when the month already has records', async () => {
    vi.mocked(categoriesApi.list).mockResolvedValueOnce({ items: [] })
    await renderPage()

    const prerequisite = await screen.findByRole('note')
    expect(prerequisite).toHaveTextContent('Para registrar uma despesa, primeiro')
    expect(prerequisite.querySelector('a')).toHaveAttribute('href', '/categories')
    expect(screen.getByRole('button', { name: /Nova despesa/ })).toBeDisabled()
    expect(await screen.findByText('Aluguel')).toBeVisible()
  })

  it('associates an optional payment method when creating an expense and shows its historical label', async () => {
    const user = userEvent.setup()
    const paymentMethod = { id: 'pix', name: 'Pix', nature: 'immediate' as const, isActive: true }
    vi.mocked(paymentMethodsApi.list).mockResolvedValue({ items: [paymentMethod] })
    const savedExpense = { ...expense, paymentMethodId: 'pix', paymentMethodName: 'Pix', paymentMethodNature: 'immediate' as const }
    vi.mocked(expensesApi.list).mockResolvedValue({ items: [savedExpense] })
    vi.mocked(expensesApi.create).mockResolvedValue(savedExpense)
    await renderPage()

    expect(await screen.findByText(/Pix \(Imediata/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: /Nova despesa/ }))
    await user.type(screen.getByLabelText('Valor *'), '250,00')
    await user.selectOptions(screen.getByLabelText(/Forma de pagamento/), 'pix')
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))

    await waitFor(() => expect(expensesApi.create).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodId: 'pix' })))
  })

  it('keeps an inactive payment method visible in history and while editing the expense', async () => {
    const user = userEvent.setup()
    const historicalExpense = { ...expense, paymentMethodId: 'old-card', paymentMethodName: 'Cartão antigo', paymentMethodNature: 'credit_card' as const }
    vi.mocked(expensesApi.list).mockResolvedValue({ items: [historicalExpense] })
    vi.mocked(paymentMethodsApi.list).mockResolvedValue({ items: [] })
    await renderPage()

    expect(await screen.findByText(/Cartão antigo \(Cartão de crédito\)/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Editar despesa Aluguel' }))
    expect(screen.getByRole('option', { name: 'Cartão antigo (inativa)' })).toBeVisible()
    expect(screen.getByLabelText(/Forma de pagamento/)).toHaveValue('old-card')
  })

  it('requires an active credit card when the selected payment method is credit', async () => {
    const user = userEvent.setup()
    vi.mocked(paymentMethodsApi.list).mockResolvedValue({ items: [{ id: 'credit', name: 'Crédito', nature: 'credit_card', isActive: true }] })
    vi.mocked(creditCardsApi.list).mockResolvedValue({ items: [{ id: 'card-1', nickname: 'Principal', closingDay: 10, dueDay: 17, isActive: true }] })
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))
    await user.type(screen.getByLabelText('Valor *'), '250,00')
    await user.selectOptions(screen.getByLabelText(/Forma de pagamento/), 'credit')
    expect(screen.getByLabelText('Cartão de crédito *')).toBeRequired()
    await user.selectOptions(screen.getByLabelText('Cartão de crédito *'), 'card-1')
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))
    await waitFor(() => expect(expensesApi.create).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodId: 'credit', creditCardId: 'card-1' })))
  })

  it('explains how to continue when no active card is available for a credit purchase', async () => {
    vi.mocked(paymentMethodsApi.list).mockResolvedValueOnce({ items: [{ id: 'credit', name: 'Crédito', nature: 'credit_card', isActive: true }] })
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))
    await user.selectOptions(screen.getByLabelText(/Forma de pagamento/), 'credit')
    expect(screen.getByLabelText('Cartão de crédito *')).toHaveAccessibleDescription(/Cadastre e ative um cartão/)
    expect(screen.getByText(/Cadastre e ative um cartão/).querySelector('a')).toHaveAttribute('href', '/credit-cards')
  })

  it('identifies deletion and preserves its success if refreshing the list fails', async () => {
    const request = deferred<void>()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(expensesApi, 'remove').mockReturnValueOnce(request.promise)
    vi.mocked(expensesApi.list).mockResolvedValueOnce({ items: [expense] }).mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: 'Editar despesa Aluguel' }))
    await user.click(screen.getByRole('button', { name: 'Excluir despesa Aluguel' }))
    expect(screen.getByRole('note')).toHaveTextContent('Excluindo a despesa.')
    request.resolve()
    expect(await screen.findByRole('status')).toHaveTextContent('Despesa excluída.')
    expect(await screen.findByRole('alert')).toHaveTextContent('A alteração da despesa foi concluída, mas não foi possível atualizar a lista')
    expect(screen.queryByLabelText('Valor *')).not.toBeInTheDocument()
  })

  it('uses safe validation feedback instead of server payloads', async () => {
    vi.mocked(expensesApi.create).mockRejectedValueOnce(Object.assign(new Error('server-only-detail'), { status: 400 }))
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /Nova despesa/ }))
    fireEvent.change(screen.getByLabelText('Valor *'), { target: { value: '100,00' } })
    await user.click(screen.getByRole('button', { name: 'Registrar despesa' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Confira os dados informados e tente novamente.')
    expect(screen.queryByText('server-only-detail')).not.toBeInTheDocument()
  })
})

describe('ExpensesPage card payment warning', () => {
  const warningText = /Isto parece o pagamento da fatura de um cartão/

  beforeEach(stubPageApis)
  afterEach(resetPage)

  async function openNewExpense() {
    await renderPage()
    await userEvent.setup().click(await screen.findByRole('button', { name: /Nova despesa/ }))
    return screen.getByLabelText(/Descrição/)
  }

  it('warns about a card payment description, links to the statement payment, and still saves the expense', async () => {
    vi.mocked(expensesApi.checkDescription).mockResolvedValue({ looksLikeCardPayment: true })
    const description = await openNewExpense()

    fireEvent.change(description, { target: { value: '  Pagamento Nubank ' } })

    const warning = await screen.findByText(warningText)
    expect(warning).toHaveAttribute('role', 'note')
    expect(warning.parentElement).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByTestId('expense-description-notices')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('link', { name: 'Registrar pagamento da fatura' })).toHaveAttribute('href', '/credit-cards')
    expect(description).toHaveAccessibleDescription(warningText)
    expect(expensesApi.checkDescription).toHaveBeenCalledTimes(1)
    expect(expensesApi.checkDescription).toHaveBeenCalledWith('Pagamento Nubank', expect.any(AbortSignal))

    fireEvent.change(screen.getByLabelText('Valor *'), { target: { value: '1.500,00' } })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Registrar despesa' }))
    await waitFor(() => expect(expensesApi.create).toHaveBeenCalledWith(expect.objectContaining({ amount: '1500.00', description: 'Pagamento Nubank' })))
  })

  it('keeps the live region in the page before the warning fills it in', async () => {
    await openNewExpense()

    expect(screen.getByTestId('expense-description-notices')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByTestId('expense-description-notices')).toBeEmptyDOMElement()
  })

  it('drops an earlier warning for the same description when a later check fails', async () => {
    vi.mocked(expensesApi.checkDescription).mockResolvedValueOnce({ looksLikeCardPayment: true })
    const description = await openNewExpense()
    fireEvent.change(description, { target: { value: 'Pagamento Nubank' } })
    await screen.findByText(warningText)

    // A quick edit and back asks again about the same text; the earlier answer still matches it until this check fails.
    vi.mocked(expensesApi.checkDescription).mockRejectedValueOnce(new Error('offline'))
    fireEvent.change(description, { target: { value: 'Pagamento Nubank!' } })
    fireEvent.change(description, { target: { value: 'Pagamento Nubank' } })

    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText(warningText)).not.toBeInTheDocument())
  })

  it('does not carry a warning to another wallet before that wallet answers', async () => {
    const otherWallet = { id: 'wallet-family', name: 'Família', isPersonal: false, role: 'owner' as const }
    vi.mocked(walletApi.list).mockResolvedValue({ items: [personalWallet, otherWallet] })
    vi.mocked(expensesApi.checkDescription).mockResolvedValueOnce({ looksLikeCardPayment: true })
    const description = await openNewExpense()
    fireEvent.change(description, { target: { value: 'Pagamento Nubank' } })
    await screen.findByText(warningText)

    vi.mocked(expensesApi.checkDescription).mockReturnValue(new Promise(() => undefined))
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: /Carteira ativa/ }), 'wallet-family')

    const field = screen.queryByLabelText(/Descrição/) ?? await openEditorAgain()
    fireEvent.change(field, { target: { value: 'Pagamento Nubank' } })
    expect(screen.queryByText(warningText)).not.toBeInTheDocument()
  })

  async function openEditorAgain() {
    await userEvent.setup().click(await screen.findByRole('button', { name: /Nova despesa/ }))
    return screen.getByLabelText(/Descrição/)
  }

  it('shows nothing when the API says the description is an ordinary expense', async () => {
    const description = await openNewExpense()

    fireEvent.change(description, { target: { value: 'Mercado' } })

    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalledWith('Mercado', expect.any(AbortSignal)))
    expect(screen.queryByText(warningText)).not.toBeInTheDocument()
    expect(description).not.toHaveAttribute('aria-describedby')
  })

  it('does not ask the API about a blank description and hides a previous warning', async () => {
    vi.mocked(expensesApi.checkDescription).mockResolvedValue({ looksLikeCardPayment: true })
    const description = await openNewExpense()
    fireEvent.change(description, { target: { value: 'pgto fatura' } })
    await screen.findByText(warningText)
    vi.mocked(expensesApi.checkDescription).mockClear()

    fireEvent.change(description, { target: { value: '   ' } })

    expect(screen.queryByText(warningText)).not.toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(expensesApi.checkDescription).not.toHaveBeenCalled()
  })

  it('hides the warning as soon as the description changes, before the new answer arrives', async () => {
    const secondCheck = deferred<{ looksLikeCardPayment: boolean }>()
    vi.mocked(expensesApi.checkDescription)
      .mockResolvedValueOnce({ looksLikeCardPayment: true })
      .mockReturnValueOnce(secondCheck.promise)
    const description = await openNewExpense()
    fireEvent.change(description, { target: { value: 'pagamento cartão' } })
    await screen.findByText(warningText)

    fireEvent.change(description, { target: { value: 'Mercado' } })

    expect(screen.queryByText(warningText)).not.toBeInTheDocument()
    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalledTimes(2))
    secondCheck.resolve({ looksLikeCardPayment: false })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText(warningText)).not.toBeInTheDocument()
  })

  it('does not let an older answer override the answer for the latest description', async () => {
    const olderCheck = deferred<{ looksLikeCardPayment: boolean }>()
    const latestCheck = deferred<{ looksLikeCardPayment: boolean }>()
    vi.mocked(expensesApi.checkDescription)
      .mockReturnValueOnce(olderCheck.promise)
      .mockReturnValueOnce(latestCheck.promise)
    const description = await openNewExpense()

    fireEvent.change(description, { target: { value: 'Pagamento fatura' } })
    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalledTimes(1))
    fireEvent.change(description, { target: { value: 'Pagamento fatura Nubank' } })
    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalledTimes(2))

    latestCheck.resolve({ looksLikeCardPayment: true })
    await screen.findByText(warningText)
    olderCheck.resolve({ looksLikeCardPayment: false })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.getByText(warningText)).toBeVisible()
  })

  it('waits for the user to stop typing and asks only about the final description', async () => {
    const description = await openNewExpense()

    fireEvent.change(description, { target: { value: 'Pag' } })
    fireEvent.change(description, { target: { value: 'Pagamento' } })
    fireEvent.change(description, { target: { value: 'Pagamento cartão' } })

    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalled())
    expect(expensesApi.checkDescription).toHaveBeenCalledTimes(1)
    expect(expensesApi.checkDescription).toHaveBeenCalledWith('Pagamento cartão', expect.any(AbortSignal))
  })

  it('stays silent when the check fails', async () => {
    vi.mocked(expensesApi.checkDescription).mockRejectedValue(new Error('offline'))
    const description = await openNewExpense()

    fireEvent.change(description, { target: { value: 'Pagamento fatura Nubank' } })

    await waitFor(() => expect(expensesApi.checkDescription).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText(warningText)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('ExpensesPage invoice entry (DEV-171)', () => {
  beforeEach(stubPageApis)
  afterEach(resetPage)

  const KEY = '35261211222333000181650010000000011000079199'
  const items = [{ description: 'Arroz 5kg', quantity: '1', unit: 'UN', unitAmount: '25.90', totalAmount: '25.90' }]
  const fromInvoice = { ...expense, id: 'expense-invoice', date: '2026-10-05', description: 'Supermercado', invoiceAccessKey: KEY, itemCount: 1 }
  const readyLookup = {
    id: 'lookup-1', status: 'ready' as const, message: null, suggestedCategoryId: null, existingExpenseId: null, expiresAt: '2026-10-06T12:00:00Z',
    draft: { invoiceAccessKey: KEY, establishmentName: 'Supermercado', establishmentTaxId: null, issuedOn: '2026-10-05', totalAmount: '25.90', items },
  }

  it('enters an expense from the invoice and shows its items in the list', async () => {
    window.history.replaceState({}, '', '/expenses?month=2026-10')
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue(readyLookup)
    vi.mocked(expensesApi.create).mockResolvedValue(fromInvoice)
    vi.spyOn(expensesApi, 'get').mockResolvedValue({ ...fromInvoice, items })
    await renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Lançar pela nota fiscal' }))
    await user.type(screen.getByLabelText(/Link do QR code/), `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${KEY}|2|1|1|ABC`)
    vi.mocked(expensesApi.list).mockResolvedValue({ items: [expense, fromInvoice] })
    await user.click(screen.getByRole('button', { name: 'Ler nota fiscal' }))
    await user.click(await screen.findByRole('button', { name: 'Lançar despesa' }))

    expect(await screen.findByText('Despesa registrada a partir da nota fiscal.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Lançar pela nota fiscal' })).not.toBeInTheDocument()
    const toggle = await screen.findByRole('button', { name: 'Itens da nota (1)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByText('Arroz 5kg')).toBeInTheDocument()
    await user.click(toggle)
    expect(screen.queryByText('Arroz 5kg')).not.toBeInTheDocument()
  })

  it('opens the items of the expense a link points to', async () => {
    window.history.replaceState({}, '', '/expenses?month=2026-10&expenseId=expense-invoice')
    vi.mocked(expensesApi.list).mockResolvedValue({ items: [expense, fromInvoice] })
    const get = vi.spyOn(expensesApi, 'get').mockResolvedValue({ ...fromInvoice, items })
    await renderPage()
    expect(await screen.findByText('Arroz 5kg')).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith('expense-invoice', expect.any(AbortSignal))
    // An expense without invoice items offers no items button.
    expect(screen.getAllByRole('button', { name: /Itens da nota/ })).toHaveLength(1)
  })

  it('reports when the items cannot be loaded', async () => {
    window.history.replaceState({}, '', '/expenses?month=2026-10&expenseId=expense-invoice')
    vi.mocked(expensesApi.list).mockResolvedValue({ items: [fromInvoice] })
    vi.spyOn(expensesApi, 'get').mockRejectedValue(Object.assign(new Error(''), { status: 500 }))
    await renderPage()
    expect(await screen.findByText('Não foi possível carregar os itens da nota. Verifique sua conexão e tente novamente.')).toBeInTheDocument()
  })

  it('does not show a consultation from one wallet in another', async () => {
    const otherWallet = { id: 'wallet-family', name: 'Família', isPersonal: false, role: 'owner' as const }
    vi.mocked(walletApi.list).mockResolvedValue({ items: [personalWallet, otherWallet] })
    const lookup = deferred<typeof readyLookup>()
    vi.spyOn(invoiceLookupsApi, 'create').mockReturnValue(lookup.promise)
    await renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Lançar pela nota fiscal' }))
    await user.type(screen.getByLabelText(/Link do QR code/), `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${KEY}|2|1|1|ABC`)
    await user.click(screen.getByRole('button', { name: 'Ler nota fiscal' }))

    await user.selectOptions(screen.getByRole('combobox', { name: /Carteira ativa/ }), 'wallet-family')
    lookup.resolve(readyLookup)
    await screen.findByRole('button', { name: 'Lançar pela nota fiscal' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Lançar pela nota fiscal' })).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'Revise a despesa' })).not.toBeInTheDocument()
  })
})

describe('ExpensesPage invoice confirmation across wallets (DEV-171)', () => {
  beforeEach(stubPageApis)
  afterEach(resetPage)

  it('does not report a confirmation from the previous wallet in the new one', async () => {
    const KEY = '35261211222333000181650010000000011000079199'
    const otherWallet = { id: 'wallet-family', name: 'Família', isPersonal: false, role: 'owner' as const }
    vi.mocked(walletApi.list).mockResolvedValue({ items: [personalWallet, otherWallet] })
    vi.spyOn(invoiceLookupsApi, 'create').mockResolvedValue({
      id: 'lookup-1', status: 'ready', message: null, suggestedCategoryId: null, existingExpenseId: null, expiresAt: '2026-10-06T12:00:00Z',
      draft: { invoiceAccessKey: KEY, establishmentName: 'Supermercado', establishmentTaxId: null, issuedOn: '2026-10-05', totalAmount: '25.90', items: [] },
    })
    const confirmation = deferred<typeof expense>()
    vi.mocked(expensesApi.create).mockReturnValue(confirmation.promise)
    const get = vi.spyOn(expensesApi, 'get')
    await renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Lançar pela nota fiscal' }))
    await user.type(screen.getByLabelText(/Link do QR code/), `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${KEY}|2|1|1|ABC`)
    await user.click(screen.getByRole('button', { name: 'Ler nota fiscal' }))
    await user.click(await screen.findByRole('button', { name: 'Lançar despesa' }))

    // The selection is stored per user, so the wallet active at the start depends on earlier tests: switch to the other one.
    const selector = screen.getByRole('combobox', { name: /Carteira ativa/ }) as HTMLSelectElement
    const otherId = selector.value === otherWallet.id ? personalWallet.id : otherWallet.id
    await user.selectOptions(selector, otherId)
    await waitFor(() => expect(selector).toHaveValue(otherId))
    await screen.findByRole('button', { name: 'Lançar pela nota fiscal' })
    confirmation.resolve({ ...expense, id: 'expense-invoice', date: '2026-10-05' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText('Despesa registrada a partir da nota fiscal.')).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })
})
