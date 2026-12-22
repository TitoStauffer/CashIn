import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://api:3000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: [
        'src/feedback/apiErrorFeedback.ts',
        'src/layout/FinancialSidebar.tsx',
        'src/period/MonthYearSelector.tsx',
        'src/period/month.ts',
        'src/money/currency.ts',
        'src/dashboard/*.ts',
        'src/dashboard/*.tsx',
        'src/period/recordLinks.ts',
        'src/categories/CategoriesPage.tsx',
        'src/expenses/ExpensesPage.tsx',
        'src/expenses/expensesApi.ts',
        'src/invoices/*.ts',
        'src/invoices/*.tsx',
        'src/goals/GoalsPage.tsx',
        'src/incomes/IncomesPage.tsx',
        'src/imports/*.ts',
        'src/imports/*.tsx',
        'src/App.tsx',
        'src/wallets/WalletContext.tsx',
        'src/wallets/WalletInvitationPage.tsx',
        'src/wallets/WalletAccessRequestPage.tsx',
        'src/wallets/WalletSharingPage.tsx',
        'src/wallets/useWallet.ts',
        'src/wallets/walletApi.ts',
        'src/paymentMethods/PaymentMethodsPage.tsx',
        'src/paymentMethods/paymentMethodsApi.ts',
        'src/creditCards/CreditCardsPage.tsx',
        'src/creditCards/creditCardsApi.ts',
        'src/api/activeWallet.ts',
        'src/api/request.ts',
        'src/api/requestPath.ts',
        'src/authApi.ts',
      ],
      exclude: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/test/**'],
      thresholds: {
        // The shared HTTP client and the path guard hold a security check, so a coverage regression
        // here has to fail the job rather than only show up in the report.
        'src/api/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        // DEV-123 moved authentication onto the shared client; its tests keep the requests the screens rely on.
        'src/authApi.ts': { lines: 90, functions: 90, branches: 90, statements: 90 },
        'src/feedback/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        'src/layout/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        'src/period/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        'src/money/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        'src/dashboard/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        // These two were raised by DEV-121, which added the regressions for the discarded-input state:
        // the ratchet exists so the coverage this delivery gained cannot be given back silently.
        'src/expenses/ExpensesPage.tsx': { lines: 89, functions: 86, branches: 82, statements: 86 },
        'src/goals/GoalsPage.tsx': { lines: 64, functions: 56, branches: 60, statements: 58 },
        'src/incomes/IncomesPage.tsx': { lines: 89, functions: 84, branches: 85, statements: 86 },
        'src/imports/**': { lines: 80, functions: 80, branches: 70, statements: 80 },
        // DEV-171: entering an expense from the invoice; the component tests drive every state.
        'src/invoices/**': { lines: 85, functions: 85, branches: 80, statements: 85 },
        'src/wallets/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        'src/paymentMethods/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
        'src/creditCards/**': { lines: 80, functions: 80, branches: 80, statements: 80 },
      },
    },
  },
})
