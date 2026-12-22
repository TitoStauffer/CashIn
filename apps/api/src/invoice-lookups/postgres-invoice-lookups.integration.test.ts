import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { createDatabase, runMigrations } from "../database.js";
import { PostgresInvoiceLookupsRepository } from "./postgres-invoice-lookups.repository.js";
import { draftFor } from "./invoice-lookups-test-fixture.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const KEY = "35261211222333000181650010000000011000079199";
const OTHER_KEY = "35261211222333000181650010000000021000158380";

test("PostgreSQL invoice lookups are reused per wallet, leased to one worker at a time and expire", {
  skip: !testDatabaseUrl,
}, async () => {
  const schemaName = `invoice_lookup_${randomBytes(8).toString("hex")}`;
  const adminPool = new Pool({ connectionString: testDatabaseUrl });
  let scopedPool: Pool | undefined;
  try {
    await adminPool.query(`CREATE SCHEMA ${schemaName}`);
    scopedPool = new Pool({ connectionString: testDatabaseUrl, options: `-c search_path=${schemaName}` });
    const database = createDatabase(scopedPool);
    await runMigrations(database);
    const users = await database.query<{ id: string; email: string }>(
      `INSERT INTO users (email, password_hash, email_verified_at)
       VALUES ($1, 'test-hash', now()), ($2, 'test-hash', now()) RETURNING id, email`,
      [`lookup-${schemaName}@example.com`, `lookup-other-${schemaName}@example.com`],
    );
    const userId = users.rows.find((row) => row.email === `lookup-${schemaName}@example.com`)!.id;
    const otherUserId = users.rows.find((row) => row.email === `lookup-other-${schemaName}@example.com`)!.id;
    const wallets = await database.query<{ owner_user_id: string; id: string }>(
      "SELECT owner_user_id, id FROM wallets WHERE owner_user_id = ANY($1::uuid[])", [[userId, otherUserId]],
    );
    const walletId = wallets.rows.find((row) => row.owner_user_id === userId)!.id;
    const otherWalletId = wallets.rows.find((row) => row.owner_user_id === otherUserId)!.id;
    const repository = new PostgresInvoiceLookupsRepository(database);

    // Two simultaneous requests for the same invoice share one lookup.
    const [firstOrNull, second] = await Promise.all([
      repository.createOrReuse(userId, walletId, KEY, 5),
      repository.createOrReuse(userId, walletId, KEY, 5),
    ]);
    const first = firstOrNull!;
    assert.equal(first.id, second?.id);
    assert.equal(first.status, "pending");
    const elsewhere = (await repository.createOrReuse(otherUserId, otherWalletId, KEY, 5))!;
    assert.notEqual(elsewhere.id, first.id);
    assert.equal(await repository.find(otherWalletId, first.id), null);

    // A worker skips a lookup another worker holds instead of waiting for it.
    const holder = await scopedPool.connect();
    try {
      await holder.query("BEGIN");
      const held = await holder.query<{ id: string }>(
        "SELECT id FROM invoice_lookups ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE",
      );
      const heldId = held.rows[0]!.id;
      const skipped = await Promise.race([
        repository.claimNext(120),
        new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 3000)),
      ]);
      assert.ok(skipped !== "blocked", "claimNext waited for the held lookup");
      assert.equal(skipped?.id, [first.id, elsewhere.id].find((id) => id !== heldId));
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    await database.query("UPDATE invoice_lookups SET locked_until = NULL, attempts = 0");

    // Two workers never take the same lookup, and a leased lookup waits for its lease to run out.
    const claims = await Promise.all([repository.claimNext(120), repository.claimNext(120), repository.claimNext(120)]);
    const claimedIds = claims.filter((claim) => claim !== null).map((claim) => claim!.id).sort();
    assert.deepEqual(claimedIds, [first.id, elsewhere.id].sort());
    assert.equal(await repository.claimNext(120), null);
    await database.query("UPDATE invoice_lookups SET locked_until = now() - interval '1 second' WHERE id = $1", [first.id]);
    const reclaimed = await repository.claimNext(120);
    assert.equal(reclaimed?.id, first.id);
    assert.equal(reclaimed?.attempts, 2);

    // A retry is not due before its delay.
    // A worker whose lease ran out cannot write over the attempt that took the lookup over.
    await repository.markFailed(first.id, 1, "provider_error");
    await repository.markReady(first.id, 1, draftFor(KEY));
    assert.equal((await repository.find(walletId, first.id))?.status, "pending");
    await repository.scheduleRetry(first.id, 1, 3600);
    const stillDue = await database.query<{ due: boolean }>(
      "SELECT next_attempt_at <= now() AS due FROM invoice_lookups WHERE id = $1", [first.id],
    );
    assert.equal(stillDue.rows[0]?.due, true);
    await repository.scheduleRetry(first.id, 2, 60);
    assert.equal(await repository.claimNext(120), null);

    await repository.markReady(first.id, 2, draftFor(KEY));
    const ready = await repository.find(walletId, first.id);
    assert.equal(ready?.status, "ready");
    assert.deepEqual(ready?.draft, draftFor(KEY));
    // A ready lookup is not consulted again, nor changed by a late failure.
    await repository.markFailed(first.id, 2, "provider_error");
    assert.equal((await repository.find(walletId, first.id))?.status, "ready");
    assert.equal((await repository.createOrReuse(userId, walletId, KEY, 5))?.id, first.id);

    // A failed lookup leaves room for a new attempt at the same invoice.
    await repository.markFailed(elsewhere.id, 1, "not_found");
    const failed = await repository.find(otherWalletId, elsewhere.id);
    assert.equal(failed?.failureReason, "not_found");
    const retried = (await repository.createOrReuse(otherUserId, otherWalletId, KEY, 5))!;
    assert.notEqual(retried.id, elsewhere.id);

    // An expired lookup is hidden, replaced on the next request and deleted by the cleanup.
    await database.query("UPDATE invoice_lookups SET expires_at = now() - interval '1 second' WHERE id = $1", [first.id]);
    assert.equal(await repository.find(walletId, first.id), null);
    const renewed = (await repository.createOrReuse(userId, walletId, KEY, 5))!;
    assert.notEqual(renewed.id, first.id);
    await database.query("UPDATE invoice_lookups SET expires_at = now() - interval '1 second' WHERE id = $1", [retried.id]);
    assert.equal(await repository.deleteExpired(), 1);

    // The pending limit holds under concurrent requests, and an invoice already active is reused at the limit.
    const limitKeys = [
      "35261211222333000181650010000000051000395952",
      "35261211222333000181650010000000061000475147",
      "35261211222333000181650010000000071000554338",
      "35261211222333000181650010000000081000633529",
    ];
    await database.query("DELETE FROM invoice_lookups WHERE wallet_id = $1", [walletId]);
    const burst = await Promise.all(limitKeys.map((key) => repository.createOrReuse(userId, walletId, key, 2)));
    assert.equal(burst.filter((lookup) => lookup !== null).length, 2);
    const admitted = burst.find((lookup) => lookup !== null)!;
    assert.equal((await repository.createOrReuse(userId, walletId, admitted.accessKey, 2))?.id, admitted.id);
    assert.equal(await repository.createOrReuse(userId, walletId, limitKeys.find((key) => !burst.some((lookup) => lookup?.accessKey === key))!, 2), null);

    // A request waits for another request of the same wallet instead of reading the limit before it is written.
    const holder2 = await scopedPool.connect();
    try {
      await holder2.query("BEGIN");
      await holder2.query("SELECT pg_advisory_xact_lock(hashtextextended('invoice_lookups:' || $1, 0))", [walletId]);
      const waiting = await Promise.race([
        repository.createOrReuse(userId, walletId, admitted.accessKey, 2),
        new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 1000)),
      ]);
      assert.equal(waiting, "blocked");
    } finally {
      await holder2.query("ROLLBACK");
      holder2.release();
    }

    // The latest expense described as the issuer gives the suggested category, only in its own wallet.
    const categories = await database.query<{ id: string; name: string }>(
      `INSERT INTO categories (user_id, wallet_id, name, nature)
       VALUES ($1, $2, 'Mercado', 'expense'), ($1, $2, 'Padaria', 'expense') RETURNING id, name`,
      [userId, walletId],
    );
    const market = categories.rows.find((row) => row.name === "Mercado")!.id;
    const bakery = categories.rows.find((row) => row.name === "Padaria")!.id;
    await database.query(
      `INSERT INTO expenses (user_id, wallet_id, category_id, amount, date, description, invoice_access_key)
       VALUES ($1, $2, $3, 10, '2026-12-01', 'Mercado Exemplo LTDA', NULL),
              ($1, $2, $4, 10, '2026-12-10', ' mercado exemplo ltda ', $5)`,
      [userId, walletId, bakery, market, OTHER_KEY],
    );
    assert.equal(await repository.findCategoryForEstablishment(walletId, "Mercado Exemplo LTDA"), market);
    assert.equal(await repository.findCategoryForEstablishment(otherWalletId, "Mercado Exemplo LTDA"), null);
    assert.equal(await repository.findCategoryForEstablishment(walletId, "Outra Loja"), null);
    assert.ok(await repository.findExpenseIdByAccessKey(walletId, OTHER_KEY));
    assert.equal(await repository.findExpenseIdByAccessKey(otherWalletId, OTHER_KEY), null);

    // The database refuses a lookup whose result does not match its status.
    await assert.rejects(database.query(
      "INSERT INTO invoice_lookups (wallet_id, user_id, access_key, status) VALUES ($1, $2, $3, 'ready')",
      [walletId, userId, OTHER_KEY],
    ));
    await assert.rejects(database.query(
      "INSERT INTO invoice_lookups (wallet_id, user_id, access_key, status, failure_reason) VALUES ($1, $2, $3, 'failed', 'unknown')",
      [walletId, userId, OTHER_KEY],
    ));
  } finally {
    await scopedPool?.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  }
});
