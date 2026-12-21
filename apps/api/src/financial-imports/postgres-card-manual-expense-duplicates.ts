import type { QueryExecutor } from "../database.js";
import { normalizeSignedAmount } from "./financial-imports.fingerprint.js";
import type { FinancialImportItemStatus, FinancialImportItemType, ParsedFinancialImportItem } from "./financial-imports.types.js";
import { dateValue } from "./postgres-financial-imports.shared.js";

// DEV-162: a purchase typed in by hand and later imported with the card statement was counted twice — in the
// month's spending, in its category and in the statement total — because the duplicate check only compares
// imported items with each other. Here every purchase of a card import is also compared with the expenses of
// the same card that did not come from an import: same amount and a date at most this many days apart, since
// a person usually records the purchase on the day and the issuer may post it a few days later.
export const MANUAL_EXPENSE_DATE_TOLERANCE_DAYS = 3;

const DAY_IN_MS = 86_400_000;

type ManualExpense = { id: string; date: string; amount: string };

/** The part of an import item the matching reads. */
export type ManualMatchParticipant = {
  sequence: number;
  type: FinancialImportItemType;
  date?: string | null;
  signedAmount?: string | null;
  validationStatus?: FinancialImportItemStatus;
  duplicateOverrideAllowed?: boolean;
};

function absoluteAmount(signedAmount: string): string {
  const normalized = normalizeSignedAmount(signedAmount);
  return normalized.startsWith("-") ? normalized.slice(1) : normalized;
}

function daysBetween(left: string, right: string): number {
  return Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) / DAY_IN_MS;
}

function shiftDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_IN_MS).toISOString().slice(0, 10);
}

function formatDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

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
  const purchases = participants.filter(takesPartInManualMatching).sort((left, right) => left.sequence - right.sequence);
  if (purchases.length === 0) return items;

  const dates = purchases.map((item) => item.date!).sort((left, right) => left.localeCompare(right));
  const amounts = [...new Set(purchases.map((item) => absoluteAmount(item.signedAmount!)))];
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
    [
      walletId,
      creditCardId,
      shiftDays(dates[0]!, -MANUAL_EXPENSE_DATE_TOLERANCE_DAYS),
      shiftDays(dates[dates.length - 1]!, MANUAL_EXPENSE_DATE_TOLERANCE_DAYS),
      amounts,
    ],
  );
  const available: ManualExpense[] = result.rows.map((row) => ({
    id: row.id,
    date: dateValue(row.date),
    amount: absoluteAmount(row.amount),
  }));
  if (available.length === 0) return items;

  // One manual expense covers at most one purchase: two equal coffees on the statement and one typed in by hand
  // are one duplicate and one new purchase. Purchases are matched in file order, each with the closest free
  // expense of the same amount, so the outcome does not depend on the order the database returns them.
  const matchedExpenseBySequence = new Map<number, ManualExpense>();
  for (const purchase of purchases) {
    const amount = absoluteAmount(purchase.signedAmount!);
    let closest: ManualExpense | null = null;
    for (const expense of available) {
      if (expense.amount !== amount) continue;
      const distance = daysBetween(expense.date, purchase.date!);
      if (distance > MANUAL_EXPENSE_DATE_TOLERANCE_DAYS) continue;
      if (!closest || distance < daysBetween(closest.date, purchase.date!)) closest = expense;
    }
    if (!closest) continue;
    available.splice(available.indexOf(closest), 1);
    matchedExpenseBySequence.set(purchase.sequence, closest);
  }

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
