// File: backend/scripts/db-reset.ts
// DEV ONLY: drops the public schema, re-applies all migrations and seeds demo data.
//   npm run db:reset
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { loadDotEnv } from '../src/config/load-dotenv';
import { DatabaseService } from '../src/database/database.service';
import { createPool } from '../src/database/pool.factory';
import { runSeed } from '../src/database/seeds/seed';
import { assertSafeToReset } from './lib/guards';
import { runMigrations } from './lib/migrate';

async function main(): Promise<void> {
  loadDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  assertSafeToReset(url);
  const logger = new Logger('DbReset');

  const admin = new Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query('DROP SCHEMA IF EXISTS public CASCADE');
    await admin.query('CREATE SCHEMA public');
  } finally {
    await admin.end();
  }
  logger.log('Schema dropped and recreated');

  runMigrations(url, 'up');
  logger.log('Migrations applied');

  const db = new DatabaseService(createPool({ connectionString: url, max: 1, applicationName: 'iams-reset' }));
  try {
    const result = await db.withTransaction((client) => runSeed(client), { maxRetries: 0, lockTimeout: '30s' });
    logger.log(`Seeded ${result.postedDocuments.length} stock documents`);
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
