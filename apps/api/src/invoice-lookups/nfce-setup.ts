import { InfosimplesNfceProvider } from "./infosimples-nfce-provider.js";
import type { NfceProvider } from "./invoice-lookups.types.js";
import { parseNfceBudgetConfig, type NfceBudgetConfig } from "./nfce-budget.js";

export type NfceSetup =
  | { enabled: true; provider: NfceProvider; budget: NfceBudgetConfig }
  | { enabled: false; reason: string | null };

// Reading invoices from their QR code is on only with the provider token (DEV-169) and a valid monthly cap
// and price per consultation (DEV-170). A token without a valid budget keeps it off, so no paid
// consultation is ever made without the cap. `reason` is null when the token is simply absent.
export function nfceSetupFromEnvironment(
  environment: Record<string, string | undefined>,
  createProvider: (token: string) => NfceProvider = (token) => new InfosimplesNfceProvider(token),
): NfceSetup {
  const token = environment.INFOSIMPLES_TOKEN?.trim();
  if (!token) return { enabled: false, reason: null };
  const budget = parseNfceBudgetConfig(environment);
  if (!budget.ok) return { enabled: false, reason: budget.reason };
  return { enabled: true, provider: createProvider(token), budget: budget.config };
}
