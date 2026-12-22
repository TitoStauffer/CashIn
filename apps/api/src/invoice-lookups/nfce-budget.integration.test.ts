import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { createDatabase, runMigrations } from "../database.js";
import { PostgresInvoiceLookupsRepository } from "./postgres-invoice-lookups.repository.js";
import { draftFor } from "./invoice-lookups-test-fixture.js";
import type { ClaimedInvoiceLookup } from "./invoice-lookups.types.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const KEYS = [
  "35261211222333000181650010000000011000079199",
  "35261211222333000181650010000000021000158380",
  "35261211222333000181650010000000031000237570",
  "35261211222333000181650010000000041000316761",
];

test("PostgreSQL keeps the monthly NFC-e spend within the cap under concurrency and per month", {
  skip: !testDatabaseUrl,
}, async () => {
  const schemaName = `nfce_budget_${randomBytes(8).toString("hex")}`;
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
      [`budget-${schemaName}@example.com`, `budget-other-${schemaName}@example.com`],
    );
    const userId = users.rows.find((row) => row.email === `budget-${schemaName}@example.com`)!.id;
    const otherUserId = users.rows.find((row) => row.email === `budget-other-${schemaName}@example.com`)!.id;
    const wallets = await database.query<{ owner_user_id: string; id: string }>(
      "SELECT owner_user_id, id FROM wallets WHERE owner_user_id = ANY($1::uuid[])", [[userId, otherUserId]],
    );
    const walletId = wallets.rows.find((row) => row.owner_user_id === userId)!.id;
    const otherWalletId = wallets.rows.find((row) => row.owner_user_id === otherUserId)!.id;
    const repository = new PostgresInvoiceLookupsRepository(database);
    const spentIn = async (month: string) => (await database.query<{ spent_cents: number }>(
      "SELECT spent_cents FROM nfce_monthly_spend WHERE month = $1::date", [month],
    )).rows[0]?.spent_cents ?? 0;

    const lookups = [];
    for (const key of KEYS) lookups.push((await repository.createOrReuse(userId, walletId, key, 10))!);
    const claims: ClaimedInvoiceLookup[] = [];
    for (let index = 0; index < KEYS.length; index += 1) claims.push((await repository.claimNext(120))!);

    // Two simultaneous reservations with room for one: exactly one gets it.
    const [first, second] = await Promise.all([
      repository.reserve(claims[0]!.id, claims[0]!.attempts, "2026-12-01", 30, 50),
      repository.reserve(claims[1]!.id, claims[1]!.attempts, "2026-12-01", 30, 50),
    ]);
    assert.deepEqual([first.outcome, second.outcome].sort(), ["capped", "reserved"]);
    assert.equal(await spentIn("2026-12-01"), 30);
    const winner = first.outcome === "reserved" ? claims[0]! : claims[1]!;
    const loser = first.outcome === "reserved" ? claims[1]! : claims[0]!;
    assert.equal((first.outcome === "reserved" ? second : first).spentCents, 30);
    // The refused one kept no reservation on its lookup.
    const reservations = await database.query<{ id: string; reserved_cents: number | null; reserved_month: string | null }>(
      "SELECT id, reserved_cents, to_char(reserved_month, 'YYYY-MM-DD') AS reserved_month FROM invoice_lookups WHERE id = ANY($1::uuid[])",
      [[winner.id, loser.id]],
    );
    assert.deepEqual(reservations.rows.find((row) => row.id === winner.id), { id: winner.id, reserved_cents: 30, reserved_month: "2026-12-01" });
    assert.deepEqual(reservations.rows.find((row) => row.id === loser.id), { id: loser.id, reserved_cents: null, reserved_month: null });

    // Exactly at the cap is allowed; one cent past it is not.
    assert.equal((await repository.reserve(loser.id, loser.attempts, "2026-12-01", 20, 50)).outcome, "reserved");
    assert.equal((await repository.reserve(claims[2]!.id, claims[2]!.attempts, "2026-12-01", 1, 50)).outcome, "capped");
    assert.equal(await spentIn("2026-12-01"), 50);

    // A first reservation of a month is held to the cap too.
    assert.equal((await repository.reserve(claims[2]!.id, claims[2]!.attempts, "2027-03-01", 60, 50)).outcome, "capped");
    assert.equal(await spentIn("2027-03-01"), 0);
    // The turn of the month frees the cap.
    assert.deepEqual(await repository.reserve(claims[2]!.id, claims[2]!.attempts, "2027-01-01", 30, 50), { outcome: "reserved", spentCents: 30 });

    // A release gives back to the month the reservation was taken from, once, and only for its own attempt.
    assert.equal(await repository.release(winner.id, winner.attempts + 1), null);
    assert.deepEqual(await repository.release(winner.id, winner.attempts), { month: "2026-12-01", spentCents: 20 });
    assert.equal(await repository.release(winner.id, winner.attempts), null);
    assert.equal(await spentIn("2026-12-01"), 20);
    assert.equal(await spentIn("2027-01-01"), 30);

    // A worker whose attempt was taken over cannot reserve.
    await database.query("UPDATE invoice_lookups SET locked_until = now() - interval '1 second' WHERE id = $1", [claims[3]!.id]);
    const retaken = (await repository.claimNext(120))!;
    assert.equal(retaken.id, claims[3]!.id);
    assert.equal((await repository.reserve(claims[3]!.id, claims[3]!.attempts, "2027-01-01", 1, 50)).outcome, "not_owned");
    assert.equal((await repository.reserve(retaken.id, retaken.attempts, "2027-01-01", 1, 50)).outcome, "reserved");
    assert.equal(await spentIn("2027-01-01"), 31);

    // A ready invoice of any wallet is found by its key; failed or expired ones are not.
    assert.equal(await repository.findReadyDraft(KEYS[0]!), null);
    await repository.markReady(claims[0]!.id, claims[0]!.attempts, draftFor(KEYS[0]!));
    assert.deepEqual(await repository.findReadyDraft(KEYS[0]!), draftFor(KEYS[0]!));
    const elsewhere = (await repository.createOrReuse(otherUserId, otherWalletId, KEYS[0]!, 10))!;
    assert.equal(elsewhere.status, "pending");
    await database.query("UPDATE invoice_lookups SET expires_at = now() - interval '1 second' WHERE id = $1", [claims[0]!.id]);
    assert.equal(await repository.findReadyDraft(KEYS[0]!), null);

    // The cap reason is stored; the database refuses a half reservation and a negative spend.
    await repository.markFailed(retaken.id, retaken.attempts, "budget_exhausted");
    assert.equal((await repository.find(walletId, retaken.id))?.failureReason, "budget_exhausted");
    await assert.rejects(database.query("UPDATE invoice_lookups SET reserved_month = NULL WHERE id = $1", [claims[2]!.id]));
    await assert.rejects(database.query("UPDATE nfce_monthly_spend SET spent_cents = -1 WHERE month = '2027-01-01'"));
    await assert.rejects(database.query("INSERT INTO nfce_monthly_spend (month) VALUES ('2027-02-15')"));
  } finally {
    await scopedPool?.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  }
});
