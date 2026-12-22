import { useCallback, useEffect, useState } from 'react'
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native'

import type { CatalogApi } from '../catalog/catalogApi'
import type { Expense, ExpenseApi, ExpenseItem } from '../expenses/expenseApi'
import { ExpenseForm, loadExpenseOptions, type ExpenseOptions } from '../expenses/ExpenseForm'
import { InvoiceEntry, InvoiceItems } from '../invoices/InvoiceEntry'
import type { InvoiceLookupApi } from '../invoices/invoiceLookupApi'
import { formatAmount } from '../money/amount'
import { formatDate, monthOf, monthRange, todayIso } from '../period/period'
import { FormMessage, formStyles, LinkButton, PrimaryButton } from '../ui/Form'
import { MonthSelector } from '../ui/MonthSelector'
import { ErrorState, LoadingState } from '../ui/StateViews'
import { colors, spacing, typography } from '../ui/theme'
import { messageOf, useActionRunner } from '../ui/useActionRunner'

const LOAD_FAILED = 'Não foi possível carregar as despesas. Tente novamente.'
export const ENTERED_FROM_INVOICE = 'Despesa registrada a partir da nota fiscal.'
export const ITEMS_FAILED = 'Não foi possível carregar os itens da nota. Verifique sua conexão e tente novamente.'
const ITEMS_GONE = 'Esta despesa não existe mais.'

type Loaded = { key: string; expenses: Expense[]; options: ExpenseOptions }
/** `null` closes the form; `{ expense: null }` is a new expense. */
type Editing = { expense: Expense | null } | null
/** The expense whose invoice items are open, in the wallet and month (`key`) it was opened in. */
type OpenItems = { key: string; expenseId: string } | null
type ItemsRead = { expenseId: string; items: ExpenseItem[] } | { expenseId: string; error: string }

/** How an expense is named in its actions: amount, date and category, so two expenses of one day differ. */
export function expenseName(expense: Expense): string {
  return `despesa de ${formatAmount(expense.amount)} em ${formatDate(expense.date)} (${expense.categoryName})`
}

function paymentLine(expense: Expense): string {
  if (!expense.paymentMethodName) return 'Sem forma de pagamento'
  return expense.creditCardName ? `${expense.paymentMethodName} · ${expense.creditCardName}` : expense.paymentMethodName
}

/**
 * The expenses of the active wallet in one month. The list and what the form offers belong to a wallet
 * and a month: when either changes, the old list leaves the screen before the new one is read, and the
 * open form is dropped. Every refusal of the API (a paid statement, a card on a non-credit purchase) is
 * shown as its message.
 */
export function ExpensesScreen({
  walletId,
  expenseApi,
  catalogApi,
  invoiceLookupApi,
  now = new Date(),
  onOpenCardPayment,
}: {
  walletId: string
  expenseApi: ExpenseApi
  catalogApi: CatalogApi
  /** Entering an expense from an NFC-e QR code (DEV-172); without it the screen offers only the form. */
  invoiceLookupApi?: InvoiceLookupApi
  now?: Date
  /** Opens where a card statement payment is registered, offered when a description reads like one. */
  onOpenCardPayment?: () => void
}) {
  const [month, setMonth] = useState(() => monthOf(now))
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [editing, setEditing] = useState<Editing>(null)
  const [scanning, setScanning] = useState(false)
  const [openItems, setOpenItemsState] = useState<OpenItems>(null)
  const [itemsRead, setItemsRead] = useState<ItemsRead | null>(null)
  // Opening or closing the items drops the last read, so an old error never stands for the new read.
  const setOpenItems = (next: OpenItems) => {
    setItemsRead(null)
    setOpenItemsState(next)
  }
  const key = `${walletId}:${month}`
  const openItemsId = openItems?.key === key ? openItems.expenseId : null

  useEffect(() => {
    if (!openItemsId) return
    let current = true
    expenseApi.get(openItemsId)
      .then((detail) => { if (current) setItemsRead({ expenseId: openItemsId, items: detail.items }) })
      .catch((error: unknown) => {
        if (!current) return
        const gone = error instanceof Error && 'status' in error && error.status === 404
        setItemsRead({ expenseId: openItemsId, error: gone ? ITEMS_GONE : ITEMS_FAILED })
      })
    return () => { current = false }
  }, [expenseApi, openItemsId])

  useEffect(() => {
    let current = true
    const { from, to } = monthRange(month)
    void Promise.all([expenseApi.list(from, to), loadExpenseOptions(catalogApi, expenseApi)])
      .then(([expenses, options]) => {
        if (!current) return
        setLoaded({ key, expenses: expenses.items, options })
        setLoadError(null)
      })
      .catch((error: unknown) => { if (current) setLoadError(messageOf(error, LOAD_FAILED)) })
    return () => { current = false }
  }, [expenseApi, catalogApi, key, month, attempt])

  const checkDescription = useCallback(
    async (description: string) => (await expenseApi.checkDescription(description)).looksLikeCardPayment,
    [expenseApi],
  )
  const refresh = useCallback(() => setAttempt((value) => value + 1), [])
  const { busy, feedback, setFeedback, run } = useActionRunner(refresh, key)
  const data = loaded?.key === key ? loaded : null

  // Another wallet or month starts clean (adjusted while rendering, the way React recommends).
  const [formKey, setFormKey] = useState(key)
  if (formKey !== key) {
    setFormKey(key)
    setEditing(null)
    setScanning(false) // an open reading belongs to the wallet and month it started in
    setFeedback(null)
    setLoadError(null) // the previous wallet's or month's read error is not this one's
  }

  if (loadError && !data) return <ErrorState message={loadError} onRetry={() => { setLoadError(null); refresh() }} />

  const confirmRemoval = (expense: Expense) => {
    Alert.alert('Excluir despesa', `${formatAmount(expense.amount)} de ${formatDate(expense.date)} será excluída.`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Excluir',
        style: 'destructive',
        onPress: () => void run(async () => {
          await expenseApi.remove(expense.id)
          return 'Despesa excluída.'
        }, () => setEditing((open) => (open?.expense?.id === expense.id ? null : open))),
      },
    ])
  }

  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      <Text style={formStyles.title} accessibilityRole="header">Despesas</Text>
      <MonthSelector month={month} onChange={setMonth} />
      {feedback ? <FormMessage tone={feedback.tone} message={feedback.message} /> : null}
      {loadError ? (
        <View style={styles.card}>
          <FormMessage tone="error" message={loadError} />
          <LinkButton label="Tentar novamente" onPress={refresh} />
        </View>
      ) : null}

      {data && scanning && invoiceLookupApi ? (
        <View style={styles.card}>
          <InvoiceEntry
            key={walletId}
            invoiceLookupApi={invoiceLookupApi}
            expenseApi={expenseApi}
            options={data.options}
            onCancel={() => setScanning(false)}
            onManualEntry={() => {
              setScanning(false)
              setEditing({ expense: null })
            }}
            onOpenExisting={(expenseId, date) => {
              setScanning(false)
              const target = date.slice(0, 7)
              setMonth(target)
              setOpenItems({ key: `${walletId}:${target}`, expenseId })
            }}
            onConfirmed={(expense) => {
              setScanning(false)
              setFeedback({ tone: 'info', message: ENTERED_FROM_INVOICE })
              if (expense.date.slice(0, 7) === month) setOpenItems({ key, expenseId: expense.id })
              refresh()
            }}
          />
        </View>
      ) : data && editing ? (
        <View style={styles.card}>
          <Text style={styles.primary} accessibilityRole="header">{editing.expense ? 'Editar despesa' : 'Nova despesa'}</Text>
          <ExpenseForm
            key={editing.expense?.id ?? 'new'}
            options={data.options}
            expense={editing.expense}
            today={todayIso(now)}
            busy={busy}
            submitLabel="Salvar despesa"
            onInvalid={(message) => setFeedback({ tone: 'error', message })}
            onCancel={() => setEditing(null)}
            checkDescription={checkDescription}
            onOpenCardPayment={onOpenCardPayment}
            onSubmit={(input) => {
              const original = editing.expense
              void run(async () => {
                if (original) await expenseApi.update(original.id, input)
                else await expenseApi.create(input)
                return original ? 'Despesa atualizada.' : 'Despesa registrada.'
              }, () => setEditing(null))
            }}
          />
        </View>
      ) : (
        <>
          <PrimaryButton label="Nova despesa" onPress={() => setEditing({ expense: null })} />
          {invoiceLookupApi && data ? <LinkButton label="Escanear nota fiscal" onPress={() => { setFeedback(null); setScanning(true) }} /> : null}
        </>
      )}

      {!data ? <LoadingState label="Carregando despesas…" /> : null}
      {data && data.expenses.length === 0 ? <Text style={formStyles.body}>Nenhuma despesa neste mês.</Text> : null}
      {data?.expenses.map((expense) => (
        <View key={expense.id} style={styles.card}>
          <Text style={styles.primary}>{formatAmount(expense.amount)}</Text>
          <Text style={styles.detail}>
            {formatDate(expense.date)} · {expense.categoryName}{expense.subcategoryName ? ` / ${expense.subcategoryName}` : ''} · {paymentLine(expense)}
          </Text>
          {expense.description ? <Text style={formStyles.body}>{expense.description}</Text> : null}
          {expense.itemCount ? (
            <LinkButton
              label={`${openItemsId === expense.id ? 'Ocultar' : 'Ver'} itens da nota (${expense.itemCount}) da ${expenseName(expense)}`}
              onPress={() => setOpenItems(openItemsId === expense.id ? null : { key, expenseId: expense.id })}
            />
          ) : null}
          {openItemsId === expense.id ? <ExpenseItems read={itemsRead?.expenseId === expense.id ? itemsRead : null} /> : null}
          <View style={styles.actions}>
            <LinkButton label={`Editar ${expenseName(expense)}`} onPress={() => setEditing({ expense })} />
            <LinkButton label={`Excluir ${expenseName(expense)}`} onPress={() => confirmRemoval(expense)} />
          </View>
        </View>
      ))}
    </ScrollView>
  )
}

function ExpenseItems({ read }: { read: ItemsRead | null }) {
  if (!read) return <Text style={styles.detail}>Carregando itens…</Text>
  if ('error' in read) return <FormMessage tone="error" message={read.error} />
  return <InvoiceItems items={read.items} />
}

const styles = StyleSheet.create({
  screen: { gap: spacing.md, padding: spacing.lg, backgroundColor: colors.background },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface, padding: spacing.md, gap: spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  primary: { fontSize: typography.body, fontWeight: '600', color: colors.text },
  detail: { fontSize: typography.caption, color: colors.textMuted },
})
