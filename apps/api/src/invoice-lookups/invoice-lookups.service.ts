import { parseNfceQrCode } from "./nfce-qr-code.js";
import type {
  InvoiceLookup, InvoiceLookupFailureReason, InvoiceLookupRepository, InvoiceLookupView, NfceProvider,
} from "./invoice-lookups.types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Lookups waiting for the provider in one wallet. Each one may become a paid consultation, so a client
// that keeps sending QR codes is stopped before it queues more.
export const MAX_PENDING_LOOKUPS_PER_WALLET = 5;

export class InvoiceLookupError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "InvoiceLookupError";
  }
}

export const FAILURE_MESSAGES: Record<InvoiceLookupFailureReason, string> = {
  not_found: "Não encontramos esta nota fiscal na SEFAZ. Confira o QR code ou lance a despesa manualmente.",
  cancelled: "Esta nota fiscal foi cancelada e não pode ser lançada.",
  unreadable: "Não conseguimos ler os dados desta nota fiscal. Lance a despesa manualmente.",
  provider_error: "A consulta da nota fiscal não respondeu. Tente de novo mais tarde ou lance a despesa manualmente.",
  budget_exhausted: "A leitura automática de notas está indisponível neste mês. Lance a despesa manualmente.",
};

export class InvoiceLookupsService {
  constructor(
    private readonly repository: InvoiceLookupRepository,
    // Null while no provider is configured: the feature answers that it is unavailable instead of queueing
    // lookups nobody will consult.
    private readonly provider: NfceProvider | null,
  ) {}

  async request(userId: string, walletId: string, qrCode: string): Promise<InvoiceLookupView> {
    if (!this.provider) {
      throw new InvoiceLookupError("A leitura de notas fiscais ainda não está disponível. Lance a despesa manualmente.", 503);
    }
    const parsed = parseNfceQrCode(qrCode);
    if (!parsed.ok) throw new InvoiceLookupError(parsed.message, 400);
    const lookup = await this.repository.createOrReuse(userId, walletId, parsed.accessKey, MAX_PENDING_LOOKUPS_PER_WALLET);
    if (!lookup) throw new InvoiceLookupError("Aguarde as notas em consulta terminarem antes de enviar outra.", 429);
    return this.view(walletId, lookup);
  }

  async get(walletId: string, lookupId: string): Promise<InvoiceLookupView> {
    if (!UUID_PATTERN.test(lookupId)) throw new InvoiceLookupError("Consulta de nota fiscal não encontrada.", 404);
    const lookup = await this.repository.find(walletId, lookupId);
    if (!lookup) throw new InvoiceLookupError("Consulta de nota fiscal não encontrada.", 404);
    return this.view(walletId, lookup);
  }

  private async view(walletId: string, lookup: InvoiceLookup): Promise<InvoiceLookupView> {
    const [existingExpenseId, suggestedCategoryId] = await Promise.all([
      this.repository.findExpenseIdByAccessKey(walletId, lookup.accessKey),
      lookup.draft ? this.repository.findCategoryForEstablishment(walletId, lookup.draft.establishmentName) : null,
    ]);
    return {
      id: lookup.id,
      status: lookup.failureReason === "budget_exhausted" ? "limit_reached" : lookup.status,
      message: lookup.failureReason ? FAILURE_MESSAGES[lookup.failureReason] : null,
      draft: lookup.draft,
      suggestedCategoryId,
      existingExpenseId,
      expiresAt: lookup.expiresAt,
    };
  }
}
