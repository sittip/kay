// File: backend/test/helpers/test-app.ts
// Boots the real Nest application (same pipeline as main.ts) and mints Supabase-style test tokens.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';

export const TEST_SUPABASE_URL = 'http://supabase.test';
export const TEST_JWT_SECRET = 'iams-integration-test-secret-0123456789abcdef';

/**
 * Sets process.env, then imports the app: ConfigModule.forRoot() validates the environment at import
 * time, and Jest gives every test file its own module registry, so each file gets its own configuration.
 */
export async function createTestApp(databaseUrl: string, env: Record<string, string> = {}): Promise<INestApplication> {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    CORS_ORIGINS: 'http://localhost:5173',
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_JWT_SECRET: TEST_JWT_SECRET,
    SUPABASE_SERVICE_ROLE_KEY: '',
    THROTTLE_LIMIT: '100000',
    ...env,
  });
  const { AppModule } = await import('../../src/app.module');
  const { configureApp } = await import('../../src/app.setup');
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: process.env.TEST_APP_LOGS ? ["error"] : false });
  configureApp(app);
  await app.init();
  return app;
}

export interface TokenOptions {
  sub?: string;
  email?: string | null;
  role?: string;
  audience?: string;
  issuer?: string;
  secret?: string;
  /** Seconds from now; negative for an expired token. */
  expiresIn?: number;
  /** Extra claims, e.g. session_id and amr of a Supabase sign-in session. */
  claims?: Record<string, unknown>;
}

/** An HS256 access token shaped like the ones Supabase Auth issues. */
export async function signTestToken(options: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = { ...options.claims, role: options.role ?? 'authenticated' };
  if (options.email !== null) payload.email = options.email ?? 'someone@example.com';
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(options.sub ?? randomUUID())
    .setAudience(options.audience ?? 'authenticated')
    .setIssuer(options.issuer ?? `${TEST_SUPABASE_URL}/auth/v1`)
    .setIssuedAt(now - 10)
    .setExpirationTime(now + (options.expiresIn ?? 300))
    .sign(new TextEncoder().encode(options.secret ?? TEST_JWT_SECRET));
}

/** Waits for a condition written asynchronously (e.g. fire-and-forget audit rows). */
export async function eventually<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** One stable Supabase account per e-mail, so the first request links it and later ones reuse the link. */
export function createTokenFactory(): (email: string) => Promise<string> {
  const subs = new Map<string, string>();
  return (email: string) => {
    if (!subs.has(email)) subs.set(email, randomUUID());
    return signTestToken({ sub: subs.get(email), email });
  };
}
