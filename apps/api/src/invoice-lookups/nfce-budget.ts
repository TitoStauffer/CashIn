import { metrics, type Meter } from "@opentelemetry/api";

// Monthly cap on paid NFC-e consultations (DEV-170). The cap is a lock, not an alert: every attempt reserves
// its cost before the provider is called, and an attempt that cannot reserve is not made.
export const DEFAULT_MONTHLY_CAP_BRL = "50.00";
export const WARNING_SHARE = 0.8;
const MONEY = /^\d{1,7}([.,]\d{1,2})?$/;

export interface NfceBudgetConfig {
  capCents: number;
  costCents: number;
}

export type ParsedNfceBudgetConfig = { ok: true; config: NfceBudgetConfig } | { ok: false; reason: string };

function cents(value: string): number | null {
  const text = value.trim();
  if (!MONEY.test(text)) return null;
  const [integer = "0", fraction = ""] = text.replace(",", ".").split(".");
  return Number(integer) * 100 + Number(fraction.padEnd(2, "0"));
}

// Reads NFCE_MONTHLY_CAP_BRL (default R$ 50,00) and NFCE_LOOKUP_COST_BRL (required: the provider's price of
// one consultation). Without a valid pair no paid consultation is made.
export function parseNfceBudgetConfig(environment: Record<string, string | undefined>): ParsedNfceBudgetConfig {
  const capCents = cents(environment.NFCE_MONTHLY_CAP_BRL ?? DEFAULT_MONTHLY_CAP_BRL);
  if (capCents === null || capCents <= 0) return { ok: false, reason: "NFCE_MONTHLY_CAP_BRL must be a positive amount in reais" };
  const rawCost = environment.NFCE_LOOKUP_COST_BRL;
  if (rawCost === undefined || rawCost.trim() === "") return { ok: false, reason: "NFCE_LOOKUP_COST_BRL is not set" };
  const costCents = cents(rawCost);
  if (costCents === null || costCents <= 0) return { ok: false, reason: "NFCE_LOOKUP_COST_BRL must be a positive amount in reais" };
  if (costCents > capCents) return { ok: false, reason: "NFCE_LOOKUP_COST_BRL must not exceed NFCE_MONTHLY_CAP_BRL" };
  return { ok: true, config: { capCents, costCents } };
}

const monthFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" });

// The first day of the month the instant falls in, in America/Sao_Paulo, as "YYYY-MM-01".
export function monthInSaoPaulo(instant: Date): string {
  const parts = monthFormat.formatToParts(instant);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return `${year}-${month}-01`;
}

// "capped": the cost does not fit in the month; "not_owned": the lookup is no longer pending on this attempt.
export type ReservationOutcome = "reserved" | "capped" | "not_owned";

export interface NfceSpendRepository {
  // Adds costCents to the month's spend and records it on the lookup's current attempt, only while the spend
  // stays within capCents and the lookup is still pending on that attempt. One atomic step.
  reserve(lookupId: string, attempt: number, month: string, costCents: number, capCents: number): Promise<{ outcome: ReservationOutcome; spentCents: number }>;
  // Gives back what the lookup's current attempt reserved, to the month it was reserved in.
  release(lookupId: string, attempt: number): Promise<{ month: string; spentCents: number } | null>;
}

export interface NfceSpendMetrics {
  spendChanged(month: string, spentCents: number, capCents: number): void;
}

export interface BudgetLogger {
  warn(details: Record<string, unknown>, message: string): void;
}

export class NfceBudget {
  constructor(
    private readonly repository: NfceSpendRepository,
    private readonly config: NfceBudgetConfig,
    private readonly logger: BudgetLogger,
    private readonly spendMetrics: NfceSpendMetrics | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // Only a "reserved" attempt may call the provider.
  async reserve(lookupId: string, attempt: number): Promise<ReservationOutcome> {
    const month = monthInSaoPaulo(this.now());
    const { outcome, spentCents } = await this.repository.reserve(lookupId, attempt, month, this.config.costCents, this.config.capCents);
    this.spendMetrics?.spendChanged(month, spentCents, this.config.capCents);
    const warningCents = this.config.capCents * WARNING_SHARE;
    if (outcome === "reserved" && spentCents >= warningCents && spentCents - this.config.costCents < warningCents) {
      this.logger.warn({ month, spentCents, capCents: this.config.capCents }, "NFC-e monthly spend reached 80% of the cap");
    }
    return outcome;
  }

  async release(lookupId: string, attempt: number): Promise<void> {
    const released = await this.repository.release(lookupId, attempt);
    if (released) this.spendMetrics?.spendChanged(released.month, released.spentCents, this.config.capCents);
  }
}

// Gauges of the current month's spend and cap, in cents, for Grafana. They hold the last value the API saw,
// and read zero once the month turns before any new reservation.
export class OpenTelemetryNfceSpendMetrics implements NfceSpendMetrics {
  private month: string | null = null;
  private spentCents = 0;
  private capCents = 0;

  constructor(meter: Meter = metrics.getMeter("saldocerto-api.invoice-lookups"), private readonly now: () => Date = () => new Date()) {
    meter.createObservableGauge("nfce_lookup.monthly_spend", { unit: "{cent}", description: "Paid NFC-e consultations reserved in the current month." })
      .addCallback((result) => { if (this.month !== null) result.observe(this.month === monthInSaoPaulo(this.now()) ? this.spentCents : 0); });
    meter.createObservableGauge("nfce_lookup.monthly_cap", { unit: "{cent}", description: "Monthly cap on paid NFC-e consultations." })
      .addCallback((result) => { if (this.month !== null) result.observe(this.capCents); });
  }

  spendChanged(month: string, spentCents: number, capCents: number): void {
    if (month !== monthInSaoPaulo(this.now())) return;
    this.month = month;
    this.spentCents = spentCents;
    this.capCents = capCents;
  }
}
