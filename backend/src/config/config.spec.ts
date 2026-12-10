// File: backend/src/config/config.spec.ts
import { validateEnv } from './env.validation';
import { parseDotEnv } from './load-dotenv';

describe('validateEnv', () => {
  const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/iams' };

  it('applies defaults and converts types', () => {
    const env = validateEnv({ ...base, PORT: '8080', DATABASE_SSL: 'true' });
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 8080,
      DATABASE_POOL_MAX: 10,
      DATABASE_SSL: true,
      DATABASE_STATEMENT_TIMEOUT_MS: 30000,
      LOG_LEVEL: 'log',
    });
  });

  it('requires a postgres DATABASE_URL', () => {
    expect(() => validateEnv({})).toThrow('"DATABASE_URL" is required');
    expect(() => validateEnv({ DATABASE_URL: 'mysql://x@localhost/db' })).toThrow('DATABASE_URL');
  });

  it('reports every invalid value at once', () => {
    expect(() => validateEnv({ ...base, PORT: 'abc', NODE_ENV: 'prod', DATABASE_POOL_MAX: '0' })).toThrow(
      /PORT.*NODE_ENV.*DATABASE_POOL_MAX|NODE_ENV.*PORT/s,
    );
  });
});

describe('parseDotEnv', () => {
  it('parses key=value lines, quotes and comments', () => {
    expect(
      parseDotEnv(['# comment', 'A=1', 'B = two ', 'C="quoted # value"', "D='single'", 'E=', 'BROKEN', '=nokey', 'URL=postgres://a:b@h/db?x=1'].join('\n')),
    ).toEqual({ A: '1', B: 'two', C: 'quoted # value', D: 'single', E: '', URL: 'postgres://a:b@h/db?x=1' });
  });
});
