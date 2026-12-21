import type { Database } from "../database.js";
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

export class PostgresInvoiceLookupsRepository implements InvoiceLookupRepository {
  constructor(private readonly database: Database) {}

  async createOrReuse(userId: string, walletId: string, accessKey: string): Promise<InvoiceLookup> {
    return this.database.transaction(async (transaction) => {
      // An expired lookup would hold the unique index until the worker's cleanup; it is dropped here so
      // the invoice can be consulted again right away.
      await transaction.query(
        "DELETE FROM invoice_lookups WHERE wallet_id = $1 AND access_key = $2 AND expires_at <= now()",
        [walletId, accessKey],
      );
      // ON CONFLICT DO NOTHING on the partial unique index: a concurrent request for the same invoice
      // inserts nothing and reads the row the other one created.
      await transaction.query(
        `INSERT INTO invoice_lookups (wallet_id, user_id, access_key)
         VALUES ($1, $2, $3)
         ON CONFLICT (wallet_id, access_key) WHERE status <> 'failed' DO NOTHING`,
        [walletId, userId, accessKey],
      );
      const result = await transaction.query<LookupRow>(
        `SELECT ${lookupColumns} FROM invoice_lookups
         WHERE wallet_id = $1 AND access_key = $2 AND status <> 'failed'`,
        [walletId, accessKey],
      );
      return mapLookup(result.rows[0]!);
    });
  }

  async countPending(walletId: string): Promise<number> {
    const result = await this.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM invoice_lookups WHERE wallet_id = $1 AND status = 'pending' AND expires_at > now()",
      [walletId],
    );
    return result.rows[0]?.count ?? 0;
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

  async markReady(lookupId: string, draft: InvoiceDraft): Promise<void> {
    await this.database.query(
      `UPDATE invoice_lookups
       SET status = 'ready', draft = $2::jsonb, locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [lookupId, JSON.stringify(draft)],
    );
  }

  async markFailed(lookupId: string, reason: InvoiceLookupFailureReason): Promise<void> {
    await this.database.query(
      `UPDATE invoice_lookups
       SET status = 'failed', failure_reason = $2, locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [lookupId, reason],
    );
  }

  async scheduleRetry(lookupId: string, delaySeconds: number): Promise<void> {
    await this.database.query(
      `UPDATE invoice_lookups
       SET next_attempt_at = now() + make_interval(secs => $2), locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [lookupId, delaySeconds],
    );
  }

  async deleteExpired(): Promise<number> {
    const result = await this.database.query("DELETE FROM invoice_lookups WHERE expires_at <= now()");
    return result.rowCount ?? 0;
  }
}
