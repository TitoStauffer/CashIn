// The single source of the rule that tells a credit card payment apart from an ordinary expense by its description.
// The import reconciliations (DEV-85 and later) and the manual expense warning (DEV-166) both use it.
//
// In a bank statement a card payment is an ordinary debit, so the suggestion also looks at the
// description. "Pagamento" alone is not enough: it must point at a card or a statement, otherwise an
// ordinary expense ("pagamento de boleto") would be taken for a card payment.
// The gap between the two terms is bounded, so a long description cannot join words that belong to
// unrelated parts of the line ("pagamento de boleto ... troca de cartão").
const CARD_PAYMENT_DESCRIPTION = /\b(pag(?:amento|to)?|pgto)\b[\s\S]{0,30}?\b(cart[aã]o|fatura|credito|cr[eé]dito)\b|\b(cart[aã]o|fatura)\b[\s\S]{0,30}?\b(pag(?:amento|to)?|pgto)\b/i;

export function looksLikeCardPayment(description: string | null | undefined): boolean {
  return CARD_PAYMENT_DESCRIPTION.test(description ?? "");
}

const PAYMENT_WORD = String.raw`\b(?:pag(?:amento|to)?|pgto)\b`;
// Words that name a card in general rather than one of the wallet's cards; the base rule already covers them.
const GENERIC_CARD_WORDS = new Set(["cartao", "credito", "card", "bank", "banco", "de", "do", "da"]);

function withoutAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// The words of a card nickname that identify it in a description: "Nubank Roxinho" is named by "nubank" or "roxinho".
// Only letters and digits survive the split, so a nickname never carries regex syntax into the pattern below.
function nicknameWords(nickname: string): string[] {
  return withoutAccents(nickname).split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !/^\d+$/.test(word) && !GENERIC_CARD_WORDS.has(word));
}

// The manual expense warning (DEV-166) also knows the wallet's own cards: "Pagamento Nubank" names no card or statement
// in general, but pays the card the person called "Nubank". The import reconciliations keep the base rule alone.
export function looksLikePaymentOfWalletCard(description: string | null | undefined, cardNicknames: readonly string[]): boolean {
  if (looksLikeCardPayment(description)) return true;
  const text = withoutAccents(description ?? "");
  const words = [...new Set(cardNicknames.flatMap(nicknameWords))];
  if (!text || words.length === 0) return false;
  const card = String.raw`\b(?:${words.join("|")})\b`;
  return new RegExp(String.raw`${PAYMENT_WORD}[\s\S]{0,30}?${card}|${card}[\s\S]{0,30}?${PAYMENT_WORD}`).test(text);
}
