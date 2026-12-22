import assert from "node:assert/strict";
import test from "node:test";
import type { Meter } from "@opentelemetry/api";
import { NfceBudget, OpenTelemetryNfceSpendMetrics, monthInSaoPaulo, parseNfceBudgetConfig } from "./nfce-budget.js";
import { MemoryInvoiceLookupRepository, MemoryNfceSpendRepository } from "./invoice-lookups-test-fixture.js";
import { nfceSetupFromEnvironment } from "./nfce-setup.js";
import { ScriptedNfceProvider } from "./invoice-lookups-test-fixture.js";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WALLET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const KEYS = [
  "35261211222333000181650010000000011000079199",
  "35261211222333000181650010000000021000158380",
  "35261211222333000181650010000000031000237570",
  "35261211222333000181650010000000041000316761",
  "35261211222333000181650010000000051000395952",
];

test("the cap defaults to R$ 50 and the price per consultation is required", () => {
  assert.deepEqual(parseNfceBudgetConfig({ NFCE_LOOKUP_COST_BRL: "0.20" }), { ok: true, config: { capCents: 5000, costCents: 20 } });
  assert.deepEqual(parseNfceBudgetConfig({ NFCE_LOOKUP_COST_BRL: "0,2", NFCE_MONTHLY_CAP_BRL: "30" }), { ok: true, config: { capCents: 3000, costCents: 20 } });
  assert.deepEqual(parseNfceBudgetConfig({ NFCE_LOOKUP_COST_BRL: " 1.05 ", NFCE_MONTHLY_CAP_BRL: "1.05" }), { ok: true, config: { capCents: 105, costCents: 105 } });
  for (const environment of [
    {},
    { NFCE_LOOKUP_COST_BRL: "" },
    { NFCE_LOOKUP_COST_BRL: "0" },
    { NFCE_LOOKUP_COST_BRL: "-1" },
    { NFCE_LOOKUP_COST_BRL: "0.205" },
    { NFCE_LOOKUP_COST_BRL: "abc" },
    { NFCE_LOOKUP_COST_BRL: "1e2" },
    { NFCE_LOOKUP_COST_BRL: "0.20", NFCE_MONTHLY_CAP_BRL: "0" },
    { NFCE_LOOKUP_COST_BRL: "0.20", NFCE_MONTHLY_CAP_BRL: "cinquenta" },
    { NFCE_LOOKUP_COST_BRL: "60", NFCE_MONTHLY_CAP_BRL: "50" },
  ]) {
    assert.equal(parseNfceBudgetConfig(environment).ok, false, JSON.stringify(environment));
  }
});

test("the month follows America/Sao_Paulo, not UTC", () => {
  assert.equal(monthInSaoPaulo(new Date("2026-12-01T02:59:59Z")), "2026-11-01");
  assert.equal(monthInSaoPaulo(new Date("2026-12-01T03:00:00Z")), "2026-12-01");
  assert.equal(monthInSaoPaulo(new Date("2027-01-01T02:59:59Z")), "2026-12-01");
  assert.equal(monthInSaoPaulo(new Date("2027-01-01T03:00:00Z")), "2027-01-01");
});

async function budgetWith(capCents: number, costCents: number, now = () => new Date("2026-12-21T15:00:00Z")) {
  const lookups = new MemoryInvoiceLookupRepository();
  const spend = new MemoryNfceSpendRepository(lookups);
  const warnings: Array<Record<string, unknown>> = [];
  const changes: Array<[string, number, number]> = [];
  const budget = new NfceBudget(spend, { capCents, costCents }, { warn: (details) => warnings.push(details) },
    { spendChanged: (...args) => changes.push(args) }, now);
  const claimed = [];
  for (const key of KEYS) {
    await lookups.createOrReuse(USER, WALLET, key, 99);
    claimed.push((await lookups.claimNext(120))!);
  }
  return { lookups, spend, budget, warnings, changes, claimed };
}

test("reservations stop at the cap, warn once at 80% and give back what was not charged", async () => {
  const { spend, budget, warnings, changes, claimed } = await budgetWith(100, 20);
  const results = [];
  for (const lookup of claimed) results.push(await budget.reserve(lookup.id, lookup.attempts));
  assert.deepEqual(results, ["reserved", "reserved", "reserved", "reserved", "reserved"]);
  assert.equal(spend.spent.get("2026-12-01"), 100);
  // Warned when 80 of 100 cents was reached, and not again.
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], { month: "2026-12-01", spentCents: 80, capCents: 100 });
  assert.deepEqual(changes.at(-1), ["2026-12-01", 100, 100]);

  await budget.release(claimed[0]!.id, claimed[0]!.attempts);
  assert.equal(spend.spent.get("2026-12-01"), 80);
  assert.deepEqual(changes.at(-1), ["2026-12-01", 80, 100]);
  // Released twice gives back once.
  await budget.release(claimed[0]!.id, claimed[0]!.attempts);
  assert.equal(spend.spent.get("2026-12-01"), 80);
});

test("a reservation that would pass the cap is refused", async () => {
  const { spend, budget, claimed } = await budgetWith(50, 20);
  assert.equal(await budget.reserve(claimed[0]!.id, 1), "reserved");
  assert.equal(await budget.reserve(claimed[1]!.id, 1), "reserved");
  assert.equal(await budget.reserve(claimed[2]!.id, 1), "capped");
  // An attempt that no longer owns its lookup is told apart from the cap.
  assert.equal(await budget.reserve(claimed[3]!.id, 2), "not_owned");
  assert.equal(spend.spent.get("2026-12-01"), 40);
});

test("the warning fires when a reservation crosses 80% even without landing on it", async () => {
  const { budget, warnings, claimed } = await budgetWith(100, 30);
  for (const lookup of claimed.slice(0, 3)) await budget.reserve(lookup.id, lookup.attempts);
  assert.deepEqual(warnings.map((warning) => warning.spentCents), [90]);
});

test("the spend gauges report the current month and read zero once it turns", () => {
  const callbacks = new Map<string, (result: { observe(value: number): void }) => void>();
  const meter = {
    createObservableGauge: (name: string) => ({ addCallback: (callback: (result: { observe(value: number): void }) => void) => { callbacks.set(name, callback); } }),
  } as unknown as Meter;
  let now = new Date("2026-12-21T15:00:00Z");
  const gauges = new OpenTelemetryNfceSpendMetrics(meter, () => now);
  const read = (name: string) => {
    const values: number[] = [];
    callbacks.get(name)!({ observe: (value) => values.push(value) });
    return values;
  };
  assert.deepEqual(read("nfce_lookup.monthly_spend"), []);
  gauges.spendChanged("2026-12-01", 820, 5000);
  assert.deepEqual(read("nfce_lookup.monthly_spend"), [820]);
  assert.deepEqual(read("nfce_lookup.monthly_cap"), [5000]);
  // A release in a past month does not move the current gauge.
  gauges.spendChanged("2026-11-01", 4000, 5000);
  assert.deepEqual(read("nfce_lookup.monthly_spend"), [820]);
  now = new Date("2027-01-01T03:00:00Z");
  assert.deepEqual(read("nfce_lookup.monthly_spend"), [0]);
});

test("invoice reading is on only with the token and a valid budget", () => {
  const provider = new ScriptedNfceProvider([]);
  const create = () => provider;
  assert.deepEqual(nfceSetupFromEnvironment({}, create), { enabled: false, reason: null });
  assert.deepEqual(nfceSetupFromEnvironment({ INFOSIMPLES_TOKEN: "  ", NFCE_LOOKUP_COST_BRL: "0.20" }, create), { enabled: false, reason: null });
  assert.deepEqual(nfceSetupFromEnvironment({ INFOSIMPLES_TOKEN: "token" }, create), { enabled: false, reason: "NFCE_LOOKUP_COST_BRL is not set" });
  const off = nfceSetupFromEnvironment({ INFOSIMPLES_TOKEN: "token", NFCE_LOOKUP_COST_BRL: "0.20", NFCE_MONTHLY_CAP_BRL: "0" }, create);
  assert.equal(off.enabled, false);
  assert.deepEqual(nfceSetupFromEnvironment({ INFOSIMPLES_TOKEN: "token", NFCE_LOOKUP_COST_BRL: "0.20" }, create),
    { enabled: true, provider, budget: { capCents: 5000, costCents: 20 } });
});
