import { DuplicateInvoiceError, ExpenseError, InvalidExpenseReferenceError } from "./expenses.errors.js";
import type { Expense, ExpenseDetail, ExpenseInput, ExpenseItem, ExpenseRepository, ExpenseWrite } from "./expenses.types.js";
import { isValidInvoiceAccessKey } from "./invoice-access-key.js";
import { MONEY_AMOUNT_PATTERN } from "../shared/money.js";
import { isPositiveMoneyAmount } from "../shared/money.js";

// An NF-e or NFC-e has at most 990 items, and the item fields follow the invoice's own precision.
export const MAX_EXPENSE_ITEMS = 990;
const ITEM_QUANTITY_PATTERN = /^(?:0|[1-9]\d{0,10})(?:\.\d{1,4})?$/;
const ITEM_UNIT_AMOUNT_PATTERN = /^(?:0|[1-9]\d{0,10})(?:\.\d{1,10})?$/;
const itemTotalAmountPattern = new RegExp(MONEY_AMOUNT_PATTERN);
const INVOICE_KEY_CONSTRAINT = "expenses_wallet_invoice_access_key_key";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateDate(value: string, field: string): void {
  if (!DATE_PATTERN.test(value)) {
    throw new ExpenseError(`${field} deve estar no formato AAAA-MM-DD.`, 400);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ExpenseError(`${field} deve ser uma data válida.`, 400);
  }
}

function normalizeInvoiceAccessKey(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (!isValidInvoiceAccessKey(value)) {
    throw new ExpenseError("A chave de acesso da nota fiscal é inválida.", 400);
  }
  return value;
}

function normalizeItems(items: ExpenseItem[] | undefined): ExpenseItem[] | undefined {
  if (items === undefined) return undefined;
  if (items.length > MAX_EXPENSE_ITEMS) {
    throw new ExpenseError(`A nota fiscal pode ter no máximo ${MAX_EXPENSE_ITEMS} itens.`, 400);
  }
  return items.map((item, index) => {
    const position = index + 1;
    const description = item.description.trim();
    if (!description || description.length > 500) {
      throw new ExpenseError(`A descrição do item ${position} é obrigatória e deve ter até 500 caracteres.`, 400);
    }
    if (!ITEM_QUANTITY_PATTERN.test(item.quantity) || /^0(?:\.0+)?$/.test(item.quantity)) {
      throw new ExpenseError(`A quantidade do item ${position} deve ser positiva e ter no máximo quatro casas decimais.`, 400);
    }
    const unit = item.unit?.trim() || null;
    if (unit !== null && unit.length > 10) {
      throw new ExpenseError(`A unidade do item ${position} deve ter até 10 caracteres.`, 400);
    }
    if (!ITEM_UNIT_AMOUNT_PATTERN.test(item.unitAmount)) {
      throw new ExpenseError(`O valor unitário do item ${position} é inválido.`, 400);
    }
    if (!itemTotalAmountPattern.test(item.totalAmount)) {
      throw new ExpenseError(`O valor total do item ${position} deve ter no máximo duas casas decimais.`, 400);
    }
    return { description, quantity: item.quantity, unit, unitAmount: item.unitAmount, totalAmount: item.totalAmount };
  });
}

function normalizeInput(input: ExpenseInput): ExpenseWrite {
  if (!isPositiveMoneyAmount(input.amount)) {
    throw new ExpenseError("O valor deve ser positivo e ter no máximo duas casas decimais.", 400);
  }
  validateDate(input.date, "A data");
  if (!UUID_PATTERN.test(input.categoryId)) {
    throw new ExpenseError("A categoria informada é inválida.", 400);
  }
  const subcategoryId = input.subcategoryId ?? null;
  if (subcategoryId !== null && !UUID_PATTERN.test(subcategoryId)) {
    throw new ExpenseError("A subcategoria informada é inválida.", 400);
  }
  const description = input.description?.trim() || null;
  const paymentMethodId = input.paymentMethodId ?? null;
  if (paymentMethodId !== null && !UUID_PATTERN.test(paymentMethodId)) {
    throw new ExpenseError("A forma de pagamento informada é inválida.", 400);
  }
  const creditCardId = input.creditCardId ?? null;
  if (creditCardId !== null && !UUID_PATTERN.test(creditCardId)) {
    throw new ExpenseError("O cartão de crédito informado é inválido.", 400);
  }
  return {
    amount: input.amount,
    date: input.date,
    description,
    categoryId: input.categoryId,
    subcategoryId,
    paymentMethodId,
    creditCardId,
    invoiceAccessKey: normalizeInvoiceAccessKey(input.invoiceAccessKey),
    items: normalizeItems(input.items),
  };
}

function isInvoiceKeyConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505"
    && "constraint" in error && error.constraint === INVOICE_KEY_CONSTRAINT;
}

function mapReferenceError(error: unknown): never {
  if (error instanceof ExpenseError) throw error;
  if (typeof error === "object" && error !== null && "code" in error && error.code === "23503") {
    throw new InvalidExpenseReferenceError();
  }
  throw error;
}

export class ExpensesService {
  constructor(private readonly repository: ExpenseRepository) {}

  listExpenses(userId: string, walletId: string, from?: string, to?: string): Promise<Expense[]> {
    if (from) validateDate(from, "O filtro from");
    if (to) validateDate(to, "O filtro to");
    if (from && to && from > to) {
      throw new ExpenseError("O filtro from deve ser anterior ou igual ao filtro to.", 400);
    }
    return this.repository.listExpenses(userId, walletId, from, to);
  }

  async getExpense(userId: string, walletId: string, expenseId: string): Promise<ExpenseDetail> {
    if (!UUID_PATTERN.test(expenseId)) throw new ExpenseError("Lançamento não encontrado.", 404);
    const expense = await this.repository.getExpense(userId, walletId, expenseId);
    if (!expense) throw new ExpenseError("Lançamento não encontrado.", 404);
    return expense;
  }

  async createExpense(userId: string, walletId: string, input: ExpenseInput): Promise<ExpenseDetail> {
    const normalized = normalizeInput(input);
    try {
      const expense = await this.repository.createExpense(userId, walletId, {
        ...normalized,
        invoiceAccessKey: normalized.invoiceAccessKey ?? null,
        items: normalized.items ?? [],
      });
      if (!expense) throw new InvalidExpenseReferenceError();
      return expense;
    } catch (error) {
      return this.mapWriteError(error, walletId, normalized.invoiceAccessKey);
    }
  }

  async updateExpense(userId: string, walletId: string, expenseId: string, input: ExpenseInput): Promise<ExpenseDetail> {
    if (!UUID_PATTERN.test(expenseId)) throw new ExpenseError("Lançamento não encontrado.", 404);
    const normalized = normalizeInput(input);
    try {
      const expense = await this.repository.updateExpense(userId, walletId, expenseId, normalized);
      if (!expense) {
        if (await this.repository.hasExpense(userId, walletId, expenseId)) throw new InvalidExpenseReferenceError();
        throw new ExpenseError("Lançamento não encontrado.", 404);
      }
      return expense;
    } catch (error) {
      return this.mapWriteError(error, walletId, normalized.invoiceAccessKey);
    }
  }

  // The unique index is the only duplicate check, so two simultaneous launches of the same invoice cannot
  // both pass. The existing expense is looked up afterwards, outside the failed transaction.
  private async mapWriteError(error: unknown, walletId: string, invoiceAccessKey: string | null | undefined): Promise<never> {
    if (isInvoiceKeyConflict(error) && invoiceAccessKey) {
      throw new DuplicateInvoiceError(await this.repository.findExpenseIdByInvoiceAccessKey(walletId, invoiceAccessKey));
    }
    return mapReferenceError(error);
  }

  async deleteExpense(userId: string, walletId: string, expenseId: string): Promise<void> {
    if (!UUID_PATTERN.test(expenseId)) throw new ExpenseError("Lançamento não encontrado.", 404);
    const deleted = await this.repository.deleteExpense(userId, walletId, expenseId);
    if (!deleted) throw new ExpenseError("Lançamento não encontrado.", 404);
  }
}
