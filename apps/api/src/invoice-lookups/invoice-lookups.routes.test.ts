import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../app.js";
import type { Database, QueryExecutor } from "../database.js";
import { hashToken } from "../auth/token.js";
import type { AuthRepository, AuthUser, PendingAccount, StoredUser } from "../auth/auth.types.js";
import { WalletsTestFixture } from "../wallets/wallets-test-fixture.js";
import type { NfceProvider } from "./invoice-lookups.types.js";
import { FAILURE_MESSAGES, MAX_PENDING_LOOKUPS_PER_WALLET } from "./invoice-lookups.service.js";
import { QR_CODE_MESSAGES } from "./nfce-qr-code.js";
import { MemoryInvoiceLookupRepository, ScriptedNfceProvider, draftFor, openBudget } from "./invoice-lookups-test-fixture.js";
import { InvoiceLookupWorker } from "./invoice-lookup-worker.js";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_A = "a".repeat(43);
const SESSION_B = "b".repeat(43);
const KEY = "35261211222333000181650010000000011000079199";
const OTHER_KEYS = [
  "35261211222333000181650010000000021000158380",
  "35261211222333000181650010000000031000237570",
  "35261211222333000181650010000000041000316761",
  "35261211222333000181650010000000051000395952",
  "35261211222333000181650010000000061000475147",
];
const qrCode = (key: string) => `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${key}|2|1|1|ABC`;

class SessionAuthRepository implements AuthRepository {
  private readonly users = new Map<string, AuthUser>([
    [USER_A, { id: USER_A, email: "a@example.com" }],
    [USER_B, { id: USER_B, email: "b@example.com" }],
  ]);
  private readonly sessions = new Map<string, string>([[hashToken(SESSION_A), USER_A], [hashToken(SESSION_B), USER_B]]);
  async findUserByEmail(_email: string): Promise<StoredUser | null> { return null; }
  async createPendingAccount(_email: string, _passwordHash: string, _tokenHash: string, _expiresAt: Date): Promise<PendingAccount | null> { return null; }
  async deleteUnverifiedUser(_userId: string): Promise<void> {}
  async verifyEmail(_tokenHash: string, _now: Date): Promise<boolean> { return false; }
  async createSession(_userId: string, _tokenHash: string, _expiresAt: Date): Promise<void> {}
  async findUserBySession(tokenHash: string): Promise<AuthUser | null> {
    const userId = this.sessions.get(tokenHash);
    return userId ? this.users.get(userId) ?? null : null;
  }
  async deleteSession(tokenHash: string): Promise<void> { this.sessions.delete(tokenHash); }
}

function createTestApp(provider: NfceProvider | null = new ScriptedNfceProvider([])) {
  const executor: QueryExecutor = { query: async <Row>() => ({ rows: [] as Row[], rowCount: 0 }) };
  const database: Database = { ...executor, transaction: async (work) => work(executor) };
  const repository = new MemoryInvoiceLookupRepository();
  const app = createApp(database, {
    authRepository: new SessionAuthRepository(),
    walletRepository: new WalletsTestFixture(),
    invoiceLookupRepository: repository,
    nfceProvider: provider,
  });
  const send = (payload: unknown, session: string | null = SESSION_A) => app.inject({
    method: "POST", url: "/invoice-lookups", headers: session ? { cookie: `cashin_session=${session}` } : {}, payload: payload as object,
  });
  const read = (id: string, session: string | null = SESSION_A) => app.inject({
    method: "GET", url: `/invoice-lookups/${id}`, headers: session ? { cookie: `cashin_session=${session}` } : {},
  });
  return { app, repository, send, read };
}

test("sending a QR code queues a lookup, and reading it follows the consultation to the draft", async () => {
  const provider = new ScriptedNfceProvider([{ kind: "found", draft: draftFor(KEY) }]);
  const { app, repository, send, read } = createTestApp(provider);
  assert.equal((await send({ qrCode: qrCode(KEY) }, null)).statusCode, 401);

  const queued = await send({ qrCode: qrCode(KEY) });
  assert.equal(queued.statusCode, 202);
  assert.equal(queued.json().status, "pending");
  assert.equal(queued.json().draft, null);
  assert.equal(queued.json().message, null);
  const id = queued.json().id as string;
  // Nothing is consulted while handling the request.
  assert.equal(provider.calls.length, 0);

  // The same invoice sent again reuses the lookup instead of paying for a second consultation.
  assert.equal((await send({ qrCode: qrCode(KEY) })).json().id, id);
  assert.equal(repository.lookups.size, 1);

  await new InvoiceLookupWorker(repository, provider, openBudget, { info() {}, warn() {}, error() {} }).runOnce();
  repository.categoriesByEstablishment.set(`${USER_A}:mercado exemplo ltda`, "11111111-1111-4111-8111-111111111111");
  const ready = await read(id);
  assert.equal(ready.statusCode, 200);
  assert.equal(ready.json().status, "ready");
  assert.deepEqual(ready.json().draft, draftFor(KEY));
  assert.equal(ready.json().suggestedCategoryId, "11111111-1111-4111-8111-111111111111");
  assert.equal(ready.json().existingExpenseId, null);

  // Sending a ready invoice again answers with the draft at once.
  const again = await send({ qrCode: qrCode(KEY) });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().status, "ready");

  // Once launched, the draft points at the expense so the client does not launch it twice.
  repository.expensesByKey.set(`${USER_A}:${KEY}`, "44444444-4444-4444-8444-000000000001");
  assert.equal((await read(id)).json().existingExpenseId, "44444444-4444-4444-8444-000000000001");
  await app.close();
});

test("a lookup belongs to its wallet", async () => {
  const { app, send, read } = createTestApp();
  const id = (await send({ qrCode: qrCode(KEY) })).json().id as string;
  assert.equal((await read(id, SESSION_B)).statusCode, 404);
  assert.equal((await read(id, null)).statusCode, 401);
  assert.equal((await read("44444444-4444-4444-8444-000000000009")).statusCode, 404);
  assert.equal((await read("not-an-id")).statusCode, 400);
  await app.close();
});

test("a failed lookup explains why in Portuguese", async () => {
  const { app, repository, send, read } = createTestApp();
  const id = (await send({ qrCode: qrCode(KEY) })).json().id as string;
  await repository.markFailed(id, 0, "cancelled");
  const failed = await read(id);
  assert.equal(failed.json().status, "failed");
  assert.equal(failed.json().message, FAILURE_MESSAGES.cancelled);
  // A failed lookup does not block sending the invoice again.
  assert.notEqual((await send({ qrCode: qrCode(KEY) })).json().id, id);
  await app.close();
});

test("a lookup refused by the monthly cap reads as limit reached with the manual fallback message", async () => {
  const { app, repository, send, read } = createTestApp();
  const id = (await send({ qrCode: qrCode(KEY) })).json().id as string;
  await repository.markFailed(id, 0, "budget_exhausted");
  const refused = await read(id);
  assert.equal(refused.json().status, "limit_reached");
  assert.equal(refused.json().message, "A leitura automática de notas está indisponível neste mês. Lance a despesa manualmente.");
  assert.equal(refused.json().draft, null);
  await app.close();
});

test("invalid QR codes are refused before any lookup is queued or any provider call", async () => {
  const provider = new ScriptedNfceProvider([]);
  const { app, repository, send } = createTestApp(provider);
  const notNfce = await send({ qrCode: "https://example.com/promo" });
  assert.equal(notNfce.statusCode, 400);
  assert.equal(notNfce.json().message, QR_CODE_MESSAGES.notNfce);
  const testInvoice = await send({ qrCode: `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${KEY}|3|2` });
  assert.equal(testInvoice.json().message, QR_CODE_MESSAGES.testInvoice);
  assert.equal((await send({})).statusCode, 400);
  assert.equal((await send({ qrCode: "" })).statusCode, 400);
  assert.equal((await send({ qrCode: "x".repeat(2001) })).statusCode, 400);
  assert.equal((await send({ qrCode: qrCode(KEY), walletId: USER_B })).statusCode, 400);
  assert.equal(repository.lookups.size, 0);
  await new InvoiceLookupWorker(repository, provider, openBudget, { info() {}, warn() {}, error() {} }).runOnce();
  assert.deepEqual(provider.calls, []);
  await app.close();
});

test("a wallet cannot queue more lookups than the limit while others are pending", async () => {
  const { app, repository, send } = createTestApp();
  const ids: string[] = [];
  for (const key of OTHER_KEYS.slice(0, MAX_PENDING_LOOKUPS_PER_WALLET)) {
    const queued = await send({ qrCode: qrCode(key) });
    assert.equal(queued.statusCode, 202);
    ids.push(queued.json().id);
  }
  const refused = await send({ qrCode: qrCode(KEY) });
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().message, "Aguarde as notas em consulta terminarem antes de enviar outra.");
  // An invoice already in consultation is reused at the limit: it costs nothing more.
  const resent = await send({ qrCode: qrCode(OTHER_KEYS[0]!) });
  assert.equal(resent.statusCode, 202);
  assert.equal(resent.json().id, ids[0]);
  // Another wallet is not affected.
  assert.equal((await send({ qrCode: qrCode(KEY) }, SESSION_B)).statusCode, 202);
  assert.equal(repository.lookups.size, MAX_PENDING_LOOKUPS_PER_WALLET + 1);
  await app.close();
});

test("without a configured provider the feature says it is unavailable and queues nothing", async () => {
  const { app, repository, send } = createTestApp(null);
  const response = await send({ qrCode: qrCode(KEY) });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().message, "A leitura de notas fiscais ainda não está disponível. Lance a despesa manualmente.");
  assert.equal(repository.lookups.size, 0);
  await app.close();
});
