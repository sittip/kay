// Writes docs/openapi.json from the controllers. Needs no database.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildOpenApi, createApp } from './app.setup.js';
import { loadConfig } from './config.js';

const app = await createApp(loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://unused', SUPABASE_URL: 'http://localhost', WEB_URL: 'http://localhost', STORAGE_DRIVER: 'local' }));
await app.init();
const out = process.argv[2] ?? fileURLToPath(new URL('../../../docs/openapi.json', import.meta.url));
writeFileSync(out, `${JSON.stringify(buildOpenApi(app), null, 2)}\n`);
await app.close();
