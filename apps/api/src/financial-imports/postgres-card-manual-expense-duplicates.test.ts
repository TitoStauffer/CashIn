import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResultRow } from "pg";
import type { QueryExecutor } from "../database.js";
import type { ParsedFinancialImportItem } from "./financial-imports.types.js";
import { markManualCardExpenseDuplicates } from "./postgres-card-manual-expense-duplicates.js";

// DEV-162. The fake executor stands in for the query: it returns the manual expenses the database would find for
// the card, and records the parameters, so these cases cover the matching rules without a schema. Scoping by card
// and leaving out expenses that came from an import are SQL, and the PostgreSQL integration test covers them.

const walletId = "22222222-2222-4222-8222-222222222222";
const cardId = "11111111-1111-4111-8111-111111111111";

function executorWith(expenses: Array<{ id: string; date: string; amount: string }>) {
  const calls: Array<readonly unknown[]> = [];
  const executor: QueryExecutor = {
    query: async <Row extends QueryResultRow>(_queryText: string, values: readonly unknown[] = []) => {
      calls.push(values);
      return { rows: expenses as unknown as Row[], rowCount: expenses.length };
    },
  };
  return { executor, calls };
}

function purchase(sequence: number, date: string, signedAmount: string, extra: Partial<ParsedFinancialImportItem> = {}): ParsedFinancialImportItem {
  return {
    sequence,
    date,
    signedAmount,
    description: `Compra ${sequence}`,
    type: "expense",
    validationStatus: "uncategorized",
    recordHash: `hash-${sequence}`,
    ...extra,
  };
}

test("a purchase with the amount of a manual expense up to three days apart is a possible duplicate", async () => {
  const { executor } = executorWith([{ id: "m1", date: "2026-11-03", amount: "50.00" }]);

  const [item] = await markManualCardExpenseDuplicates(executor, walletId, cardId, [purchase(1, "2026-11-06", "-50.00")]);

  assert.equal(item!.validationStatus, "duplicate");
  assert.equal(item!.duplicateOverrideAllowed, true);
  assert.equal(
    item!.errorMessage,
    "Possível duplicidade: já existe uma despesa lançada à mão neste cartão com o mesmo valor em 03/11/2026. Revise antes de importar.",
  );
});

test("a manual expense four days apart or with another amount does not flag the purchase", async () => {
  const { executor } = executorWith([
    { id: "far", date: "2026-11-01", amount: "80.00" },
    { id: "other-amount", date: "2026-11-05", amount: "80.01" },
  ]);

  const items = await markManualCardExpenseDuplicates(executor, walletId, cardId, [purchase(1, "2026-11-05", "-80.00")]);

  assert.equal(items[0]!.validationStatus, "uncategorized");
});

test("a purchase exported with a positive amount, as in a card CSV, is compared by its absolute value", async () => {
  const { executor } = executorWith([{ id: "m1", date: "2026-11-05", amount: "7.50" }]);

  const [item] = await markManualCardExpenseDuplicates(executor, walletId, cardId, [purchase(1, "2026-11-05", "7.5")]);

  assert.equal(item!.validationStatus, "duplicate");
});

test("one manual expense flags only one of two equal purchases, the first in the file", async () => {
  const { executor } = executorWith([{ id: "m1", date: "2026-11-02", amount: "25.00" }]);

  const items = await markManualCardExpenseDuplicates(executor, walletId, cardId, [
    purchase(1, "2026-11-02", "-25.00"),
    purchase(2, "2026-11-02", "-25.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["duplicate", "uncategorized"]);
});

test("each purchase takes the closest free manual expense, so two manual entries cover two purchases", async () => {
  const { executor } = executorWith([
    { id: "early", date: "2026-11-01", amount: "30.00" },
    { id: "late", date: "2026-11-04", amount: "30.00" },
  ]);

  const items = await markManualCardExpenseDuplicates(executor, walletId, cardId, [
    purchase(1, "2026-11-04", "-30.00"),
    purchase(2, "2026-11-02", "-30.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["duplicate", "duplicate"]);
  assert.match(items[0]!.errorMessage ?? "", /04\/11\/2026/);
  assert.match(items[1]!.errorMessage ?? "", /01\/11\/2026/);
});

test("a purchase the person released stays importable and keeps the manual expense away from the next one", async () => {
  const { executor } = executorWith([{ id: "m1", date: "2026-11-02", amount: "25.00" }]);

  const items = await markManualCardExpenseDuplicates(executor, walletId, cardId, [
    purchase(1, "2026-11-02", "-25.00", { validationStatus: "valid", acceptedDuplicateFingerprint: "hash-1" }),
    purchase(2, "2026-11-02", "-25.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["valid", "uncategorized"]);
});

test("at confirmation a purchase the preview flagged still holds its manual expense", async () => {
  const { executor } = executorWith([{ id: "m1", date: "2026-11-02", amount: "25.00" }]);
  const validOnly = [purchase(2, "2026-11-02", "-25.00", { validationStatus: "valid" })];

  const items = await markManualCardExpenseDuplicates(executor, walletId, cardId, validOnly, [
    { sequence: 1, type: "expense", date: "2026-11-02", signedAmount: "-25.00", validationStatus: "duplicate", duplicateOverrideAllowed: true },
    { sequence: 2, type: "expense", date: "2026-11-02", signedAmount: "-25.00", validationStatus: "valid" },
  ]);

  assert.equal(items[0]!.validationStatus, "valid");
});

test("a confirmed reimport, an invalid line or a card credit does not take a manual expense", async () => {
  const { executor } = executorWith([{ id: "m1", date: "2026-11-02", amount: "25.00" }]);

  const items = await markManualCardExpenseDuplicates(executor, walletId, cardId, [
    purchase(1, "2026-11-02", "-25.00", { validationStatus: "duplicate", duplicateOverrideAllowed: false, errorMessage: "já foi importada" }),
    purchase(2, "2026-11-02", "-25.00", { validationStatus: "invalid" }),
    purchase(3, "2026-11-02", "25.00", { type: "card_credit" }),
    purchase(4, "2026-11-02", "-25.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["duplicate", "invalid", "uncategorized", "duplicate"]);
  assert.equal(items[0]!.errorMessage, "já foi importada");
  assert.match(items[3]!.errorMessage ?? "", /lançada à mão/);
});

test("the query looks for manual expenses of the card, three days around the purchases, with their amounts", async () => {
  const { executor, calls } = executorWith([]);

  await markManualCardExpenseDuplicates(executor, walletId, cardId, [
    purchase(1, "2026-11-30", "-10.00"),
    purchase(2, "2026-11-02", "-12.5"),
  ]);

  assert.deepEqual(calls, [[walletId, cardId, "2026-10-30", "2026-12-03", ["10.00", "12.50"]]]);
});

test("an import without purchases does not query the database", async () => {
  const { executor, calls } = executorWith([]);

  await markManualCardExpenseDuplicates(executor, walletId, cardId, [purchase(1, "2026-11-02", "25.00", { type: "card_credit" })]);

  assert.equal(calls.length, 0);
});
