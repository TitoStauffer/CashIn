import { isValidInvoiceAccessKey } from "../expenses/invoice-access-key.js";

// Production hosts of each state's NFC-e QR code consultation, by the IBGE code that opens the access key.
// Source: ENCAT "URL por UF utilizada QR code" (https://nfce.encat.org/desenvolvedor/qrcode/), read on
// 21/12/2026, including the previous host of states that migrated, because QR codes already printed keep
// it. A leading "www." is ignored on both sides. Homologation hosts are left out on purpose: a test invoice
// is never launched.
//
// The API never requests the QR code URL: the access key is extracted and the provider is consulted by it.
// The host check only refuses content that is not a real NFC-e QR code before anything is paid for.
export const NFCE_QR_CODE_HOSTS: Readonly<Record<string, readonly string[]>> = {
  "11": ["nfce.sefin.ro.gov.br"],
  "12": ["sefaznet.ac.gov.br"],
  "13": ["sistemas.sefaz.am.gov.br"],
  "14": ["sefaz.rr.gov.br"],
  "15": ["appnfc.sefa.pa.gov.br"],
  "16": ["sefaz.ap.gov.br"],
  "17": ["sefaz.to.gov.br"],
  "21": ["nfce.sefaz.ma.gov.br"],
  "22": ["sefaz.pi.gov.br"],
  "23": ["nfce.sefaz.ce.gov.br"],
  "24": ["nfce.sefaz.rn.gov.br", "nfce.set.rn.gov.br"],
  "25": ["sefaz.pb.gov.br", "receita.pb.gov.br"],
  "26": ["nfce.sefaz.pe.gov.br"],
  "27": ["nfce.sefaz.al.gov.br"],
  "28": ["nfce.se.gov.br"],
  "29": ["nfe.sefaz.ba.gov.br"],
  "31": ["portalsped.fazenda.mg.gov.br", "nfce.fazenda.mg.gov.br"],
  "32": ["app.sefaz.es.gov.br"],
  "33": ["consultadfe.fazenda.rj.gov.br", "www4.fazenda.rj.gov.br"],
  "35": ["nfce.fazenda.sp.gov.br"],
  "41": ["fazenda.pr.gov.br"],
  "42": ["sat.sef.sc.gov.br"],
  "43": ["sefaz.rs.gov.br"],
  "50": ["dfe.ms.gov.br"],
  "51": ["sefaz.mt.gov.br"],
  "52": ["nfeweb.sefaz.go.gov.br", "nfe.sefaz.go.gov.br"],
  "53": ["fazenda.df.gov.br"],
};

const MAX_QR_CODE_LENGTH = 2000;
const NFCE_MODEL = "65";
const PRODUCTION_ENVIRONMENT = "1";

export const QR_CODE_MESSAGES = {
  notNfce: "O conteúdo lido não é o QR code de uma nota fiscal de consumidor (NFC-e).",
  unofficialHost: "O QR code não aponta para a consulta oficial da SEFAZ do estado da nota.",
  testInvoice: "Este QR code é de uma nota fiscal de teste e não pode ser lançado.",
  invalidKey: "A chave de acesso da nota fiscal é inválida.",
} as const;

export type ParsedQrCode = { ok: true; accessKey: string } | { ok: false; message: string };

function withoutWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

// Reads the access key and the environment from the QR code payload. Version 2 and 3 carry them in `p`,
// separated by "|" (key, version, environment, ...); version 1 uses the named parameters chNFe and tpAmb.
function keyAndEnvironment(url: URL): { key: string; environment: string | null } | null {
  const compact = url.searchParams.get("p");
  if (compact !== null) {
    const [key = "", version = "", environment = null] = compact.split("|");
    if (!["2", "3"].includes(version)) return null;
    return { key, environment };
  }
  const key = url.searchParams.get("chNFe");
  return key === null ? null : { key, environment: url.searchParams.get("tpAmb") };
}

export function parseNfceQrCode(content: string): ParsedQrCode {
  const text = content.trim();
  if (!text || text.length > MAX_QR_CODE_LENGTH) return { ok: false, message: QR_CODE_MESSAGES.notNfce };
  let url: URL;
  try {
    // Some states print the URL without the protocol.
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, message: QR_CODE_MESSAGES.notNfce };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, message: QR_CODE_MESSAGES.notNfce };
  const payload = keyAndEnvironment(url);
  if (!payload || !/^\d{44}$/.test(payload.key)) return { ok: false, message: QR_CODE_MESSAGES.notNfce };
  if (!isValidInvoiceAccessKey(payload.key)) return { ok: false, message: QR_CODE_MESSAGES.invalidKey };
  if (payload.key.slice(20, 22) !== NFCE_MODEL) return { ok: false, message: QR_CODE_MESSAGES.notNfce };
  // The host must be one of the official consultations of the state that issued the invoice. Credentials
  // or a port in the URL are never part of an official QR code.
  const hosts = NFCE_QR_CODE_HOSTS[payload.key.slice(0, 2)] ?? [];
  if (url.username || url.password || url.port || !hosts.includes(withoutWww(url.hostname))) {
    return { ok: false, message: QR_CODE_MESSAGES.unofficialHost };
  }
  if (payload.environment !== PRODUCTION_ENVIRONMENT) return { ok: false, message: QR_CODE_MESSAGES.testInvoice };
  return { ok: true, accessKey: payload.key };
}
