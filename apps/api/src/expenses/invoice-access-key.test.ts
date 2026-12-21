import assert from "node:assert/strict";
import test from "node:test";
import { isValidInvoiceAccessKey } from "./invoice-access-key.js";

// Synthetic keys (fictitious CNPJ 11.222.333/0001-81, model 65), with check digits computed apart from the
// implementation. Together they cover every branch of the rule: remainder 0 and 1 (check digit 0), and the
// general case 11 - remainder, including remainder 10 (check digit 1).
const VALID_KEYS = {
  remainder2: "35261211222333000181650010000000011000079199",
  remainder1: "35261211222333000181650010000000021000158380",
  remainder0: "35261211222333000181650010000000031000237570",
  remainder10: "35261211222333000181650010000000041000316761",
  remainder4: "35261211222333000181650010000000061000475147",
};

test("an access key with the right check digit is accepted in every branch of the rule", () => {
  for (const [name, key] of Object.entries(VALID_KEYS)) {
    assert.equal(isValidInvoiceAccessKey(key), true, name);
  }
});

test("an access key with any other check digit is refused", () => {
  for (const [name, key] of Object.entries(VALID_KEYS)) {
    const base = key.slice(0, 43);
    for (let digit = 0; digit <= 9; digit += 1) {
      if (String(digit) === key[43]) continue;
      assert.equal(isValidInvoiceAccessKey(`${base}${digit}`), false, `${name} with ${digit}`);
    }
  }
});

test("a changed digit anywhere in the key is caught by the check digit", () => {
  const key = VALID_KEYS.remainder2;
  for (let index = 0; index < 43; index += 1) {
    const changed = `${key.slice(0, index)}${(Number(key[index]) + 1) % 10}${key.slice(index + 1)}`;
    assert.equal(isValidInvoiceAccessKey(changed), false, `position ${index}`);
  }
});

test("only 44 digits form an access key", () => {
  const key = VALID_KEYS.remainder2;
  assert.equal(isValidInvoiceAccessKey(key.slice(0, 43)), false);
  assert.equal(isValidInvoiceAccessKey(`${key}0`), false);
  assert.equal(isValidInvoiceAccessKey(`${key.slice(0, 20)} ${key.slice(20)}`), false);
  assert.equal(isValidInvoiceAccessKey(`${key.slice(0, 43)}a`), false);
  assert.equal(isValidInvoiceAccessKey(""), false);
});
