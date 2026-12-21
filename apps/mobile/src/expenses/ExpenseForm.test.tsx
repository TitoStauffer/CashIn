import { act, fireEvent, render, screen } from '@testing-library/react-native'

import type { Category, PaymentMethod } from '../catalog/catalogApi'
import type { CreditCard, Expense } from './expenseApi'
import {
  CARD_PAYMENT_SHORTCUT,
  CARD_PAYMENT_WARNING,
  DESCRIPTION_CHECK_DELAY_MS,
  ExpenseForm,
  loadExpenseOptions, MISSING_CARD, MISSING_CATEGORY, selectableOptions, type ExpenseOptions } from './ExpenseForm'

const MARKET: Category = { id: 'c-market', name: 'Mercado', nature: 'expense', subcategories: [{ id: 's-fruit', name: 'Hortifrúti', categoryId: 'c-market' }] }
const PIX: PaymentMethod = { id: 'p-pix', name: 'Pix', nature: 'immediate', isActive: true }
const CREDIT: PaymentMethod = { id: 'p-credit', name: 'Crédito', nature: 'credit_card', isActive: true }
const VR: PaymentMethod = { id: 'p-vr', name: 'VA/VR', nature: 'food_meal_benefit', isActive: true }
const AHO: PaymentMethod = { id: 'p-aho', name: 'AHO', nature: 'home_office_benefit', isActive: true }
const OLD_DEBIT: PaymentMethod = { id: 'p-old', name: 'Débito antigo', nature: 'immediate', isActive: false }
const GOLD: CreditCard = { id: 'card-gold', nickname: 'Gold', closingDay: 10, dueDay: 20, isActive: true }
const OLD_CARD: CreditCard = { id: 'card-old', nickname: 'Antigo', closingDay: 5, dueDay: 15, isActive: false }
const OPTIONS: ExpenseOptions = { categories: [MARKET], paymentMethods: [PIX, CREDIT, VR, AHO, OLD_DEBIT], creditCards: [GOLD, OLD_CARD] }

function mount(props: Partial<Parameters<typeof ExpenseForm>[0]> = {}) {
  const onSubmit = jest.fn()
  const onInvalid = jest.fn()
  const view = render(<ExpenseForm options={OPTIONS} today="2026-11-18" busy={false} submitLabel="Salvar despesa" onSubmit={onSubmit} onInvalid={onInvalid} {...props} />)
  return view.then(() => ({ onSubmit, onInvalid }))
}

async function fill(amount: string, method: string) {
  await fireEvent.changeText(screen.getByLabelText('Valor (R$)'), amount)
  await fireEvent.press(screen.getByRole('radio', { name: 'Mercado' }))
  await fireEvent.press(screen.getByRole('radio', { name: method }))
}

const submit = () => fireEvent.press(screen.getByRole('button', { name: 'Salvar despesa' }))

describe('ExpenseForm', () => {
  it.each([
    ['Pix', 'p-pix', 'Reduz o saldo em dinheiro.'],
    ['VA/VR', 'p-vr', 'Reduz o saldo do cartão de benefícios (VA/VR).'],
    ['AHO', 'p-aho', 'Reduz o saldo do auxílio home office (AHO).'],
  ])('sends a %s expense with the exact decimal and no card, and says which balance it reduces', async (method, paymentMethodId, balance) => {
    const { onSubmit } = await mount()
    await fill('0,10', method)
    expect(screen.getByText(balance)).toBeTruthy()
    await submit()
    expect(onSubmit).toHaveBeenCalledWith({
      amount: '0.10',
      date: '2026-11-18',
      description: null,
      categoryId: 'c-market',
      subcategoryId: null,
      paymentMethodId,
      creditCardId: null,
    })
  })

  it('requires the card of a credit purchase before calling the API, and sends it', async () => {
    const { onSubmit, onInvalid } = await mount()
    await fill('120', 'Crédito')
    expect(screen.getByText('Entra na fatura do cartão escolhido.')).toBeTruthy()
    await submit()
    expect(onInvalid).toHaveBeenCalledWith(MISSING_CARD)
    expect(onSubmit).not.toHaveBeenCalled()

    await fireEvent.press(screen.getByRole('radio', { name: 'Gold' }))
    await submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodId: 'p-credit', creditCardId: 'card-gold' }))
  })

  it('drops a card chosen before switching away from credit, because the API refuses it', async () => {
    const { onSubmit } = await mount()
    await fill('120', 'Crédito')
    await fireEvent.press(screen.getByRole('radio', { name: 'Gold' }))
    await fireEvent.press(screen.getByRole('radio', { name: 'Pix' }))
    expect(screen.queryByRole('radio', { name: 'Gold' })).toBeNull()
    await submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodId: 'p-pix', creditCardId: null }))
  })

  it('offers only active methods and cards to a new expense', async () => {
    await mount()
    expect(screen.queryByRole('radio', { name: 'Débito antigo (inativa)' })).toBeNull()
    await fireEvent.press(screen.getByRole('radio', { name: 'Crédito' }))
    expect(screen.queryByRole('radio', { name: 'Antigo (inativo)' })).toBeNull()
  })

  it('keeps the inactive method and card an edited expense already has', () => {
    const expense = { paymentMethodId: 'p-old', creditCardId: 'card-old' } as Expense
    const { paymentMethods, creditCards } = selectableOptions(OPTIONS, expense)
    expect(paymentMethods.map((method) => method.id)).toContain('p-old')
    expect(creditCards.map((card) => card.id)).toContain('card-old')
  })

  it('checks amount, date and category before calling the API', async () => {
    const { onSubmit, onInvalid } = await mount()
    await submit()
    expect(onInvalid).toHaveBeenLastCalledWith('Informe o valor.')
    await fireEvent.changeText(screen.getByLabelText('Valor (R$)'), '10')
    await fireEvent.changeText(screen.getByLabelText('Data (DD/MM/AAAA)'), '30/02/2026')
    await submit()
    expect(onInvalid).toHaveBeenLastCalledWith('Informe a data no formato DD/MM/AAAA.')
    await fireEvent.changeText(screen.getByLabelText('Data (DD/MM/AAAA)'), '17/11/2026')
    await submit()
    expect(onInvalid).toHaveBeenLastCalledWith(MISSING_CATEGORY)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('hides date, description and subcategory in the quick entry, and dates it today', async () => {
    const { onSubmit } = await mount({ compact: true })
    expect(screen.queryByLabelText('Data (DD/MM/AAAA)')).toBeNull()
    expect(screen.queryByLabelText('Descrição (opcional)')).toBeNull()
    await fill('35', 'Pix')
    expect(screen.queryByRole('radio', { name: 'Hortifrúti' })).toBeNull()
    await submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: '35.00', date: '2026-11-18' }))
  })

  it('reads the categories of expenses, the payment methods and the cards', async () => {
    const catalogApi = {
      listCategories: jest.fn(async () => ({ items: [MARKET] })),
      listPaymentMethods: jest.fn(async () => ({ items: [PIX] })),
    }
    const expenseApi = { listCreditCards: jest.fn(async () => ({ items: [GOLD] })) }
    await expect(loadExpenseOptions(catalogApi, expenseApi)).resolves.toEqual({ categories: [MARKET], paymentMethods: [PIX], creditCards: [GOLD] })
    expect(catalogApi.listCategories).toHaveBeenCalledWith('expense')
  })

  describe('when the description reads like a card statement payment', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    const describeAs = (description: string) => fireEvent.changeText(screen.getByLabelText('Descrição (opcional)'), description)
    // Lets the description rest long enough to be checked, then lets the answer arrive.
    const rest = () => act(async () => { jest.advanceTimersByTime(DESCRIPTION_CHECK_DELAY_MS) })

    it('warns once the description rests, and offers to register the statement payment instead', async () => {
      const checkDescription = jest.fn(async () => true)
      const onOpenCardPayment = jest.fn()
      await mount({ checkDescription, onOpenCardPayment })
      await describeAs('  Pagamento fatura Nubank ')
      await act(async () => { jest.advanceTimersByTime(DESCRIPTION_CHECK_DELAY_MS - 1) })
      expect(checkDescription).not.toHaveBeenCalled()
      await act(async () => { jest.advanceTimersByTime(1) })
      expect(checkDescription).toHaveBeenCalledWith('Pagamento fatura Nubank')
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()

      await fireEvent.press(screen.getByRole('link', { name: CARD_PAYMENT_SHORTCUT }))
      expect(onOpenCardPayment).toHaveBeenCalledTimes(1)
    })

    it('asks only about the last description typed', async () => {
      const checkDescription = jest.fn(async () => true)
      await mount({ checkDescription, onOpenCardPayment: jest.fn() })
      await describeAs('Pag')
      await describeAs('Pagamento')
      await describeAs('Pagamento fatura')
      await rest()
      expect(checkDescription).toHaveBeenCalledTimes(1)
      expect(checkDescription).toHaveBeenCalledWith('Pagamento fatura')
    })

    it.each([
      ['the API says it does not', jest.fn(async () => false), 'Mercado'],
      ['the check fails', jest.fn(async () => { throw new Error('offline') }), 'Pagamento fatura Nubank'],
    ])('says nothing when %s', async (_case, checkDescription, description) => {
      const { onInvalid } = await mount({ checkDescription, onOpenCardPayment: jest.fn() })
      await describeAs(description)
      await rest()
      expect(checkDescription).toHaveBeenCalledWith(description)
      expect(screen.queryByText(CARD_PAYMENT_WARNING)).toBeNull()
      expect(screen.queryByRole('link', { name: CARD_PAYMENT_SHORTCUT })).toBeNull()
      expect(onInvalid).not.toHaveBeenCalled()
    })

    it('does not ask about a blank description, and drops the warning when it is cleared', async () => {
      const checkDescription = jest.fn(async () => true)
      await mount({ checkDescription, onOpenCardPayment: jest.fn() })
      await describeAs('   ')
      await rest()
      expect(checkDescription).not.toHaveBeenCalled()

      await describeAs('pgto fatura')
      await rest()
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
      await describeAs('')
      await rest()
      expect(screen.queryByText(CARD_PAYMENT_WARNING)).toBeNull()
      expect(checkDescription).toHaveBeenCalledTimes(1)
    })

    it('ignores the late answer about an earlier description', async () => {
      const answers: Record<string, (looksLikeCardPayment: boolean) => void> = {}
      const checkDescription = jest.fn((description: string) => new Promise<boolean>((resolve) => { answers[description] = resolve }))
      await mount({ checkDescription, onOpenCardPayment: jest.fn() })
      await describeAs('Mercado')
      await rest()
      await describeAs('Pagamento fatura')
      await rest()
      await act(async () => { answers['Pagamento fatura']?.(true) })
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
      await act(async () => { answers.Mercado?.(false) })
      expect(checkDescription).toHaveBeenCalledTimes(2)
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
    })

    it('still saves the expense with its description when the person keeps it', async () => {
      const { onSubmit } = await mount({ checkDescription: jest.fn(async () => true), onOpenCardPayment: jest.fn() })
      await fill('1200', 'Pix')
      await describeAs('Pagamento fatura Nubank')
      await rest()
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
      await submit()
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: '1200.00', description: 'Pagamento fatura Nubank' }))
    })

    it('warns without the shortcut when there is nowhere to go', async () => {
      await mount({ checkDescription: jest.fn(async () => true) })
      // The API also knows the wallet's card nicknames; the form only shows its answer.
      await describeAs('Pagamento Nubank')
      await rest()
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
      expect(screen.queryByRole('link', { name: CARD_PAYMENT_SHORTCUT })).toBeNull()
    })

    it('checks the description an edited expense already has', async () => {
      const checkDescription = jest.fn(async () => true)
      await mount({ checkDescription, expense: { amount: '10.00', date: '2026-11-10', description: 'Pagamento fatura', categoryId: 'c-market' } as Expense })
      await rest()
      expect(checkDescription).toHaveBeenCalledWith('Pagamento fatura')
      expect(screen.getByText(CARD_PAYMENT_WARNING)).toBeTruthy()
    })

    it('never asks in the quick entry, which has no description', async () => {
      const checkDescription = jest.fn(async () => true)
      await mount({ compact: true, checkDescription, onOpenCardPayment: jest.fn() })
      await rest()
      expect(checkDescription).not.toHaveBeenCalled()
    })
  })
})
