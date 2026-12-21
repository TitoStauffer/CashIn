import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { createApp } from "../app.js";
import { PostgresAuthRepository } from "../auth/postgres-auth.repository.js";
import { createOpaqueToken, hashToken } from "../auth/token.js";
import { createDatabase, runMigrations } from "../database.js";
import type { FinancialImportSession } from "./financial-imports.types.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function bankOfx(transactions: Array<{ id: string; date: string; amount: string; name: string }>): Buffer {
  const body = transactions.map((transaction) => [
    "<STMTTRN>",
    `<TRNTYPE>${transaction.amount.startsWith("-") ? "DEBIT" : "CREDIT"}`,
    `<DTPOSTED>${transaction.date.replaceAll("-", "")}120000[-3:BRT]`,
    `<TRNAMT>${transaction.amount}`,
    `<FITID>${transaction.id}`,
    `<NAME>${transaction.name}`,
    "</STMTTRN>",
  ].join("\n")).join("\n");
  return Buffer.from([
    "OFXHEADER:100", "DATA:OFXSGML", "VERSION:102", "ENCODING:UTF-8", "CHARSET:UTF-8", "",
    "<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>",
    "<CURDEF>BRL",
    "<BANKACCTFROM><BANKID>001<ACCTID>12345-6<ACCTTYPE>CHECKING</BANKACCTFROM>",
    "<BANKTRANLIST>", body, "</BANKTRANLIST>",
    "</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>",
  ].join("\n"), "utf8");
}

// DEV-165: a statement payment printed without naming the card ("PIX NU PAGAMENTOS SA") used to become an expense,
// and the statement was counted twice. The preview now offers it as the payment of the open statement whose balance
// is exactly its amount, and waits for the person to confirm.
test("PostgreSQL bank import offers an unnamed payment as the statement with the same balance", {
  skip: !testDatabaseUrl,
}, async () => {
  const schemaName = `amount_payment_${randomBytes(8).toString("hex")}`;
  const adminPool = new Pool({ connectionString: testDatabaseUrl });
  let scopedPool: Pool | undefined;
  let app: ReturnType<typeof createApp> | undefined;

  try {
    await adminPool.query(`CREATE SCHEMA ${schemaName}`);
    scopedPool = new Pool({ connectionString: testDatabaseUrl, options: `-c search_path=${schemaName}` });
    const database = createDatabase(scopedPool);
    await runMigrations(database);

    const userId = (await database.query<{ id: string }>(
      "INSERT INTO users (email, password_hash, email_verified_at) VALUES ($1, 'test-hash', now()) RETURNING id",
      [`payer-${schemaName}@example.com`],
    )).rows[0]!.id;
    const walletId = (await database.query<{ id: string }>(
      "SELECT id FROM wallets WHERE owner_user_id = $1", [userId],
    )).rows[0]!.id;
    const categoryId = (await database.query<{ id: string }>(
      "INSERT INTO categories (user_id, wallet_id, name, nature) VALUES ($1, $2, 'Contas', 'expense') RETURNING id",
      [userId, walletId],
    )).rows[0]!.id;
    const cards = await database.query<{ id: string; alias: string }>(
      `INSERT INTO credit_cards (wallet_id, alias, closing_day, due_day)
       VALUES ($1, 'Nubank', 10, 20), ($1, 'Inter', 10, 20), ($1, 'C6', 10, 20)
       RETURNING id, alias`,
      [walletId],
    );
    const cardId = (alias: string) => cards.rows.find((row) => row.alias === alias)!.id;
    const statements = await database.query<{ id: string; credit_card_id: string }>(
      `INSERT INTO credit_card_statements (wallet_id, credit_card_id, closing_date, due_date)
       VALUES ($1, $2, '2026-10-10', '2026-10-20'), ($1, $3, '2026-10-10', '2026-10-20'), ($1, $4, '2026-10-10', '2026-10-20')
       RETURNING id, credit_card_id`,
      [walletId, cardId("Nubank"), cardId("Inter"), cardId("C6")],
    );
    const statementId = (alias: string) => statements.rows.find((row) => row.credit_card_id === cardId(alias))!.id;
    const creditMethodId = (await database.query<{ id: string }>(
      "SELECT id FROM payment_methods WHERE wallet_id = $1 AND nature = 'credit_card' ORDER BY created_at LIMIT 1", [walletId],
    )).rows[0]!.id;
    // Nubank owes 1.234,56 alone; Inter and C6 owe the same 300,00, so a line of 300,00 is ambiguous.
    for (const [alias, amount] of [["Nubank", "1234.56"], ["Inter", "300.00"], ["C6", "300.00"]] as const) {
      await database.query(
        `INSERT INTO expenses (user_id, wallet_id, category_id, payment_method_id, payment_method_nature, credit_card_statement_id, amount, date, description)
         VALUES ($1, $2, $3, $4, 'credit_card', $5, $6::numeric, '2026-10-05', 'COMPRA')`,
        [userId, walletId, categoryId, creditMethodId, statementId(alias), amount],
      );
    }

    const token = createOpaqueToken();
    await new PostgresAuthRepository(database).createSession(userId, hashToken(token), new Date(Date.now() + 120_000));
    app = createApp(database);
    await app.ready();
    const headers = { cookie: `cashin_session=${token}`, "x-wallet-id": walletId };

    const upload = await app.inject({
      method: "POST",
      url: "/financial-imports",
      headers: { ...headers, "content-type": "application/octet-stream", "x-file-name": "extrato.ofx", "x-file-format": "ofx" },
      payload: bankOfx([
        { id: "pix", date: "2026-10-20", amount: "-1234.56", name: "PIX NU PAGAMENTOS SA" },
        { id: "debito", date: "2026-10-21", amount: "-300.00", name: "DEB AUTOMATICO" },
        { id: "mercado", date: "2026-10-21", amount: "-1234.50", name: "MERCADO" },
      ]),
    });
    assert.equal(upload.statusCode, 201, upload.body);
    const preview = upload.json() as FinancialImportSession;
    const byDescription = (description: string) => preview.items!.find((item) => item.description === description)!;

    // One statement with that exact balance: offered as its payment, still waiting for the person.
    const pix = byDescription("PIX NU PAGAMENTOS SA");
    assert.equal(pix.type, "transfer");
    assert.equal(pix.validationStatus, "uncategorized");
    assert.equal(pix.creditCardStatementId, statementId("Nubank"));
    assert.match(pix.errorMessage ?? "", /valor exato da fatura em aberto do cartão Nubank com vencimento em 20\/10\/2026/);
    // Two statements with that balance: the person chooses.
    const debito = byDescription("DEB AUTOMATICO");
    assert.equal(debito.type, "transfer");
    assert.equal(debito.creditCardStatementId, null);
    assert.match(debito.errorMessage ?? "", /mais de uma fatura em aberto/);
    // A different amount stays an expense.
    assert.equal(byDescription("MERCADO").type, "expense");

    // Reading the preview again lists the candidates, and the preselected statement among them.
    const reloaded = (await app.inject({ method: "GET", url: `/financial-imports/${preview.id}`, headers })).json() as FinancialImportSession;
    const reloadedPix = reloaded.items!.find((item) => item.id === pix.id)!;
    assert.ok(reloadedPix.statementCandidates!.some((candidate) => candidate.statementId === statementId("Nubank")));

    // The person confirms PIX as it was offered and keeps DEB AUTOMATICO as an expense.
    const patch = (itemId: string, payload: Record<string, unknown>) => app!.inject({
      method: "PATCH", url: `/financial-imports/${preview.id}/items/${itemId}`, headers, payload,
    });
    const confirmedPix = await patch(pix.id, {
      date: pix.date, description: pix.description, type: "transfer", categoryId: null, subcategoryId: null,
      creditCardStatementId: statementId("Nubank"),
    });
    assert.equal(confirmedPix.statusCode, 200, confirmedPix.body);
    assert.equal(confirmedPix.json().validationStatus, "valid");
    const keptExpense = await patch(debito.id, {
      date: debito.date, description: debito.description, type: "expense", categoryId, subcategoryId: null,
    });
    assert.equal(keptExpense.statusCode, 200, keptExpense.body);
    assert.equal(keptExpense.json().validationStatus, "valid");

    const confirmed = await app.inject({ method: "POST", url: `/financial-imports/${preview.id}/confirm`, headers });
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    assert.equal((confirmed.json() as { summary: { imported: number } }).summary.imported, 2);

    // The payment settled the statement and was not posted as an expense.
    const nubankStatements = (await app.inject({ method: "GET", url: `/credit-cards/${cardId("Nubank")}/statements`, headers })).json() as {
      items: Array<{ outstandingAmount: string; payments: Array<{ amount: string; source: string }> }>;
    };
    assert.equal(nubankStatements.items[0]!.outstandingAmount, "0.00");
    assert.deepEqual(nubankStatements.items[0]!.payments.map((payment) => [payment.amount, payment.source]), [["1234.56", "bank_statement"]]);
    const expenses = await database.query<{ description: string }>(
      "SELECT description FROM expenses WHERE wallet_id = $1 AND credit_card_statement_id IS NULL ORDER BY description", [walletId],
    );
    assert.deepEqual(expenses.rows.map((row) => row.description), ["DEB AUTOMATICO"]);
  } finally {
    await app?.close();
    await scopedPool?.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  }
});
