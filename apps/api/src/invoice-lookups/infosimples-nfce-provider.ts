import type { ExpenseItem } from "../expenses/expenses.types.js";
import type { InvoiceDraft, NfceProvider, NfceProviderResult } from "./invoice-lookups.types.js";

// Infosimples "SEFAZ / NFC-e (Unificada)" consultation (DEV-169). Built from the public product page, which
// lists the request parameter `nfce` and the response fields, but not the endpoint, the way the token is
// sent nor the table of result codes. Those come from Infosimples' API v2 conventions and must be confirmed
// against the account documentation before the token is configured: POST with a form body carrying `token`,
// `nfce` and `timeout`; `code` 200 is a result and 612 means the source returned no invoice.
export const INFOSIMPLES_NFCE_URL = "https://api.infosimples.com/api/v2/consultas/sefaz/nfce";
const SUCCESS_CODE = 200;
const NOT_FOUND_CODE = 612;
const PROVIDER_TIMEOUT_SECONDS = 60;

const MAX_ITEMS = 990;
const MAX_TEXT = 500;
const MAX_UNIT = 10;

type Fetch = typeof fetch;

interface InfosimplesResponse {
  code?: unknown;
  header?: unknown;
  data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reads an amount the provider may send as a JSON number, a plain decimal string or a Brazilian formatted
// string ("1.234,56"). Anything else, or more decimal places than the column keeps, is unreadable: a
// value is never rounded or guessed.
export function decimalFrom(value: unknown, maxDecimals: number): string | null {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    text = String(value);
    if (/e/i.test(text)) return null;
  } else if (typeof value === "string") {
    const trimmed = value.replace(/^R\$\s*/i, "").trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) text = trimmed;
    else if (/^\d{1,3}(?:\.\d{3})*(?:,\d+)?$/.test(trimmed) || /^\d+,\d+$/.test(trimmed)) {
      text = trimmed.replaceAll(".", "").replace(",", ".");
    } else return null;
  } else return null;
  const [integer = "", fraction = ""] = text.split(".");
  const trimmedFraction = fraction.replace(/0+$/, "");
  if (trimmedFraction.length > maxDecimals || integer.length > 11) return null;
  const normalizedInteger = integer.replace(/^0+(?=\d)/, "");
  return trimmedFraction ? `${normalizedInteger}.${trimmedFraction}` : normalizedInteger;
}

function moneyFrom(value: unknown): string | null {
  const decimal = decimalFrom(value, 2);
  if (decimal === null) return null;
  const [integer, fraction = ""] = decimal.split(".");
  return `${integer}.${fraction.padEnd(2, "0")}`;
}

// "21/12/2026", "21/12/2026 10:15:00" or ISO "2026-12-21..." become 2026-12-21; anything else is unreadable.
export function dateFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const brazilian = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s|$)/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]|$)/.exec(text);
  const date = brazilian ? `${brazilian[3]}-${brazilian[2]}-${brazilian[1]}` : iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function textFrom(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, maxLength) : null;
}

function firstPresent(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null && record[key] !== "") return record[key];
  }
  return undefined;
}

function itemFrom(value: unknown): ExpenseItem | null {
  if (!isRecord(value)) return null;
  const description = textFrom(value.nome, MAX_TEXT);
  const quantity = decimalFrom(firstPresent(value, "normalizado_quantidade", "quantidade"), 4);
  const unitAmount = decimalFrom(firstPresent(value, "normalizado_valor_unitario", "valor_unitario"), 10);
  const totalAmount = moneyFrom(firstPresent(value, "normalizado_valor_total_produto", "valor_total_produto"));
  if (!description || quantity === null || /^0(?:\.0+)?$/.test(quantity) || unitAmount === null || totalAmount === null) {
    return null;
  }
  return { description, quantity, unit: textFrom(value.unidade, MAX_UNIT), unitAmount, totalAmount };
}

// Maps one invoice of the response to a draft. The consumer block is never read.
export function draftFromInfosimples(accessKey: string, invoice: Record<string, unknown>): InvoiceDraft | null {
  const issuer = isRecord(invoice.emitente) ? invoice.emitente : {};
  const details = isRecord(invoice.informacoes_nota) ? invoice.informacoes_nota : {};
  const establishmentName = textFrom(issuer.nome_razao_social, MAX_TEXT);
  const taxId = typeof issuer.cnpj === "string" ? issuer.cnpj.replace(/\D/g, "") : "";
  const issuedOn = dateFrom(details.data_emissao);
  const totalAmount = moneyFrom(firstPresent(
    invoice, "normalizado_valor_a_pagar", "valor_a_pagar", "normalizado_valor_total", "valor_total",
  ));
  const products = Array.isArray(invoice.produtos) ? invoice.produtos : [];
  if (!establishmentName || !issuedOn || totalAmount === null || /^0\.00$/.test(totalAmount) || products.length > MAX_ITEMS) {
    return null;
  }
  const items = products.map(itemFrom);
  if (items.some((item) => item === null)) return null;
  return {
    invoiceAccessKey: accessKey,
    establishmentName,
    establishmentTaxId: taxId.length === 14 ? taxId : null,
    issuedOn,
    totalAmount,
    items: items as ExpenseItem[],
  };
}

export class InfosimplesNfceProvider implements NfceProvider {
  readonly name = "infosimples";

  constructor(
    private readonly token: string,
    private readonly fetchImplementation: Fetch = fetch,
  ) {}

  async lookup(accessKey: string, signal: AbortSignal): Promise<NfceProviderResult> {
    let response: Response;
    try {
      // The token goes in the body, never in the URL, so it cannot reach access logs or traces.
      response = await this.fetchImplementation(INFOSIMPLES_NFCE_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: this.token, nfce: accessKey, timeout: String(PROVIDER_TIMEOUT_SECONDS) }),
        signal,
      });
    } catch {
      return { kind: "transient_error" };
    }
    if (!response.ok) return { kind: "transient_error" };
    let payload: InfosimplesResponse;
    try {
      payload = await response.json() as InfosimplesResponse;
    } catch {
      return { kind: "transient_error" };
    }
    return withCharge(resultOf(accessKey, payload), payload);
  }
}

function resultOf(accessKey: string, payload: InfosimplesResponse): NfceProviderResult {
  if (payload.code === NOT_FOUND_CODE) return { kind: "not_found" };
  if (payload.code !== SUCCESS_CODE) return { kind: "transient_error" };
  const invoice = Array.isArray(payload.data) ? payload.data[0] : undefined;
  if (!isRecord(invoice)) return { kind: "unreadable" };
  if (invoice.cancelada === true || invoice.cancelada === "true" || invoice.cancelada === "Sim") return { kind: "cancelled" };
  const draft = draftFromInfosimples(accessKey, invoice);
  return draft ? { kind: "found", draft } : { kind: "unreadable" };
}

// The provider's response header states whether the consultation was billed (DEV-170). Only an explicit
// false gives the reserved cost back; a missing or unexpected value keeps it spent, so the monthly total can
// only be counted high, never low. A request that got no readable answer also keeps it spent.
function withCharge(result: NfceProviderResult, payload: InfosimplesResponse): NfceProviderResult {
  return isRecord(payload.header) && payload.header.billable === false ? { ...result, notCharged: true } : result;
}
