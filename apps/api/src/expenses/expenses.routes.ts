import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DuplicateInvoiceError, ExpenseError } from "./expenses.errors.js";
import type { ExpensesService } from "./expenses.service.js";
import type { ExpenseInput } from "./expenses.types.js";
import { MONEY_AMOUNT_PATTERN } from "../shared/money.js";
import { looksLikePaymentOfWalletCard } from "../credit-cards/card-payment-description.js";

interface RouteOptions {
  expensesService: ExpensesService;
  // The nicknames of the active wallet's cards, so "Pagamento Nubank" is recognized as paying the card called "Nubank".
  cardNicknames: (walletId: string) => Promise<string[]>;
}

interface ExpenseParams {
  expenseId: string;
}

interface ExpenseQuery {
  from?: string;
  to?: string;
}

const uuidSchema = {
  type: "string",
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
};

const dateSchema = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const expenseBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["amount", "date", "categoryId"],
  properties: {
    amount: { type: "string", minLength: 1, maxLength: 15, pattern: MONEY_AMOUNT_PATTERN },
    date: dateSchema,
    description: { anyOf: [{ type: "string" }, { type: "null" }] },
    categoryId: uuidSchema,
    subcategoryId: { anyOf: [uuidSchema, { type: "null" }] },
    paymentMethodId: { anyOf: [uuidSchema, { type: "null" }] },
    creditCardId: { anyOf: [uuidSchema, { type: "null" }] },
    invoiceAccessKey: { anyOf: [{ type: "string", pattern: "^\\d{44}$" }, { type: "null" }] },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "quantity", "unitAmount", "totalAmount"],
        properties: {
          description: { type: "string", minLength: 1, maxLength: 500 },
          quantity: { type: "string", minLength: 1, maxLength: 16 },
          unit: { anyOf: [{ type: "string", maxLength: 10 }, { type: "null" }] },
          unitAmount: { type: "string", minLength: 1, maxLength: 22 },
          totalAmount: { type: "string", minLength: 1, maxLength: 15 },
        },
      },
    },
  },
};

const EXPENSE_BODY_PROPERTIES = [
  "amount", "date", "description", "categoryId", "subcategoryId", "paymentMethodId", "creditCardId", "invoiceAccessKey", "items",
];
const EXPENSE_ITEM_PROPERTIES = ["description", "quantity", "unit", "unitAmount", "totalAmount"];

function sendExpenseError(error: unknown, reply: FastifyReply) {
  if (error instanceof DuplicateInvoiceError) {
    return reply.code(error.statusCode).send({ message: error.message, existingExpenseId: error.existingExpenseId });
  }
  if (error instanceof ExpenseError) {
    return reply.code(error.statusCode).send({ message: error.message });
  }
  return reply.code(500).send({ message: "Não foi possível concluir a solicitação." });
}

function rejectUnexpectedProperties(allowedProperties: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const value = request.body;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    if (Object.keys(value).some((key) => !allowedProperties.includes(key))) {
      return reply.code(400).send({ message: "Os dados enviados são inválidos." });
    }
  };
}

// Fastify drops unknown properties silently; a typo in an item field must fail instead of losing data.
function rejectUnexpectedExpenseProperties() {
  const rejectTopLevel = rejectUnexpectedProperties(EXPENSE_BODY_PROPERTIES);
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const rejected = await rejectTopLevel(request, reply);
    if (rejected) return rejected;
    const items = (request.body as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return;
    const hasUnexpected = items.some((item) => typeof item === "object" && item !== null
      && Object.keys(item).some((key) => !EXPENSE_ITEM_PROPERTIES.includes(key)));
    if (hasUnexpected) return reply.code(400).send({ message: "Os dados enviados são inválidos." });
  };
}

function rejectUnexpectedQueryProperties(allowedProperties: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const value = request.query;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    if (Object.keys(value).some((key) => !allowedProperties.includes(key))) {
      return reply.code(400).send({ message: "Os parâmetros enviados são inválidos." });
    }
  };
}

export function registerExpenseRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.get<{ Querystring: ExpenseQuery }>(
    "/expenses",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      preValidation: rejectUnexpectedQueryProperties(["from", "to"]),
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { from: dateSchema, to: dateSchema },
        },
      },
    },
    async (request, reply) => {
      try {
        const items = await options.expensesService.listExpenses(
          request.currentUser!.id,
          request.currentWalletId!,
          request.query.from,
          request.query.to,
        );
        return reply.code(200).send({ items });
      } catch (error) {
        return sendExpenseError(error, reply);
      }
    },
  );

  // Tells the expense form, before saving, whether a description reads like a credit card payment, so it can warn that
  // the statement would be counted twice (its purchases and the payment). Advisory only: the expense is never refused.
  // POST keeps the description out of URLs and access logs.
  app.post<{ Body: { description: string } }>(
    "/expenses/description-check",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      preValidation: rejectUnexpectedProperties(["description"]),
      schema: {
        body: {
          type: "object",
          required: ["description"],
          additionalProperties: false,
          properties: { description: { type: "string", maxLength: 500 } },
        },
      },
    },
    async (request, reply) => {
      const cardNicknames = await options.cardNicknames(request.currentWalletId!);
      return reply.code(200).send({ looksLikeCardPayment: looksLikePaymentOfWalletCard(request.body.description, cardNicknames) });
    },
  );

  app.post<{ Body: ExpenseInput }>(
    "/expenses",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      preValidation: rejectUnexpectedExpenseProperties(),
      schema: { body: expenseBodySchema },
    },
    async (request, reply) => {
      try {
        const item = await options.expensesService.createExpense(request.currentUser!.id, request.currentWalletId!, request.body);
        return reply.code(201).send(item);
      } catch (error) {
        return sendExpenseError(error, reply);
      }
    },
  );

  app.get<{ Params: ExpenseParams }>(
    "/expenses/:expenseId",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      schema: { params: { type: "object", required: ["expenseId"], properties: { expenseId: uuidSchema } } },
    },
    async (request, reply) => {
      try {
        const item = await options.expensesService.getExpense(request.currentUser!.id, request.currentWalletId!, request.params.expenseId);
        return reply.code(200).send(item);
      } catch (error) {
        return sendExpenseError(error, reply);
      }
    },
  );

  app.put<{ Params: ExpenseParams; Body: ExpenseInput }>(
    "/expenses/:expenseId",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      preValidation: rejectUnexpectedExpenseProperties(),
      schema: {
        params: { type: "object", required: ["expenseId"], properties: { expenseId: uuidSchema } },
        body: expenseBodySchema,
      },
    },
    async (request, reply) => {
      try {
        const item = await options.expensesService.updateExpense(
          request.currentUser!.id,
          request.currentWalletId!,
          request.params.expenseId,
          request.body,
        );
        return reply.code(200).send(item);
      } catch (error) {
        return sendExpenseError(error, reply);
      }
    },
  );

  app.delete<{ Params: ExpenseParams }>(
    "/expenses/:expenseId",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      schema: { params: { type: "object", required: ["expenseId"], properties: { expenseId: uuidSchema } } },
    },
    async (request, reply) => {
      try {
        await options.expensesService.deleteExpense(request.currentUser!.id, request.currentWalletId!, request.params.expenseId);
        return reply.code(204).send();
      } catch (error) {
        return sendExpenseError(error, reply);
      }
    },
  );
}
