import assert from "node:assert/strict";
import test from "node:test";
import { INFOSIMPLES_NFCE_URL, InfosimplesNfceProvider, dateFrom, decimalFrom } from "./infosimples-nfce-provider.js";

const KEY = "35261211222333000181650010000000011000079199";
const TOKEN = "test-token-not-real";

// Shaped after the fields listed on the provider's public page; values are fictitious.
function invoice(overrides: Record<string, unknown> = {}) {
  return {
    cancelada: false,
    consumidor: { cpf: "123.456.789-09", nome: "Pessoa Consumidora" },
    emitente: { nome_razao_social: "  Mercado   Exemplo LTDA ", cnpj: "11.222.333/0001-81" },
    informacoes_nota: { data_emissao: "21/12/2026", chave_acesso: KEY },
    normalizado_valor_total: 37.53,
    normalizado_valor_a_pagar: 36.53,
    produtos: [
      { nome: "Arroz 5kg", quantidade: "1,0000", normalizado_quantidade: 1, unidade: "UN", normalizado_valor_unitario: 27.9, normalizado_valor_total_produto: 27.9 },
      { nome: "Banana prata", normalizado_quantidade: 1.235, unidade: "KG", normalizado_valor_unitario: 6.99, normalizado_valor_total_produto: 8.63 },
      { nome: "Sacola", quantidade: "1", valor_unitario: "R$ 1,00", valor_total_produto: "1,00" },
    ],
    ...overrides,
  };
}

function providerReturning(body: unknown, init: { status?: number } = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchStub = (async (url: string | URL | Request, requestInit?: RequestInit) => {
    calls.push({ url: String(url), init: requestInit ?? {} });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: init.status ?? 200 });
  }) as typeof fetch;
  return { provider: new InfosimplesNfceProvider(TOKEN, fetchStub), calls };
}

test("a found invoice becomes a draft with issuer, date, amount paid and items, and never the consumer", async () => {
  const { provider, calls } = providerReturning({ code: 200, data: [invoice()] });
  const result = await provider.lookup(KEY, AbortSignal.timeout(1000));
  assert.deepEqual(result, {
    kind: "found",
    draft: {
      invoiceAccessKey: KEY,
      establishmentName: "Mercado Exemplo LTDA",
      establishmentTaxId: "11222333000181",
      issuedOn: "2026-12-21",
      totalAmount: "36.53",
      items: [
        { description: "Arroz 5kg", quantity: "1", unit: "UN", unitAmount: "27.9", totalAmount: "27.90" },
        { description: "Banana prata", quantity: "1.235", unit: "KG", unitAmount: "6.99", totalAmount: "8.63" },
        { description: "Sacola", quantity: "1", unit: null, unitAmount: "1", totalAmount: "1.00" },
      ],
    },
  });
  assert.doesNotMatch(JSON.stringify(result), /123\.456|Consumidora/);

  // The token goes in the form body, never in the URL.
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, INFOSIMPLES_NFCE_URL);
  assert.equal(calls[0]!.init.method, "POST");
  assert.doesNotMatch(calls[0]!.url, /token/);
  const body = new URLSearchParams(String(calls[0]!.init.body));
  assert.equal(body.get("token"), TOKEN);
  assert.equal(body.get("nfce"), KEY);
});

test("the total falls back to the invoice total when the amount paid is missing", async () => {
  const { provider } = providerReturning({ code: 200, data: [invoice({ normalizado_valor_a_pagar: undefined })] });
  const result = await provider.lookup(KEY, AbortSignal.timeout(1000));
  assert.equal(result.kind === "found" && result.draft.totalAmount, "37.53");
});

test("cancelled, missing and unreadable invoices are final outcomes", async () => {
  for (const cancelada of [true, "true", "Sim"]) {
    assert.deepEqual(await providerReturning({ code: 200, data: [invoice({ cancelada })] }).provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "cancelled" });
  }
  assert.deepEqual(await providerReturning({ code: 612, data: [] }).provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "not_found" });
  for (const data of [
    [],
    ["texto"],
    [invoice({ emitente: { nome_razao_social: "  " } })],
    [invoice({ informacoes_nota: { data_emissao: "31/02/2026" } })],
    [invoice({ normalizado_valor_a_pagar: "abc", normalizado_valor_total: null, valor_total: null })],
    [invoice({ normalizado_valor_a_pagar: 0 })],
    [invoice({ produtos: [{ nome: "Item", normalizado_quantidade: 0, normalizado_valor_unitario: 1, normalizado_valor_total_produto: 1 }] })],
    [invoice({ produtos: [{ nome: "Item", normalizado_quantidade: 1, normalizado_valor_unitario: 1, normalizado_valor_total_produto: 1.234 }] })],
    [invoice({ produtos: [{ normalizado_quantidade: 1, normalizado_valor_unitario: 1, normalizado_valor_total_produto: 1 }] })],
    [invoice({ produtos: Array.from({ length: 991 }, () => ({ nome: "Item", normalizado_quantidade: 1, normalizado_valor_unitario: 1, normalizado_valor_total_produto: 1 })) })],
  ]) {
    assert.deepEqual(await providerReturning({ code: 200, data }).provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "unreadable" }, JSON.stringify(data).slice(0, 120));
  }
});

test("network failures, HTTP errors, other result codes and broken bodies may be retried", async () => {
  assert.deepEqual(await providerReturning({ code: 600 }).provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "transient_error" });
  assert.deepEqual(await providerReturning({ code: 200 }, { status: 502 }).provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "transient_error" });
  assert.deepEqual(await providerReturning("<html>").provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "transient_error" });
  const failing = new InfosimplesNfceProvider(TOKEN, (async () => { throw new TypeError("fetch failed"); }) as typeof fetch);
  assert.deepEqual(await failing.lookup(KEY, AbortSignal.timeout(1000)), { kind: "transient_error" });
});

test("amounts are read exactly, in the formats the provider may use, and never rounded", () => {
  assert.equal(decimalFrom(27.9, 2), "27.9");
  assert.equal(decimalFrom("1.235", 4), "1.235");
  assert.equal(decimalFrom("1.234,56", 2), "1234.56");
  assert.equal(decimalFrom("R$ 6,99", 2), "6.99");
  assert.equal(decimalFrom("0010.500", 4), "10.5");
  assert.equal(decimalFrom("0", 2), "0");
  assert.equal(decimalFrom(1.23456, 4), null);
  assert.equal(decimalFrom(-1, 2), null);
  assert.equal(decimalFrom(1e21, 2), null);
  assert.equal(decimalFrom("1,2,3", 2), null);
  assert.equal(decimalFrom("123456789012", 2), null);
  assert.equal(decimalFrom(null, 2), null);
});

test("issue dates are read in Brazilian and ISO formats and must exist", () => {
  assert.equal(dateFrom("21/12/2026"), "2026-12-21");
  assert.equal(dateFrom("21/12/2026 10:15:00"), "2026-12-21");
  assert.equal(dateFrom("2026-12-21T10:15:00-03:00"), "2026-12-21");
  assert.equal(dateFrom("29/02/2026"), null);
  assert.equal(dateFrom("2026/12/21"), null);
  assert.equal(dateFrom(20261221), null);
});

test("only an explicit billable false in the response header marks the consultation as not charged", async () => {
  const notCharged = await providerReturning({ code: 612, header: { billable: false }, data: [] }).provider.lookup(KEY, AbortSignal.timeout(1000));
  assert.deepEqual(notCharged, { kind: "not_found", notCharged: true });
  for (const header of [{ billable: true }, {}, { billable: "false" }, null, undefined]) {
    const result = await providerReturning({ code: 612, header, data: [] }).provider.lookup(KEY, AbortSignal.timeout(1000));
    assert.deepEqual(result, { kind: "not_found" }, JSON.stringify(header));
  }
  const found = await providerReturning({ code: 200, header: { billable: true }, data: [invoice()] }).provider.lookup(KEY, AbortSignal.timeout(1000));
  assert.equal(found.kind, "found");
  assert.equal(found.notCharged, undefined);
  // No readable answer: the cost stays spent.
  assert.deepEqual(await providerReturning("<html>").provider.lookup(KEY, AbortSignal.timeout(1000)), { kind: "transient_error" });
});
