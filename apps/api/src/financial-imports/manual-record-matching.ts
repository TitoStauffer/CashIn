import { normalizeSignedAmount } from "./financial-imports.fingerprint.js";
import type { FinancialImportItemStatus, FinancialImportItemType } from "./financial-imports.types.js";

// The matching shared by the comparisons of an import with what the person typed in by hand: purchases of a card
// statement with manual card expenses (DEV-162) and outgoing bank lines with manual statement payments (DEV-164).
// A person usually records the movement on the day it happens and the bank or issuer may post it a few days
// later, so a manual record and a line match by amount with a date at most this many days apart.
export const MANUAL_RECORD_DATE_TOLERANCE_DAYS = 3;

const DAY_IN_MS = 86_400_000;

/** A record typed in by hand, with its amount already absolute. */
export type ManualRecord = { id: string; date: string; amount: string };

/** The part of an import line the matching reads. */
export type ManualMatchLine = { sequence: number; date: string; signedAmount: string };

export function absoluteAmount(signedAmount: string): string {
  const normalized = normalizeSignedAmount(signedAmount);
  return normalized.startsWith("-") ? normalized.slice(1) : normalized;
}

function daysBetween(left: string, right: string): number {
  return Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) / DAY_IN_MS;
}

function shiftDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_IN_MS).toISOString().slice(0, 10);
}

export function formatDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

/** The date range and the amounts the query for manual records of these lines has to cover. */
export function manualRecordSearchWindow(lines: ManualMatchLine[]): { from: string; to: string; amounts: string[] } {
  const dates = lines.map((line) => line.date).sort((left, right) => left.localeCompare(right));
  return {
    from: shiftDays(dates[0]!, -MANUAL_RECORD_DATE_TOLERANCE_DAYS),
    to: shiftDays(dates[dates.length - 1]!, MANUAL_RECORD_DATE_TOLERANCE_DAYS),
    amounts: [...new Set(lines.map((line) => absoluteAmount(line.signedAmount)))],
  };
}

// One manual record covers at most one line: two equal coffees on the statement and one typed in by hand are one
// duplicate and one new movement. Lines are matched in file order, each with the closest free record of the same
// amount, so the outcome does not depend on the order the database returns the records.
export function matchManualRecords<Record extends ManualRecord>(
  lines: ManualMatchLine[],
  records: Record[],
): Map<number, Record> {
  const available = [...records];
  const matched = new Map<number, Record>();
  for (const line of [...lines].sort((left, right) => left.sequence - right.sequence)) {
    const amount = absoluteAmount(line.signedAmount);
    let closest: Record | null = null;
    for (const record of available) {
      if (record.amount !== amount) continue;
      const distance = daysBetween(record.date, line.date);
      if (distance > MANUAL_RECORD_DATE_TOLERANCE_DAYS) continue;
      if (!closest || distance < daysBetween(closest.date, line.date)) closest = record;
    }
    if (!closest) continue;
    available.splice(available.indexOf(closest), 1);
    matched.set(line.sequence, closest);
  }
  return matched;
}

/** The part of an import item that decides whether it takes part in a matching with manual records. */
export type ManualMatchParticipant = {
  sequence: number;
  type: FinancialImportItemType;
  date?: string | null;
  signedAmount?: string | null;
  validationStatus?: FinancialImportItemStatus;
  duplicateOverrideAllowed?: boolean;
  walletTransferId?: string | null;
  transferCounterpartWalletId?: string | null;
};
