import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../app.js";
import type { Database, QueryExecutor } from "../database.js";
import { hashToken } from "../auth/token.js";
import type { AuthRepository, AuthUser, PendingAccount, StoredUser } from "../auth/auth.types.js";
import type { Expense, ExpenseInput, ExpenseRepository } from "./expenses.types.js";
import type { CreditCardRepository } from "../credit-cards/credit-cards.types.js";
import { WalletsTestFixture } from "../wallets/wallets-test-fixture.js";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CATEGORY_A = "11111111-1111-4111-8111-111111111111";
const CATEGORY_B = "22222222-2222-4222-8222-222222222222";
const SUBCATEGORY_A = "33333333-3333-4333-8333-333333333333";
const PAYMENT_METHOD_A = "55555555-5555-4555-8555-555555555555";
const SESSION_A = "a".repeat(43);
const SESSION_B = "b".repeat(43);

class MemoryExpenseRepository implements ExpenseRepository {
  readonly items = new Map<string, Expense & { userId: string }>();
  private readonly categories = new Map<string, { userId: string; name: string; nature: string }>([
    [CATEGORY_A, { userId: USER_A, name: "Lazer", nature: "expense" }],
    [CATEGORY_B, { userId: USER_B, name: "Lazer", nature: "expense" }],
  ]);
  private readonly subcategories = new Map<string, { userId: string; categoryId: string; name: string }>([
    [SUBCATEGORY_A, { userId: USER_A, categoryId: CATEGORY_A, name: "Mensal" }],
  ]);
  private nextId = 1;

  private isValidReference(userId: string, input: Required<ExpenseInput>): boolean {
    const category = this.categories.get(input.categoryId);
    if (!category || category.userId !== userId || category.nature !== "expense") return false;
    if (input.subcategoryId) {
      const subcategory = this.subcategories.get(input.subcategoryId);
      if (subcategory?.userId !== userId || subcategory.categoryId !== input.categoryId) return false;
    }
    return input.paymentMethodId === null || input.paymentMethodId === PAYMENT_METHOD_A;
  }

  async listExpenses(userId: string, _walletId: string, from?: string, to?: string): Promise<Expense[]> {
    return [...this.items.values()]
      .filter((item) => item.userId === userId && (!from || item.date >= from) && (!to || item.date <= to))
      .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt))
      .map(({ userId: _userId, ...item }) => item);
  }

  async createExpense(userId: string, _walletId: string, input: Required<ExpenseInput>): Promise<Expense | null> {
    if (!this.isValidReference(userId, input)) return null;
    const id = `44444444-4444-4444-8444-${this.nextId.toString().padStart(12, "0")}`;
    this.nextId += 1;
    const category = this.categories.get(input.categoryId)!;
    const subcategory = input.subcategoryId ? this.subcategories.get(input.subcategoryId)! : null;
    const now = new Date().toISOString();
    const item: Expense & { userId: string } = {
      id,
      userId,
      amount: input.amount,
      date: input.date,
      description: input.description,
      categoryId: input.categoryId,
      categoryName: category.name,
      subcategoryId: input.subcategoryId,
      subcategoryName: subcategory?.name ?? null,
      paymentMethodId: input.paymentMethodId,
      paymentMethodName: input.paymentMethodId ? "Pix" : null,
      paymentMethodNature: input.paymentMethodId ? "immediate" as const : null,
      creditCardId: null,
      creditCardStatementId: null,
      creditCardName: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(id, item);
    const { userId: _owner, ...result } = item;
    return result;
  }

  async updateExpense(userId: string, _walletId: string, expenseId: string, input: Required<ExpenseInput>): Promise<Expense | null> {
    const previous = this.items.get(expenseId);
    if (!previous || previous.userId !== userId || !this.isValidReference(userId, input)) return null;
    const category = this.categories.get(input.categoryId)!;
    const subcategory = input.subcategoryId ? this.subcategories.get(input.subcategoryId)! : null;
    const updated = {
      ...previous,
      amount: input.amount,
      date: input.date,
      description: input.description,
      categoryId: input.categoryId,
      categoryName: category.name,
      subcategoryId: input.subcategoryId,
      subcategoryName: subcategory?.name ?? null,
      paymentMethodId: input.paymentMethodId,
      paymentMethodName: input.paymentMethodId ? "Pix" : null,
      paymentMethodNature: input.paymentMethodId ? "immediate" as const : null,
      creditCardId: null,
      creditCardStatementId: null,
      creditCardName: null,
      updatedAt: new Date().toISOString(),
    };
    this.items.set(expenseId, updated);
    const { userId: _owner, ...result } = updated;
    return result;
  }

  async deleteExpense(userId: string, _walletId: string, expenseId: string): Promise<boolean> {
    const item = this.items.get(expenseId);
    if (!item || item.userId !== userId) return false;
    return this.items.delete(expenseId);
  }

  async hasExpense(userId: string, _walletId: string, expenseId: string): Promise<boolean> {
    return this.items.get(expenseId)?.userId === userId;
  }
}

class SessionAuthRepository implements AuthRepository {
  private readonly users = new Map<string, AuthUser>([
    [USER_A, { id: USER_A, email: "a@example.com" }],
    [USER_B, { id: USER_B, email: "b@example.com" }],
  ]);
  private readonly sessions = new Map<string, string>([
    [hashToken(SESSION_A), USER_A],
    [hashToken(SESSION_B), USER_B],
  ]);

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

// Only user A's wallet (its id is the user id in WalletsTestFixture) has a card, called "Nubank Roxinho".
const cardsByWallet = new Map([[USER_A, [{ id: "c1", nickname: "Nubank Roxinho", closingDay: 1, dueDay: 10, isActive: true }]]]);
const creditCardRepository = {
  list: async (walletId: string) => cardsByWallet.get(walletId) ?? [],
} as unknown as CreditCardRepository;

function createTestApp(repository = new MemoryExpenseRepository()) {
  const executor: QueryExecutor = { query: async <Row>() => ({ rows: [] as Row[], rowCount: 0 }) };
  const database: Database = { ...executor, transaction: async (work) => work(executor) };
  return {
    app: createApp(database, {
      authRepository: new SessionAuthRepository(), expenseRepository: repository, walletRepository: new WalletsTestFixture(), creditCardRepository,
    }),
    repository,
  };
}

function authCookie(session = SESSION_A): string {
  return `cashin_session=${session}`;
}

const validPayload = {
  amount: "1250.50",
  date: "2026-10-18",
  description: "Compras do mês",
  categoryId: CATEGORY_A,
  subcategoryId: SUBCATEGORY_A,
};

test("expense CRUD is authenticated, owner-scoped, and uses decimal strings", async () => {
  const { app } = createTestApp();
  assert.equal((await app.inject({ method: "GET", url: "/expenses" })).statusCode, 401);

  const created = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload: validPayload,
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().amount, "1250.50");
  assert.equal(created.json().categoryName, "Lazer");
  assert.equal(created.json().subcategoryName, "Mensal");
  const expenseId = created.json().id as string;

  const otherUserList = await app.inject({ method: "GET", url: "/expenses", headers: { cookie: authCookie(SESSION_B) } });
  assert.deepEqual(otherUserList.json().items, []);
  const hiddenRecord = await app.inject({ method: "PUT", url: `/expenses/${expenseId}`, headers: { cookie: authCookie(SESSION_B) }, payload: validPayload });
  assert.equal(hiddenRecord.statusCode, 404);
  const hiddenDelete = await app.inject({ method: "DELETE", url: `/expenses/${expenseId}`, headers: { cookie: authCookie(SESSION_B) } });
  assert.equal(hiddenDelete.statusCode, 404);

  const updated = await app.inject({
    method: "PUT",
    url: `/expenses/${expenseId}`,
    headers: { cookie: authCookie() },
    payload: { amount: "200", date: "2026-10-19", categoryId: CATEGORY_A },
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().description, null);
  assert.equal(updated.json().subcategoryId, null);
  const deleted = await app.inject({ method: "DELETE", url: `/expenses/${expenseId}`, headers: { cookie: authCookie() } });
  assert.equal(deleted.statusCode, 204);
  await app.close();
});

test("expense filters are inclusive, ordered, and reject invalid values or references", async () => {
  const { app } = createTestApp();
  for (const date of ["2026-10-18", "2026-10-19", "2026-10-20"]) {
    await app.inject({
      method: "POST", url: "/expenses", headers: { cookie: authCookie() },
      payload: { ...validPayload, date },
    });
  }
  const filtered = await app.inject({
    method: "GET", url: "/expenses?from=2026-10-18&to=2026-10-19", headers: { cookie: authCookie() },
  });
  assert.equal(filtered.statusCode, 200);
  assert.deepEqual(filtered.json().items.map((item: Expense) => item.date), ["2026-10-19", "2026-10-18"]);

  const invalidAmount = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload: { ...validPayload, amount: "1.234" },
  });
  assert.equal(invalidAmount.statusCode, 400);
  const invalidDate = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload: { ...validPayload, date: "2026-02-30" },
  });
  assert.equal(invalidDate.statusCode, 400);
  const foreignCategory = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload: { ...validPayload, categoryId: CATEGORY_B },
  });
  assert.equal(foreignCategory.statusCode, 400);
  const foreignSubcategory = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload: { ...validPayload, subcategoryId: CATEGORY_B },
  });
  assert.equal(foreignSubcategory.statusCode, 400);
  const reversedRange = await app.inject({
    method: "GET", url: "/expenses?from=2026-10-20&to=2026-10-18", headers: { cookie: authCookie() },
  });
  assert.equal(reversedRange.statusCode, 400);
  await app.close();
});

test("expenses can reference a payment method and reject invalid or cross-wallet ids", async () => {
  const { app } = createTestApp();
  const created = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() },
    payload: { ...validPayload, paymentMethodId: PAYMENT_METHOD_A },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().paymentMethodId, PAYMENT_METHOD_A);
  assert.equal(created.json().paymentMethodName, "Pix");
  assert.equal(created.json().paymentMethodNature, "immediate");

  const updated = await app.inject({
    method: "PUT", url: `/expenses/${created.json().id}`, headers: { cookie: authCookie() },
    payload: { ...validPayload, paymentMethodId: null },
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().paymentMethodId, null);

  const invalid = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() },
    payload: { ...validPayload, paymentMethodId: CATEGORY_B },
  });
  assert.equal(invalid.statusCode, 400);
  await app.close();
});

test("the description check tells the form whether an expense reads like a card payment", async () => {
  const { app, repository } = createTestApp();
  const check = (payload: unknown, cookie: string | null = authCookie()) => app.inject({
    method: "POST", url: "/expenses/description-check", headers: cookie ? { cookie } : {}, payload: payload as object,
  });

  assert.equal((await check({ description: "Pagamento Nubank" }, null)).statusCode, 401);
  for (const description of ["Pagamento fatura Nubank", "pgto fatura", "pagamento cartão", "Fatura do cartão - pagamento"]) {
    const response = await check({ description }, authCookie(SESSION_B));
    assert.equal(response.statusCode, 200, description);
    assert.deepEqual(response.json(), { looksLikeCardPayment: true }, description);
  }
  for (const description of ["Mercado", "Pagamento de boleto", "Compra no cartão", ""]) {
    assert.deepEqual((await check({ description })).json(), { looksLikeCardPayment: false }, description);
  }
  // The wallet's own card: "Pagamento Nubank" names no card in general, but pays the card called "Nubank Roxinho".
  assert.deepEqual((await check({ description: "Pagamento Nubank" })).json(), { looksLikeCardPayment: true });
  assert.deepEqual((await check({ description: "Pagamento Nubank" }, authCookie(SESSION_B))).json(), { looksLikeCardPayment: false });
  assert.equal((await check({})).statusCode, 400);
  assert.equal((await check({ description: "x".repeat(501) })).statusCode, 400);
  assert.equal((await check({ description: "pgto fatura", amount: "10" })).statusCode, 400);
  assert.equal(repository.items.size, 0);
  await app.close();
});
