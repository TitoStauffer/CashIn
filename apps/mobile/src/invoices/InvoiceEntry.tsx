import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import type { Expense, ExpenseApi, ExpenseItem } from '../expenses/expenseApi'
import type { ExpenseOptions } from '../expenses/ExpenseForm'
import { formatAmount } from '../money/amount'
import { formatDate } from '../period/period'
import { ChoiceChips } from '../ui/ChoiceChips'
import { FormMessage, formStyles, LinkButton, PrimaryButton, TextField } from '../ui/Form'
import { colors, spacing, typography } from '../ui/theme'
import { messageOf } from '../ui/useActionRunner'
import type { InvoiceLookup, InvoiceLookupApi } from './invoiceLookupApi'
import { QrScanner, type QrScannerProps } from './QrScanner'

/** How often a pending consultation is asked again. The provider usually answers in a few seconds. */
export const POLL_INTERVAL_MS = 2000
export const ALREADY_ENTERED = 'Esta nota fiscal já foi lançada nesta carteira.'
export const READING = 'Lendo a nota fiscal. Isso costuma levar alguns segundos.'
const MISSING_LINK = 'Cole o link do QR code da nota fiscal.'
const MISSING_CATEGORY = 'Escolha a categoria da despesa.'
const MISSING_CARD = 'Selecione o cartão de crédito da compra.'
const UNREADABLE = 'Não foi possível ler esta nota fiscal. Lance a despesa manualmente.'

type Phase =
  | { kind: 'scan' }
  | { kind: 'paste' }
  | { kind: 'sending' }
  | { kind: 'pending'; lookupId: string }
  | { kind: 'ready'; lookup: InvoiceLookup }
  | { kind: 'ended'; message: string }

function formatQuantity(item: ExpenseItem) {
  const trimmed = item.quantity.includes('.') ? item.quantity.replace(/0+$/, '').replace(/\.$/, '') : item.quantity
  const quantity = trimmed.replace('.', ',')
  return item.unit ? `${quantity} ${item.unit}` : quantity
}

/** The invoice's items, read only: they come from the tax authority. */
export function InvoiceItems({ items }: { items: ExpenseItem[] }) {
  return (
    <View style={styles.items}>
      {items.map((item, index) => (
        <View key={index} style={styles.item} accessible accessibilityLabel={`${item.description}, ${formatQuantity(item)}, ${formatAmount(item.totalAmount)}`}>
          <Text style={styles.itemName}>{item.description}</Text>
          <Text style={styles.itemDetail}>{formatQuantity(item)} · {formatAmount(item.totalAmount)}</Text>
        </View>
      ))}
    </View>
  )
}

/**
 * Entering an expense from the QR code of an NFC-e (DEV-172): the camera reads the code (or the person pastes
 * the link), the API reads the invoice in the background, and nothing is entered until the person confirms the
 * draft. The states and the review are the Web's (DEV-171), and every rule stays in the API. The parent mounts
 * one entry per wallet, so a consultation, and the outcome of its confirmation, never reach another wallet.
 */
export function InvoiceEntry({
  invoiceLookupApi,
  expenseApi,
  options,
  onConfirmed,
  onManualEntry,
  onCancel,
  onOpenExisting,
  pollIntervalMs = POLL_INTERVAL_MS,
  Scanner = QrScanner,
}: {
  invoiceLookupApi: InvoiceLookupApi
  expenseApi: ExpenseApi
  options: ExpenseOptions
  onConfirmed(expense: Expense): void
  onManualEntry(): void
  onCancel(): void
  /** Shows the expense already entered from this invoice. */
  onOpenExisting(expenseId: string, date: string): void
  pollIntervalMs?: number
  Scanner?: ComponentType<QrScannerProps>
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'scan' })
  const [link, setLink] = useState('')
  const [sendError, setSendError] = useState<string | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [creditCardId, setCreditCardId] = useState('')
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  // Set by a 409 on confirmation: the invoice was entered meanwhile, even if re-reading the consultation failed.
  const [enteredMeanwhile, setEnteredMeanwhile] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const settle = useCallback((lookup: InvoiceLookup) => {
    if (lookup.status === 'pending') {
      setPhase({ kind: 'pending', lookupId: lookup.id })
    } else if (lookup.status === 'ready' && lookup.draft) {
      const suggested = options.categories.some((category) => category.id === lookup.suggestedCategoryId) ? lookup.suggestedCategoryId! : ''
      setCategoryId(suggested || options.categories[0]?.id || '')
      setPhase({ kind: 'ready', lookup })
    } else {
      setPhase({ kind: 'ended', message: lookup.message || UNREADABLE })
    }
  }, [options.categories])

  const pendingId = phase.kind === 'pending' ? phase.lookupId : null
  useEffect(() => {
    if (!pendingId) return
    let current = true
    const timer = setTimeout(() => {
      invoiceLookupApi.get(pendingId)
        .then((lookup) => { if (current) settle(lookup) })
        .catch((error: unknown) => {
          if (current) setPhase({ kind: 'ended', message: messageOf(error, 'Não foi possível acompanhar a leitura da nota. Tente novamente.') })
        })
    }, pollIntervalMs)
    return () => {
      current = false
      clearTimeout(timer)
    }
    // A new `phase` object for the same lookup (another pending answer) schedules the next poll.
  }, [pendingId, phase, pollIntervalMs, invoiceLookupApi, settle])

  async function send(qrCode: string) {
    const content = qrCode.trim()
    if (!content) {
      setSendError(MISSING_LINK)
      return
    }
    setSendError(null)
    const previous = phase.kind === 'scan' ? 'scan' : 'paste'
    setPhase({ kind: 'sending' })
    try {
      const lookup = await invoiceLookupApi.create(content)
      if (mounted.current) settle(lookup)
    } catch (error) {
      if (!mounted.current) return
      const message = messageOf(error, UNREADABLE)
      // A refused link stays in its field to be fixed; a refused scan ends with the way out.
      if (previous === 'paste') {
        setSendError(message)
        setPhase({ kind: 'paste' })
      } else {
        setPhase({ kind: 'ended', message })
      }
    }
  }

  const lookup = phase.kind === 'ready' ? phase.lookup : null
  const existingExpenseId = lookup?.existingExpenseId ?? null
  const blocked = !!existingExpenseId || enteredMeanwhile
  const method = options.paymentMethods.find((item) => item.id === paymentMethodId)
  const isCredit = method?.nature === 'credit_card'

  async function confirm() {
    if (!lookup?.draft || blocked) return
    if (!categoryId) {
      setReviewError(MISSING_CATEGORY)
      return
    }
    if (isCredit && !creditCardId) {
      setReviewError(MISSING_CARD)
      return
    }
    const { draft } = lookup
    setReviewError(null)
    setConfirming(true)
    try {
      const expense = await expenseApi.create({
        amount: draft.totalAmount,
        date: draft.issuedOn,
        description: draft.establishmentName.slice(0, 500),
        categoryId,
        subcategoryId: null,
        paymentMethodId: paymentMethodId || null,
        creditCardId: isCredit ? creditCardId : null,
        invoiceAccessKey: draft.invoiceAccessKey,
        items: draft.items,
      })
      if (mounted.current) onConfirmed(expense)
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof Error && 'status' in error && error.status === 409) {
        // Entered meanwhile (another device or person): read the consultation again for the existing expense.
        setEnteredMeanwhile(true)
        const again = await invoiceLookupApi.get(lookup.id).catch(() => null)
        if (mounted.current) setPhase({ kind: 'ready', lookup: { ...lookup, existingExpenseId: again?.existingExpenseId ?? null } })
        setReviewError(ALREADY_ENTERED)
      } else {
        setReviewError(messageOf(error, 'Não foi possível lançar a despesa. Tente novamente.'))
      }
    } finally {
      if (mounted.current) setConfirming(false)
    }
  }

  return (
    <View style={styles.entry}>
      <Text style={styles.title} accessibilityRole="header">Escanear nota fiscal</Text>

      {phase.kind === 'scan' ? (
        <>
          <Scanner onScanned={(data) => void send(data)} onPasteInstead={() => setPhase({ kind: 'paste' })} />
          <LinkButton label="Lançar manualmente" onPress={onManualEntry} />
          <LinkButton label="Cancelar" onPress={onCancel} />
        </>
      ) : null}

      {phase.kind === 'paste' ? (
        <>
          <TextField label="Link do QR code" value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} maxLength={2000} />
          {sendError ? <FormMessage tone="error" message={sendError} /> : null}
          <PrimaryButton label="Ler nota fiscal" onPress={() => void send(link)} />
          <LinkButton label="Usar a câmera" onPress={() => { setSendError(null); setPhase({ kind: 'scan' }) }} />
          <LinkButton label="Lançar manualmente" onPress={onManualEntry} />
          <LinkButton label="Cancelar" onPress={onCancel} />
        </>
      ) : null}

      {phase.kind === 'sending' || phase.kind === 'pending' ? (
        <>
          <Text style={formStyles.body} accessibilityLiveRegion="polite">{phase.kind === 'sending' ? 'Enviando a nota fiscal.' : READING}</Text>
          <LinkButton label="Cancelar" onPress={onCancel} />
        </>
      ) : null}

      {phase.kind === 'ended' ? (
        <>
          <FormMessage tone="error" message={phase.message} />
          <PrimaryButton label="Lançar manualmente" onPress={onManualEntry} />
          <LinkButton label="Tentar outra nota" onPress={() => { setLink(''); setPhase({ kind: 'scan' }) }} />
          <LinkButton label="Cancelar" onPress={onCancel} />
        </>
      ) : null}

      {lookup?.draft ? (
        <>
          <Text style={styles.subtitle} accessibilityRole="header">Revise a despesa</Text>
          {existingExpenseId || enteredMeanwhile ? (
            <>
              <FormMessage tone="info" message={ALREADY_ENTERED} />
              {existingExpenseId ? <LinkButton label="Ver despesa lançada" onPress={() => onOpenExisting(existingExpenseId, lookup.draft!.issuedOn)} /> : null}
            </>
          ) : null}
          <Text style={formStyles.body}>{lookup.draft.establishmentName}</Text>
          <Text style={styles.detail}>{formatDate(lookup.draft.issuedOn)} · {formatAmount(lookup.draft.totalAmount)}</Text>
          <Text style={styles.detail}>Categoria</Text>
          <ChoiceChips
            options={options.categories.map((item) => ({ value: item.id, label: item.name }))}
            value={categoryId}
            onChange={setCategoryId}
          />
          {lookup.suggestedCategoryId && lookup.suggestedCategoryId === categoryId ? (
            <Text style={styles.detail}>Sugerida pela última despesa neste estabelecimento.</Text>
          ) : null}
          <Text style={styles.detail}>Forma de pagamento</Text>
          <ChoiceChips
            options={[
              { value: '', label: 'Sem forma de pagamento' },
              ...options.paymentMethods.filter((item) => item.isActive).map((item) => ({ value: item.id, label: item.name })),
            ]}
            value={paymentMethodId}
            onChange={(value) => {
              setPaymentMethodId(value)
              setCreditCardId('')
            }}
          />
          {isCredit ? (
            <>
              <Text style={styles.detail}>Cartão de crédito</Text>
              <ChoiceChips
                options={options.creditCards.filter((card) => card.isActive).map((card) => ({ value: card.id, label: card.nickname }))}
                value={creditCardId}
                onChange={setCreditCardId}
              />
            </>
          ) : null}
          <Text style={styles.detail}>{lookup.draft.items.length === 1 ? '1 item na nota' : `${lookup.draft.items.length} itens na nota`}</Text>
          <InvoiceItems items={lookup.draft.items} />
          {reviewError ? <FormMessage tone="error" message={reviewError} /> : null}
          {blocked ? null : <PrimaryButton label="Lançar despesa" onPress={() => void confirm()} busy={confirming} />}
          <LinkButton label="Cancelar" onPress={onCancel} />
        </>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  entry: { gap: spacing.xs },
  title: { fontSize: typography.body, fontWeight: '600', color: colors.text },
  subtitle: { fontSize: typography.body, fontWeight: '600', color: colors.text, marginTop: spacing.sm },
  detail: { fontSize: typography.caption, color: colors.textMuted },
  items: { gap: spacing.xs },
  item: { borderBottomWidth: 1, borderBottomColor: colors.border, paddingVertical: spacing.xs },
  itemName: { fontSize: typography.body, color: colors.text },
  itemDetail: { fontSize: typography.caption, color: colors.textMuted },
})
