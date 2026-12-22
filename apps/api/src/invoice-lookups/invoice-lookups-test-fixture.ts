import type {
  ClaimedInvoiceLookup, InvoiceDraft, InvoiceLookup, InvoiceLookupFailureReason, InvoiceLookupRepository,
  NfceProvider, NfceProviderResult,
} from "./invoice-lookups.types.js";
import type { NfceSpendRepository } from "./nfce-budget.js";
import type { LookupBudget } from "./invoice-lookup-worker.js";

// In-memory stand-in for the PostgreSQL repository, with the same reuse, lease and expiry rules.
export class MemoryInvoiceLookupRepository implements InvoiceLookupRepository {
  readonly lookups = new Map<string, InvoiceLookup & { userId: string; nextAttemptAt: number; lockedUntil: number }>();
  readonly expensesByKey = new Map<string, string>();
  readonly categoriesByEstablishment = new Map<string, string>();
  now = Date.now();
  private nextId = 1;

  async createOrReuse(userId: string, walletId: string, accessKey: string, maxPending: number): Promise<InvoiceLookup | null> {
    const active = [...this.lookups.values()].find((lookup) => lookup.walletId === walletId && lookup.accessKey === accessKey
      && lookup.status !== "failed" && Date.parse(lookup.expiresAt) > this.now);
    if (active) return this.public(active);
    const pending = [...this.lookups.values()].filter((lookup) => lookup.walletId === walletId && lookup.status === "pending").length;
    if (pending >= maxPending) return null;
    const id = `99999999-9999-4999-8999-${String(this.nextId++).padStart(12, "0")}`;
    const lookup = {
      id, userId, walletId, accessKey, status: "pending" as const, attempts: 0, draft: null, failureReason: null,
      createdAt: new Date(this.now).toISOString(), expiresAt: new Date(this.now + 24 * 3600_000).toISOString(),
      nextAttemptAt: this.now, lockedUntil: 0,
    };
    this.lookups.set(id, lookup);
    return this.public(lookup);
  }

  async find(walletId: string, lookupId: string): Promise<InvoiceLookup | null> {
    const lookup = this.lookups.get(lookupId);
    return lookup && lookup.walletId === walletId && Date.parse(lookup.expiresAt) > this.now ? this.public(lookup) : null;
  }

  async findExpenseIdByAccessKey(walletId: string, accessKey: string): Promise<string | null> {
    return this.expensesByKey.get(`${walletId}:${accessKey}`) ?? null;
  }

  async findCategoryForEstablishment(walletId: string, establishmentName: string): Promise<string | null> {
    return this.categoriesByEstablishment.get(`${walletId}:${establishmentName.toLowerCase()}`) ?? null;
  }

  async claimNext(leaseSeconds: number): Promise<ClaimedInvoiceLookup | null> {
    const due = [...this.lookups.values()]
      .filter((lookup) => lookup.status === "pending" && lookup.nextAttemptAt <= this.now && lookup.lockedUntil <= this.now)
      .sort((left, right) => left.nextAttemptAt - right.nextAttemptAt)[0];
    if (!due) return null;
    due.attempts += 1;
    due.lockedUntil = this.now + leaseSeconds * 1000;
    return { id: due.id, accessKey: due.accessKey, attempts: due.attempts };
  }

  async markReady(lookupId: string, attempt: number, draft: InvoiceDraft): Promise<void> {
    const lookup = this.current(lookupId, attempt);
    if (lookup) Object.assign(lookup, { status: "ready", draft, lockedUntil: 0 });
  }

  async markFailed(lookupId: string, attempt: number, reason: InvoiceLookupFailureReason): Promise<void> {
    const lookup = this.current(lookupId, attempt);
    if (lookup) Object.assign(lookup, { status: "failed", failureReason: reason, lockedUntil: 0 });
  }

  async scheduleRetry(lookupId: string, attempt: number, delaySeconds: number): Promise<void> {
    const lookup = this.current(lookupId, attempt);
    if (lookup) Object.assign(lookup, { nextAttemptAt: this.now + delaySeconds * 1000, lockedUntil: 0 });
  }

  async findReadyDraft(accessKey: string): Promise<InvoiceDraft | null> {
    const ready = [...this.lookups.values()].find((lookup) => lookup.accessKey === accessKey && lookup.status === "ready"
      && Date.parse(lookup.expiresAt) > this.now);
    return ready?.draft ?? null;
  }

  async deleteExpired(): Promise<number> {
    let deleted = 0;
    for (const [id, lookup] of this.lookups) {
      if (Date.parse(lookup.expiresAt) <= this.now) {
        this.lookups.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  private current(lookupId: string, attempt: number) {
    const lookup = this.lookups.get(lookupId);
    return lookup && lookup.status === "pending" && lookup.attempts === attempt ? lookup : null;
  }

  private public(lookup: InvoiceLookup & { userId: string; nextAttemptAt: number; lockedUntil: number }): InvoiceLookup {
    const { userId: _userId, nextAttemptAt: _next, lockedUntil: _locked, ...rest } = lookup;
    return { ...rest };
  }
}

// A provider that answers from a script, one result per call, and records the keys it was asked for.
export class ScriptedNfceProvider implements NfceProvider {
  readonly name = "scripted";
  readonly calls: string[] = [];

  constructor(private readonly results: Array<NfceProviderResult | Error>) {}

  async lookup(accessKey: string): Promise<NfceProviderResult> {
    this.calls.push(accessKey);
    const result = this.results.shift() ?? { kind: "transient_error" };
    if (result instanceof Error) throw result;
    return result;
  }
}

export function draftFor(accessKey: string): InvoiceDraft {
  return {
    invoiceAccessKey: accessKey,
    establishmentName: "Mercado Exemplo LTDA",
    establishmentTaxId: "11222333000181",
    issuedOn: "2026-12-21",
    totalAmount: "36.53",
    items: [{ description: "Arroz 5kg", quantity: "1", unit: "UN", unitAmount: "27.9", totalAmount: "27.90" }],
  };
}

// A budget that never refuses, for tests that are not about the monthly cap.
export const openBudget: LookupBudget = { reserve: async () => "reserved", release: async () => {} };

// In-memory monthly spend with the same rules as the PostgreSQL one: the reservation is refused past the cap or
// for an attempt that no longer owns the lookup, and the release gives back to the month it was taken from.
export class MemoryNfceSpendRepository implements NfceSpendRepository {
  readonly spent = new Map<string, number>();
  readonly reservations = new Map<string, { attempt: number; month: string; cents: number }>();

  constructor(private readonly lookups: MemoryInvoiceLookupRepository) {}

  async reserve(lookupId: string, attempt: number, month: string, costCents: number, capCents: number) {
    const lookup = this.lookups.lookups.get(lookupId);
    const current = this.spent.get(month) ?? 0;
    if (!lookup || lookup.status !== "pending" || lookup.attempts !== attempt) return { outcome: "not_owned" as const, spentCents: current };
    if (current + costCents > capCents) return { outcome: "capped" as const, spentCents: current };
    this.spent.set(month, current + costCents);
    this.reservations.set(lookupId, { attempt, month, cents: costCents });
    return { outcome: "reserved" as const, spentCents: current + costCents };
  }

  async release(lookupId: string, attempt: number) {
    const reservation = this.reservations.get(lookupId);
    if (!reservation || reservation.attempt !== attempt) return null;
    this.reservations.delete(lookupId);
    const spentCents = (this.spent.get(reservation.month) ?? 0) - reservation.cents;
    this.spent.set(reservation.month, spentCents);
    return { month: reservation.month, spentCents };
  }
}
