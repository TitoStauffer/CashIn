import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import type { Database } from "./database.js";
import { AuthService } from "./auth/auth.service.js";
import { UnconfiguredEmailSender } from "./auth/email-sender.js";
import { PostgresAuthRepository } from "./auth/postgres-auth.repository.js";
import { registerAuthRoutes } from "./auth/auth.routes.js";
import type { AuthConfiguration, AuthRepository, EmailSender } from "./auth/auth.types.js";
import { CategoriesService } from "./categories/categories.service.js";
import { PostgresCategoriesRepository } from "./categories/postgres-categories.repository.js";
import { registerCategoryRoutes } from "./categories/categories.routes.js";
import type { CategoryRepository } from "./categories/categories.types.js";
import { IncomesService } from "./incomes/incomes.service.js";
import { PostgresIncomesRepository } from "./incomes/postgres-incomes.repository.js";
import { registerIncomeRoutes } from "./incomes/incomes.routes.js";
import type { IncomeRepository } from "./incomes/incomes.types.js";
import { ExpensesService } from "./expenses/expenses.service.js";
import { PostgresExpensesRepository } from "./expenses/postgres-expenses.repository.js";
import { registerExpenseRoutes } from "./expenses/expenses.routes.js";
import type { ExpenseRepository } from "./expenses/expenses.types.js";
import { InvestmentGoalsService } from "./investment-goals/investment-goals.service.js";
import { PostgresInvestmentGoalsRepository } from "./investment-goals/postgres-investment-goals.repository.js";
import { registerInvestmentGoalRoutes } from "./investment-goals/investment-goals.routes.js";
import type { InvestmentGoalsRepository } from "./investment-goals/investment-goals.types.js";
import { FinancialSummaryService } from "./financial-summary/financial-summary.service.js";
import { PostgresFinancialSummaryRepository } from "./financial-summary/postgres-financial-summary.repository.js";
import { registerFinancialSummaryRoutes } from "./financial-summary/financial-summary.routes.js";
import type { FinancialSummaryRepository } from "./financial-summary/financial-summary.types.js";
import { WalletsService } from "./wallets/wallets.service.js";
import { PostgresWalletsRepository } from "./wallets/postgres-wallets.repository.js";
import { registerWalletRoutes } from "./wallets/wallets.routes.js";
import type { WalletRepository } from "./wallets/wallets.types.js";
import { WalletError } from "./wallets/wallets.errors.js";
import { WalletInvitationsService } from "./wallet-invitations/wallet-invitations.service.js";
import { PostgresWalletInvitationRepository } from "./wallet-invitations/postgres-wallet-invitation.repository.js";
import { registerWalletInvitationRoutes } from "./wallet-invitations/wallet-invitations.routes.js";
import type { WalletInvitationRepository } from "./wallet-invitations/wallet-invitations.types.js";
import { WalletAccessRequestsService } from "./wallet-access-requests/wallet-access-requests.service.js";
import { PostgresWalletAccessRequestRepository } from "./wallet-access-requests/postgres-wallet-access-request.repository.js";
import { registerWalletAccessRequestRoutes } from "./wallet-access-requests/wallet-access-requests.routes.js";
import type { WalletAccessRequestRepository } from "./wallet-access-requests/wallet-access-requests.types.js";
import { PaymentMethodsService } from "./payment-methods/payment-methods.service.js";
import { PostgresPaymentMethodsRepository } from "./payment-methods/postgres-payment-methods.repository.js";
import { registerPaymentMethodRoutes } from "./payment-methods/payment-methods.routes.js";
import type { PaymentMethodRepository } from "./payment-methods/payment-methods.types.js";
import { CreditCardsService } from "./credit-cards/credit-cards.service.js";
import { PostgresCreditCardsRepository } from "./credit-cards/postgres-credit-cards.repository.js";
import { registerCreditCardRoutes } from "./credit-cards/credit-cards.routes.js";
import type { CreditCardRepository } from "./credit-cards/credit-cards.types.js";
import {
  FinancialImportsService,
  MAX_FINANCIAL_IMPORT_FILE_SIZE,
} from "./financial-imports/financial-imports.service.js";
import { PostgresFinancialImportsRepository } from "./financial-imports/postgres-financial-imports.repository.js";
import { FinancialCategorizationRulesService } from "./financial-imports/financial-categorization-rules.service.js";
import { PostgresFinancialCategorizationRulesRepository } from "./financial-imports/postgres-financial-categorization-rules.repository.js";
import { DefaultFinancialImportParser } from "./financial-imports/financial-imports.parser.js";
import { registerFinancialImportRoutes } from "./financial-imports/financial-imports.routes.js";
import type { FinancialCategorizationRulesRepository, FinancialImportParser, FinancialImportRepository } from "./financial-imports/financial-imports.types.js";
import { REQUEST_ID_HEADER, resolveRequestId } from "./shared/request-id.js";
import type { FinancialImportMetrics } from "./financial-imports/financial-imports.metrics.js";
import { OpenTelemetryFinancialImportMetrics } from "./business-metrics.js";
import { InvoiceLookupsService } from "./invoice-lookups/invoice-lookups.service.js";
import { PostgresInvoiceLookupsRepository } from "./invoice-lookups/postgres-invoice-lookups.repository.js";
import { registerInvoiceLookupRoutes } from "./invoice-lookups/invoice-lookups.routes.js";
import type { InvoiceLookupRepository, NfceProvider } from "./invoice-lookups/invoice-lookups.types.js";

// What a request contributes to a log line, decided here instead of left to the defaults. Nothing in
// the API logs a payload or a header today, and this is what keeps it that way: the serializers let
// only the method and the path through, and the redaction covers the headers
// that carry a session cookie, so a log line can never become a credential or a financial record.
// The path is logged without its query string, which is where a token would travel, and the caller's IP
// address is not logged at all — it is personal data, and the traces already drop it (DEV-132: these
// lines also leave the process, to Loki, when log export is enabled).
export const requestLoggerOptions = {
  redact: {
    paths: ["req.headers", "res.headers", "req.body", "req.raw", "res.raw"],
    censor: "[redacted]",
  },
  serializers: {
    req: (request: { method: string; url: string }) => ({
      method: request.method,
      url: request.url.split("?")[0],
    }),
    res: (reply: { statusCode: number }) => ({ statusCode: reply.statusCode }),
  },
};

// Where a log line goes. `true` keeps the process default; a destination lets a test read the line
// the logger really emitted, instead of trusting that Fastify applies the serializers and the
// redaction configured above — which is a promise about a dependency, not a fact about this code.
export type RequestLogDestination = { write(line: string): void };

export interface AppOptions {
  logger?: boolean | RequestLogDestination;
  emailSender?: EmailSender;
  authRepository?: AuthRepository;
  categoryRepository?: CategoryRepository;
  incomeRepository?: IncomeRepository;
  expenseRepository?: ExpenseRepository;
  investmentGoalsRepository?: InvestmentGoalsRepository;
  financialSummaryRepository?: FinancialSummaryRepository;
  walletRepository?: WalletRepository;
  walletInvitationRepository?: WalletInvitationRepository;
  walletAccessRequestRepository?: WalletAccessRequestRepository;
  paymentMethodRepository?: PaymentMethodRepository;
  creditCardRepository?: CreditCardRepository;
  financialImportRepository?: FinancialImportRepository;
  financialCategorizationRulesRepository?: FinancialCategorizationRulesRepository;
  financialImportParser?: FinancialImportParser;
  financialImportMetrics?: FinancialImportMetrics;
  invoiceLookupRepository?: InvoiceLookupRepository;
  // The NFC-e provider (DEV-169). Absent, reading invoices answers that the feature is unavailable.
  nfceProvider?: NfceProvider | null;
  authConfiguration?: Partial<AuthConfiguration>;
  walletInvitationTokenTtlHours?: number;
  walletAccessLinkTtlHours?: number;
  secureCookies?: boolean;
  /**
   * Addresses (or CIDR ranges) of the reverse proxies allowed to say who the client is. Unset, the socket
   * address is the client, as when the API is reached directly. A request whose socket is one of them is
   * attributed to the address that proxy appended to `X-Forwarded-For`; whatever the client wrote before
   * it is ignored, and a client that reaches the API directly is never believed. So a forged header cannot
   * move a request out of its per-IP attempt budget. A hop count is not offered: Fastify refuses it, since
   * it cannot tell the proxy from a direct client.
   */
  trustedProxies?: string[];
}

function requestLoggerConfiguration(logger: AppOptions["logger"]) {
  if (!logger) return false;
  return logger === true ? requestLoggerOptions : { ...requestLoggerOptions, stream: logger };
}

export function createApp(
  database: Database,
  options: AppOptions = {},
): FastifyInstance {
  const app = Fastify({
    logger: requestLoggerConfiguration(options.logger),
    trustProxy: options.trustedProxies?.length ? options.trustedProxies : false,
    // The correlation id is decided by `resolveRequestId`, never taken raw from a header: Fastify's own
    // `requestIdHeader` would trust whatever the client sent, so it stays off.
    requestIdHeader: false,
    genReqId: (request) => resolveRequestId(request.headers),
  });
  // Set before anything else can answer, so every response carries the id — a 404, a body the parser
  // refused and a reply built by the error handler included, since Fastify keeps headers already set.
  app.addHook("onRequest", async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
  });
  const walletsService = new WalletsService(
    options.walletRepository ?? new PostgresWalletsRepository(database),
  );
  app.decorateRequest("currentWalletId", null);

  const authService = new AuthService(
    options.authRepository ?? new PostgresAuthRepository(database),
    options.emailSender ?? new UnconfiguredEmailSender(),
    {
      webBaseUrl: options.authConfiguration?.webBaseUrl ?? "http://localhost:5173",
      verificationTokenTtlHours: options.authConfiguration?.verificationTokenTtlHours ?? 24,
      sessionTtlDays: options.authConfiguration?.sessionTtlDays ?? 7,
    },
    undefined,
    (error) => {
      const metadata = typeof error === "object" && error !== null
        ? error as { code?: unknown; responseCode?: unknown }
        : {};
      app.log.error({
        smtpCode: typeof metadata.code === "string" ? metadata.code : "UNKNOWN",
        smtpResponseCode: typeof metadata.responseCode === "number" ? metadata.responseCode : undefined,
      }, "Confirmation email delivery failed");
    },
  );

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (
      error.code === "FST_ERR_CTP_BODY_TOO_LARGE"
      && request.routeOptions.url === "/financial-imports"
      && request.routeOptions.bodyLimit === MAX_FINANCIAL_IMPORT_FILE_SIZE
    ) {
      return reply.code(413).send({ message: "O arquivo deve ter no máximo 10 MB." });
    }
    if (error.validation) {
      return reply.code(400).send({ message: "Os dados enviados são inválidos." });
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      const message = error.statusCode === 404 ? "Rota não encontrada." : "Não foi possível processar a solicitação.";
      return reply.code(error.statusCode).send({ message });
    }
    request.log.error({ errorName: error.name }, "Request failed");
    return reply.code(500).send({ message: "Não foi possível concluir a solicitação." });
  });

  app.get("/health", async (_request, reply) => {
    try {
      await database.query("SELECT 1");
      return { status: "ok", database: "ok" };
    } catch {
      app.log.error("Database health check failed");
      return reply.code(503).send({
        status: "error",
        database: "unavailable",
      });
    }
  });

  registerAuthRoutes(app, {
    authService,
    secureCookies: options.secureCookies ?? false,
  });

  app.decorate("resolveWalletContext", async (request, reply) => {
    try {
      const walletHeader = request.headers["x-wallet-id"];
      if (Array.isArray(walletHeader)) throw new WalletError("Carteira não encontrada.", 404);
      request.currentWalletId = await walletsService.resolveActiveWallet(
        request.currentUser!.id,
        walletHeader,
      );
    } catch (error) {
      if (error instanceof WalletError) {
        return reply.code(error.statusCode).send({ message: error.message });
      }
      request.log.error({ errorName: error instanceof Error ? error.name : "UnknownError" }, "Wallet context resolution failed");
      return reply.code(500).send({ message: "Não foi possível concluir a solicitação." });
    }
  });

  registerWalletRoutes(app, { walletsService });

  const emailSender = options.emailSender ?? new UnconfiguredEmailSender();
  const walletInvitationsService = new WalletInvitationsService(
    options.walletInvitationRepository ?? new PostgresWalletInvitationRepository(database),
    emailSender,
    {
      webBaseUrl: options.authConfiguration?.webBaseUrl ?? "http://localhost:5173",
      invitationTokenTtlHours: options.walletInvitationTokenTtlHours ?? 168,
    },
    undefined,
    (error) => {
      const metadata = typeof error === "object" && error !== null
        ? error as { code?: unknown; responseCode?: unknown }
        : {};
      app.log.error({
        smtpCode: typeof metadata.code === "string" ? metadata.code : "UNKNOWN",
        smtpResponseCode: typeof metadata.responseCode === "number" ? metadata.responseCode : undefined,
      }, "Wallet invitation email delivery failed");
    },
  );
  registerWalletInvitationRoutes(app, { walletInvitationsService });

  registerWalletAccessRequestRoutes(app, {
    walletAccessRequestsService: new WalletAccessRequestsService(
      options.walletAccessRequestRepository ?? new PostgresWalletAccessRequestRepository(database),
      walletInvitationsService,
      emailSender,
      {
        webBaseUrl: options.authConfiguration?.webBaseUrl ?? "http://localhost:5173",
        accessLinkTtlHours: options.walletAccessLinkTtlHours ?? 168,
        requestRateLimit: { maxRequests: 5, windowMs: 15 * 60 * 1000 },
      },
      undefined,
      (error) => {
        const metadata = typeof error === "object" && error !== null
          ? error as { code?: unknown; responseCode?: unknown }
          : {};
        app.log.error({
          smtpCode: typeof metadata.code === "string" ? metadata.code : "UNKNOWN",
          smtpResponseCode: typeof metadata.responseCode === "number" ? metadata.responseCode : undefined,
        }, "Wallet access request email delivery failed");
      },
    ),
  });

  registerCategoryRoutes(app, {
    categoriesService: new CategoriesService(
      options.categoryRepository ?? new PostgresCategoriesRepository(database),
    ),
  });

  registerPaymentMethodRoutes(app, {
    paymentMethodsService: new PaymentMethodsService(
      options.paymentMethodRepository ?? new PostgresPaymentMethodsRepository(database),
    ),
  });

  const creditCardsService = new CreditCardsService(
    options.creditCardRepository ?? new PostgresCreditCardsRepository(database),
  );
  registerCreditCardRoutes(app, { creditCardsService });

  registerIncomeRoutes(app, {
    incomesService: new IncomesService(
      options.incomeRepository ?? new PostgresIncomesRepository(database),
    ),
  });

  registerExpenseRoutes(app, {
    expensesService: new ExpensesService(
      options.expenseRepository ?? new PostgresExpensesRepository(database),
    ),
    cardNicknames: async (walletId) => (await creditCardsService.list(walletId)).map((card) => card.nickname),
  });

  registerInvestmentGoalRoutes(app, {
    investmentGoalsService: new InvestmentGoalsService(
      options.investmentGoalsRepository ?? new PostgresInvestmentGoalsRepository(database),
    ),
  });

  registerFinancialSummaryRoutes(app, {
    financialSummaryService: new FinancialSummaryService(
      options.financialSummaryRepository ?? new PostgresFinancialSummaryRepository(database),
    ),
  });

  registerFinancialImportRoutes(app, {
    financialImportsService: new FinancialImportsService(
      options.financialImportRepository ?? new PostgresFinancialImportsRepository(database),
      options.financialImportParser ?? new DefaultFinancialImportParser(),
      new FinancialCategorizationRulesService(
        options.financialCategorizationRulesRepository ?? new PostgresFinancialCategorizationRulesRepository(database),
      ),
      options.financialImportMetrics ?? new OpenTelemetryFinancialImportMetrics(),
    ),
  });

  registerInvoiceLookupRoutes(app, {
    invoiceLookupsService: new InvoiceLookupsService(
      options.invoiceLookupRepository ?? new PostgresInvoiceLookupsRepository(database),
      options.nfceProvider ?? null,
    ),
  });

  return app;
}
