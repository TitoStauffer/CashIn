import type { ReservationOutcome } from "./nfce-budget.js";
import type { InvoiceLookupRepository, NfceProvider, NfceProviderResult } from "./invoice-lookups.types.js";

// Consults pending invoice lookups one at a time (DEV-169). Each attempt is bounded by a timeout, a
// transient failure is retried a limited number of times with a growing delay, and every other outcome is
// final. The log carries the lookup id and the outcome only: never the access key, the draft nor anything
// the provider returned.
export const MAX_LOOKUP_ATTEMPTS = 3;
export const RETRY_DELAY_SECONDS = 30;
const PROVIDER_TIMEOUT_MS = 90_000;
// The lease outlives the provider timeout, so a slow attempt is never taken by a second worker.
const LEASE_SECONDS = 120;

export interface WorkerLogger {
  info(details: Record<string, unknown>, message: string): void;
  warn(details: Record<string, unknown>, message: string): void;
  error(details: Record<string, unknown>, message: string): void;
}

// The monthly cap on paid consultations (DEV-170, NfceBudget). An attempt calls the provider only after
// reserving its cost, and gives it back when the provider states it did not charge.
export interface LookupBudget {
  reserve(lookupId: string, attempt: number): Promise<ReservationOutcome>;
  release(lookupId: string, attempt: number): Promise<void>;
}

export class InvoiceLookupWorker {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;
  private stopping = false;

  constructor(
    private readonly repository: InvoiceLookupRepository,
    private readonly provider: NfceProvider,
    private readonly budget: LookupBudget,
    private readonly logger: WorkerLogger,
    private readonly timeoutMs = PROVIDER_TIMEOUT_MS,
  ) {}

  // Processes due lookups until none is left or the worker is stopping. Returns how many were processed.
  async runOnce(): Promise<number> {
    let processed = 0;
    while (!this.stopping) {
      const claimed = await this.repository.claimNext(LEASE_SECONDS);
      if (!claimed) return processed;
      processed += 1;
      if (claimed.attempts > MAX_LOOKUP_ATTEMPTS) {
        // A worker stopped after the last attempt and its lease ran out: the provider is not paid again.
        await this.repository.markFailed(claimed.id, claimed.attempts, "provider_error");
        this.logger.warn({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup gave up after an interrupted attempt");
        continue;
      }
      // The same invoice already read for any wallet is reused: the same key is paid for once.
      const known = await this.repository.findReadyDraft(claimed.accessKey);
      if (known) {
        await this.repository.markReady(claimed.id, claimed.attempts, known);
        this.logger.info({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup ready from a previous consultation");
        continue;
      }
      const reservation = await this.budget.reserve(claimed.id, claimed.attempts);
      if (reservation === "not_owned") {
        this.logger.info({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup attempt taken over before reserving");
        continue;
      }
      if (reservation === "capped") {
        await this.repository.markFailed(claimed.id, claimed.attempts, "budget_exhausted");
        this.logger.warn({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup refused by the monthly cap");
        continue;
      }
      const result: NfceProviderResult = await this.provider
        .lookup(claimed.accessKey, AbortSignal.timeout(this.timeoutMs))
        .catch(() => ({ kind: "transient_error" as const }));
      if (result.notCharged) await this.budget.release(claimed.id, claimed.attempts);
      if (result.kind === "found") {
        await this.repository.markReady(claimed.id, claimed.attempts, result.draft);
        this.logger.info({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup ready");
      } else if (result.kind !== "transient_error") {
        await this.repository.markFailed(claimed.id, claimed.attempts, result.kind);
        this.logger.info({ lookupId: claimed.id, attempt: claimed.attempts, outcome: result.kind }, "Invoice lookup failed");
      } else if (claimed.attempts < MAX_LOOKUP_ATTEMPTS) {
        await this.repository.scheduleRetry(claimed.id, claimed.attempts, RETRY_DELAY_SECONDS * claimed.attempts);
        this.logger.warn({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup will be retried");
      } else {
        await this.repository.markFailed(claimed.id, claimed.attempts, "provider_error");
        this.logger.warn({ lookupId: claimed.id, attempt: claimed.attempts }, "Invoice lookup gave up");
      }
    }
    return processed;
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  // Stops claiming lookups and waits for the one in progress, so a paid answer is recorded before the
  // database pool closes.
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopping = true;
    await this.current;
  }

  private tick(): Promise<void> {
    if (this.current) return this.current;
    this.current = this.process().finally(() => { this.current = null; });
    return this.current;
  }

  private async process(): Promise<void> {
    try {
      await this.repository.deleteExpired();
      await this.runOnce();
    } catch (error) {
      this.logger.error({ errorName: error instanceof Error ? error.name : "UnknownError" }, "Invoice lookup worker failed");
    }
  }
}
