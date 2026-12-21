import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../app.js";
import type { Database, QueryExecutor } from "../database.js";
import { hashToken } from "../auth/token.js";
import type { AuthRepository, AuthUser, PendingAccount, StoredUser } from "../auth/auth.types.js";
import type { Expense, ExpenseDetail, ExpenseRepository, ExpenseWrite } from "./expenses.types.js";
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
  readonly items = new Map<string, ExpenseDetail & { userId: string }>();
  private readonly categories = new Map<string, { userId: string; name: string; nature: string }>([
    [CATEGORY_A, { userId: USER_A, name: "Lazer", nature: "expense" }],
    [CATEGORY_B, { userId: USER_B, name: "Lazer", nature: "expense" }],
  ]);
  private readonly subcategories = new Map<string, { userId: string; categoryId: string; name: string }>([
    [SUBCATEGORY_A, { userId: USER_A, categoryId: CATEGORY_A, name: "Mensal" }],
  ]);
  private nextId = 1;

  private isValidReference(userId: string, input: ExpenseWrite): boolean {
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
      .map(({ userId: _userId, items: _items, ...item }) => item);
  }

  async getExpense(userId: string, _walletId: string, expenseId: string): Promise<ExpenseDetail | null> {
    const item = this.items.get(expenseId);
    if (!item || item.userId !== userId) return null;
    const { userId: _owner, ...result } = item;
    return result;
  }

  async findExpenseIdByInvoiceAccessKey(_walletId: string, invoiceAccessKey: string): Promise<string | null> {
    return [...this.items.values()].find((item) => item.invoiceAccessKey === invoiceAccessKey)?.id ?? null;
  }

  // Mirrors the unique index of PostgreSQL, so the route sees the same error the database raises.
  private assertUniqueInvoiceKey(invoiceAccessKey: string | null | undefined, expenseId: string | null): void {
    if (!invoiceAccessKey) return;
    if ([...this.items.values()].some((item) => item.invoiceAccessKey === invoiceAccessKey && item.id !== expenseId)) {
      throw Object.assign(new Error("duplicate key"), { code: "23505", constraint: "expenses_wallet_invoice_access_key_key" });
    }
  }

  async createExpense(userId: string, _walletId: string, input: ExpenseWrite): Promise<ExpenseDetail | null> {
    if (!this.isValidReference(userId, input)) return null;
    this.assertUniqueInvoiceKey(input.invoiceAccessKey, null);
    const id = `44444444-4444-4444-8444-${this.nextId.toString().padStart(12, "0")}`;
    this.nextId += 1;
    const category = this.categories.get(input.categoryId)!;
    const subcategory = input.subcategoryId ? this.subcategories.get(input.subcategoryId)! : null;
    const now = new Date().toISOString();
    const item: ExpenseDetail & { userId: string } = {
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
      invoiceAccessKey: input.invoiceAccessKey ?? null,
      itemCount: input.items?.length ?? 0,
      items: input.items ?? [],
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(id, item);
    const { userId: _owner, ...result } = item;
    return result;
  }

  async updateExpense(userId: string, _walletId: string, expenseId: string, input: ExpenseWrite): Promise<ExpenseDetail | null> {
    const previous = this.items.get(expenseId);
    if (!previous || previous.userId !== userId || !this.isValidReference(userId, input)) return null;
    this.assertUniqueInvoiceKey(input.invoiceAccessKey, expenseId);
    const items = input.items ?? previous.items;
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
      invoiceAccessKey: input.invoiceAccessKey === undefined ? previous.invoiceAccessKey : input.invoiceAccessKey,
      itemCount: items.length,
      items,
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

// Synthetic access keys (fictitious CNPJ) with valid check digits.
const INVOICE_KEY = "35261211222333000181650010000000011000079199";
const OTHER_INVOICE_KEY = "35261211222333000181650010000000021000158380";
const invoiceItems = [
  { description: "Arroz 5kg", quantity: "1", unit: "UN", unitAmount: "27.9", totalAmount: "27.90" },
  { description: "Banana prata", quantity: "1.235", unit: "KG", unitAmount: "6.99", totalAmount: "8.63" },
];

test("an expense keeps the invoice items in order and the access key, and shows them in its detail", async () => {
  const { app } = createTestApp();
  const created = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() },
    payload: { ...validPayload, amount: "36.53", invoiceAccessKey: INVOICE_KEY, items: invoiceItems },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().invoiceAccessKey, INVOICE_KEY);
  assert.equal(created.json().itemCount, 2);
  assert.deepEqual(created.json().items, invoiceItems);
  const expenseId = created.json().id as string;

  const detail = await app.inject({ method: "GET", url: `/expenses/${expenseId}`, headers: { cookie: authCookie() } });
  assert.equal(detail.statusCode, 200);
  assert.deepEqual(detail.json().items.map((item: { description: string }) => item.description), ["Arroz 5kg", "Banana prata"]);
  assert.equal(detail.json().invoiceAccessKey, INVOICE_KEY);

  const list = await app.inject({ method: "GET", url: "/expenses", headers: { cookie: authCookie() } });
  assert.equal(list.json().items[0].itemCount, 2);
  assert.equal(list.json().items[0].invoiceAccessKey, INVOICE_KEY);
  assert.equal(list.json().items[0].items, undefined);

  assert.equal((await app.inject({ method: "GET", url: `/expenses/${expenseId}` })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: `/expenses/${expenseId}`, headers: { cookie: authCookie(SESSION_B) } })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/expenses/not-an-id", headers: { cookie: authCookie() } })).statusCode, 400);

  // A plain expense keeps working and reports no invoice.
  const plain = await app.inject({ method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload: validPayload });
  assert.equal(plain.json().invoiceAccessKey, null);
  assert.equal(plain.json().itemCount, 0);
  assert.deepEqual(plain.json().items, []);
  await app.close();
});

test("the same invoice cannot be launched twice in a wallet, and the answer points at the existing expense", async () => {
  const { app } = createTestApp();
  const create = (payload: object) => app.inject({ method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload });
  const first = await create({ ...validPayload, invoiceAccessKey: INVOICE_KEY });
  assert.equal(first.statusCode, 201);

  const duplicate = await create({ ...validPayload, invoiceAccessKey: INVOICE_KEY });
  assert.equal(duplicate.statusCode, 409);
  assert.deepEqual(duplicate.json(), {
    message: "Esta nota fiscal já foi lançada nesta carteira.",
    existingExpenseId: first.json().id,
  });

  // Moving another expense onto a key already in use is refused the same way.
  const second = await create({ ...validPayload, invoiceAccessKey: OTHER_INVOICE_KEY });
  const moved = await app.inject({
    method: "PUT", url: `/expenses/${second.json().id}`, headers: { cookie: authCookie() },
    payload: { ...validPayload, invoiceAccessKey: INVOICE_KEY },
  });
  assert.equal(moved.statusCode, 409);
  assert.equal(moved.json().existingExpenseId, first.json().id);
  await app.close();
});

test("editing without the invoice fields keeps them, and sending them replaces or clears them", async () => {
  const { app } = createTestApp();
  const created = await app.inject({
    method: "POST", url: "/expenses", headers: { cookie: authCookie() },
    payload: { ...validPayload, invoiceAccessKey: INVOICE_KEY, items: invoiceItems },
  });
  const url = `/expenses/${created.json().id}`;
  const put = (payload: object) => app.inject({ method: "PUT", url, headers: { cookie: authCookie() }, payload });

  // Older Web and app versions edit without knowing about invoices and must not erase them.
  const kept = await put({ ...validPayload, description: "Mercado do mês" });
  assert.equal(kept.statusCode, 200);
  assert.equal(kept.json().invoiceAccessKey, INVOICE_KEY);
  assert.deepEqual(kept.json().items, invoiceItems);

  const replaced = await put({ ...validPayload, items: [invoiceItems[1]] });
  assert.deepEqual(replaced.json().items, [invoiceItems[1]]);
  assert.equal(replaced.json().itemCount, 1);

  const cleared = await put({ ...validPayload, invoiceAccessKey: null, items: [] });
  assert.equal(cleared.json().invoiceAccessKey, null);
  assert.deepEqual(cleared.json().items, []);
  await app.close();
});

test("invalid access keys and items are refused with a message in Portuguese", async () => {
  const { app, repository } = createTestApp();
  const create = (payload: object) => app.inject({ method: "POST", url: "/expenses", headers: { cookie: authCookie() }, payload });
  const item = invoiceItems[0]!;

  const wrongCheckDigit = await create({ ...validPayload, invoiceAccessKey: `${INVOICE_KEY.slice(0, 43)}0` });
  assert.equal(wrongCheckDigit.statusCode, 400);
  assert.equal(wrongCheckDigit.json().message, "A chave de acesso da nota fiscal é inválida.");
  assert.equal((await create({ ...validPayload, invoiceAccessKey: INVOICE_KEY.slice(1) })).statusCode, 400);

  const cases: Array<[object, string | null]> = [
    [{ ...item, description: "   " }, "A descrição do item 1 é obrigatória e deve ter até 500 caracteres."],
    [{ ...item, quantity: "0" }, "A quantidade do item 1 deve ser positiva e ter no máximo quatro casas decimais."],
    [{ ...item, quantity: "0.0000" }, "A quantidade do item 1 deve ser positiva e ter no máximo quatro casas decimais."],
    [{ ...item, quantity: "1.23456" }, "A quantidade do item 1 deve ser positiva e ter no máximo quatro casas decimais."],
    [{ ...item, quantity: "-1" }, "A quantidade do item 1 deve ser positiva e ter no máximo quatro casas decimais."],
    [{ ...item, unit: "UNIDADE-MUITO-LONGA" }, null],
    [{ ...item, unitAmount: "1.12345678901" }, "O valor unitário do item 1 é inválido."],
    [{ ...item, unitAmount: "-1" }, "O valor unitário do item 1 é inválido."],
    [{ ...item, totalAmount: "1.234" }, "O valor total do item 1 deve ter no máximo duas casas decimais."],
    [{ ...item, code: "123" }, "Os dados enviados são inválidos."],
    [{ description: "Sem valores" }, null],
  ];
  for (const [invalidItem, message] of cases) {
    const response = await create({ ...validPayload, items: [item, invalidItem].slice(1) });
    assert.equal(response.statusCode, 400, JSON.stringify(invalidItem));
    if (message) assert.equal(response.json().message, message, JSON.stringify(invalidItem));
  }
  // The position in the message is the item's place in the invoice.
  const second = await create({ ...validPayload, items: [item, { ...item, quantity: "0" }] });
  assert.equal(second.json().message, "A quantidade do item 2 deve ser positiva e ter no máximo quatro casas decimais.");

  const tooMany = await create({ ...validPayload, items: Array.from({ length: 991 }, () => item) });
  assert.equal(tooMany.statusCode, 400);
  const limit = await create({ ...validPayload, items: Array.from({ length: 990 }, () => item) });
  assert.equal(limit.statusCode, 201);
  assert.equal(limit.json().itemCount, 990);

  // Free items and units are allowed; the unit is trimmed and optional.
  const free = await create({ ...validPayload, items: [{ ...item, unit: "  kg ", unitAmount: "0", totalAmount: "0" }, { ...item, unit: null }] });
  assert.equal(free.statusCode, 201);
  assert.deepEqual(free.json().items.map((entry: { unit: string | null }) => entry.unit), ["kg", null]);
  assert.equal(repository.items.size, 2);
  await app.close();
});
