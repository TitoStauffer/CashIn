import type { ExpenseItem } from "../expenses/expenses.types.js";

export type InvoiceLookupStatus = "pending" | "ready" | "failed";

// Why a lookup failed, as stored. The message shown to the user is derived from it.
export type InvoiceLookupFailureReason = "not_found" | "cancelled" | "unreadable" | "provider_error" | "budget_exhausted";

// What the client sees. A lookup refused by the monthly cap (DEV-170) reads as "limit_reached".
export type InvoiceLookupViewStatus = InvoiceLookupStatus | "limit_reached";

// What the user reviews before launching the expense. It carries only the issuer, the date, the totals and
// the items: the consumer's CPF and name are never kept, even when the provider returns them.
export interface InvoiceDraft {
  invoiceAccessKey: string;
  establishmentName: string;
  establishmentTaxId: string | null;
  issuedOn: string;
  totalAmount: string;
  items: ExpenseItem[];
}

export interface InvoiceLookup {
  id: string;
  walletId: string;
  accessKey: string;
  status: InvoiceLookupStatus;
  attempts: number;
  draft: InvoiceDraft | null;
  failureReason: InvoiceLookupFailureReason | null;
  createdAt: string;
  expiresAt: string;
}

// What the client sees: the draft is enriched at read time with what may have changed since the
// consultation (an expense launched with the same invoice, the category last used for the issuer).
export interface InvoiceLookupView {
  id: string;
  status: InvoiceLookupViewStatus;
  message: string | null;
  draft: InvoiceDraft | null;
  suggestedCategoryId: string | null;
  existingExpenseId: string | null;
  expiresAt: string;
}

export interface ClaimedInvoiceLookup {
  id: string;
  accessKey: string;
  attempts: number;
}

export interface InvoiceLookupRepository {
  // Returns the active lookup of this invoice in the wallet, creating it when there is none.
  // Reuses the wallet's active lookup of the invoice, or creates one while the wallet has fewer than
  // maxPending pending lookups. Null means the limit was reached. Atomic per wallet.
  createOrReuse(userId: string, walletId: string, accessKey: string, maxPending: number): Promise<InvoiceLookup | null>;
  find(walletId: string, lookupId: string): Promise<InvoiceLookup | null>;
  findExpenseIdByAccessKey(walletId: string, accessKey: string): Promise<string | null>;
  findCategoryForEstablishment(walletId: string, establishmentName: string): Promise<string | null>;
  // Leases the next due lookup for leaseSeconds and counts the attempt; null when none is due.
  claimNext(leaseSeconds: number): Promise<ClaimedInvoiceLookup | null>;
  // The result of an attempt is written only while the lookup is pending and still on that attempt: a
  // worker whose lease ran out and was taken over cannot overwrite the newer attempt.
  markReady(lookupId: string, attempt: number, draft: InvoiceDraft): Promise<void>;
  markFailed(lookupId: string, attempt: number, reason: InvoiceLookupFailureReason): Promise<void>;
  scheduleRetry(lookupId: string, attempt: number, delaySeconds: number): Promise<void>;
  deleteExpired(): Promise<number>;
  // The draft of a ready lookup of the same invoice in any wallet, so the same key is paid for once.
  findReadyDraft(accessKey: string): Promise<InvoiceDraft | null>;
}

// The result of asking a provider for an invoice. A transient failure may succeed if tried again; every
// other outcome is final for this lookup.
// `notCharged` is set only when the provider states that the consultation was not billed; without it the
// reserved cost stays spent (DEV-170).
export type NfceProviderResult = (
  | { kind: "found"; draft: InvoiceDraft }
  | { kind: "not_found" }
  | { kind: "cancelled" }
  | { kind: "unreadable" }
  | { kind: "transient_error" }
) & { notCharged?: true };

export interface NfceProvider {
  readonly name: string;
  lookup(accessKey: string, signal: AbortSignal): Promise<NfceProviderResult>;
}
