-- Up Migration
CREATE TABLE jtrip.trips (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  destination     text NOT NULL CHECK (char_length(destination) BETWEEN 1 AND 120),
  country         text NOT NULL DEFAULT 'Japan' CHECK (char_length(country) BETWEEN 1 AND 80),
  start_date      date NOT NULL,
  end_date        date NOT NULL,
  days            integer GENERATED ALWAYS AS (end_date - start_date + 1) STORED,
  nights          integer GENERATED ALWAYS AS (end_date - start_date) STORED,
  base_currency   char(3) NOT NULL DEFAULT 'THB' REFERENCES jtrip.currencies(code),
  local_currency  char(3) NOT NULL DEFAULT 'JPY' REFERENCES jtrip.currencies(code),
  total_budget    numeric(14,2) NOT NULL DEFAULT 0 CHECK (total_budget >= 0),
  exchange_rate   numeric(18,8) CHECK (exchange_rate > 0),
  rate_locked     boolean NOT NULL DEFAULT false,
  rate_locked_at  timestamptz,
  description     text CHECK (char_length(description) <= 2000),
  cover_path      text,
  status          jtrip.trip_status NOT NULL DEFAULT 'PLANNING',
  created_by      uuid NOT NULL REFERENCES jtrip.profiles(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  CHECK (end_date >= start_date),
  CHECK (end_date - start_date < 366),
  CHECK (NOT rate_locked OR exchange_rate IS NOT NULL),
  CHECK (base_currency <> local_currency OR exchange_rate IS NULL OR exchange_rate = 1)
);
CREATE INDEX trips_created_by_idx ON jtrip.trips (created_by) WHERE deleted_at IS NULL;

-- A member who leaves keeps the row (status REMOVED), so history and balances stay attributable and
-- one row per user and trip makes duplicate memberships impossible.
CREATE TABLE jtrip.trip_members (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id    uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES jtrip.profiles(id),
  role       jtrip.member_role NOT NULL,
  status     jtrip.member_status NOT NULL DEFAULT 'ACTIVE',
  joined_at  timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (trip_id, user_id),
  UNIQUE (trip_id, id),
  CHECK ((status = 'REMOVED') = (removed_at IS NOT NULL))
);
CREATE UNIQUE INDEX trip_members_one_owner ON jtrip.trip_members (trip_id) WHERE role = 'OWNER' AND status = 'ACTIVE';
CREATE INDEX trip_members_user_idx ON jtrip.trip_members (user_id) WHERE status = 'ACTIVE';

-- email NULL = open link. Only the SHA-256 of the token is stored.
CREATE TABLE jtrip.trip_invitations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id      uuid NOT NULL REFERENCES jtrip.trips(id) ON DELETE CASCADE,
  email        text CHECK (email = lower(email)),
  role         jtrip.member_role NOT NULL CHECK (role <> 'OWNER'),
  token_hash   text NOT NULL UNIQUE,
  status       jtrip.invitation_status NOT NULL DEFAULT 'PENDING',
  max_uses     integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 50),
  use_count    integer NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
  expires_at   timestamptz NOT NULL,
  invited_by   uuid NOT NULL REFERENCES jtrip.profiles(id),
  responded_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR role IN ('EDITOR', 'VIEWER')),
  CHECK (email IS NULL OR max_uses = 1)
);
CREATE UNIQUE INDEX trip_invitations_pending_email ON jtrip.trip_invitations (trip_id, email) WHERE status = 'PENDING' AND email IS NOT NULL;
CREATE INDEX trip_invitations_email_idx ON jtrip.trip_invitations (email) WHERE status = 'PENDING';

-- SECURITY DEFINER: reads trip_members without re-entering its own policies.
CREATE FUNCTION jtrip.shares_trip_with(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM jtrip.trip_members a JOIN jtrip.trip_members b ON b.trip_id = a.trip_id
                 WHERE a.user_id = jtrip.current_user_id() AND a.status = 'ACTIVE' AND b.user_id = p_user) $$;

-- Down Migration
DROP FUNCTION jtrip.shares_trip_with(uuid);
DROP TABLE jtrip.trip_invitations, jtrip.trip_members, jtrip.trips;
