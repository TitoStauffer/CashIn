import type { QueryExecutor } from "../database.js";
import type { ParsedFinancialImportItem } from "./financial-imports.types.js";
import {
  absoluteAmount,
  formatDate,
  manualRecordSearchWindow,
  matchManualRecords,
  type ManualMatchParticipant,
  type ManualRecord,
} from "./manual-record-matching.js";
import { dateValue } from "./postgres-financial-imports.shared.js";

// DEV-164: a person who records by hand the payment of a card statement and later imports the bank statement
// saw the payment line become an expense — the statement was already settled, so the reconciliation found no
// open statement for it — and the money left the balance twice. Here every outgoing line of a bank statement is
// also compared with the statement payments of the wallet recorded by hand, by the rules of
// manual-record-matching.ts. A payment created by importing a bank statement is not manual: the duplicate check
// already compares its line, by fingerprint and FITID, with every later import.

type ManualStatementPayment = ManualRecord & { cardName: string };

// An outgoing line takes part while it may still become an expense or a statement payment of this import (in a
// bank statement an outgoing line is one or the other): not invalid and not a confirmed reimport. A line that mirrors a transfer between wallets is already explained by
// that transfer and is left out. As in the card matching (DEV-162), a possible duplicate and a released line take
// part too, and the confirmation reads them from the database, so the matching is the same at both moments.
export function takesPartInManualPaymentMatching(item: ManualMatchParticipant): boolean {
  if (!item.date || !item.signedAmount?.startsWith("-")) return false;
  if (item.walletTransferId || item.transferCounterpartWalletId) return false;
  if (item.validationStatus === "invalid") return false;
  return item.validationStatus !== "duplicate" || item.duplicateOverrideAllowed === true;
}

export async function markManualStatementPaymentDuplicates(
  executor: QueryExecutor,
  walletId: string,
  items: ParsedFinancialImportItem[],
  participants: ManualMatchParticipant[] = items,
): Promise<ParsedFinancialImportItem[]> {
  const lines = participants.filter(takesPartInManualPaymentMatching).map((item) => (
    { sequence: item.sequence, date: item.date!, signedAmount: item.signedAmount! }
  ));
  if (lines.length === 0) return items;

  const window = manualRecordSearchWindow(lines);
  const result = await executor.query<{ id: string; date: string | Date; amount: string; card_name: string }>(
    `SELECT payment.id, payment.date, payment.amount::text AS amount, card.alias AS card_name
     FROM credit_card_statement_payments AS payment
     JOIN credit_card_statements AS statement
       ON statement.id = payment.credit_card_statement_id AND statement.wallet_id = payment.wallet_id
     JOIN credit_cards AS card
       ON card.id = statement.credit_card_id AND card.wallet_id = statement.wallet_id
     WHERE payment.wallet_id = $1
       AND payment.source = 'manual'
       AND payment.date BETWEEN $2::date AND $3::date
       AND payment.amount = ANY($4::numeric[])
     ORDER BY payment.date, payment.id`,
    [walletId, window.from, window.to, window.amounts],
  );
  const payments: ManualStatementPayment[] = result.rows.map((row) => ({
    id: row.id,
    date: dateValue(row.date),
    amount: absoluteAmount(row.amount),
    cardName: row.card_name,
  }));
  if (payments.length === 0) return items;
  const matchedPaymentBySequence = matchManualRecords(lines, payments);

  return items.map((item) => {
    const payment = matchedPaymentBySequence.get(item.sequence);
    // A line another check already flagged keeps that reason: it is the more specific one.
    if (!payment || item.validationStatus === "duplicate" || item.validationStatus === "invalid") return item;
    // The person already reviewed this line and chose to import it: the match stays reserved, the flag goes.
    if (item.recordHash && item.acceptedDuplicateFingerprint === item.recordHash) return item;
    return {
      ...item,
      validationStatus: "duplicate",
      duplicateOverrideAllowed: true,
      errorMessage: `Possível duplicidade: já existe um pagamento da fatura do cartão ${payment.cardName} registrado à mão com o mesmo valor em ${formatDate(payment.date)}. Revise antes de importar.`,
    };
  });
}
