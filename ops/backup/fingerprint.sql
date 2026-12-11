-- File: ops/backup/fingerprint.sql
-- One line per table in public: "table|rows|md5 of all rows". Used by drill.sh to prove a restore is exact.
SELECT format(
  'SELECT %L || ''|'' || count(*) || ''|'' || md5(coalesce(string_agg(x::text, ''~'' ORDER BY x::text), '''')) FROM %I.%I x',
  tablename, schemaname, tablename)
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename
\gexec
