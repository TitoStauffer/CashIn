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

function cardOfx(transactions: Array<{ id: string; date: string; amount: string; name: string }>): Buffer {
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
    "<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>",
    "<CURDEF>BRL",
    "<CCACCTFROM><ACCTID>5555-0001</CCACCTFROM>",
    "<BANKTRANLIST>",
    body,
    "</BANKTRANLIST>",
    "</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>",
  ].join("\n"), "utf8");
}

// DEV-162: a purchase typed in by hand and then imported with the card statement used to be counted twice,
// because the duplicate check only compared imported items with each other. The import now compares each
// purchase with the manual expenses of the same card and flags the match as a possible duplicate.
test("PostgreSQL card import flags a purchase already typed in by hand on the same card", {
  skip: !testDatabaseUrl,
}, async () => {
  const schemaName = `card_manual_${randomBytes(8).toString("hex")}`;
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
      [`owner-${schemaName}@example.com`],
    )).rows[0]!.id;
    const walletId = (await database.query<{ id: string }>(
      "SELECT id FROM wallets WHERE owner_user_id = $1", [userId],
    )).rows[0]!.id;
    const categoryId = (await database.query<{ id: string }>(
      "INSERT INTO categories (user_id, wallet_id, name, nature) VALUES ($1, $2, 'Compras', 'expense') RETURNING id",
      [userId, walletId],
    )).rows[0]!.id;
    const cards = await database.query<{ id: string; alias: string }>(
      `INSERT INTO credit_cards (wallet_id, alias, closing_day, due_day)
       VALUES ($1, 'Principal', 10, 20), ($1, 'Outro', 10, 20)
       RETURNING id, alias`,
      [walletId],
    );
    const cardId = cards.rows.find((row) => row.alias === "Principal")!.id;
    const otherCardId = cards.rows.find((row) => row.alias === "Outro")!.id;
    const creditMethodId = (await database.query<{ id: string }>(
      "SELECT id FROM payment_methods WHERE wallet_id = $1 AND nature = 'credit_card' LIMIT 1", [walletId],
    )).rows[0]!.id;

    const token = createOpaqueToken();
    await new PostgresAuthRepository(database).createSession(userId, hashToken(token), new Date(Date.now() + 120_000));
    app = createApp(database);
    await app.ready();
    const headers = { cookie: `cashin_session=${token}`, "x-wallet-id": walletId };

    const typeIn = async (creditCardId: string, amount: string, date: string, description: string) => {
      const response = await app!.inject({
        method: "POST",
        url: "/expenses",
        headers,
        payload: { amount, date, description, categoryId, subcategoryId: null, paymentMethodId: creditMethodId, creditCardId },
      });
      assert.equal(response.statusCode, 201, response.body);
    };
    const upload = async (content: Buffer, fileName: string) => {
      const response = await app!.inject({
        method: "POST",
        url: "/financial-imports",
        headers: {
          ...headers, "content-type": "application/octet-stream",
          "x-file-name": fileName, "x-file-format": "ofx", "x-credit-card-id": cardId,
        },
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

    // 1. An earlier import of this card: its expense came from an import and is no manual entry.
    const earlier = await upload(cardOfx([{ id: "cinema-1", date: "2026-11-06", amount: "-40.00", name: "CINEMA" }]), "anterior.ofx");
    await categorize(earlier, "CINEMA");
    assert.equal((await confirm(earlier)).summary.imported, 1);

    // 2. Purchases typed in by hand.
    await typeIn(cardId, "50.00", "2026-11-03", "Mercado à mão");
    await typeIn(cardId, "80.00", "2026-11-01", "Farmácia à mão");
    await typeIn(cardId, "25.00", "2026-11-02", "Café à mão");
    await typeIn(otherCardId, "70.00", "2026-11-04", "Posto no outro cartão");

    const preview = await upload(cardOfx([
      { id: "mercado", date: "2026-11-05", amount: "-50.00", name: "MERCADO" },
      { id: "farmacia", date: "2026-11-05", amount: "-80.00", name: "FARMACIA" },
      { id: "padaria", date: "2026-11-02", amount: "-25.00", name: "PADARIA" },
      { id: "cafe", date: "2026-11-02", amount: "-25.00", name: "CAFE" },
      { id: "posto", date: "2026-11-04", amount: "-70.00", name: "POSTO" },
      { id: "cinema-2", date: "2026-11-06", amount: "-40.00", name: "CINEMA INGRESSO" },
    ]), "fatura.ofx");

    // Same amount two days apart on the same card: a possible duplicate the person can still import.
    const mercado = byDescription(preview, "MERCADO");
    assert.equal(mercado.validationStatus, "duplicate");
    assert.equal(mercado.canIncludeDuplicate, true);
    assert.match(mercado.errorMessage ?? "", /lançada à mão neste cartão com o mesmo valor em 03\/11\/2026/);
    // Four days apart, a manual expense on another card and an expense that came from an import do not count.
    for (const description of ["FARMACIA", "POSTO", "CINEMA INGRESSO"]) {
      assert.notEqual(byDescription(preview, description).validationStatus, "duplicate", description);
    }
    // One manual coffee covers one of the two equal purchases: the first in the file.
    assert.equal(byDescription(preview, "PADARIA").validationStatus, "duplicate");
    assert.notEqual(byDescription(preview, "CAFE").validationStatus, "duplicate");

    // 3. The person releases MERCADO and categorizes the rest. PADARIA stays out, and at confirmation it still
    // holds the manual coffee: CAFE is not flagged in its place.
    assert.equal((await categorize(preview, "MERCADO", { includeDuplicate: true })).validationStatus, "valid");
    for (const description of ["FARMACIA", "CAFE", "POSTO", "CINEMA INGRESSO"]) await categorize(preview, description);
    const confirmed = await confirm(preview);
    assert.equal(confirmed.status, "completed");
    assert.equal(confirmed.summary.imported, 5);

    const statements = (await app.inject({ method: "GET", url: `/credit-cards/${cardId}/statements`, headers })).json() as {
      items: Array<{ purchases: Array<{ description: string }> }>;
    };
    const descriptions = statements.items.flatMap((statement) => statement.purchases.map((purchase) => purchase.description));
    assert.ok(descriptions.includes("MERCADO"), "the released purchase is imported");
    assert.ok(!descriptions.includes("PADARIA"), "the flagged purchase stays out");

    // 4. A manual expense typed in between preview and confirmation is caught when confirming.
    const late = await upload(cardOfx([{ id: "livraria", date: "2026-11-07", amount: "-60.00", name: "LIVRARIA" }]), "tardia.ofx");
    assert.equal((await categorize(late, "LIVRARIA")).validationStatus, "valid");
    await typeIn(cardId, "60.00", "2026-11-08", "Livraria à mão");
    const revalidated = await confirm(late);
    assert.equal(revalidated.status, "preview");
    assert.equal(byDescription(revalidated, "LIVRARIA").validationStatus, "duplicate");
  } finally {
    await app?.close();
    await scopedPool?.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  }
});
