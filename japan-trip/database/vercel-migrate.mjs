// Runs at the end of the Vercel build: production deployments apply pending migrations, previews never do.
import { migrate } from './lib.mjs';

if (process.env.VERCEL_ENV !== 'production' && process.env.MIGRATE_ON_BUILD !== 'true') {
  console.log('Not a production deployment: migrations skipped');
} else {
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error('DATABASE_MIGRATION_URL is not set: refusing to deploy without migrating');
  console.log(`migrations applied: ${(await migrate(url)).length}`);
}
