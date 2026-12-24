-- Up Migration
-- The overall trip budget is trips.total_budget; this table holds the finer plans.
CREATE TABLE jtrip.trip_budgets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id     uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  scope       jtrip.budget_scope NOT NULL,
  category_id uuid REFERENCES jtrip.expense_categories(id),
  member_id   uuid,
  amount      numeric(14,2) NOT NULL CHECK (amount >= 0),
  notes       text CHECK (char_length(notes) <= 500),
  created_by  uuid NOT NULL REFERENCES jtrip.profiles(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  FOREIGN KEY (trip_id, member_id) REFERENCES jtrip.trip_members (trip_id, id),
  CHECK (scope <> 'CATEGORY' OR category_id IS NOT NULL),
  CHECK ((scope = 'INDIVIDUAL') = (member_id IS NOT NULL))
);
CREATE UNIQUE INDEX trip_budgets_unique ON jtrip.trip_budgets (trip_id, scope, category_id, member_id) NULLS NOT DISTINCT WHERE deleted_at IS NULL;

CREATE TABLE jtrip.settlements (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id           uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  from_member_id    uuid NOT NULL,
  to_member_id      uuid NOT NULL,
  amount            numeric(14,2) NOT NULL CHECK (amount > 0),
  currency          char(3) NOT NULL REFERENCES jtrip.currencies(code),
  exchange_rate     numeric(18,8) NOT NULL CHECK (exchange_rate > 0),
  base_amount       numeric(14,2) NOT NULL CHECK (base_amount > 0),
  payment_method_id uuid REFERENCES jtrip.payment_methods(id),
  settled_on        date NOT NULL,
  status            jtrip.settlement_status NOT NULL DEFAULT 'PENDING',
  notes             text CHECK (char_length(notes) <= 500),
  client_request_id uuid,
  created_by        uuid NOT NULL REFERENCES jtrip.profiles(id),
  confirmed_by      uuid REFERENCES jtrip.profiles(id),
  confirmed_at      timestamptz,
  cancelled_by      uuid REFERENCES jtrip.profiles(id),
  cancelled_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (trip_id, from_member_id) REFERENCES jtrip.trip_members (trip_id, id),
  FOREIGN KEY (trip_id, to_member_id) REFERENCES jtrip.trip_members (trip_id, id),
  CHECK (from_member_id <> to_member_id),
  CHECK ((status = 'COMPLETED') = (confirmed_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
CREATE INDEX settlements_trip_idx ON jtrip.settlements (trip_id, status, created_at DESC);
CREATE UNIQUE INDEX settlements_request_idx ON jtrip.settlements (created_by, client_request_id) WHERE client_request_id IS NOT NULL;

-- Signed ledger: a wallet's balance is the SUM of its rows that are not deleted.
CREATE TABLE jtrip.cash_transactions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id           uuid NOT NULL,
  wallet_id         uuid NOT NULL,
  type              jtrip.cash_tx_type NOT NULL,
  amount            numeric(14,2) NOT NULL CHECK (amount <> 0),
  expense_id        uuid,
  exchange_group_id uuid,
  counter_currency  char(3) REFERENCES jtrip.currencies(code),
  counter_amount    numeric(14,2) CHECK (counter_amount > 0),
  exchange_rate     numeric(18,8) CHECK (exchange_rate > 0),
  transaction_date  date NOT NULL,
  notes             text CHECK (char_length(notes) <= 500),
  client_request_id uuid,
  created_by        uuid NOT NULL REFERENCES jtrip.profiles(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  FOREIGN KEY (trip_id, wallet_id) REFERENCES jtrip.cash_wallets (trip_id, id) ON DELETE CASCADE,
  FOREIGN KEY (trip_id, expense_id) REFERENCES jtrip.expenses (trip_id, id) ON DELETE CASCADE,
  CHECK ((type IN ('INITIAL', 'DEPOSIT', 'EXCHANGE_IN', 'REFUND')) = (amount > 0)),
  CHECK ((type IN ('EXPENSE', 'REFUND')) = (expense_id IS NOT NULL)),
  CHECK ((type IN ('EXCHANGE_IN', 'EXCHANGE_OUT')) = (exchange_group_id IS NOT NULL))
);
CREATE INDEX cash_transactions_wallet_idx ON jtrip.cash_transactions (wallet_id, transaction_date DESC, created_at DESC) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX cash_transactions_expense_idx ON jtrip.cash_transactions (expense_id) WHERE deleted_at IS NULL AND expense_id IS NOT NULL;
CREATE UNIQUE INDEX cash_transactions_request_idx ON jtrip.cash_transactions (created_by, client_request_id) WHERE client_request_id IS NOT NULL;

CREATE TABLE jtrip.shopping_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id            uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  member_id          uuid NOT NULL,
  product_name       text NOT NULL CHECK (char_length(product_name) BETWEEN 1 AND 160),
  store              text CHECK (char_length(store) <= 120),
  quantity           integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  unit_price         numeric(14,2) NOT NULL CHECK (unit_price > 0),
  discount_type      jtrip.discount_type NOT NULL DEFAULT 'NONE',
  discount_value     numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  tax_rate           numeric(5,2) NOT NULL CHECK (tax_rate BETWEEN 0 AND 100),
  price_includes_tax boolean NOT NULL DEFAULT true,
  tax_free           boolean NOT NULL DEFAULT false,
  product_total      numeric(14,2) NOT NULL,
  discount_total     numeric(14,2) NOT NULL,
  tax_amount         numeric(14,2) NOT NULL,
  final_price        numeric(14,2) NOT NULL CHECK (final_price >= 0),
  currency           char(3) NOT NULL REFERENCES jtrip.currencies(code),
  exchange_rate      numeric(18,8) NOT NULL CHECK (exchange_rate > 0),
  base_amount        numeric(14,2) NOT NULL,
  status             jtrip.shopping_status NOT NULL DEFAULT 'PLANNED',
  expense_id         uuid UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  FOREIGN KEY (trip_id, member_id) REFERENCES jtrip.trip_members (trip_id, id),
  FOREIGN KEY (trip_id, expense_id) REFERENCES jtrip.expenses (trip_id, id),
  CHECK (discount_type <> 'PERCENT' OR discount_value <= 100)
);
CREATE INDEX shopping_items_trip_idx ON jtrip.shopping_items (trip_id, member_id) WHERE deleted_at IS NULL;

CREATE TABLE jtrip.notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES jtrip.profiles(id) ON DELETE CASCADE,
  trip_id    uuid REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  type       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  link       text,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON jtrip.notifications (user_id, created_at DESC);

-- private_to: set when the row describes private data; then only that user can read the entry.
CREATE TABLE jtrip.audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id     uuid REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  actor_id    uuid,
  action      text NOT NULL CHECK (action IN ('INSERT', 'UPDATE', 'DELETE')),
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  old_data    jsonb,
  new_data    jsonb,
  private_to  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_trip_idx ON jtrip.audit_logs (trip_id, created_at DESC);
CREATE INDEX audit_logs_actor_idx ON jtrip.audit_logs (trip_id, actor_id, created_at DESC);
CREATE INDEX audit_logs_entity_idx ON jtrip.audit_logs (entity_id);

-- Every total reads this view. security_invoker: the caller's row level security still applies.
CREATE VIEW jtrip.active_expenses WITH (security_invoker = true) AS
  SELECT * FROM jtrip.expenses WHERE deleted_at IS NULL AND status = 'ACTIVE';

-- Voiding or deleting the expense puts the shopping item back on the list, whoever does it.
CREATE FUNCTION jtrip.release_shopping_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE jtrip.shopping_items SET status = 'PLANNED', expense_id = NULL WHERE expense_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER expenses_release_shopping AFTER UPDATE OF status, deleted_at ON jtrip.expenses
  FOR EACH ROW WHEN (NEW.status = 'VOIDED' OR NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION jtrip.release_shopping_item();

-- Down Migration
DROP TRIGGER expenses_release_shopping ON jtrip.expenses;
DROP FUNCTION jtrip.release_shopping_item();
DROP VIEW jtrip.active_expenses;
DROP TABLE jtrip.audit_logs, jtrip.notifications, jtrip.shopping_items, jtrip.cash_transactions, jtrip.settlements, jtrip.trip_budgets;
