import type { Database } from "../database.js";
import type { NfceSpendRepository, ReservationOutcome } from "./nfce-budget.js";
import type {
  ClaimedInvoiceLookup, InvoiceDraft, InvoiceLookup, InvoiceLookupFailureReason, InvoiceLookupRepository, InvoiceLookupStatus,
} from "./invoice-lookups.types.js";

interface LookupRow {
  id: string;
  wallet_id: string;
  access_key: string;
  status: InvoiceLookupStatus;
  attempts: number;
  draft: InvoiceDraft | null;
  failure_reason: InvoiceLookupFailureReason | null;
  created_at: string | Date;
  expires_at: string | Date;
}

const lookupColumns = "id, wallet_id, access_key, status, attempts, draft, failure_reason, created_at, expires_at";

function timestampValue(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapLookup(row: LookupRow): InvoiceLookup {
  return {
    id: row.id,
    walletId: row.wallet_id,
    accessKey: row.access_key,
    status: row.status,
    attempts: row.attempts,
    draft: row.draft,
    failureReason: row.failure_reason,
    createdAt: timestampValue(row.created_at),
    expiresAt: timestampValue(row.expires_at),
  };
}

export class PostgresInvoiceLookupsRepository implements InvoiceLookupRepository, NfceSpendRepository {
  constructor(private readonly database: Database) {}

  async createOrReuse(userId: string, walletId: string, accessKey: string, maxPending: number): Promise<InvoiceLookup | null> {
    return this.database.transaction(async (transaction) => {
      // The requests of a wallet go one at a time, so the reuse and the pending limit below are read and
      // written as a single step.
      await transaction.query("SELECT pg_advisory_xact_lock(hashtextextended('invoice_lookups:' || $1, 0))", [walletId]);
      // An expired lookup would hold the unique index until the worker's cleanup; it is dropped here so
      // the invoice can be consulted again right away.
      await transaction.query(
        "DELETE FROM invoice_lookups WHERE wallet_id = $1 AND access_key = $2 AND expires_at <= now()",
        [walletId, accessKey],
      );
      // The invoice already pending or ready is reused even at the limit: it costs nothing more.
      const active = await transaction.query<LookupRow>(
        `SELECT ${lookupColumns} FROM invoice_lookups
         WHERE wallet_id = $1 AND access_key = $2 AND status <> 'failed'`,
        [walletId, accessKey],
      );
      if (active.rows[0]) return mapLookup(active.rows[0]);
      const pending = await transaction.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM invoice_lookups WHERE wallet_id = $1 AND status = 'pending' AND expires_at > now()",
        [walletId],
      );
      if ((pending.rows[0]?.count ?? 0) >= maxPending) return null;
      const inserted = await transaction.query<LookupRow>(
        `INSERT INTO invoice_lookups (wallet_id, user_id, access_key)
         VALUES ($1, $2, $3)
         RETURNING ${lookupColumns}`,
        [walletId, userId, accessKey],
      );
      return mapLookup(inserted.rows[0]!);
    });
  }

  async find(walletId: string, lookupId: string): Promise<InvoiceLookup | null> {
    const result = await this.database.query<LookupRow>(
      `SELECT ${lookupColumns} FROM invoice_lookups WHERE id = $1 AND wallet_id = $2 AND expires_at > now()`,
      [lookupId, walletId],
    );
    const row = result.rows[0];
    return row ? mapLookup(row) : null;
  }

  async findExpenseIdByAccessKey(walletId: string, accessKey: string): Promise<string | null> {
    const result = await this.database.query<{ id: string }>(
      "SELECT id FROM expenses WHERE wallet_id = $1 AND invoice_access_key = $2",
      [walletId, accessKey],
    );
    return result.rows[0]?.id ?? null;
  }

  // The category of the wallet's latest expense described as the issuer, so a second purchase at the same
  // store starts with the category the user chose the first time.
  async findCategoryForEstablishment(walletId: string, establishmentName: string): Promise<string | null> {
    const result = await this.database.query<{ category_id: string }>(
      `SELECT category_id FROM expenses
       WHERE wallet_id = $1 AND lower(btrim(description)) = lower(btrim($2))
       ORDER BY date DESC, created_at DESC, id DESC
       LIMIT 1`,
      [walletId, establishmentName],
    );
    return result.rows[0]?.category_id ?? null;
  }

  async claimNext(leaseSeconds: number): Promise<ClaimedInvoiceLookup | null> {
    const result = await this.database.query<{ id: string; access_key: string; attempts: number }>(
      `UPDATE invoice_lookups AS lookup
       SET attempts = lookup.attempts + 1,
           locked_until = now() + make_interval(secs => $1),
           updated_at = now()
       WHERE lookup.id = (
         SELECT id FROM invoice_lookups
         WHERE status = 'pending'
           AND next_attempt_at <= now()
           AND expires_at > now()
           AND (locked_until IS NULL OR locked_until <= now())
         ORDER BY next_attempt_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING lookup.id, lookup.access_key, lookup.attempts`,
      [leaseSeconds],
    );
    const row = result.rows[0];
    return row ? { id: row.id, accessKey: row.access_key, attempts: row.attempts } : null;
  }

  async markReady(lookupId: string, attempt: number, draft: InvoiceDraft): Promise<void> {
    await this.database.query(
      `UPDATE invoice_lookups SET status = 'ready', draft = $2::jsonb, locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending' AND attempts = $3 /* ready */`,
      [lookupId, JSON.stringify(draft), attempt],
    );
  }

  async markFailed(lookupId: string, attempt: number, reason: InvoiceLookupFailureReason): Promise<void> {
    await this.database.query(
      `UPDATE invoice_lookups SET status = 'failed', failure_reason = $2, locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending' AND attempts = $3 /* failed */`,
      [lookupId, reason, attempt],
    );
  }

  async scheduleRetry(lookupId: string, attempt: number, delaySeconds: number): Promise<void> {
    await this.database.query(
      `UPDATE invoice_lookups SET next_attempt_at = now() + make_interval(secs => $2), locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending' AND attempts = $3 /* retry */`,
      [lookupId, delaySeconds, attempt],
    );
  }

  async findReadyDraft(accessKey: string): Promise<InvoiceDraft | null> {
    const result = await this.database.query<{ draft: InvoiceDraft }>(
      `SELECT draft FROM invoice_lookups
       WHERE access_key = $1 AND status = 'ready' AND expires_at > now()
       ORDER BY updated_at DESC, id DESC
       LIMIT 1`,
      [accessKey],
    );
    return result.rows[0]?.draft ?? null;
  }

  async reserve(lookupId: string, attempt: number, month: string, costCents: number, capCents: number): Promise<{ outcome: ReservationOutcome; spentCents: number }> {
    return this.database.transaction(async (transaction) => {
      // The lookup must still be pending on this attempt; a worker whose lease was taken over reserves nothing.
      const owned = await transaction.query(
        `UPDATE invoice_lookups SET reserved_month = $3::date, reserved_cents = $4, updated_at = now()
         WHERE id = $1 AND status = 'pending' AND attempts = $2`,
        [lookupId, attempt, month, costCents],
      );
      if ((owned.rowCount ?? 0) !== 1) throw new ReservationRefused("not_owned");
      // One statement adds the cost only while the month stays within the cap: concurrent reservations take the
      // month's row lock in turn and each one sees the total the previous one wrote.
      const spend = await transaction.query<{ spent_cents: number }>(
        `INSERT INTO nfce_monthly_spend AS spend (month, spent_cents)
         SELECT $1::date, $2::int WHERE $2::int <= $3::int
         ON CONFLICT (month) DO UPDATE SET spent_cents = spend.spent_cents + EXCLUDED.spent_cents, updated_at = now()
         WHERE spend.spent_cents + EXCLUDED.spent_cents <= $3::int
         RETURNING spent_cents`,
        [month, costCents, capCents],
      );
      if (spend.rows.length !== 1) throw new ReservationRefused("capped");
      return { outcome: "reserved" as const, spentCents: spend.rows[0]!.spent_cents };
    }).catch(async (error: unknown) => {
      if (!(error instanceof ReservationRefused)) throw error;
      return { outcome: error.outcome, spentCents: await this.monthSpent(month) };
    });
  }

  async release(lookupId: string, attempt: number): Promise<{ month: string; spentCents: number } | null> {
    // One statement clears the attempt's reservation and gives it back to the month it was taken from.
    const result = await this.database.query<{ month: string; spent_cents: number }>(
      `WITH reservation AS (
         SELECT reserved_month, reserved_cents FROM invoice_lookups
         WHERE id = $1 AND attempts = $2 AND reserved_cents IS NOT NULL
         FOR UPDATE
       ), cleared AS (
         UPDATE invoice_lookups AS lookup SET reserved_month = NULL, reserved_cents = NULL, updated_at = now()
         FROM reservation WHERE lookup.id = $1
         RETURNING reservation.reserved_month, reservation.reserved_cents
       )
       UPDATE nfce_monthly_spend AS spend SET spent_cents = spend.spent_cents - cleared.reserved_cents, updated_at = now()
       FROM cleared WHERE spend.month = cleared.reserved_month
       RETURNING to_char(spend.month, 'YYYY-MM-DD') AS month, spend.spent_cents`,
      [lookupId, attempt],
    );
    const row = result.rows[0];
    return row ? { month: row.month, spentCents: row.spent_cents } : null;
  }

  private async monthSpent(month: string): Promise<number> {
    const result = await this.database.query<{ spent_cents: number }>(
      "SELECT spent_cents FROM nfce_monthly_spend WHERE month = $1::date",
      [month],
    );
    return result.rows[0]?.spent_cents ?? 0;
  }

  async deleteExpired(): Promise<number> {
    const result = await this.database.query("DELETE FROM invoice_lookups WHERE expires_at <= now()");
    return result.rowCount ?? 0;
  }
}

// Raised inside the reservation transaction so it rolls back the lookup's reservation when the cap refuses.
// Rolls the reservation's transaction back and carries why it was refused.
class ReservationRefused extends Error {
  constructor(readonly outcome: "capped" | "not_owned") {
    super(outcome);
  }
}
