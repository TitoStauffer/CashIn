import assert from "node:assert/strict";
import test from "node:test";
import { NFCE_QR_CODE_HOSTS, QR_CODE_MESSAGES, parseNfceQrCode } from "./nfce-qr-code.js";

// Synthetic access keys (fictitious CNPJ 11.222.333/0001-81) with valid check digits.
const SP_KEY = "35261211222333000181650010000000011000079199";
const RS_KEY = "43261211222333000181650010000001231000000015";
const MG_KEY = "31261211222333000181650010000001251000000035";
const SP_NFE_KEY = "35261211222333000181550010000001241000000026";

const spUrl = (payload: string) => `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${payload}`;

test("version 2 and 3 QR codes, online and offline, give the access key", () => {
  for (const content of [
    spUrl(`${SP_KEY}|2|1|1|0123456789ABCDEF0123456789ABCDEF01234567`),
    spUrl(`${SP_KEY}|2|1|21|36.53|6A6B6C|1|0123456789ABCDEF`),
    spUrl(`${SP_KEY}|3|1`),
    spUrl(`${SP_KEY}|3|1|21|36.53|||c2lnbmF0dXJl`),
    `  ${spUrl(`${SP_KEY}|3|1`)}\n`,
    `https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica/Paginas/ConsultaQRCode.aspx?p=${encodeURIComponent(`${SP_KEY}|2|1|1|ABC`)}`,
  ]) {
    assert.deepEqual(parseNfceQrCode(content), { ok: true, accessKey: SP_KEY }, content);
  }
});

test("version 1 QR codes use the named parameters", () => {
  const url = `http://www.sefaz.rs.gov.br/NFCE/NFCE-COM.aspx?chNFe=${RS_KEY}&nVersao=100&tpAmb=1&dhEmi=3230&vNF=36.53&cHashQRCode=ABC`;
  assert.deepEqual(parseNfceQrCode(url), { ok: true, accessKey: RS_KEY });
  assert.deepEqual(parseNfceQrCode(url.replace("tpAmb=1", "tpAmb=2")), { ok: false, message: QR_CODE_MESSAGES.testInvoice });
  assert.deepEqual(parseNfceQrCode(url.replace("&tpAmb=1", "")), { ok: false, message: QR_CODE_MESSAGES.testInvoice });
});

test("the host is compared without the protocol, the www and the letter case, and old hosts still count", () => {
  for (const host of ["portalsped.fazenda.mg.gov.br", "nfce.fazenda.mg.gov.br", "WWW.NFCE.FAZENDA.MG.GOV.BR", "www.portalsped.fazenda.mg.gov.br"]) {
    assert.deepEqual(parseNfceQrCode(`http://${host}/portalnfce/sistema/qrcode.xhtml?p=${MG_KEY}|2|1|1|ABC`), { ok: true, accessKey: MG_KEY }, host);
  }
  // Without the protocol, as some states print it.
  assert.deepEqual(parseNfceQrCode(`www.nfce.fazenda.sp.gov.br/qrcode?p=${SP_KEY}|3|1`), { ok: true, accessKey: SP_KEY });
});

test("a host of another state, an unknown host or a disguised URL is refused", () => {
  const refused = { ok: false, message: QR_CODE_MESSAGES.unofficialHost };
  // An SP invoice on the RS consultation.
  assert.deepEqual(parseNfceQrCode(`https://www.sefaz.rs.gov.br/NFCE/NFCE-COM.aspx?p=${SP_KEY}|3|1`), refused);
  for (const content of [
    `https://nfce.fazenda.sp.gov.br.example.com/qrcode?p=${SP_KEY}|3|1`,
    `https://example.com/qrcode?p=${SP_KEY}|3|1`,
    `https://www.nfce.fazenda.sp.gov.br@example.com/qrcode?p=${SP_KEY}|3|1`,
    `https://user:secret@www.nfce.fazenda.sp.gov.br/qrcode?p=${SP_KEY}|3|1`,
    `https://www.nfce.fazenda.sp.gov.br:8443/qrcode?p=${SP_KEY}|3|1`,
    `https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=${SP_KEY}|3|1`,
  ]) {
    assert.deepEqual(parseNfceQrCode(content), refused, content);
  }
});

test("test invoices, NF-e keys, wrong check digits and other content are refused before any consultation", () => {
  assert.deepEqual(parseNfceQrCode(spUrl(`${SP_KEY}|2|2|1|ABC`)), { ok: false, message: QR_CODE_MESSAGES.testInvoice });
  assert.deepEqual(parseNfceQrCode(spUrl(`${SP_KEY}|3|2`)), { ok: false, message: QR_CODE_MESSAGES.testInvoice });
  assert.deepEqual(parseNfceQrCode(spUrl(`${SP_KEY.slice(0, 43)}0|3|1`)), { ok: false, message: QR_CODE_MESSAGES.invalidKey });
  const notNfce = { ok: false, message: QR_CODE_MESSAGES.notNfce };
  for (const content of [
    spUrl(`${SP_NFE_KEY}|3|1`),
    spUrl(`${SP_KEY}|4|1`),
    spUrl(`${SP_KEY}`),
    spUrl(`${SP_KEY.slice(1)}|3|1`),
    "https://www.nfce.fazenda.sp.gov.br/qrcode",
    SP_KEY,
    "javascript:alert(1)",
    "ftp://www.nfce.fazenda.sp.gov.br/qrcode?p=x",
    "texto qualquer",
    "",
    "   ",
    `${spUrl(`${SP_KEY}|3|1`)}&x=${"a".repeat(2000)}`,
  ]) {
    assert.deepEqual(parseNfceQrCode(content), notNfce, content.slice(0, 80));
  }
});

test("every state has an official production host", () => {
  const ibgeCodes = ["11", "12", "13", "14", "15", "16", "17", "21", "22", "23", "24", "25", "26", "27", "28", "29",
    "31", "32", "33", "35", "41", "42", "43", "50", "51", "52", "53"];
  assert.deepEqual(Object.keys(NFCE_QR_CODE_HOSTS).sort(), ibgeCodes);
  for (const hosts of Object.values(NFCE_QR_CODE_HOSTS)) {
    for (const host of hosts) {
      assert.match(host, /^[a-z0-9.-]+\.gov\.br$/, host);
      assert.doesNotMatch(host, /^www\.|hom/, host);
    }
  }
});
