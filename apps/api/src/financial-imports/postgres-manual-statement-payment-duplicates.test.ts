import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResultRow } from "pg";
import type { QueryExecutor } from "../database.js";
import type { ParsedFinancialImportItem } from "./financial-imports.types.js";
import { markManualStatementPaymentDuplicates } from "./postgres-manual-statement-payment-duplicates.js";

// DEV-164. The fake executor stands in for the query: it returns the manual statement payments the database would
// find for the wallet, and records the parameters, so these cases cover the matching rules without a schema.
// Leaving out payments created by a bank import and scoping by wallet are SQL, and the PostgreSQL integration
// test covers them.

const walletId = "22222222-2222-4222-8222-222222222222";

function executorWith(payments: Array<{ id: string; date: string; amount: string; card_name?: string }>) {
  const calls: Array<readonly unknown[]> = [];
  const rows = payments.map((payment) => ({ card_name: "Principal", ...payment }));
  const executor: QueryExecutor = {
    query: async <Row extends QueryResultRow>(_queryText: string, values: readonly unknown[] = []) => {
      calls.push(values);
      return { rows: rows as unknown as Row[], rowCount: rows.length };
    },
  };
  return { executor, calls };
}

function line(sequence: number, date: string, signedAmount: string, extra: Partial<ParsedFinancialImportItem> = {}): ParsedFinancialImportItem {
  return {
    sequence,
    date,
    signedAmount,
    description: `Linha ${sequence}`,
    type: "expense",
    validationStatus: "uncategorized",
    recordHash: `hash-${sequence}`,
    ...extra,
  };
}

test("an outgoing line with the amount of a manual statement payment up to three days apart is a possible duplicate", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00", card_name: "Nubank" }]);

  const [item] = await markManualStatementPaymentDuplicates(executor, walletId, [line(1, "2026-10-21", "-400.00")]);

  assert.equal(item!.validationStatus, "duplicate");
  assert.equal(item!.duplicateOverrideAllowed, true);
  assert.equal(
    item!.errorMessage,
    "Possível duplicidade: já existe um pagamento da fatura do cartão Nubank registrado à mão com o mesmo valor em 18/10/2026. Revise antes de importar.",
  );
});

test("a manual payment four days apart or with another amount does not flag the line", async () => {
  const { executor } = executorWith([
    { id: "far", date: "2026-10-14", amount: "400.00" },
    { id: "other-amount", date: "2026-10-18", amount: "400.01" },
  ]);

  const items = await markManualStatementPaymentDuplicates(executor, walletId, [line(1, "2026-10-18", "-400.00")]);

  assert.equal(items[0]!.validationStatus, "uncategorized");
});

test("a line reconciled with a statement is compared too, since it may be the same payment", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-19", amount: "150.00" }]);

  const [item] = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-19", "-150.00", { type: "transfer", validationStatus: "valid", creditCardStatementId: "s1" }),
  ]);

  assert.equal(item!.validationStatus, "duplicate");
});

test("one manual payment flags only one of two equal lines, the first in the file", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00" }]);

  const items = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-18", "-400.00"),
    line(2, "2026-10-18", "-400.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["duplicate", "uncategorized"]);
});

test("lines are matched in file order whatever order they arrive in, as when read back at confirmation", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00" }]);

  const items = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(2, "2026-10-18", "-400.00"),
    line(1, "2026-10-18", "-400.00"),
  ]);

  assert.deepEqual(items.map((item) => [item.sequence, item.validationStatus]), [[2, "uncategorized"], [1, "duplicate"]]);
});

test("a line another check already flagged as a possible duplicate keeps that reason", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00" }]);
  const inFile = "Possível duplicidade no mesmo arquivo (data, valor, tipo e descrição coincidem). Revise antes de importar.";

  const [item] = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-18", "-400.00", { validationStatus: "duplicate", duplicateOverrideAllowed: true, errorMessage: inFile }),
  ]);

  assert.equal(item!.errorMessage, inFile);
});

test("each line takes the closest free manual payment, so two manual payments cover two lines", async () => {
  const { executor } = executorWith([
    { id: "early", date: "2026-10-15", amount: "90.00", card_name: "Principal" },
    { id: "late", date: "2026-10-18", amount: "90.00", card_name: "Secundário" },
  ]);

  const items = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-18", "-90.00"),
    line(2, "2026-10-16", "-90.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["duplicate", "duplicate"]);
  assert.match(items[0]!.errorMessage ?? "", /Secundário .* 18\/10\/2026/);
  assert.match(items[1]!.errorMessage ?? "", /Principal .* 15\/10\/2026/);
});

test("incoming lines, wallet transfers, invalid lines and confirmed reimports do not take a manual payment", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00" }]);

  const items = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-18", "400.00", { type: "income" }),
    line(2, "2026-10-18", "400.00", { type: "transfer" }),
    line(3, "2026-10-18", "-400.00", { type: "transfer", walletTransferId: "t1" }),
    line(4, "2026-10-18", "-400.00", { type: "transfer", transferCounterpartWalletId: "w2" }),
    line(5, "2026-10-18", "-400.00", { validationStatus: "invalid" }),
    line(6, "2026-10-18", "-400.00", { validationStatus: "duplicate", duplicateOverrideAllowed: false, errorMessage: "já foi importada" }),
    line(7, "2026-10-18", "-400.00"),
  ]);

  assert.deepEqual(
    items.map((item) => item.validationStatus),
    ["uncategorized", "uncategorized", "uncategorized", "uncategorized", "invalid", "duplicate", "duplicate"],
  );
  assert.equal(items[5]!.errorMessage, "já foi importada");
  assert.match(items[6]!.errorMessage ?? "", /registrado à mão/);
});

test("a line the person released stays importable and keeps the manual payment away from the next one", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00" }]);

  const items = await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-18", "-400.00", { validationStatus: "valid", acceptedDuplicateFingerprint: "hash-1" }),
    line(2, "2026-10-18", "-400.00"),
  ]);

  assert.deepEqual(items.map((item) => item.validationStatus), ["valid", "uncategorized"]);
});

test("at confirmation a line the preview flagged still holds its manual payment", async () => {
  const { executor } = executorWith([{ id: "p1", date: "2026-10-18", amount: "400.00" }]);
  const validOnly = [line(2, "2026-10-18", "-400.00", { validationStatus: "valid" })];

  const items = await markManualStatementPaymentDuplicates(executor, walletId, validOnly, [
    { sequence: 1, type: "expense", date: "2026-10-18", signedAmount: "-400.00", validationStatus: "duplicate", duplicateOverrideAllowed: true },
    { sequence: 2, type: "expense", date: "2026-10-18", signedAmount: "-400.00", validationStatus: "valid" },
  ]);

  assert.equal(items[0]!.validationStatus, "valid");
});

test("the query looks for manual payments of the wallet, three days around the lines, with their amounts", async () => {
  const { executor, calls } = executorWith([]);

  await markManualStatementPaymentDuplicates(executor, walletId, [
    line(1, "2026-10-30", "-10.00"),
    line(2, "2026-10-02", "-12.5"),
  ]);

  assert.deepEqual(calls, [[walletId, "2026-09-29", "2026-11-02", ["10.00", "12.50"]]]);
});

test("a statement without outgoing lines does not query the database", async () => {
  const { executor, calls } = executorWith([]);

  await markManualStatementPaymentDuplicates(executor, walletId, [line(1, "2026-10-02", "25.00", { type: "income" })]);

  assert.equal(calls.length, 0);
});
