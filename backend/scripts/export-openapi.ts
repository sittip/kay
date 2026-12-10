// File: backend/scripts/export-openapi.ts
// Writes the OpenAPI document to backend/openapi.json without a running server or database
// (pg connects lazily). The frontend generates its API types from this file; CI fails when it is stale.
//   npm run openapi:export
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

async function main(): Promise<void> {
  process.env.DATABASE_URL ??= 'postgres://openapi:openapi@127.0.0.1:1/openapi';
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL ??= '';
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../src/app.module');
  const { buildOpenApiDocument, API_PREFIX } = await import('../src/app.setup');
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix(API_PREFIX);
  const document = buildOpenApiDocument(app);
  const target = resolve(__dirname, '..', 'openapi.json');
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
  await app.close();
  // eslint-disable-next-line no-console
  console.log(`OpenAPI ${document.info.version}: ${Object.keys(document.paths).length} paths -> ${target}`);
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
