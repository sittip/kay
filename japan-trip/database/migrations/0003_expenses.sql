-- Up Migration
-- trip_id NULL = system default, visible to every trip.
CREATE TABLE jtrip.expense_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id    uuid REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  code       text,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  icon       text NOT NULL DEFAULT 'tag',
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK ((trip_id IS NULL) = (code IS NOT NULL))
);
CREATE UNIQUE INDEX expense_categories_code ON jtrip.expense_categories (code) WHERE code IS NOT NULL;
CREATE UNIQUE INDEX expense_categories_trip_name ON jtrip.expense_categories (trip_id, lower(name)) WHERE deleted_at IS NULL AND trip_id IS NOT NULL;

CREATE TABLE jtrip.payment_methods (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id    uuid REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  type       jtrip.payment_type NOT NULL,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX payment_methods_default ON jtrip.payment_methods (type) WHERE trip_id IS NULL;
CREATE UNIQUE INDEX payment_methods_trip_name ON jtrip.payment_methods (trip_id, lower(name)) WHERE deleted_at IS NULL AND trip_id IS NOT NULL;

-- Append-only history. trip_id NULL = market rate fetched by the server; otherwise set by hand for a trip.
CREATE TABLE jtrip.exchange_rates (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id        uuid REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  from_currency  char(3) NOT NULL REFERENCES jtrip.currencies(code),
  to_currency    char(3) NOT NULL REFERENCES jtrip.currencies(code),
  rate           numeric(18,8) NOT NULL CHECK (rate > 0),
  rate_date      date NOT NULL,
  source         jtrip.rate_source NOT NULL CHECK (source IN ('MANUAL', 'API')),
  created_by     uuid REFERENCES jtrip.profiles(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (from_currency <> to_currency),
  CHECK ((source = 'MANUAL') = (trip_id IS NOT NULL AND created_by IS NOT NULL))
);
CREATE UNIQUE INDEX exchange_rates_market ON jtrip.exchange_rates (from_currency, to_currency, rate_date) WHERE trip_id IS NULL;
CREATE INDEX exchange_rates_trip_idx ON jtrip.exchange_rates (trip_id, from_currency, to_currency, rate_date DESC, created_at DESC);

CREATE TABLE jtrip.cash_wallets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id         uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  owner_member_id uuid NOT NULL,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  currency        char(3) NOT NULL REFERENCES jtrip.currencies(code),
  is_shared       boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  UNIQUE (trip_id, id),
  FOREIGN KEY (trip_id, owner_member_id) REFERENCES jtrip.trip_members (trip_id, id)
);
CREATE INDEX cash_wallets_owner_idx ON jtrip.cash_wallets (owner_member_id);

-- Refunds are negative rows that point at the original, so every total is a plain SUM.
-- exchange_rate, base_amount and local_amount are written once: later rate changes never touch them.
CREATE TABLE jtrip.expenses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id           uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  kind              jtrip.expense_kind NOT NULL DEFAULT 'EXPENSE',
  refund_of_id      uuid,
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  category_id       uuid NOT NULL REFERENCES jtrip.expense_categories(id),
  expense_date      date NOT NULL,
  amount            numeric(14,2) NOT NULL,
  currency          char(3) NOT NULL REFERENCES jtrip.currencies(code),
  exchange_rate     numeric(18,8) NOT NULL CHECK (exchange_rate > 0),
  rate_source       jtrip.rate_source NOT NULL,
  base_amount       numeric(14,2) NOT NULL,
  local_amount      numeric(14,2) NOT NULL,
  paid_by           uuid NOT NULL,
  payment_method_id uuid NOT NULL REFERENCES jtrip.payment_methods(id),
  wallet_id         uuid,
  type              jtrip.expense_type NOT NULL,
  split_method      jtrip.split_method NOT NULL,
  notes             text CHECK (char_length(notes) <= 2000),
  status            jtrip.expense_status NOT NULL DEFAULT 'ACTIVE',
  void_reason       text,
  voided_at         timestamptz,
  voided_by         uuid REFERENCES jtrip.profiles(id),
  version           integer NOT NULL DEFAULT 1,
  client_request_id uuid,
  created_by        uuid NOT NULL REFERENCES jtrip.profiles(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  UNIQUE (trip_id, id),
  FOREIGN KEY (trip_id, paid_by) REFERENCES jtrip.trip_members (trip_id, id),
  FOREIGN KEY (trip_id, wallet_id) REFERENCES jtrip.cash_wallets (trip_id, id),
  FOREIGN KEY (trip_id, refund_of_id) REFERENCES jtrip.expenses (trip_id, id),
  CHECK ((kind = 'EXPENSE' AND amount > 0 AND base_amount >= 0 AND refund_of_id IS NULL)
      OR (kind = 'REFUND' AND amount < 0 AND base_amount <= 0 AND refund_of_id IS NOT NULL)),
  CHECK (type = 'SHARED' OR split_method = 'INDIVIDUAL'),
  CHECK ((status = 'VOIDED') = (voided_at IS NOT NULL))
);
CREATE INDEX expenses_trip_date_idx ON jtrip.expenses (trip_id, expense_date DESC, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX expenses_trip_category_idx ON jtrip.expenses (trip_id, category_id) WHERE deleted_at IS NULL AND status = 'ACTIVE';
CREATE INDEX expenses_paid_by_idx ON jtrip.expenses (paid_by);
CREATE INDEX expenses_refund_of_idx ON jtrip.expenses (refund_of_id) WHERE refund_of_id IS NOT NULL;
CREATE UNIQUE INDEX expenses_request_idx ON jtrip.expenses (created_by, client_request_id) WHERE client_request_id IS NOT NULL;

CREATE TABLE jtrip.expense_splits (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id     uuid NOT NULL,
  expense_id  uuid NOT NULL,
  member_id   uuid NOT NULL,
  percentage  numeric(7,4) CHECK (percentage >= 0 AND percentage <= 100),
  amount      numeric(14,2) NOT NULL,
  base_amount numeric(14,2) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (expense_id, member_id),
  FOREIGN KEY (trip_id, expense_id) REFERENCES jtrip.expenses (trip_id, id) ON DELETE CASCADE,
  FOREIGN KEY (trip_id, member_id) REFERENCES jtrip.trip_members (trip_id, id)
);
CREATE INDEX expense_splits_member_idx ON jtrip.expense_splits (member_id);

-- Checked at commit: the shares of an expense always add up to the expense, in both currencies.
CREATE FUNCTION jtrip.check_split_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_id uuid; e record; s record;
BEGIN
  IF TG_TABLE_NAME = 'expenses' THEN v_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN v_id := OLD.expense_id;
  ELSE v_id := NEW.expense_id; END IF;
  SELECT amount, base_amount INTO e FROM jtrip.expenses WHERE id = v_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount), 0) AS amount, coalesce(sum(base_amount), 0) AS base_amount INTO s FROM jtrip.expense_splits WHERE expense_id = v_id;
  IF s.amount <> e.amount OR s.base_amount <> e.base_amount THEN
    RAISE EXCEPTION 'splits of expense % do not add up (% of %, base % of %)', v_id, s.amount, e.amount, s.base_amount, e.base_amount
      USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_splits_total';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER expenses_split_total AFTER INSERT OR UPDATE OF amount, base_amount ON jtrip.expenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION jtrip.check_split_totals();
CREATE CONSTRAINT TRIGGER expense_splits_total AFTER INSERT OR UPDATE OR DELETE ON jtrip.expense_splits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION jtrip.check_split_totals();

CREATE TABLE jtrip.expense_attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id      uuid NOT NULL,
  expense_id   uuid NOT NULL,
  storage_path text NOT NULL UNIQUE,
  file_name    text NOT NULL,
  mime_type    text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  uploaded_by  uuid NOT NULL REFERENCES jtrip.profiles(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  FOREIGN KEY (trip_id, expense_id) REFERENCES jtrip.expenses (trip_id, id) ON DELETE CASCADE
);
CREATE INDEX expense_attachments_expense_idx ON jtrip.expense_attachments (expense_id) WHERE deleted_at IS NULL;

CREATE TABLE jtrip.transport_expenses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id     uuid NOT NULL,
  expense_id  uuid NOT NULL UNIQUE,
  mode        jtrip.transport_mode NOT NULL,
  provider    text CHECK (char_length(provider) <= 120),
  origin      text CHECK (char_length(origin) <= 120),
  destination text CHECK (char_length(destination) <= 120),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (trip_id, expense_id) REFERENCES jtrip.expenses (trip_id, id) ON DELETE CASCADE
);
CREATE INDEX transport_expenses_trip_idx ON jtrip.transport_expenses (trip_id, mode);

-- Down Migration
DROP TABLE jtrip.transport_expenses, jtrip.expense_attachments, jtrip.expense_splits, jtrip.expenses, jtrip.cash_wallets, jtrip.exchange_rates, jtrip.payment_methods, jtrip.expense_categories;
DROP FUNCTION jtrip.check_split_totals();
