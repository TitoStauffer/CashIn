import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { InvoiceLookupError, type InvoiceLookupsService } from "./invoice-lookups.service.js";

interface RouteOptions {
  invoiceLookupsService: InvoiceLookupsService;
}

const uuidSchema = {
  type: "string",
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
};

function sendLookupError(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof InvoiceLookupError) return reply.code(error.statusCode).send({ message: error.message });
  request.log.error({ errorName: error instanceof Error ? error.name : "UnknownError" }, "Invoice lookup request failed");
  return reply.code(500).send({ message: "Não foi possível concluir a solicitação." });
}

// Reading an NFC-e from its QR code (DEV-169). The lookup is answered at once with its status; the client
// polls it until the draft is ready, and launches the expense through POST /expenses. POST keeps the QR code
// content out of URLs and access logs.
export function registerInvoiceLookupRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post<{ Body: { qrCode: string } }>(
    "/invoice-lookups",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      preValidation: async (request, reply) => {
        const body = request.body;
        if (typeof body === "object" && body !== null && Object.keys(body).some((key) => key !== "qrCode")) {
          return reply.code(400).send({ message: "Os dados enviados são inválidos." });
        }
      },
      schema: {
        body: {
          type: "object",
          required: ["qrCode"],
          additionalProperties: false,
          properties: { qrCode: { type: "string", minLength: 1, maxLength: 2000 } },
        },
      },
    },
    async (request, reply) => {
      try {
        const lookup = await options.invoiceLookupsService.request(request.currentUser!.id, request.currentWalletId!, request.body.qrCode);
        return reply.code(lookup.status === "pending" ? 202 : 200).send(lookup);
      } catch (error) {
        return sendLookupError(error, request, reply);
      }
    },
  );

  app.get<{ Params: { lookupId: string } }>(
    "/invoice-lookups/:lookupId",
    {
      preHandler: [app.authenticate, app.resolveWalletContext],
      schema: { params: { type: "object", required: ["lookupId"], properties: { lookupId: uuidSchema } } },
    },
    async (request, reply) => {
      try {
        return reply.code(200).send(await options.invoiceLookupsService.get(request.currentWalletId!, request.params.lookupId));
      } catch (error) {
        return sendLookupError(error, request, reply);
      }
    },
  );
}
