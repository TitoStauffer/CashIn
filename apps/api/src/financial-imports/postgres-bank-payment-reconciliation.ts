import type { QueryExecutor } from "../database.js";
import { registerStatementPayment, walletOwnerUserId } from "../credit-cards/postgres-credit-cards.repository.js";
import { CreditCardError } from "../credit-cards/credit-cards.errors.js";
import { FinancialImportError } from "./financial-imports.errors.js";
import { createFinancialImportFingerprint } from "./financial-imports.fingerprint.js";
import { moneyToCents } from "../shared/money.js";
import type { BankPaymentCandidate, FinancialImportItem, ParsedFinancialImportItem } from "./financial-imports.types.js";

// Reconciling a card payment found in a bank statement (DEV-57): the outgoing line is matched with
// an open statement and, once confirmed, becomes a statement payment. It never creates an expense,
// because the purchases of that statement are already the expenses.

// How far from the due date a payment may still belong to a statement.
const DUE_DATE_WINDOW_DAYS = 15;
const MAX_CANDIDATES = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function dateValue(value: string | Date | null): string {
  if (value === null) return "";
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

function toCents(value: string): bigint {
  const cents = moneyToCents(value);
  if (cents === null) throw new FinancialImportError("O valor da movimentação é inválido.", 422);
  return cents;
}

// Changing the type changes the item's identity, so the fingerprint is recalculated with the fields
// that will be persisted. Otherwise a later import of the same line would not be seen as duplicate.
export function asStatementPayment(
  item: ParsedFinancialImportItem,
  creditCardStatementId: string | null,
  validationStatus: "valid" | "uncategorized",
  errorMessage: string | null,
): ParsedFinancialImportItem {
  return {
    ...item,
    type: "transfer",
    categoryId: null,
    subcategoryId: null,
    creditCardStatementId,
    validationStatus,
    errorMessage,
    recordHash: createFinancialImportFingerprint({
      date: item.date,
      signedAmount: item.signedAmount,
      type: "transfer",
      description: item.description,
    }),
  };
}

// In a bank statement a card payment is an ordinary debit, so the suggestion also looks at the
// description. "Pagamento" alone is not enough: it must point at a card or a statement, otherwise an
// ordinary expense ("pagamento de boleto") would be taken for a card payment.
// The gap between the two terms is bounded, so a long description cannot join words that belong to
// unrelated parts of the line ("pagamento de boleto ... troca de cartão").
const CARD_PAYMENT_DESCRIPTION = /\b(pag(?:amento|to)?|pgto)\b[\s\S]{0,30}?\b(cart[aã]o|fatura|credito|cr[eé]dito)\b|\b(cart[aã]o|fatura)\b[\s\S]{0,30}?\b(pag(?:amento|to)?|pgto)\b/i;

export function looksLikeCardPayment(description: string | null | undefined): boolean {
  return CARD_PAYMENT_DESCRIPTION.test(description ?? "");
}

// Only an outgoing line can pay a statement: an already reconciled transfer, or a debit whose
// description points at a card payment.
export function isBankPaymentCandidateItem(item: { type: string; signedAmount: string | null; description?: string | null }): boolean {
  if (item.signedAmount === null || !item.signedAmount.startsWith("-")) return false;
  return item.type === "transfer" || (item.type === "expense" && looksLikeCardPayment(item.description));
}

interface CandidateRow {
  statement_id: string;
  credit_card_id: string;
  credit_card_name: string;
  closing_date: string | Date;
  due_date: string | Date;
  outstanding_amount: string;
}

// Open statements of the wallet whose due date is near the payment date, closest first.
export async function findStatementCandidates(
  executor: QueryExecutor,
  walletId: string,
  paymentDate: string,
): Promise<BankPaymentCandidate[]> {
  const result = await executor.query<CandidateRow>(
    `SELECT statement.id AS statement_id,
            statement.credit_card_id,
            card.alias AS credit_card_name,
            statement.closing_date,
            statement.due_date,
            balance.outstanding::text AS outstanding_amount
     FROM credit_card_statements AS statement
     JOIN credit_cards AS card
       ON card.id = statement.credit_card_id AND card.wallet_id = statement.wallet_id
     CROSS JOIN LATERAL (
       SELECT ((SELECT COALESCE(SUM(amount), 0.00) FROM expenses
                WHERE credit_card_statement_id = statement.id AND wallet_id = statement.wallet_id)
             - (SELECT COALESCE(SUM(amount), 0.00) FROM credit_card_statement_credits
                WHERE credit_card_statement_id = statement.id AND wallet_id = statement.wallet_id)
             - (SELECT COALESCE(SUM(amount), 0.00) FROM credit_card_statement_payments
                WHERE credit_card_statement_id = statement.id AND wallet_id = statement.wallet_id))::numeric(14, 2) AS outstanding
     ) AS balance
     WHERE statement.wallet_id = $1
       AND statement.paid_date IS NULL
       AND balance.outstanding > 0
       AND statement.due_date BETWEEN $2::date - $3::integer AND $2::date + $3::integer
     ORDER BY abs(statement.due_date - $2::date), statement.due_date, statement.id
     LIMIT $4`,
    [walletId, paymentDate, DUE_DATE_WINDOW_DAYS, MAX_CANDIDATES],
  );
  return result.rows.map((row) => ({
    statementId: row.statement_id,
    creditCardId: row.credit_card_id,
    creditCardName: row.credit_card_name,
    closingDate: dateValue(row.closing_date),
    dueDate: dateValue(row.due_date),
    outstandingAmount: row.outstanding_amount,
  }));
}

// Suggests a statement only when a single candidate matches the paid amount exactly. Anything
// ambiguous is left for the user, who sees every candidate.
export function suggestStatement(candidates: BankPaymentCandidate[], signedAmount: string): string | null {
  const paid = -toCents(signedAmount);
  const exact = candidates.filter((candidate) => toCents(candidate.outstandingAmount) === paid);
  return exact.length === 1 ? exact[0]!.statementId : null;
}

// Shared with updateItem, so the preview and the edit never disagree about what is missing.
export const SELECT_STATEMENT_MESSAGE = "Selecione a fatura que este pagamento liquida para incluí-lo na importação.";
// Only outflows reach this message: `isBankPaymentCandidateItem` requires a negative `signedAmount`,
// so an inflow never gets here. The wording stays general for a different reason — an outflow may be a
// transfer between wallets rather than a statement payment, so the message must not call it a payment.
const NO_CANDIDATE_MESSAGE = "Nenhuma fatura em aberto corresponde a esta movimentação. Escolha outro tipo ou deixe-a fora da importação.";

export function reconciliationMessage(candidateCount: number): string {
  return candidateCount === 0 ? NO_CANDIDATE_MESSAGE : SELECT_STATEMENT_MESSAGE;
}

// Attaches candidates and a suggestion to every outgoing transfer of a bank statement preview.
// `candidatesByDate` caches the open statements per date; the preview shares it with the suggestion by amount
// (DEV-165), which looks at the same statements inside the same transaction.
export async function reconcileBankPayments(
  executor: QueryExecutor,
  walletId: string,
  items: ParsedFinancialImportItem[],
  candidatesByDate = new Map<string, BankPaymentCandidate[]>(),
): Promise<ParsedFinancialImportItem[]> {
  const reconciled: ParsedFinancialImportItem[] = [];
  // An open statement is paid once, so it is suggested to at most one line of the preview. Two
  // outflows of the same amount on the same date would otherwise both be suggested the same
  // statement and both arrive at the confirmation as valid, where the second one is refused.
  const claimed = new Set<string>();
  for (const item of items) {
    if (!isBankPaymentCandidateItem(item) || !item.date
      || item.validationStatus === "invalid" || item.validationStatus === "duplicate") {
      reconciled.push(item);
      continue;
    }
    let candidates = candidatesByDate.get(item.date);
    if (!candidates) {
      candidates = await findStatementCandidates(executor, walletId, item.date);
      candidatesByDate.set(item.date, candidates);
    }
    const suggestion = suggestStatement(
      candidates.filter((candidate) => !claimed.has(candidate.statementId)),
      item.signedAmount!,
    );
    if (suggestion) {
      // A single candidate matching the amount exactly: suggested as a statement payment, which the
      // user still has to keep or change in the preview.
      claimed.add(suggestion);
      reconciled.push(asStatementPayment(item, suggestion, "valid", null));
    } else if (item.type === "transfer" || candidates.length > 0) {
      // Ambiguous, so nothing is confirmed: the item is presented as a statement payment waiting for
      // the user to pick the statement, and the type can still be changed back to an expense.
      reconciled.push(asStatementPayment(item, null, "uncategorized", reconciliationMessage(candidates.length)));
    } else {
      // No open statement matches, so the debit stays the expense the parser suggested.
      reconciled.push(item);
    }
  }
  return reconciled;
}

// Loads the candidates again when a preview is read, so the list reflects statements paid meanwhile.
export async function attachStatementCandidates(
  executor: QueryExecutor,
  walletId: string,
  items: FinancialImportItem[],
  status: string,
): Promise<FinancialImportItem[]> {
  if (status !== "preview") return items;
  const pending = items.filter((item) => item.validationStatus !== "imported"
    && (item.type === "transfer" || (item.type === "expense" && looksLikeCardPayment(item.description))));
  if (pending.length === 0) return items;
  const candidatesByDate = new Map<string, BankPaymentCandidate[]>();
  for (const date of new Set(pending.map((item) => item.date))) {
    if (date) candidatesByDate.set(date, await findStatementCandidates(executor, walletId, date));
  }
  const pendingIds = new Set(pending.map((item) => item.id));
  return items.map((item) => pendingIds.has(item.id)
    ? { ...item, statementCandidates: candidatesByDate.get(item.date) ?? [] }
    : item);
}

// Validates a statement the user chose for a payment: it must be an open statement of the wallet
// with an outstanding balance.
// An incoming line is money received, so it can never pay a statement.
export function assertOutgoingPayment(signedAmount: string | null): void {
  if (signedAmount === null || !signedAmount.startsWith("-")) {
    throw new FinancialImportError("Somente uma saída do extrato pode pagar uma fatura.", 400);
  }
}

export async function assertReconcilableStatement(
  executor: QueryExecutor,
  walletId: string,
  statementId: string,
): Promise<void> {
  if (!UUID_PATTERN.test(statementId)) {
    throw new FinancialImportError("A fatura escolhida não foi encontrada nesta carteira.", 404);
  }
  const candidates = await executor.query<{ outstanding: string; paid_date: string | Date | null }>(
    `SELECT statement.paid_date,
            ((SELECT COALESCE(SUM(amount), 0.00) FROM expenses
              WHERE credit_card_statement_id = statement.id AND wallet_id = statement.wallet_id)
           - (SELECT COALESCE(SUM(amount), 0.00) FROM credit_card_statement_credits
              WHERE credit_card_statement_id = statement.id AND wallet_id = statement.wallet_id)
           - (SELECT COALESCE(SUM(amount), 0.00) FROM credit_card_statement_payments
              WHERE credit_card_statement_id = statement.id AND wallet_id = statement.wallet_id))::numeric(14, 2)::text AS outstanding
     FROM credit_card_statements AS statement
     WHERE statement.id = $1 AND statement.wallet_id = $2`,
    [statementId, walletId],
  );
  const statement = candidates.rows[0];
  if (!statement) throw new FinancialImportError("A fatura escolhida não foi encontrada nesta carteira.", 404);
  if (statement.paid_date !== null) throw new FinancialImportError("A fatura escolhida já foi paga.", 409);
  if (toCents(statement.outstanding) <= 0n) {
    throw new FinancialImportError("A fatura escolhida não possui saldo devedor.", 409);
  }
}

// Turns each reconciled payment into a statement payment. Purchases are untouched, so the expense
// totals never count the statement twice.
export async function importBankPayments(
  executor: QueryExecutor,
  walletId: string,
  importId: string,
  items: Array<{
    id: string;
    sequence: number;
    type: string;
    amount: string;
    transaction_date: string | Date;
    credit_card_statement_id: string | null;
  }>,
): Promise<void> {
  const payments = items.flatMap((item) => item.type === "transfer" && item.credit_card_statement_id !== null
    ? [{ ...item, credit_card_statement_id: item.credit_card_statement_id }]
    : []);
  if (payments.length === 0) return;
  const userId = await walletOwnerUserId(executor, walletId);
  // Statements are locked in a stable order, so concurrent confirmations cannot deadlock.
  await executor.query(
    `SELECT id FROM credit_card_statements
     WHERE wallet_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id
     FOR UPDATE`,
    [walletId, [...new Set(payments.flatMap((payment) => payment.credit_card_statement_id ? [payment.credit_card_statement_id] : []))]],
  );
  for (const payment of payments) {
    let registered: { paymentId: string };
    try {
      registered = await registerStatementPayment(executor, {
        walletId,
        userId,
        statementId: payment.credit_card_statement_id,
        date: dateValue(payment.transaction_date),
        amount: payment.amount,
        source: "bank_statement",
      });
    } catch (error) {
      // The statement may have been settled between the preview and the confirmation, or the user
      // may have pointed two lines at the same one. Either way the message names the line to fix:
      // "Esta fatura já foi paga." alone leaves the person hunting for which payment it refers to.
      if (error instanceof CreditCardError) {
        throw new FinancialImportError(
          `Movimentação ${payment.sequence}: ${error.message}`,
          error.statusCode,
        );
      }
      throw error;
    }
    const linked = await executor.query(
      `UPDATE import_items AS item
       SET validation_status = 'imported',
           resulting_statement_payment_id = $4,
           resulting_updated_at = (SELECT updated_at FROM credit_card_statement_payments
                                   WHERE id = $4 AND wallet_id = $3),
           error_message = NULL,
           is_repairable = false,
           updated_at = now()
       WHERE item.id = $1 AND item.import_session_id = $2 AND item.wallet_id = $3 AND item.validation_status = 'valid'`,
      [payment.id, importId, walletId, registered.paymentId],
    );
    if (linked.rowCount !== 1) {
      throw new FinancialImportError("Um pagamento de fatura foi alterado durante a confirmação.", 409);
    }
  }
}

// Undoing an import removes its payments and reopens any statement they had settled.
export async function undoBankPayments(
  executor: QueryExecutor,
  walletId: string,
  paymentIds: string[],
): Promise<void> {
  if (paymentIds.length === 0) return;
  const statements = await executor.query<{ id: string }>(
    `SELECT DISTINCT credit_card_statement_id AS id
     FROM credit_card_statement_payments
     WHERE wallet_id = $1 AND id = ANY($2::uuid[])`,
    [walletId, paymentIds],
  );
  const statementIds = statements.rows.map((row) => row.id);
  // The statements are locked before the payments are removed, so a concurrent payment cannot be
  // registered against a balance this undo is about to change. The order matches the other callers:
  // movements first, then statements, each batch ordered by id.
  if (statementIds.length > 0) {
    await executor.query(
      `SELECT id FROM credit_card_statements
       WHERE wallet_id = $1 AND id = ANY($2::uuid[])
       ORDER BY id
       FOR UPDATE`,
      [walletId, statementIds],
    );
  }
  await executor.query(
    "DELETE FROM credit_card_statement_payments WHERE wallet_id = $1 AND id = ANY($2::uuid[])",
    [walletId, paymentIds],
  );
  if (statementIds.length === 0) return;
  // A statement stays settled only while its remaining payments still cover the total.
  await executor.query(
    `UPDATE credit_card_statements AS statement
     SET paid_date = NULL, updated_at = now()
     FROM (
       SELECT candidate.id,
              ((SELECT COALESCE(SUM(amount), 0.00) FROM expenses
                WHERE credit_card_statement_id = candidate.id AND wallet_id = candidate.wallet_id)
             - (SELECT COALESCE(SUM(amount), 0.00) FROM credit_card_statement_credits
                WHERE credit_card_statement_id = candidate.id AND wallet_id = candidate.wallet_id)
             - (SELECT COALESCE(SUM(amount), 0.00) FROM credit_card_statement_payments
                WHERE credit_card_statement_id = candidate.id AND wallet_id = candidate.wallet_id))::numeric(14, 2) AS outstanding
       FROM credit_card_statements AS candidate
       WHERE candidate.wallet_id = $1 AND candidate.id = ANY($2::uuid[])
     ) AS balance
     WHERE statement.id = balance.id
       AND statement.wallet_id = $1
       AND statement.paid_date IS NOT NULL
       AND balance.outstanding > 0`,
    [walletId, statementIds],
  );
}
