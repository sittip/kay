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

describe('validateEnv in production', () => {
  const prod = { DATABASE_URL: 'postgres://u:p@db:5432/iams', NODE_ENV: 'production', SUPABASE_URL: 'https://abc.supabase.co' };

  it('hides Swagger by default in production only', () => {
    expect(validateEnv({ ...prod, CORS_ORIGINS: 'https://iams.example.com' }).SWAGGER_ENABLED).toBe(false);
    expect(validateEnv({ ...prod, CORS_ORIGINS: 'https://iams.example.com', SWAGGER_ENABLED: 'true' }).SWAGGER_ENABLED).toBe(true);
    expect(validateEnv({ DATABASE_URL: prod.DATABASE_URL }).SWAGGER_ENABLED).toBe(true);
  });

  it('requires explicit https CORS origins', () => {
    expect(() => validateEnv({ ...prod })).toThrow('CORS_ORIGINS');
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: '*' })).toThrow('CORS_ORIGINS');
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: 'http://iams.example.com' })).toThrow('CORS_ORIGINS');
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: 'https://a.example.com, https://b.example.com' })).not.toThrow();
  });

  it('requires SUPABASE_URL', () => {
    expect(() => validateEnv({ ...prod, SUPABASE_URL: '', CORS_ORIGINS: 'https://a.example.com' })).toThrow('SUPABASE_URL');
  });

  it('validates BODY_LIMIT', () => {
    expect(validateEnv({ DATABASE_URL: prod.DATABASE_URL }).BODY_LIMIT).toBe('1mb');
    expect(() => validateEnv({ DATABASE_URL: prod.DATABASE_URL, BODY_LIMIT: 'lots' })).toThrow('BODY_LIMIT');
  });
});

describe('parseDotEnv', () => {
  it('parses key=value lines, quotes and comments', () => {
    expect(
      parseDotEnv(['# comment', 'A=1', 'B = two ', 'C="quoted # value"', "D='single'", 'E=', 'BROKEN', '=nokey', 'URL=postgres://a:b@h/db?x=1'].join('\n')),
    ).toEqual({ A: '1', B: 'two', C: 'quoted # value', D: 'single', E: '', URL: 'postgres://a:b@h/db?x=1' });
  });
});
