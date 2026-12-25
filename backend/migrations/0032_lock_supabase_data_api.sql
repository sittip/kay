-- File: backend/migrations/0032_lock_supabase_data_api.sql
-- Supabase publishes schema public through its Data API and grants every new table to the roles behind the
-- public anon key. This system is reached only through its own API (permissions, warehouse scope, audit), so
-- those roles get nothing: no schema usage, no grants, no default grants, and row level security without
-- policies as a second lock. The API connects as the table owner, which these do not affect.
-- Databases without the Supabase roles (Docker, tests) are left as they are.

-- Up Migration
DO $$
DECLARE
  r record;
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) < 2 THEN
    RETURN;
  END IF;
  REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;

-- Down Migration
-- Nothing to undo: giving the public anon key access to the tables again is never wanted.
SELECT 1;
