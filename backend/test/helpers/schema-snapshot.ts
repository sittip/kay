// File: backend/test/helpers/schema-snapshot.ts
// Catalog snapshot used to prove migrations == docs/database/schema.sql (no schema drift).
import { Client } from 'pg';

const EXCLUDED_TABLES = ['pgmigrations'];

export interface SchemaSnapshot {
  columns: string[];
  constraints: string[];
  indexes: string[];
  triggers: string[];
  functions: string[];
  views: string[];
  enums: string[];
}

async function list(client: Client, sql: string): Promise<string[]> {
  const { rows } = await client.query<{ v: string }>(sql, [EXCLUDED_TABLES]);
  return rows.map((r) => r.v).sort();
}

export async function snapshotSchema(url: string): Promise<SchemaSnapshot> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return {
      columns: await list(
        client,
        `SELECT format('%s.%s %s null=%s default=%s gen=%s', table_name, column_name, data_type,
                       is_nullable, coalesce(column_default, '-'), coalesce(generation_expression, '-')) AS v
           FROM information_schema.columns
          WHERE table_schema = 'public' AND NOT (table_name = ANY($1))`,
      ),
      constraints: await list(
        client,
        `SELECT format('%s %s %s', c.conrelid::regclass, c.conname, pg_get_constraintdef(c.oid)) AS v
           FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE n.nspname = 'public' AND NOT (c.conrelid::regclass::text = ANY($1))`,
      ),
      indexes: await list(
        client,
        `SELECT indexdef AS v FROM pg_indexes WHERE schemaname = 'public' AND NOT (tablename = ANY($1))`,
      ),
      triggers: await list(
        client,
        `SELECT pg_get_triggerdef(t.oid) AS v
           FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND NOT t.tgisinternal AND NOT (c.relname = ANY($1))`,
      ),
      functions: await list(
        client,
        `SELECT p.proname || ' ' || md5(pg_get_functiondef(p.oid)) AS v
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
          WHERE n.nspname = 'public' AND d.objid IS NULL AND cardinality($1::text[]) >= 0`,
      ),
      views: await list(
        client,
        `SELECT viewname || ' ' || md5(definition) AS v FROM pg_views WHERE schemaname = 'public' AND cardinality($1::text[]) >= 0`,
      ),
      enums: await list(
        client,
        `SELECT t.typname || ' ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS v
           FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname = 'public' AND cardinality($1::text[]) >= 0
          GROUP BY t.typname`,
      ),
    };
  } finally {
    await client.end();
  }
}
