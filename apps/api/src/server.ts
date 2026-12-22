import { Pool } from "pg";
import { createApp } from "./app.js";
import { createDatabase, runMigrations } from "./database.js";
import { createEmailSenderFromEnvironment } from "./auth/email-sender.js";
import { trustedProxiesFromEnvironment } from "./trusted-proxies.js";
import { nfceSetupFromEnvironment } from "./invoice-lookups/nfce-setup.js";
import { NfceBudget, OpenTelemetryNfceSpendMetrics } from "./invoice-lookups/nfce-budget.js";
import { InvoiceLookupWorker } from "./invoice-lookups/invoice-lookup-worker.js";
import { PostgresInvoiceLookupsRepository } from "./invoice-lookups/postgres-invoice-lookups.repository.js";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL must be configured");
}

const pool = new Pool({ connectionString: databaseUrl });
const database = createDatabase(pool);

function positiveIntegerFromEnvironment(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

// Reading invoices from their QR code stays off until the provider token (DEV-169) and a valid monthly cap
// and price per consultation (DEV-170) are configured.
const nfceSetup = nfceSetupFromEnvironment(process.env);
const nfceProvider = nfceSetup.enabled ? nfceSetup.provider : null;
const invoiceLookupRepository = new PostgresInvoiceLookupsRepository(database);

const app = createApp(database, {
  invoiceLookupRepository,
  nfceProvider,
  logger: true,
  emailSender: createEmailSenderFromEnvironment(),
  authConfiguration: {
    webBaseUrl: process.env.WEB_BASE_URL ?? "http://localhost:5173",
    verificationTokenTtlHours: positiveIntegerFromEnvironment("EMAIL_VERIFICATION_TOKEN_TTL_HOURS", 24),
    sessionTtlDays: positiveIntegerFromEnvironment("AUTH_SESSION_TTL_DAYS", 7),
  },
  walletInvitationTokenTtlHours: positiveIntegerFromEnvironment("WALLET_INVITATION_TOKEN_TTL_HOURS", 168),
  walletAccessLinkTtlHours: positiveIntegerFromEnvironment("WALLET_ACCESS_LINK_TTL_HOURS", 168),
  secureCookies: process.env.NODE_ENV === "production",
  trustedProxies: trustedProxiesFromEnvironment(process.env.TRUSTED_PROXIES),
});

const port = Number(process.env.PORT ?? 3000);

if (!nfceSetup.enabled && nfceSetup.reason) app.log.warn({ reason: nfceSetup.reason }, "Invoice reading is off: the NFC-e budget configuration is not valid");
const invoiceLookupWorker = nfceSetup.enabled
  ? new InvoiceLookupWorker(
    invoiceLookupRepository,
    nfceSetup.provider,
    new NfceBudget(invoiceLookupRepository, nfceSetup.budget, app.log, new OpenTelemetryNfceSpendMetrics()),
    app.log,
  )
  : null;

try {
  await runMigrations(database);
  await app.listen({ port, host: "0.0.0.0" });
  invoiceLookupWorker?.start(positiveIntegerFromEnvironment("INVOICE_LOOKUP_POLL_INTERVAL_MS", 5000));
} catch (error) {
  app.log.error(error);
  await pool.end();
  process.exitCode = 1;
}

const shutdown = async () => {
  await invoiceLookupWorker?.stop();
  await app.close();
  await pool.end();
};

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
