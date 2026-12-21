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

// DEV-162: a purchase typed in by hand and later imported with the card statement was counted twice — in the
// month's spending, in its category and in the statement total — because the duplicate check only compares
// imported items with each other. Here every purchase of a card import is also compared with the expenses of
// the same card that did not come from an import, by the rules of manual-record-matching.ts.

// A purchase takes part in the matching while it may still become an expense of this import: an outgoing line
// that is not invalid and is not a confirmed reimport. A possible duplicate takes part too — the person may
// release it — and so does a purchase already released, whatever flagged it. The confirmation reads these from
// the database, including the lines the preview flagged, so the matching is the same at both moments and a
// manual expense held by one purchase is never handed over to another one at confirmation time.
export function takesPartInManualMatching(item: ManualMatchParticipant): boolean {
  if (item.type !== "expense" || !item.date || !item.signedAmount) return false;
  if (item.validationStatus === "invalid") return false;
  return item.validationStatus !== "duplicate" || item.duplicateOverrideAllowed === true;
}

export async function markManualCardExpenseDuplicates(
  executor: QueryExecutor,
  walletId: string,
  creditCardId: string,
  items: ParsedFinancialImportItem[],
  participants: ManualMatchParticipant[] = items,
): Promise<ParsedFinancialImportItem[]> {
  const purchases = participants.filter(takesPartInManualMatching).map((item) => (
    { sequence: item.sequence, date: item.date!, signedAmount: item.signedAmount! }
  ));
  if (purchases.length === 0) return items;

  const window = manualRecordSearchWindow(purchases);
  // The card of an expense is the card of its statement. An expense with an import item behind it is not
  // manual: it is already compared, by fingerprint and FITID, with every later import of this card.
  const result = await executor.query<{ id: string; date: string | Date; amount: string }>(
    `SELECT expense.id, expense.date, expense.amount::text AS amount
     FROM expenses AS expense
     JOIN credit_card_statements AS statement
       ON statement.id = expense.credit_card_statement_id AND statement.wallet_id = expense.wallet_id
     WHERE expense.wallet_id = $1
       AND statement.credit_card_id = $2
       AND expense.date BETWEEN $3::date AND $4::date
       AND expense.amount = ANY($5::numeric[])
       AND NOT EXISTS (
         SELECT 1 FROM import_items AS item
         WHERE item.resulting_expense_id = expense.id AND item.wallet_id = expense.wallet_id
       )
     ORDER BY expense.date, expense.id`,
    [walletId, creditCardId, window.from, window.to, window.amounts],
  );
  const expenses: ManualRecord[] = result.rows.map((row) => ({
    id: row.id,
    date: dateValue(row.date),
    amount: absoluteAmount(row.amount),
  }));
  if (expenses.length === 0) return items;
  const matchedExpenseBySequence = matchManualRecords(purchases, expenses);

  return items.map((item) => {
    const expense = matchedExpenseBySequence.get(item.sequence);
    // A line another check already flagged keeps that reason: it is the more specific one.
    if (!expense || item.validationStatus === "duplicate" || item.validationStatus === "invalid") return item;
    // The person already reviewed this purchase and chose to import it: the match stays reserved, the flag goes.
    if (item.recordHash && item.acceptedDuplicateFingerprint === item.recordHash) return item;
    return {
      ...item,
      validationStatus: "duplicate",
      duplicateOverrideAllowed: true,
      errorMessage: `Possível duplicidade: já existe uma despesa lançada à mão neste cartão com o mesmo valor em ${formatDate(expense.date)}. Revise antes de importar.`,
    };
  });
}
