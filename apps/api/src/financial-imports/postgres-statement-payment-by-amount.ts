import type { QueryExecutor } from "../database.js";
import { moneyToCents } from "../shared/money.js";
import type { BankPaymentCandidate, ParsedFinancialImportItem } from "./financial-imports.types.js";
import { asStatementPayment, findStatementCandidates, looksLikeCardPayment, reconcileBankPayments } from "./postgres-bank-payment-reconciliation.js";
import { reconcileWalletTransfers } from "./postgres-wallet-transfer-reconciliation.js";

// DEV-165: many banks print the payment of a card statement without naming the card or the statement ("PIX NU
// PAGAMENTOS SA", "DEB AUTOMATICO"). The reconciliation by description (DEV-85) skips those lines, so they became
// expenses and the statement was counted twice — through its purchases and through the payment.
//
// Here an outgoing line the description did not recognize is offered as the payment of an open statement whose
// outstanding balance is exactly its amount, with the due date near the line's date (the same candidates as the
// reconciliation by description). The amount alone is weaker evidence than the description, so the suggestion is
// never valid on its own: the line waits, uncategorized, with the statement preselected, until the person saves it
// as the payment or changes it back to an expense.
//
// This pass runs after the reconciliation with other wallets: a line that mirrors a pending transfer is already
// explained, and a transfer line without a statement would be taken over by that reconciliation.

function formatDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

export function amountSuggestionMessage(candidate: BankPaymentCandidate): string {
  return `Esta saída tem o valor exato da fatura em aberto do cartão ${candidate.creditCardName} com vencimento em ${formatDate(candidate.dueDate)}. Se for o pagamento dela, salve para confirmar; se não, mude o tipo para despesa.`;
}

export const AMBIGUOUS_AMOUNT_MESSAGE = "Esta saída tem o valor exato de mais de uma fatura em aberto. Se for o pagamento de uma delas, escolha a fatura; se não, mude o tipo para despesa.";

// An ordinary outgoing expense the earlier passes left alone: not recognized by its description, not tied to a
// transfer between wallets, not invalid and not a duplicate. A line that already has a category came from a rule of
// the wallet, which is the person's own decision that this description is an expense, so it is not second-guessed.
function mayBeUnnamedStatementPayment(item: ParsedFinancialImportItem): boolean {
  if (item.type !== "expense" || !item.date || !item.signedAmount?.startsWith("-")) return false;
  if (looksLikeCardPayment(item.description)) return false;
  if (item.walletTransferId || item.transferCounterpartWalletId) return false;
  if (item.categoryId) return false;
  return item.validationStatus !== "invalid" && item.validationStatus !== "duplicate";
}

export async function suggestStatementPaymentsByAmount(
  executor: QueryExecutor,
  walletId: string,
  items: ParsedFinancialImportItem[],
  candidatesByDate = new Map<string, BankPaymentCandidate[]>(),
): Promise<ParsedFinancialImportItem[]> {
  // A statement already suggested to a line, by description or by amount, is paid once: it is not offered again.
  const claimed = new Set(items.flatMap((item) => item.creditCardStatementId ? [item.creditCardStatementId] : []));
  // The identities of the lines offered as a payment. A repeat of one of them in the same file becomes a transfer too,
  // so its identity still equals the first one's and the in-file duplicate check, which runs next, flags it; left an
  // expense, it would carry another fingerprint and lose that signal.
  const offered = new Set<string>();
  const suggested: ParsedFinancialImportItem[] = [];
  for (const item of items) {
    if (!mayBeUnnamedStatementPayment(item)) {
      suggested.push(item);
      continue;
    }
    if (item.recordHash && offered.has(item.recordHash)) {
      suggested.push(asStatementPayment(item, null, "uncategorized", null));
      continue;
    }
    let candidates = candidatesByDate.get(item.date!);
    if (!candidates) {
      candidates = await findStatementCandidates(executor, walletId, item.date!);
      candidatesByDate.set(item.date!, candidates);
    }
    const paid = -moneyToCents(item.signedAmount!)!;
    const exact = candidates.filter((candidate) => (
      !claimed.has(candidate.statementId) && moneyToCents(candidate.outstandingAmount) === paid
    ));
    if (exact.length > 0 && item.recordHash) offered.add(item.recordHash);
    if (exact.length === 1) {
      claimed.add(exact[0]!.statementId);
      suggested.push(asStatementPayment(item, exact[0]!.statementId, "uncategorized", amountSuggestionMessage(exact[0]!)));
    } else if (exact.length > 1) {
      suggested.push(asStatementPayment(item, null, "uncategorized", AMBIGUOUS_AMOUNT_MESSAGE));
    } else {
      suggested.push(item);
    }
  }
  return suggested;
}

// The reconciliations of a bank statement preview, in order. The type is part of an item's identity, so an outgoing
// line becomes a statement payment or a transfer before the duplicate check runs. The suggestion by amount runs
// last: it only looks at the expenses the two reconciliations left.
export async function reconcileBankStatementLines(
  executor: QueryExecutor,
  walletId: string,
  items: ParsedFinancialImportItem[],
): Promise<ParsedFinancialImportItem[]> {
  // Both statement passes read the same open statements in the same transaction, so they share one cache per date.
  const statementCandidates = new Map<string, BankPaymentCandidate[]>();
  const byDescription = await reconcileBankPayments(executor, walletId, items, statementCandidates);
  const withWalletTransfers = await reconcileWalletTransfers(executor, walletId, byDescription);
  return suggestStatementPaymentsByAmount(executor, walletId, withWalletTransfers, statementCandidates);
}
