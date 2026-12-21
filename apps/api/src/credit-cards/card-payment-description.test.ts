import assert from "node:assert/strict";
import test from "node:test";
import { looksLikeCardPayment, looksLikePaymentOfWalletCard } from "./card-payment-description.js";

test("a payment that names one of the wallet's cards reads like a card payment", () => {
  const cards = ["Nubank Roxinho", "Inter", "C6 Bank", "Cartão Itaú"];
  for (const description of ["Pagamento Nubank", "pgto roxinho", "Pagto Itaú", "INTER - PAGAMENTO", "pagamento nubánk"]) {
    assert.equal(looksLikePaymentOfWalletCard(description, cards), true, description);
  }
});

test("the base rule still applies with no card, and other descriptions stay ordinary expenses", () => {
  assert.equal(looksLikePaymentOfWalletCard("pgto fatura", []), true);
  assert.equal(looksLikePaymentOfWalletCard("Pagamento Nubank", []), false);
  const cards = ["Nubank", "C6 Bank", "Cartão Itaú", "Banco Inter"];
  for (const description of ["Mercado", "Compra Nubank", "Pagamento de boleto", "Pagamento do banco", "Pagamento bank", "pagamento c6", "Pagamento internet", "", null]) {
    assert.equal(looksLikePaymentOfWalletCard(description, cards), false, String(description));
  }
  assert.equal(looksLikePaymentOfWalletCard("pagamento da conta de luz referente a outubro - nubank", cards), false);
});

test("a nickname is matched by its words, never as regex syntax", () => {
  assert.equal(looksLikePaymentOfWalletCard("pagamento xxx", ["a.c", "x+", ".*"]), false);
  assert.equal(looksLikePaymentOfWalletCard("pagamento sicredi", ["(Sicredi)"]), true);
  assert.equal(looksLikePaymentOfWalletCard("pagamento nubankx", ["Nubank"]), false);
});

test("the import rule is unchanged by the wallet cards", () => {
  assert.equal(looksLikeCardPayment("Pagamento Nubank"), false);
  assert.equal(looksLikeCardPayment("PAGAMENTO CARTAO"), true);
});
