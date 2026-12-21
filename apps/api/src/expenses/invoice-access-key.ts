// The access key of a Brazilian electronic invoice (NF-e and NFC-e) has 44 digits, and the last one is a
// check digit: modulo 11 over the first 43, weighted 2 to 9 from right to left and wrapping back to 2.
// A remainder of 0 or 1 gives check digit 0. Checking it catches a mistyped or truncated key before it
// is stored or sent to anyone.
const ACCESS_KEY_PATTERN = /^\d{44}$/;

export function isValidInvoiceAccessKey(value: string): boolean {
  if (!ACCESS_KEY_PATTERN.test(value)) return false;
  let sum = 0;
  let weight = 2;
  for (let index = 42; index >= 0; index -= 1) {
    sum += Number(value[index]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const remainder = sum % 11;
  const checkDigit = remainder < 2 ? 0 : 11 - remainder;
  return checkDigit === Number(value[43]);
}
