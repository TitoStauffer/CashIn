import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResultRow } from "pg";
import type { QueryExecutor } from "../database.js";
import type { ParsedFinancialImportItem } from "./financial-imports.types.js";
import { markInFileDuplicates } from "./postgres-financial-imports.duplicates.js";
import { AMBIGUOUS_AMOUNT_MESSAGE, reconcileBankStatementLines, suggestStatementPaymentsByAmount } from "./postgres-statement-payment-by-amount.js";

// DEV-165. The fake executor stands in for the candidate query of the reconciliation by description: it returns
// the open statements the database would find near the line's date, so these cases cover the suggestion rules
// without a schema. The PostgreSQL integration test covers the whole preview, the save and the confirmation.

const walletId = "22222222-2222-4222-8222-222222222222";

type Statement = { id: string; card: string; due: string; outstanding: string };

function executorWith(statements: Statement[]) {
  const calls: Array<readonly unknown[]> = [];
  const rows = statements.map((statement) => ({
    statement_id: statement.id,
    credit_card_id: `card-${statement.id}`,
    credit_card_name: statement.card,
    closing_date: "2026-10-10",
    due_date: statement.due,
    outstanding_amount: statement.outstanding,
  }));
  const executor: QueryExecutor = {
    query: async <Row extends QueryResultRow>(_queryText: string, values: readonly unknown[] = []) => {
      calls.push(values);
      return { rows: rows as unknown as Row[], rowCount: rows.length };
    },
  };
  return { executor, calls };
}

function line(sequence: number, signedAmount: string, extra: Partial<ParsedFinancialImportItem> = {}): ParsedFinancialImportItem {
  return {
    sequence,
    date: "2026-10-20",
    signedAmount,
    description: "PIX NU PAGAMENTOS SA",
    type: "expense",
    validationStatus: "uncategorized",
    recordHash: `hash-${sequence}`,
    ...extra,
  };
}

const nubank: Statement = { id: "s1", card: "Nubank", due: "2026-10-20", outstanding: "1234.56" };

test("an outgoing line with the exact outstanding balance of one open statement waits as its payment", async () => {
  const { executor } = executorWith([nubank, { id: "s2", card: "Inter", due: "2026-10-25", outstanding: "300.00" }]);

  const [item] = await suggestStatementPaymentsByAmount(executor, walletId, [line(1, "-1234.56")]);

  assert.equal(item!.type, "transfer");
  assert.equal(item!.creditCardStatementId, "s1");
  // The amount alone is weaker than the description: the person still has to confirm.
  assert.equal(item!.validationStatus, "uncategorized");
  assert.equal(
    item!.errorMessage,
    "Esta saída tem o valor exato da fatura em aberto do cartão Nubank com vencimento em 20/10/2026. Se for o pagamento dela, salve para confirmar; se não, mude o tipo para despesa.",
  );
  assert.notEqual(item!.recordHash, "hash-1");
});

test("an amount that differs by one cent stays the expense the parser read", async () => {
  const { executor } = executorWith([nubank]);

  const [item] = await suggestStatementPaymentsByAmount(executor, walletId, [line(1, "-1234.55")]);

  assert.equal(item!.type, "expense");
  assert.equal(item!.creditCardStatementId, undefined);
  assert.equal(item!.errorMessage, undefined);
});

test("two open statements with the same balance leave the choice to the person", async () => {
  const { executor } = executorWith([nubank, { id: "s2", card: "Inter", due: "2026-10-22", outstanding: "1234.56" }]);

  const [item] = await suggestStatementPaymentsByAmount(executor, walletId, [line(1, "-1234.56")]);

  assert.equal(item!.type, "transfer");
  assert.equal(item!.creditCardStatementId, null);
  assert.equal(item!.validationStatus, "uncategorized");
  assert.equal(item!.errorMessage, AMBIGUOUS_AMOUNT_MESSAGE);
});

test("a statement is offered to one line only, and not again after the reconciliation by description took it", async () => {
  const { executor } = executorWith([nubank]);

  const items = await suggestStatementPaymentsByAmount(executor, walletId, [
    line(1, "-1234.56"),
    line(2, "-1234.56"),
  ]);
  assert.deepEqual(items.map((item) => [item.type, item.creditCardStatementId ?? null]), [["transfer", "s1"], ["expense", null]]);

  const afterDescription = await suggestStatementPaymentsByAmount(executor, walletId, [
    line(1, "-1234.56", { type: "transfer", description: "PAGAMENTO FATURA", creditCardStatementId: "s1", validationStatus: "valid" }),
    line(2, "-1234.56"),
  ]);
  assert.equal(afterDescription[1]!.type, "expense");
});

test("a repeat of an offered line in the same file stays a possible duplicate of it", async () => {
  const { executor } = executorWith([nubank]);
  const twin = { recordHash: "same-identity" };

  const items = markInFileDuplicates(await suggestStatementPaymentsByAmount(executor, walletId, [
    line(1, "-1234.56", twin),
    line(2, "-1234.56", twin),
  ]));

  assert.deepEqual(items.map((item) => [item.type, item.creditCardStatementId ?? null]), [["transfer", "s1"], ["transfer", null]]);
  assert.equal(items[0]!.validationStatus, "uncategorized");
  assert.equal(items[1]!.validationStatus, "duplicate");
  assert.equal(items[1]!.duplicateOverrideAllowed, true);
});

test("lines that are not ordinary outgoing expenses are left alone", async () => {
  const { executor, calls } = executorWith([nubank]);
  const untouched: ParsedFinancialImportItem[] = [
    line(1, "1234.56", { type: "income" }),
    line(2, "-1234.56", { description: "PAGAMENTO CARTAO" }),
    line(3, "-1234.56", { type: "transfer", walletTransferId: "t1" }),
    line(4, "-1234.56", { transferCounterpartWalletId: "w2" }),
    line(5, "-1234.56", { walletTransferId: "t2" }),
    line(6, "-1234.56", { categoryId: "c1", validationStatus: "valid", categorizationSource: "rule" }),
    line(7, "-1234.56", { validationStatus: "invalid" }),
    line(8, "-1234.56", { validationStatus: "duplicate", duplicateOverrideAllowed: true }),
    line(9, "1234.56"),
    line(10, "-1234.56", { date: null }),
    // A transfer the parser declared, still waiting for the other wallet: not an expense, so not offered.
    line(11, "-1234.56", { type: "transfer" }),
  ];

  const items = await suggestStatementPaymentsByAmount(executor, walletId, untouched);

  assert.deepEqual(items, untouched);
  assert.equal(calls.length, 0);
});

test("the candidates are read once per date, for the wallet and around the line's date", async () => {
  const { executor, calls } = executorWith([]);

  await suggestStatementPaymentsByAmount(executor, walletId, [
    line(1, "-10.00"),
    line(2, "-20.00"),
    line(3, "-30.00", { date: "2026-10-21" }),
  ]);

  assert.deepEqual(calls.map((values) => values.slice(0, 2)), [[walletId, "2026-10-20"], [walletId, "2026-10-21"]]);
});

test("the preview reads the open statements of a date once, for the description and for the amount", async () => {
  const statementQueries: Array<readonly unknown[]> = [];
  const executor: QueryExecutor = {
    query: async <Row extends QueryResultRow>(queryText: string, values: readonly unknown[] = []) => {
      if (!queryText.includes("FROM credit_card_statements AS statement")) return { rows: [] as Row[], rowCount: 0 };
      statementQueries.push(values);
      const rows = [{
        statement_id: "s1", credit_card_id: "card-s1", credit_card_name: "Nubank",
        closing_date: "2026-10-10", due_date: "2026-10-20", outstanding_amount: "1234.56",
      }];
      return { rows: rows as unknown as Row[], rowCount: rows.length };
    },
  };

  const items = await reconcileBankStatementLines(executor, walletId, [
    line(1, "-50.00", { description: "PAGAMENTO CARTAO" }),
    line(2, "-1234.56"),
  ]);

  assert.equal(statementQueries.length, 1);
  assert.equal(items[1]!.creditCardStatementId, "s1");
});
