// File: backend/scripts/db-verify.ts
// Checks stock/asset invariants on the current database. Exit code 1 on any mismatch.
//   npm run db:verify   (suitable for a nightly job or post-deploy check)
import { Logger } from '@nestjs/common';
import { loadDotEnv } from '../src/config/load-dotenv';
import { DatabaseService } from '../src/database/database.service';
import { createPool } from '../src/database/pool.factory';
import { checkIntegrity, isIntegrityOk } from '../src/database/integrity';

async function main(): Promise<void> {
  loadDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = new DatabaseService(createPool({ connectionString: url, max: 1, applicationName: 'iams-verify' }));
  const logger = new Logger('DbVerify');
  try {
    const report = await db.withTransaction((client) => checkIntegrity(client), { isolationLevel: 'REPEATABLE READ' });
    logger.log(JSON.stringify(report));
    if (!isIntegrityOk(report)) {
      logger.error('Stock integrity check FAILED');
      process.exitCode = 1;
    } else {
      logger.log('Stock integrity OK');
    }
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
