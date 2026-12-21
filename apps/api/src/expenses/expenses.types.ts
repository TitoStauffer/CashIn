export interface Expense {
  id: string;
  amount: string;
  date: string;
  description: string | null;
  categoryId: string;
  categoryName: string;
  subcategoryId: string | null;
  subcategoryName: string | null;
  paymentMethodId: string | null;
  paymentMethodName: string | null;
  paymentMethodNature: import("../payment-methods/payment-methods.types.js").PaymentMethodNature | null;
  creditCardId: string | null;
  creditCardStatementId: string | null;
  creditCardName: string | null;
  // The 44-digit access key of the consumer invoice this expense was read from (DEV-168), unique per wallet.
  invoiceAccessKey: string | null;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

// One line of the invoice, in the invoice's own precision: quantity with up to four decimal places and
// unit amount with up to ten. The items may not add up to the expense amount (whole-invoice discounts).
export interface ExpenseItem {
  description: string;
  quantity: string;
  unit: string | null;
  unitAmount: string;
  totalAmount: string;
}

export interface ExpenseDetail extends Expense {
  items: ExpenseItem[];
}

export interface ExpenseInput {
  amount: string;
  date: string;
  description?: string | null;
  categoryId: string;
  subcategoryId?: string | null;
  paymentMethodId?: string | null;
  creditCardId?: string | null;
  invoiceAccessKey?: string | null;
  items?: ExpenseItem[];
}

// What the repository writes. On update, an undefined invoice key or item list keeps what is stored, so a
// client that does not know about invoices (older Web and app versions) never erases them by editing.
export interface ExpenseWrite {
  amount: string;
  date: string;
  description: string | null;
  categoryId: string;
  subcategoryId: string | null;
  paymentMethodId: string | null;
  creditCardId: string | null;
  invoiceAccessKey?: string | null;
  items?: ExpenseItem[];
}

export interface ExpenseRepository {
  listExpenses(userId: string, walletId: string, from?: string, to?: string): Promise<Expense[]>;
  getExpense(userId: string, walletId: string, expenseId: string): Promise<ExpenseDetail | null>;
  createExpense(userId: string, walletId: string, input: ExpenseWrite): Promise<ExpenseDetail | null>;
  updateExpense(userId: string, walletId: string, expenseId: string, input: ExpenseWrite): Promise<ExpenseDetail | null>;
  findExpenseIdByInvoiceAccessKey(walletId: string, invoiceAccessKey: string): Promise<string | null>;
  deleteExpense(userId: string, walletId: string, expenseId: string): Promise<boolean>;
  hasExpense(userId: string, walletId: string, expenseId: string): Promise<boolean>;
}
