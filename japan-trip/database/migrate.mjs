// node database/migrate.mjs up|down [count]
import { migrate } from './lib.mjs';

const url = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_MIGRATION_URL or DATABASE_URL');
const direction = process.argv[2] === 'down' ? 'down' : 'up';
const count = process.argv[3] ? Number(process.argv[3]) : undefined;
const names = await migrate(url, { direction, count });
console.log(`${direction}: ${names.length ? names.join(', ') : 'nothing to do'}`);
