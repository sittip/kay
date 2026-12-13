// File: backend/src/modules/auth/token-verifier.spec.ts
import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, JWK, SignJWT } from 'jose';
import { AppException } from '../../common/errors/app-exception';
import { latestAmr, supabaseIssuer, supabaseJwksUrl, TokenVerifier } from './token-verifier';

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
const ISSUER = 'https://project.supabase.co/auth/v1';

async function sign(alg: 'HS256' | 'ES256' | 'RS256', key: Parameters<SignJWT['sign']>[0], claims: Record<string, unknown> = {}, kid?: string) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ role: 'authenticated', email: 'User@Example.com', ...claims })
    .setProtectedHeader({ alg, ...(kid ? { kid } : {}) })
    .setSubject((claims.sub as string) ?? randomUUID())
    .setAudience((claims.aud as string) ?? 'authenticated')
    .setIssuer(ISSUER)
    .setExpirationTime((claims.exp as number) ?? now + 60)
    .sign(key);
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'OK';
  } catch (err) {
    return err instanceof AppException ? err.code : `UNEXPECTED: ${(err as Error).message}`;
  }
}

describe('TokenVerifier', () => {
  const secretKey = new TextEncoder().encode(SECRET);

  it('builds Supabase URLs without double slashes', () => {
    expect(supabaseJwksUrl('https://p.supabase.co/')).toBe('https://p.supabase.co/auth/v1/.well-known/jwks.json');
    expect(supabaseIssuer('https://project.supabase.co')).toBe(ISSUER);
  });

  it('is unconfigured without a secret or key set, and then rejects everything', async () => {
    const v = new TokenVerifier({ audience: 'authenticated' });
    expect(v.isConfigured()).toBe(false);
    expect(await codeOf(v.verify(await sign('HS256', secretKey)))).toBe('UNAUTHENTICATED');
  });

  describe('HS256 (legacy JWT secret)', () => {
    const v = new TokenVerifier({ secret: SECRET, audience: 'authenticated', issuer: ISSUER });

    it('accepts a valid token and normalises sub/email', async () => {
      const sub = randomUUID().toUpperCase();
      const result = await v.verify(await sign('HS256', secretKey, { sub }));
      expect(result.sub).toBe(sub.toLowerCase());
      expect(result.email).toBe('user@example.com');
    });

    it.each([
      ['expired', { exp: Math.floor(Date.now() / 1000) - 60 }, 'TOKEN_EXPIRED'],
      ['wrong audience', { aud: 'other' }, 'UNAUTHENTICATED'],
      ['anon role', { role: 'anon' }, 'UNAUTHENTICATED'],
      ['service_role', { role: 'service_role' }, 'UNAUTHENTICATED'],
      ['non-uuid sub', { sub: 'admin' }, 'UNAUTHENTICATED'],
    ])('rejects %s', async (_label, claims, code) => {
      expect(await codeOf(v.verify(await sign('HS256', secretKey, claims)))).toBe(code);
    });

    it('rejects a wrong secret, a wrong issuer and malformed input', async () => {
      expect(await codeOf(v.verify(await sign('HS256', new TextEncoder().encode('x'.repeat(40)))))).toBe('UNAUTHENTICATED');
      const other = new TokenVerifier({ secret: SECRET, audience: 'authenticated', issuer: 'https://other/auth/v1' });
      expect(await codeOf(other.verify(await sign('HS256', secretKey)))).toBe('UNAUTHENTICATED');
      expect(await codeOf(v.verify('abc'))).toBe('UNAUTHENTICATED');
    });
  });

  describe('ES256 / RS256 (JWKS signing keys)', () => {
    let es: Awaited<ReturnType<typeof generateKeyPair>>;
    let rs: Awaited<ReturnType<typeof generateKeyPair>>;
    let v: TokenVerifier;

    beforeAll(async () => {
      es = await generateKeyPair('ES256');
      rs = await generateKeyPair('RS256');
      const keys: JWK[] = [
        { ...(await exportJWK(es.publicKey)), kid: 'es-1', alg: 'ES256' },
        { ...(await exportJWK(rs.publicKey)), kid: 'rs-1', alg: 'RS256' },
      ];
      v = new TokenVerifier({ secret: SECRET, jwks: createLocalJWKSet({ keys }), audience: 'authenticated', issuer: ISSUER });
    });

    it('accepts tokens signed by a published key, alongside the legacy secret', async () => {
      expect(await codeOf(v.verify(await sign('ES256', es.privateKey, {}, 'es-1')))).toBe('OK');
      expect(await codeOf(v.verify(await sign('RS256', rs.privateKey, {}, 'rs-1')))).toBe('OK');
      expect(await codeOf(v.verify(await sign('HS256', secretKey)))).toBe('OK');
    });

    it('rejects tokens from an unknown key', async () => {
      const rogue = await generateKeyPair('ES256');
      expect(await codeOf(v.verify(await sign('ES256', rogue.privateKey, {}, 'es-1')))).toBe('UNAUTHENTICATED');
    });

    it('does not accept HS256 when only JWKS is configured (no algorithm confusion)', async () => {
      const jwksOnly = new TokenVerifier({ jwks: createLocalJWKSet({ keys: [] }), audience: 'authenticated' });
      expect(await codeOf(jwksOnly.verify(await sign('HS256', secretKey)))).toBe('UNAUTHENTICATED');
    });
  });
});

describe('latestAmr (sign-in method of a Supabase session)', () => {
  it('picks the most recent valid method and ignores malformed entries', () => {
    expect(latestAmr(undefined)).toEqual({ method: null, timestamp: null });
    expect(latestAmr('password')).toEqual({ method: null, timestamp: null });
    expect(
      latestAmr([
        { method: 'password', timestamp: 100 },
        { method: 'OTP', timestamp: 200 },
        { method: 'evil method; drop', timestamp: 300 },
        { method: 'totp', timestamp: 'x' },
        null,
      ]),
    ).toEqual({ method: 'otp', timestamp: 200 });
  });
});
