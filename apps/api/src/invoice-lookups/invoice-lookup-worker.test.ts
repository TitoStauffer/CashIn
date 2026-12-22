import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { InfosimplesNfceProvider } from "./infosimples-nfce-provider.js";
import { InvoiceLookupWorker, MAX_LOOKUP_ATTEMPTS, RETRY_DELAY_SECONDS, type WorkerLogger } from "./invoice-lookup-worker.js";
import { MemoryInvoiceLookupRepository, ScriptedNfceProvider, draftFor } from "./invoice-lookups-test-fixture.js";

const KEY = "35261211222333000181650010000000011000079199";
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WALLET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function recordingLogger() {
  const entries: Array<{ level: string; details: Record<string, unknown>; message: string }> = [];
  const logger: WorkerLogger = {
    info: (details, message) => entries.push({ level: "info", details, message }),
    warn: (details, message) => entries.push({ level: "warn", details, message }),
    error: (details, message) => entries.push({ level: "error", details, message }),
  };
  return { logger, entries };
}

test("a found invoice makes the lookup ready with its draft", async () => {
  const repository = new MemoryInvoiceLookupRepository();
  const lookup = (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
  const provider = new ScriptedNfceProvider([{ kind: "found", draft: draftFor(KEY) }]);
  const { logger, entries } = recordingLogger();

  assert.equal(await new InvoiceLookupWorker(repository, provider, logger).runOnce(), 1);
  const stored = await repository.find(WALLET, lookup.id);
  assert.equal(stored?.status, "ready");
  assert.deepEqual(stored?.draft, draftFor(KEY));
  assert.deepEqual(provider.calls, [KEY]);
  // The log carries the lookup and the outcome, never the key nor the invoice content.
  const logged = JSON.stringify(entries);
  assert.doesNotMatch(logged, new RegExp(KEY));
  assert.doesNotMatch(logged, /Mercado|Arroz|11222333000181/);
});

test("final outcomes fail the lookup at the first attempt with their own reason", async () => {
  for (const kind of ["not_found", "cancelled", "unreadable"] as const) {
    const repository = new MemoryInvoiceLookupRepository();
    const lookup = (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
    const provider = new ScriptedNfceProvider([{ kind }]);
    await new InvoiceLookupWorker(repository, provider, recordingLogger().logger).runOnce();
    const stored = await repository.find(WALLET, lookup.id);
    assert.equal(stored?.status, "failed", kind);
    assert.equal(stored?.failureReason, kind, kind);
    assert.equal(provider.calls.length, 1, kind);
  }
});

test("a transient failure is retried later with a growing delay, and gives up after the last attempt", async () => {
  const repository = new MemoryInvoiceLookupRepository();
  const lookup = (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
  const provider = new ScriptedNfceProvider([{ kind: "transient_error" }, new Error("socket hang up"), { kind: "transient_error" }]);
  const worker = new InvoiceLookupWorker(repository, provider, recordingLogger().logger);

  await worker.runOnce();
  assert.equal((await repository.find(WALLET, lookup.id))?.status, "pending");
  // Not due yet: nothing is consulted before the delay.
  assert.equal(await worker.runOnce(), 0);
  repository.now += (RETRY_DELAY_SECONDS * 1000) - 1;
  assert.equal(await worker.runOnce(), 0);
  repository.now += 1;
  // A provider that throws counts as a transient failure; the second delay is longer.
  assert.equal(await worker.runOnce(), 1);
  repository.now += (RETRY_DELAY_SECONDS * 1000);
  assert.equal(await worker.runOnce(), 0);
  repository.now += (RETRY_DELAY_SECONDS * 1000);
  assert.equal(await worker.runOnce(), 1);

  const stored = await repository.find(WALLET, lookup.id);
  assert.equal(stored?.status, "failed");
  assert.equal(stored?.failureReason, "provider_error");
  assert.equal(stored?.attempts, MAX_LOOKUP_ATTEMPTS);
  assert.equal(provider.calls.length, MAX_LOOKUP_ATTEMPTS);
});

test("the provider is given a signal that aborts at the timeout", async () => {
  const repository = new MemoryInvoiceLookupRepository();
  (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
  let aborted = false;
  const slowProvider = {
    name: "slow",
    lookup: (_key: string, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); });
    }),
  };
  await new InvoiceLookupWorker(repository, slowProvider, recordingLogger().logger, 20).runOnce();
  assert.equal(aborted, true);
  assert.equal([...repository.lookups.values()][0]?.status, "pending");
});

test("the real log output never carries the provider token, the consumer's CPF or the invoice content", async () => {
  const lines: string[] = [];
  const app = Fastify({ logger: { level: "trace", stream: { write: (line: string) => { lines.push(line); } } } });
  const token = "secret-provider-token-123";
  const cpf = "123.456.789-09";
  const answers = [
    { code: 200, data: [{ cancelada: false, consumidor: { cpf, nome: "Pessoa Consumidora" },
      emitente: { nome_razao_social: "Mercado Exemplo LTDA", cnpj: "11222333000181" }, informacoes_nota: { data_emissao: "21/12/2026" },
      normalizado_valor_a_pagar: 10, produtos: [{ nome: "Produto Sigiloso", normalizado_quantidade: 1, normalizado_valor_unitario: 10, normalizado_valor_total_produto: 10 }] }] },
    { code: 200, data: [{ cancelada: false, consumidor: { cpf }, produtos: [] }] },
  ];
  const fetchStub = (async () => {
    const answer = answers.shift();
    if (!answer) throw new Error(`connect failed for token=${token} cpf=${cpf}`);
    return new Response(JSON.stringify(answer));
  }) as typeof fetch;
  const provider = new InfosimplesNfceProvider(token, fetchStub);
  const repository = new MemoryInvoiceLookupRepository();
  const keys = [KEY, "35261211222333000181650010000000021000158380", "35261211222333000181650010000000031000237570"];
  for (const key of keys) await repository.createOrReuse(USER, WALLET, key, 99);

  const worker = new InvoiceLookupWorker(repository, provider, app.log);
  await worker.runOnce();
  const failing = { name: "failing", lookup: async () => { throw new Error(`token=${token} cpf=${cpf}`); } };
  (await repository.createOrReuse(USER, WALLET, "35261211222333000181650010000000041000316761", 99))!;
  await new InvoiceLookupWorker(repository, failing, app.log).runOnce();
  await app.close();

  const output = lines.join("");
  assert.ok(lines.length >= 4, "the worker logged its outcomes");
  for (const secret of [token, cpf, "Pessoa Consumidora", "Produto Sigiloso", "Mercado Exemplo", "11222333000181", ...keys]) {
    assert.ok(!output.includes(secret), `log carries ${secret}`);
  }
  // The stored draft keeps the invoice, but never the consumer.
  const stored = JSON.stringify([...repository.lookups.values()].map((lookup) => lookup.draft));
  assert.ok(stored.includes("Produto Sigiloso"));
  assert.ok(!stored.includes(cpf) && !stored.includes("Pessoa Consumidora"));
});

test("a lookup taken again after an interrupted last attempt fails without paying the provider again", async () => {
  const repository = new MemoryInvoiceLookupRepository();
  const lookup = (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
  // Three workers took it and stopped before recording a result; each lease ran out.
  for (let attempt = 0; attempt < MAX_LOOKUP_ATTEMPTS; attempt += 1) await repository.claimNext(0);
  const provider = new ScriptedNfceProvider([{ kind: "found", draft: draftFor(KEY) }]);
  assert.equal(await new InvoiceLookupWorker(repository, provider, recordingLogger().logger).runOnce(), 1);
  assert.deepEqual(provider.calls, []);
  const stored = await repository.find(WALLET, lookup.id);
  assert.equal(stored?.status, "failed");
  assert.equal(stored?.failureReason, "provider_error");
});

test("the last allowed attempt still calls the provider", async () => {
  const repository = new MemoryInvoiceLookupRepository();
  const lookup = (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
  for (let attempt = 1; attempt < MAX_LOOKUP_ATTEMPTS; attempt += 1) await repository.claimNext(0);
  const provider = new ScriptedNfceProvider([{ kind: "found", draft: draftFor(KEY) }]);
  await new InvoiceLookupWorker(repository, provider, recordingLogger().logger).runOnce();
  assert.equal(provider.calls.length, 1);
  assert.equal((await repository.find(WALLET, lookup.id))?.status, "ready");
});

test("stopping waits for the paid consultation in progress and claims nothing else", async () => {
  const repository = new MemoryInvoiceLookupRepository();
  const first = (await repository.createOrReuse(USER, WALLET, KEY, 99))!;
  const second = (await repository.createOrReuse(USER, WALLET, "35261211222333000181650010000000021000158380", 99))!;
  let answer: (result: { kind: "found"; draft: ReturnType<typeof draftFor> }) => void = () => {};
  let started: () => void = () => {};
  const inProgress = new Promise<void>((resolve) => { started = resolve; });
  const calls: string[] = [];
  const provider = {
    name: "pending",
    lookup: (accessKey: string) => {
      calls.push(accessKey);
      // Any later call answers at once, so a worker that kept claiming would show up in the count.
      if (calls.length > 1) return Promise.resolve({ kind: "found" as const, draft: draftFor(accessKey) });
      started();
      return new Promise<{ kind: "found"; draft: ReturnType<typeof draftFor> }>((resolve) => { answer = resolve; });
    },
  };
  const worker = new InvoiceLookupWorker(repository, provider, recordingLogger().logger);
  worker.start(5);
  await inProgress;

  let stopped = false;
  const stopping = worker.stop().then(() => { stopped = true; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(stopped, false, "stop returned before the consultation finished");
  answer({ kind: "found", draft: draftFor(KEY) });
  await stopping;

  assert.equal((await repository.find(WALLET, first.id))?.status, "ready");
  assert.equal(calls.length, 1);
  assert.equal((await repository.find(WALLET, second.id))?.status, "pending");
});
