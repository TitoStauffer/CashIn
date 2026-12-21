-- Expenses read from a consumer invoice (NFC-e, DEV-168): the 44-digit access key identifies the
-- invoice, and the items are what was bought. Both are optional, so every existing expense stays as it is.
--
-- The key is unique per wallet: the same invoice launched twice would count the purchase twice. Two
-- wallets may hold the same invoice (a purchase split between a personal and a shared wallet is the
-- user's call). Deleting the expense frees the key, because expenses are hard-deleted.
ALTER TABLE expenses
  ADD COLUMN invoice_access_key text,
  ADD CONSTRAINT expenses_invoice_access_key_format_check
    CHECK (invoice_access_key IS NULL OR invoice_access_key ~ '^[0-9]{44}$');

CREATE UNIQUE INDEX expenses_wallet_invoice_access_key_key
  ON expenses (wallet_id, invoice_access_key)
  WHERE invoice_access_key IS NOT NULL;

-- The items keep the invoice's own precision: quantities have up to four decimal places and unit
-- prices up to ten, as the NFC-e layout allows; only the item total is money with two places. The
-- items may not add up to the expense amount (discounts and surcharges of the whole invoice), and the
-- expense amount is what counts in every balance.
CREATE TABLE expense_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  position integer NOT NULL,
  description text NOT NULL,
  quantity numeric(15, 4) NOT NULL,
  unit text,
  unit_amount numeric(21, 10) NOT NULL,
  total_amount numeric(14, 2) NOT NULL,
  CONSTRAINT expense_items_expense_wallet_fkey
    FOREIGN KEY (expense_id, wallet_id) REFERENCES expenses (id, wallet_id) ON DELETE CASCADE,
  CONSTRAINT expense_items_expense_position_key UNIQUE (expense_id, position),
  CONSTRAINT expense_items_position_check CHECK (position BETWEEN 1 AND 990),
  CONSTRAINT expense_items_description_check
    CHECK (btrim(description) <> '' AND char_length(description) <= 500),
  CONSTRAINT expense_items_unit_check CHECK (unit IS NULL OR (btrim(unit) <> '' AND char_length(unit) <= 10)),
  CONSTRAINT expense_items_quantity_check CHECK (quantity > 0),
  CONSTRAINT expense_items_unit_amount_check CHECK (unit_amount >= 0),
  CONSTRAINT expense_items_total_amount_check CHECK (total_amount >= 0)
);
