import { Redirect, useRouter } from 'expo-router'

import { appCatalogApi, appExpenseApi, appInvoiceLookupApi } from '../api/appClient'
import { useSession } from '../auth/SessionProvider'
import { ExpensesScreen } from '../screens/ExpensesScreen'
import { ErrorState, LoadingState } from '../ui/StateViews'
import { activeWalletGate } from '../wallets/activeWalletGate'
import { useWallets } from '../wallets/WalletProvider'

export default function Expenses() {
  const router = useRouter()
  const { state: session } = useSession()
  const { state, activeWallet, reload } = useWallets()
  const gate = activeWalletGate(session, state, activeWallet)
  if (gate.kind === 'redirect') return <Redirect href={gate.href} />
  if (gate.kind === 'error') return <ErrorState message={gate.message} onRetry={reload} />
  if (gate.kind === 'loading') return <LoadingState label="Carregando carteiras…" />
  return (
    <ExpensesScreen
      walletId={gate.wallet.id}
      expenseApi={appExpenseApi}
      catalogApi={appCatalogApi}
      invoiceLookupApi={appInvoiceLookupApi}
      // The statement is paid from the card's statements, reached through the card list.
      onOpenCardPayment={() => router.push('/cards')}
    />
  )
}
