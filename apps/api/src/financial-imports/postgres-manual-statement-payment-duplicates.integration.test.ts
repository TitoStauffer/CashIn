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

// DEV-164: a statement payment recorded by hand and then imported with the bank statement used to become an
// expense too — the statement was already settled, so the reconciliation found nothing — and the money left the
// balance twice. The import now compares each outgoing line with the wallet's manual statement payments.
test("PostgreSQL bank import flags a line already recorded by hand as a statement payment", {
  skip: !testDatabaseUrl,
}, async () => {
  const schemaName = `manual_payment_${randomBytes(8).toString("hex")}`;
  const adminPool = new Pool({ connectionString: testDatabaseUrl });
  let scopedPool: Pool | undefined;
  let app: ReturnType<typeof createApp> | undefined;

  try {
    await adminPool.query(`CREATE SCHEMA ${schemaName}`);
    scopedPool = new Pool({ connectionString: testDatabaseUrl, options: `-c search_path=${schemaName}` });
    const database = createDatabase(scopedPool);
    await runMigrations(database);

    const users = await database.query<{ id: string; email: string }>(
      `INSERT INTO users (email, password_hash, email_verified_at)
       VALUES ($1, 'test-hash', now()), ($2, 'test-hash', now())
       RETURNING id, email`,
      [`payer-${schemaName}@example.com`, `outsider-${schemaName}@example.com`],
    );
    const userId = users.rows.find((row) => row.email.startsWith("payer-"))!.id;
    const outsiderId = users.rows.find((row) => row.email.startsWith("outsider-"))!.id;
    const wallets = await database.query<{ id: string; owner_user_id: string }>(
      "SELECT id, owner_user_id FROM wallets WHERE owner_user_id = ANY($1::uuid[])",
      [[userId, outsiderId]],
    );
    const walletId = wallets.rows.find((row) => row.owner_user_id === userId)!.id;
    const outsiderWalletId = wallets.rows.find((row) => row.owner_user_id === outsiderId)!.id;
    const categoryId = (await database.query<{ id: string }>(
      "INSERT INTO categories (user_id, wallet_id, name, nature) VALUES ($1, $2, 'Contas', 'expense') RETURNING id",
      [userId, walletId],
    )).rows[0]!.id;
    const cards = await database.query<{ id: string; alias: string }>(
      `INSERT INTO credit_cards (wallet_id, alias, closing_day, due_day)
       VALUES ($1, 'Principal', 10, 20), ($1, 'Secundário', 10, 20), ($2, 'De outra carteira', 10, 20)
       RETURNING id, alias`,
      [walletId, outsiderWalletId],
    );
    const cardId = (alias: string) => cards.rows.find((row) => row.alias === alias)!.id;
    const statements = await database.query<{ id: string; credit_card_id: string }>(
      `INSERT INTO credit_card_statements (wallet_id, credit_card_id, closing_date, due_date)
       VALUES ($1, $2, '2026-10-10', '2026-10-20'), ($1, $3, '2026-10-10', '2026-10-20'), ($4, $5, '2026-10-10', '2026-10-20')
       RETURNING id, credit_card_id`,
      [walletId, cardId("Principal"), cardId("Secundário"), outsiderWalletId, cardId("De outra carteira")],
    );
    const statementId = (alias: string) => statements.rows.find((row) => row.credit_card_id === cardId(alias))!.id;
    for (const alias of ["Principal", "Secundário", "De outra carteira"]) {
      const owner = alias === "De outra carteira" ? outsiderId : userId;
      const wallet = alias === "De outra carteira" ? outsiderWalletId : walletId;
      const method = (await database.query<{ id: string }>(
        "SELECT id FROM payment_methods WHERE wallet_id = $1 AND nature = 'credit_card' ORDER BY created_at LIMIT 1", [wallet],
      )).rows[0]!.id;
      await database.query(
        `INSERT INTO expenses (user_id, wallet_id, category_id, payment_method_id, payment_method_nature, credit_card_statement_id, amount, date, description)
         VALUES ($1, $2, $3, $4, 'credit_card', $5, 400.00, '2026-10-05', 'COMPRA')`,
        [owner, wallet, wallet === walletId ? categoryId : null, method, statementId(alias)],
      );
    }
    // A payment a bank import created is not manual, and a manual payment of another wallet is not this wallet's.
    await database.query(
      `INSERT INTO credit_card_statement_payments (wallet_id, user_id, credit_card_statement_id, amount, date, source)
       VALUES ($1, $2, $3, 90.00, '2026-10-19', 'bank_statement'), ($4, $5, $6, 60.00, '2026-10-19', 'manual')`,
      [walletId, userId, statementId("Secundário"), outsiderWalletId, outsiderId, statementId("De outra carteira")],
    );

    const token = createOpaqueToken();
    await new PostgresAuthRepository(database).createSession(userId, hashToken(token), new Date(Date.now() + 120_000));
    app = createApp(database);
    await app.ready();
    const headers = { cookie: `cashin_session=${token}`, "x-wallet-id": walletId };

    const pay = async (alias: string, date: string, amount?: string) => {
      const response = await app!.inject({
        method: "POST",
        url: `/credit-cards/${cardId(alias)}/statements/${statementId(alias)}/pay`,
        headers,
        payload: amount ? { date, amount } : { date },
      });
      assert.equal(response.statusCode, 200, response.body);
    };
    const upload = async (content: Buffer, fileName: string) => {
      const response = await app!.inject({
        method: "POST",
        url: "/financial-imports",
        headers: { ...headers, "content-type": "application/octet-stream", "x-file-name": fileName, "x-file-format": "ofx" },
        payload: content,
      });
      assert.equal(response.statusCode, 201, response.body);
      return response.json() as FinancialImportSession;
    };
    const byDescription = (session: FinancialImportSession, description: string) => (
      session.items!.find((item) => item.description === description)!
    );
    const categorize = async (session: FinancialImportSession, description: string, extra: Record<string, unknown> = {}) => {
      const item = byDescription(session, description);
      const response = await app!.inject({
        method: "PATCH",
        url: `/financial-imports/${session.id}/items/${item.id}`,
        headers,
        payload: { date: item.date, description, type: "expense", categoryId, subcategoryId: null, ...extra },
      });
      assert.equal(response.statusCode, 200, response.body);
      return response.json() as { validationStatus: string };
    };
    const confirm = async (session: FinancialImportSession) => {
      const response = await app!.inject({ method: "POST", url: `/financial-imports/${session.id}/confirm`, headers });
      assert.equal(response.statusCode, 200, response.body);
      return response.json() as FinancialImportSession & { summary: { imported: number } };
    };

    // 1. Payments recorded by hand: the whole Principal statement and part of the Secundário one.
    await pay("Principal", "2026-10-18");
    await pay("Secundário", "2026-10-19", "150.00");

    const preview = await upload(bankOfx([
      { id: "pix", date: "2026-10-20", amount: "-400.00", name: "PIX NU PAGAMENTOS SA" },
      { id: "ted", date: "2026-10-18", amount: "-400.00", name: "TED ENVIADA" },
      { id: "pgto", date: "2026-10-21", amount: "-150.00", name: "PGTO FATURA CARTAO" },
      { id: "debito", date: "2026-10-19", amount: "-90.00", name: "DEBITO AUTOMATICO" },
      { id: "boleto", date: "2026-10-19", amount: "-60.00", name: "BOLETO" },
      { id: "farmacia", date: "2026-10-22", amount: "-150.00", name: "FARMACIA" },
    ]), "extrato.ofx");

    // Same amount two days after the manual payment: a possible duplicate the person can still import.
    const pix = byDescription(preview, "PIX NU PAGAMENTOS SA");
    assert.equal(pix.validationStatus, "duplicate");
    assert.equal(pix.canIncludeDuplicate, true);
    assert.match(pix.errorMessage ?? "", /fatura do cartão Principal registrado à mão com o mesmo valor em 18\/10\/2026/);
    // One manual payment covers one line: the first in the file, even though TED is closer in date.
    assert.notEqual(byDescription(preview, "TED ENVIADA").validationStatus, "duplicate");
    // A line the reconciliation reads as a card payment is the same payment as the manual partial one.
    assert.equal(byDescription(preview, "PGTO FATURA CARTAO").validationStatus, "duplicate");
    // A payment created by a bank import and a manual payment of another wallet do not count.
    for (const description of ["DEBITO AUTOMATICO", "BOLETO", "FARMACIA"]) {
      assert.notEqual(byDescription(preview, description).validationStatus, "duplicate", description);
    }

    // 2. The person releases PIX and categorizes the rest. PGTO stays out, and at confirmation it still holds the
    // manual partial payment: FARMACIA, three days after it, is not flagged in its place.
    assert.equal((await categorize(preview, "PIX NU PAGAMENTOS SA", { includeDuplicate: true })).validationStatus, "valid");
    for (const description of ["TED ENVIADA", "DEBITO AUTOMATICO", "BOLETO", "FARMACIA"]) await categorize(preview, description);
    const confirmed = await confirm(preview);
    assert.equal(confirmed.status, "completed");
    assert.equal(confirmed.summary.imported, 5);

    // 3. A manual payment recorded between preview and confirmation is caught when confirming.
    const late = await upload(bankOfx([{ id: "late", date: "2026-10-22", amount: "-75.00", name: "TRANSFERENCIA" }]), "tardio.ofx");
    assert.equal((await categorize(late, "TRANSFERENCIA")).validationStatus, "valid");
    await pay("Secundário", "2026-10-22", "75.00");
    const revalidated = await confirm(late);
    assert.equal(revalidated.status, "preview");
    assert.equal(byDescription(revalidated, "TRANSFERENCIA").validationStatus, "duplicate");
  } finally {
    await app?.close();
    await scopedPool?.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  }
});
