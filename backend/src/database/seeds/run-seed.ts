// File: backend/src/database/seeds/run-seed.ts
// CLI: npm run seed   (reads DATABASE_URL from env or backend/.env)
import { Logger } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { createPool } from '../pool.factory';
import { loadDotEnv } from '../../config/load-dotenv';
import { runSeed } from './seed';

async function main(): Promise<void> {
  loadDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PRODUCTION_SEED !== 'true') {
    throw new Error('Refusing to seed demo data into production (set ALLOW_PRODUCTION_SEED=true to override)');
  }

  const db = new DatabaseService(createPool({ connectionString: url, max: 1, applicationName: 'iams-seed' }));
  const logger = new Logger('Seed');
  try {
    const result = await db.withTransaction((client) => runSeed(client), { maxRetries: 0, lockTimeout: '30s' });
    logger.log(
      result.postedDocuments.length > 0
        ? `Posted ${result.postedDocuments.length} documents: ${result.postedDocuments.join(', ')}`
        : 'Stock documents already present — master data refreshed only',
    );
    logger.log(`Integrity: ${JSON.stringify(result.integrity)}`);
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
