import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Category } from '../categories/categoriesApi'
import type { CreditCard } from '../creditCards/creditCardsApi'
import type { Expense, ExpenseItem } from '../expenses/expensesApi'
import { expensesApi } from '../expenses/expensesApi'
import { getApiErrorFeedback } from '../feedback/apiErrorFeedback'
import { formatBrazilianCurrency } from '../money/currency'
import { getPaymentMethodNatureLabel } from '../paymentMethods/paymentMethodsApi'
import type { PaymentMethod } from '../paymentMethods/paymentMethodsApi'
import { recordLink } from '../period/recordLinks'
import type { InvoiceLookup } from './invoiceLookupsApi'
import { invoiceLookupsApi } from './invoiceLookupsApi'

/** How often a pending consultation is asked again. The provider usually answers in a few seconds. */
const DEFAULT_POLL_INTERVAL_MS = 2000

const ALREADY_ENTERED_MESSAGE = 'Esta nota fiscal já foi lançada nesta carteira.'

type Phase =
  | { kind: 'input' }
  | { kind: 'sending' }
  | { kind: 'pending'; lookupId: string }
  | { kind: 'ready'; lookup: InvoiceLookup }
  | { kind: 'ended'; message: string }

type InvoiceEntryProps = {
  categories: Category[]
  paymentMethods: PaymentMethod[]
  creditCards: CreditCard[]
  onConfirmed: (expense: Expense) => void
  onManualEntry: () => void
  onCancel: () => void
  pollIntervalMs?: number
}

/** The API's own message for the statuses that carry one in Portuguese; anything else gets the shared feedback. */
function lookupErrorMessage(error: unknown, fallback: string) {
  const status = error instanceof Error && 'status' in error ? Number(error.status) : undefined
  if (error instanceof Error && error.message && (status === 400 || status === 429 || status === 503)) return error.message
  return getApiErrorFeedback(error, fallback, {
    404: 'Esta consulta expirou ou não pertence à carteira selecionada. Cole o link da nota novamente.',
  })
}

function formatDate(date: string) {
  const [year, month, day] = date.split('-')
  return `${day}/${month}/${year}`
}

function formatQuantity(item: ExpenseItem) {
  const trimmed = item.quantity.includes('.') ? item.quantity.replace(/0+$/, '').replace(/\.$/, '') : item.quantity
  const quantity = trimmed.replace('.', ',')
  return item.unit ? `${quantity} ${item.unit}` : quantity
}

/**
 * Entering an expense from the QR code of an NFC-e (DEV-171): the person pastes the link, the API reads the
 * invoice in the background, and nothing is entered until the person confirms the draft. The parent remounts
 * this component when the wallet changes, so a consultation never outlives the wallet it was made in.
 */
export function InvoiceEntry({ categories, paymentMethods, creditCards, onConfirmed, onManualEntry, onCancel, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS }: InvoiceEntryProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'input' })
  const [qrCode, setQrCode] = useState('')
  const [inputError, setInputError] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [creditCardId, setCreditCardId] = useState('')
  const [reviewError, setReviewError] = useState('')
  const [isConfirming, setIsConfirming] = useState(false)
  // The shortcut to the expense already entered, kept with the expense it points to, so a link fetched for an
  // earlier answer never shows for another one.
  // Set by a 409 on confirmation: the invoice was entered meanwhile, even if re-reading the consultation failed.
  const [enteredMeanwhile, setEnteredMeanwhile] = useState(false)
  const [existingLink, setExistingLink] = useState<{ expenseId: string; href: string } | null>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  // The parent unmounts this component when the wallet changes. A confirmation that ends after that belongs to
  // the wallet it started in, so its outcome is not reported to the screen of the new one.
  const isMountedRef = useRef(true)
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])
  const pendingLookupId = phase.kind === 'pending' ? phase.lookupId : null
  const readyLookup = phase.kind === 'ready' ? phase.lookup : null
  const existingExpenseId = readyLookup?.existingExpenseId ?? null
  const existingHref = existingLink && existingLink.expenseId === existingExpenseId ? existingLink.href : null

  const settle = useCallback((lookup: InvoiceLookup) => {
    if (lookup.status === 'pending') {
      setPhase({ kind: 'pending', lookupId: lookup.id })
    } else if (lookup.status === 'ready' && lookup.draft) {
      const suggested = categories.some((category) => category.id === lookup.suggestedCategoryId) ? lookup.suggestedCategoryId! : ''
      setCategoryId(suggested || categories[0]?.id || '')
      setPhase({ kind: 'ready', lookup })
    } else {
      setPhase({ kind: 'ended', message: lookup.message || 'Não foi possível ler esta nota fiscal. Lance a despesa manualmente.' })
    }
  }, [categories])

  useEffect(() => {
    if (!pendingLookupId) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      invoiceLookupsApi.get(pendingLookupId, controller.signal)
        .then((lookup) => {
          if (!controller.signal.aborted) settle(lookup)
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
          setPhase({ kind: 'ended', message: lookupErrorMessage(error, 'Não foi possível acompanhar a leitura da nota. Verifique sua conexão e tente novamente.') })
        })
    }, pollIntervalMs)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // A new `phase` object for the same lookup (another pending answer) schedules the next poll.
  }, [pendingLookupId, phase, pollIntervalMs, settle])

  // Focus moves to the review once per consultation: a later update of the same draft, such as the
  // conflict on confirmation, leaves the focus where the person is.
  const readyLookupId = readyLookup?.id ?? null
  useEffect(() => {
    if (readyLookupId) reviewHeadingRef.current?.focus()
  }, [readyLookupId])

  // The shortcut to the expense already entered opens it in its own month, so it needs the expense's date.
  useEffect(() => {
    if (!existingExpenseId) return
    const controller = new AbortController()
    expensesApi.get(existingExpenseId, controller.signal)
      .then((expense) => {
        if (!controller.signal.aborted) setExistingLink({ expenseId: existingExpenseId, href: recordLink('/expenses', expense.date.slice(0, 7), { expenseId: expense.id }) })
      })
      // Without the date the notice stays, only without the shortcut.
      .catch(() => {})
    return () => controller.abort()
  }, [existingExpenseId])

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = qrCode.trim()
    if (!content) {
      setInputError('Cole o link do QR code da nota fiscal.')
      return
    }
    setInputError('')
    setPhase({ kind: 'sending' })
    try {
      settle(await invoiceLookupsApi.create(content))
    } catch (error) {
      setPhase({ kind: 'input' })
      setInputError(lookupErrorMessage(error, 'Não foi possível enviar a nota fiscal. Verifique sua conexão e tente novamente.'))
    }
  }

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!readyLookup?.draft || existingExpenseId || enteredMeanwhile) return
    if (!categoryId) {
      setReviewError('Selecione a categoria da despesa.')
      return
    }
    const method = paymentMethods.find((item) => item.id === paymentMethodId)
    if (method?.nature === 'credit_card' && !creditCardId) {
      setReviewError('Selecione o cartão de crédito usado nesta despesa.')
      return
    }
    const { draft } = readyLookup
    setReviewError('')
    setIsConfirming(true)
    try {
      const expense = await expensesApi.create({
        amount: draft.totalAmount,
        date: draft.issuedOn,
        description: draft.establishmentName.slice(0, 500),
        categoryId,
        subcategoryId: null,
        paymentMethodId: paymentMethodId || null,
        ...(method?.nature === 'credit_card' ? { creditCardId } : {}),
        invoiceAccessKey: draft.invoiceAccessKey,
        items: draft.items,
      })
      if (isMountedRef.current) onConfirmed(expense)
    } catch (error) {
      const status = error instanceof Error && 'status' in error ? Number(error.status) : undefined
      if (status === 409) {
        // Entered meanwhile (another tab or person): read the consultation again for the existing expense.
        setEnteredMeanwhile(true)
        const lookup = await invoiceLookupsApi.get(readyLookup.id).catch(() => null)
        setPhase({ kind: 'ready', lookup: { ...readyLookup, existingExpenseId: lookup?.existingExpenseId ?? null } })
        setReviewError(ALREADY_ENTERED_MESSAGE)
      } else {
        setReviewError(getApiErrorFeedback(error, 'Não foi possível lançar a despesa. Verifique sua conexão e tente novamente.'))
      }
    } finally {
      setIsConfirming(false)
    }
  }

  const statusText = {
    input: '',
    sending: 'Enviando a nota fiscal.',
    pending: 'Lendo a nota fiscal. Isso costuma levar alguns segundos.',
    ready: 'Nota fiscal lida. Revise os dados antes de lançar.',
    ended: '',
  }[phase.kind]
  const activePaymentMethods = paymentMethods.filter((method) => method.isActive)
  const selectedMethod = paymentMethods.find((method) => method.id === paymentMethodId)

  return (
    <section className="expense-editor invoice-entry" aria-labelledby="invoice-entry-title">
      <div className="expense-editor__heading">
        <h2 id="invoice-entry-title">Lançar pela nota fiscal</h2>
        <p>Cole o link do QR code da nota fiscal de consumidor (NFC-e). Nada é lançado antes de você confirmar.</p>
      </div>

      <p className="invoice-entry__status" role="status" aria-live="polite">{statusText}</p>

      {(phase.kind === 'input' || phase.kind === 'sending') && (
        <form onSubmit={handleSend} noValidate>
          <div className="expense-field expense-field--wide">
            <label htmlFor="invoice-qr-code">Link do QR code *</label>
            <input
              id="invoice-qr-code"
              type="text"
              maxLength={2000}
              autoComplete="off"
              value={qrCode}
              onChange={(event) => setQrCode(event.target.value)}
              placeholder="https://www.nfce.fazenda.sp.gov.br/qrcode?p=..."
              aria-invalid={inputError !== ''}
              aria-describedby={inputError ? 'invoice-qr-code-error' : undefined}
              disabled={phase.kind === 'sending'}
            />
            {inputError && <small id="invoice-qr-code-error" role="alert">{inputError}</small>}
          </div>
          <div className="expense-editor__actions">
            <button className="expenses-secondary-button" type="button" onClick={onCancel} disabled={phase.kind === 'sending'}>Cancelar</button>
            <button className="expenses-secondary-button" type="button" onClick={onManualEntry} disabled={phase.kind === 'sending'}>Lançar manualmente</button>
            <button className="expenses-primary-button" type="submit" disabled={phase.kind === 'sending'}>{phase.kind === 'sending' ? 'Enviando…' : 'Ler nota fiscal'}</button>
          </div>
        </form>
      )}

      {phase.kind === 'pending' && (
        <div className="expenses-loading">
          <span className="expenses-spinner" aria-hidden="true" />Lendo a nota fiscal…
          <div className="expense-editor__actions">
            <button className="expenses-secondary-button" type="button" onClick={onCancel}>Cancelar</button>
          </div>
        </div>
      )}

      {phase.kind === 'ended' && (
        <div className="invoice-entry__ended" role="alert">
          <p>{phase.message}</p>
          <div className="expense-editor__actions">
            <button className="expenses-secondary-button" type="button" onClick={onCancel}>Cancelar</button>
            <button className="expenses-secondary-button" type="button" onClick={() => { setPhase({ kind: 'input' }); setQrCode('') }}>Tentar outra nota</button>
            <button className="expenses-primary-button" type="button" onClick={onManualEntry}>Lançar manualmente</button>
          </div>
        </div>
      )}

      {readyLookup?.draft && (
        <form onSubmit={handleConfirm} aria-labelledby="invoice-review-title">
          <h3 id="invoice-review-title" ref={reviewHeadingRef} tabIndex={-1}>Revise a despesa</h3>
          {existingExpenseId && (
            <p className="expense-field-notice" role="note">
              {ALREADY_ENTERED_MESSAGE} {existingHref && <a href={existingHref}>Ver despesa lançada</a>}
            </p>
          )}
          <dl className="invoice-entry__summary">
            <div><dt>Estabelecimento</dt><dd>{readyLookup.draft.establishmentName}</dd></div>
            <div><dt>Data</dt><dd>{formatDate(readyLookup.draft.issuedOn)}</dd></div>
            <div><dt>Total</dt><dd>{formatBrazilianCurrency(readyLookup.draft.totalAmount)}</dd></div>
          </dl>
          <div className="expense-editor__grid">
            <div className="expense-field">
              <label htmlFor="invoice-category">Categoria *</label>
              <select id="invoice-category" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} required disabled={!!existingExpenseId}>
                <option value="" disabled>Selecione uma categoria</option>
                {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select>
              {readyLookup.suggestedCategoryId === categoryId && categoryId && <small>Sugerida pela última despesa neste estabelecimento.</small>}
            </div>
            <div className="expense-field">
              <label htmlFor="invoice-payment-method">Forma de pagamento <span>(opcional)</span></label>
              <select
                id="invoice-payment-method"
                value={paymentMethodId}
                onChange={(event) => {
                  const method = paymentMethods.find((item) => item.id === event.target.value)
                  setPaymentMethodId(event.target.value)
                  if (method?.nature !== 'credit_card') setCreditCardId('')
                }}
                disabled={!!existingExpenseId}
              >
                <option value="">Não informada</option>
                {activePaymentMethods.map((method) => (
                  <option key={method.id} value={method.id}>{method.name} · {getPaymentMethodNatureLabel(method.nature)}</option>
                ))}
              </select>
            </div>
            {selectedMethod?.nature === 'credit_card' && (
              <div className="expense-field">
                <label htmlFor="invoice-credit-card">Cartão de crédito *</label>
                <select id="invoice-credit-card" value={creditCardId} onChange={(event) => setCreditCardId(event.target.value)} required>
                  <option value="">Selecione um cartão</option>
                  {creditCards.filter((card) => card.isActive).map((card) => <option key={card.id} value={card.id}>{card.nickname}</option>)}
                </select>
              </div>
            )}
          </div>
          <h4 id="invoice-items-title">{readyLookup.draft.items.length === 1 ? '1 item na nota' : `${readyLookup.draft.items.length} itens na nota`}</h4>
          <InvoiceItemList items={readyLookup.draft.items} labelledBy="invoice-items-title" />
          {reviewError && <p className="expenses-alert expenses-alert--error" role="alert">{reviewError}</p>}
          <div className="expense-editor__actions">
            <button className="expenses-secondary-button" type="button" onClick={onCancel} disabled={isConfirming}>Cancelar</button>
            <button className="expenses-primary-button" type="submit" disabled={isConfirming || !!existingExpenseId || enteredMeanwhile}>{isConfirming ? 'Lançando…' : 'Lançar despesa'}</button>
          </div>
        </form>
      )}
    </section>
  )
}

/** The invoice's items, read only: they come from the tax authority, so the person reviews them but does not edit them. */
export function InvoiceItemList({ items, labelledBy }: { items: ExpenseItem[]; labelledBy: string }) {
  return (
    <ul className="invoice-items" aria-labelledby={labelledBy}>
      {items.map((item, index) => (
        <li key={index}>
          <span>{item.description}</span>
          <span className="invoice-items__quantity">{formatQuantity(item)}</span>
          <strong>{formatBrazilianCurrency(item.totalAmount)}</strong>
        </li>
      ))}
    </ul>
  )
}
