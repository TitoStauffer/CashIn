-- DEV-170: monthly cap on paid NFC-e consultations. Each attempt reserves its cost in the month of
-- America/Sao_Paulo before the provider is called, in one statement that refuses to pass the cap, and the
-- lookup keeps what it reserved so a consultation the provider did not charge can give it back.
CREATE TABLE nfce_monthly_spend (
  month date PRIMARY KEY,
  spent_cents integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nfce_monthly_spend_month_check CHECK (month = date_trunc('month', month)::date),
  CONSTRAINT nfce_monthly_spend_spent_check CHECK (spent_cents >= 0)
);

ALTER TABLE invoice_lookups
  ADD COLUMN reserved_month date,
  ADD COLUMN reserved_cents integer,
  ADD CONSTRAINT invoice_lookups_reserved_cents_check CHECK (reserved_cents IS NULL OR reserved_cents > 0),
  ADD CONSTRAINT invoice_lookups_reservation_shape_check CHECK ((reserved_month IS NULL) = (reserved_cents IS NULL));

-- A lookup refused because the month's cap was reached fails with its own reason.
ALTER TABLE invoice_lookups DROP CONSTRAINT invoice_lookups_failure_reason_check;
ALTER TABLE invoice_lookups ADD CONSTRAINT invoice_lookups_failure_reason_check
  CHECK (failure_reason IS NULL OR failure_reason IN ('not_found', 'cancelled', 'unreadable', 'provider_error', 'budget_exhausted'));
