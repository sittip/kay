-- Up Migration
-- Everything lives in the private schema "jtrip". Supabase's Data API only exposes "public", so no
-- table here is reachable with a publishable key: the NestJS API is the only way in.
CREATE SCHEMA IF NOT EXISTS jtrip;
REVOKE ALL ON SCHEMA jtrip FROM PUBLIC;

-- The API runs every user request as this role (SET LOCAL ROLE), so row level security applies to it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jtrip_api') THEN
    BEGIN
      CREATE ROLE jtrip_api NOLOGIN NOBYPASSRLS;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
      NULL; -- roles are shared by the whole server: another database created it just now
    END;
  END IF;
  EXECUTE format('GRANT jtrip_api TO %I', current_user);
END $$;
GRANT USAGE ON SCHEMA jtrip TO jtrip_api;

CREATE TYPE jtrip.trip_status       AS ENUM ('PLANNING', 'ACTIVE', 'COMPLETED', 'ARCHIVED');
CREATE TYPE jtrip.member_role       AS ENUM ('OWNER', 'ADMIN', 'EDITOR', 'VIEWER');
CREATE TYPE jtrip.member_status     AS ENUM ('ACTIVE', 'REMOVED');
CREATE TYPE jtrip.invitation_status AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'REVOKED');
CREATE TYPE jtrip.budget_scope      AS ENUM ('CATEGORY', 'SHARED', 'INDIVIDUAL');
CREATE TYPE jtrip.expense_type      AS ENUM ('PERSONAL', 'SHARED');
CREATE TYPE jtrip.expense_kind      AS ENUM ('EXPENSE', 'REFUND');
CREATE TYPE jtrip.expense_status    AS ENUM ('ACTIVE', 'VOIDED');
CREATE TYPE jtrip.split_method      AS ENUM ('EQUAL', 'CUSTOM', 'PERCENTAGE', 'INDIVIDUAL');
CREATE TYPE jtrip.rate_source       AS ENUM ('BASE', 'TRIP', 'MANUAL', 'API');
CREATE TYPE jtrip.payment_type      AS ENUM ('CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'IC_CARD', 'QR_PAYMENT', 'BANK_TRANSFER', 'OTHER');
CREATE TYPE jtrip.settlement_status AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED');
CREATE TYPE jtrip.cash_tx_type      AS ENUM ('INITIAL', 'DEPOSIT', 'WITHDRAWAL', 'EXCHANGE_IN', 'EXCHANGE_OUT', 'EXPENSE', 'REFUND');
CREATE TYPE jtrip.shopping_status   AS ENUM ('PLANNED', 'PURCHASED');
CREATE TYPE jtrip.discount_type     AS ENUM ('NONE', 'AMOUNT', 'PERCENT');
CREATE TYPE jtrip.transport_mode    AS ENUM ('JR_TRAIN', 'SHINKANSEN', 'METRO', 'AIRPORT_TRANSFER', 'BUS', 'TAXI', 'CAR_RENTAL', 'FUEL', 'TOLL', 'PARKING');

CREATE FUNCTION jtrip.current_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION jtrip.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE TABLE jtrip.currencies (
  code        char(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name        text NOT NULL,
  symbol      text NOT NULL,
  minor_units smallint NOT NULL CHECK (minor_units BETWEEN 0 AND 2)
);
INSERT INTO jtrip.currencies VALUES
  ('JPY', 'Japanese Yen', '¥', 0), ('THB', 'Thai Baht', '฿', 2), ('USD', 'US Dollar', '$', 2),
  ('EUR', 'Euro', '€', 2), ('GBP', 'British Pound', '£', 2), ('SGD', 'Singapore Dollar', 'S$', 2),
  ('KRW', 'South Korean Won', '₩', 0), ('CNY', 'Chinese Yuan', 'CN¥', 2), ('HKD', 'Hong Kong Dollar', 'HK$', 2),
  ('AUD', 'Australian Dollar', 'A$', 2);

-- id equals auth.users.id. The row is created from the verified JWT on the first authenticated request.
CREATE TABLE jtrip.profiles (
  id                 uuid PRIMARY KEY,
  email              text NOT NULL,
  display_name       text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  preferred_currency char(3) NOT NULL DEFAULT 'THB' REFERENCES jtrip.currencies(code),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- Not unique: an account deleted in Supabase and registered again gets a new id with the same email.
CREATE INDEX profiles_email_idx ON jtrip.profiles (lower(email));

-- Down Migration
DROP SCHEMA jtrip CASCADE;
