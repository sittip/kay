// File: backend/src/database/bootstrap/run-bootstrap.ts
// CLI (safe in production, run after migrations on every deploy):
//   npm run bootstrap                       (dev, ts-node)
//   node dist/database/bootstrap/run-bootstrap.js   (container)
// Env: DATABASE_URL, optional BOOTSTRAP_ADMIN_EMAIL + BOOTSTRAP_ADMIN_NAME
import { Logger } from '@nestjs/common';
import { loadDotEnv } from '../../config/load-dotenv';
import { DatabaseService } from '../database.service';
import { createPool } from '../pool.factory';
import { runBootstrap } from './bootstrap';

async function main(): Promise<void> {
  loadDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  const fullName = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'System Administrator';

  const db = new DatabaseService(
    createPool({ connectionString: url, max: 1, ssl: process.env.DATABASE_SSL === 'true', sslCa: process.env.DATABASE_SSL_CA || undefined, applicationName: 'iams-bootstrap' }),
  );
  const logger = new Logger('Bootstrap');
  try {
    const result = await db.withTransaction((c) => runBootstrap(c, email ? { email, fullName } : undefined), { lockTimeout: '30s' });
    logger.log(`Roles inserted: ${result.rolesInserted.join(', ') || 'none'}`);
    logger.log(`Settings inserted: ${result.settingsInserted.length}`);
    logger.log(`Bootstrap admin: ${result.admin}${email ? ` (${email})` : ' (BOOTSTRAP_ADMIN_EMAIL not set)'}`);
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
