export class ExpenseError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "ExpenseError";
  }
}

export class InvalidExpenseReferenceError extends ExpenseError {
  constructor() {
    super("A categoria ou subcategoria informada é inválida.", 400);
    this.name = "InvalidExpenseReferenceError";
  }
}

// The same invoice launched twice in a wallet would count the purchase twice. The existing expense is
// returned so the client can point the user at it.
export class DuplicateInvoiceError extends ExpenseError {
  constructor(readonly existingExpenseId: string | null) {
    super("Esta nota fiscal já foi lançada nesta carteira.", 409);
    this.name = "DuplicateInvoiceError";
  }
}
