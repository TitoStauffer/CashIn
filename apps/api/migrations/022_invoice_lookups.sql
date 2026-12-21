-- Reading a consumer invoice (NFC-e) from its QR code (DEV-169). A lookup is created when the user sends
-- the QR code, consulted asynchronously by a worker, and holds a draft until the user confirms it as an
-- expense through the ordinary expense route. Nothing here is an expense: drafts expire and are deleted.
--
-- The worker takes the next due lookup with FOR UPDATE SKIP LOCKED and leases it with locked_until, so two
-- API instances never consult the same invoice at once and a crashed worker's lease simply runs out.
CREATE TABLE invoice_lookups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  access_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  -- Only what the draft needs: issuer, date, totals and items. The consumer's CPF and name are never stored.
  draft jsonb,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  CONSTRAINT invoice_lookups_access_key_check CHECK (access_key ~ '^[0-9]{44}$'),
  CONSTRAINT invoice_lookups_status_check CHECK (status IN ('pending', 'ready', 'failed')),
  CONSTRAINT invoice_lookups_attempts_check CHECK (attempts >= 0),
  CONSTRAINT invoice_lookups_failure_reason_check
    CHECK (failure_reason IS NULL OR failure_reason IN ('not_found', 'cancelled', 'unreadable', 'provider_error')),
  -- A draft exists exactly when the lookup is ready, and a reason exactly when it failed.
  CONSTRAINT invoice_lookups_result_shape_check
    CHECK (
      (status = 'pending' AND draft IS NULL AND failure_reason IS NULL)
      OR (status = 'ready' AND draft IS NOT NULL AND failure_reason IS NULL)
      OR (status = 'failed' AND draft IS NULL AND failure_reason IS NOT NULL)
    )
);

-- The same invoice sent again in a wallet reuses the lookup in progress or ready, instead of paying for a
-- second consultation. A failed lookup does not block a new attempt.
CREATE UNIQUE INDEX invoice_lookups_wallet_access_key_active_key
  ON invoice_lookups (wallet_id, access_key)
  WHERE status <> 'failed';

CREATE INDEX invoice_lookups_due_idx
  ON invoice_lookups (next_attempt_at)
  WHERE status = 'pending';

CREATE INDEX invoice_lookups_expires_at_idx ON invoice_lookups (expires_at);
