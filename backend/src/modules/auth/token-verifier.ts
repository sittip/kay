// File: backend/src/modules/auth/token-verifier.ts
// Verifies Supabase access tokens.
//   HS256          -> legacy projects, verified with SUPABASE_JWT_SECRET
//   ES256 / RS256  -> projects with asymmetric signing keys, verified with the project's JWKS
// Both may be active at once while a project rotates from the legacy secret to signing keys.
import { createRemoteJWKSet, decodeProtectedHeader, errors as joseErrors, JWTPayload, JWTVerifyGetKey, jwtVerify } from 'jose';
import { AppException } from '../../common/errors/app-exception';

export interface TokenVerifierOptions {
  secret?: string;
  /** e.g. https://<project>.supabase.co/auth/v1/.well-known/jwks.json */
  jwksUrl?: string;
  /** Injected key set (tests, custom key management). Takes precedence over jwksUrl. */
  jwks?: JWTVerifyGetKey;
  audience: string;
  issuer?: string;
  clockToleranceSec?: number;
}

export interface VerifiedToken {
  sub: string;
  email: string | null;
  expiresAt: number | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASYMMETRIC_ALGS = ['ES256', 'RS256'];

export class TokenVerifier {
  private readonly secretKey?: Uint8Array;
  private readonly jwks?: JWTVerifyGetKey;

  constructor(private readonly options: TokenVerifierOptions) {
    if (options.secret) this.secretKey = new TextEncoder().encode(options.secret);
    this.jwks = options.jwks ?? (options.jwksUrl ? createRemoteJWKSet(new URL(options.jwksUrl), { cooldownDuration: 30_000 }) : undefined);
  }

  isConfigured(): boolean {
    return Boolean(this.secretKey || this.jwks);
  }

  async verify(token: string): Promise<VerifiedToken> {
    let alg: string | undefined;
    try {
      alg = decodeProtectedHeader(token).alg;
    } catch {
      throw new AppException('UNAUTHENTICATED');
    }
    const common = {
      audience: this.options.audience,
      issuer: this.options.issuer || undefined,
      clockTolerance: this.options.clockToleranceSec ?? 5,
      requiredClaims: ['sub', 'exp'],
    };

    let payload: JWTPayload;
    try {
      if (alg === 'HS256' && this.secretKey) {
        ({ payload } = await jwtVerify(token, this.secretKey, { ...common, algorithms: ['HS256'] }));
      } else if (alg && ASYMMETRIC_ALGS.includes(alg) && this.jwks) {
        ({ payload } = await jwtVerify(token, this.jwks, { ...common, algorithms: ASYMMETRIC_ALGS }));
      } else {
        throw new AppException('UNAUTHENTICATED');
      }
    } catch (err) {
      if (err instanceof AppException) throw err;
      if (err instanceof joseErrors.JWTExpired) throw new AppException('TOKEN_EXPIRED');
      throw new AppException('UNAUTHENTICATED');
    }

    // Supabase user sessions carry role=authenticated; anon / service_role keys must not log in as users.
    if (payload.role !== 'authenticated' || typeof payload.sub !== 'string' || !UUID.test(payload.sub)) {
      throw new AppException('UNAUTHENTICATED');
    }
    return {
      sub: payload.sub.toLowerCase(),
      email: typeof payload.email === 'string' && payload.email ? payload.email.toLowerCase() : null,
      expiresAt: typeof payload.exp === 'number' ? payload.exp : null,
    };
  }
}

export function supabaseJwksUrl(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json`;
}

export function supabaseIssuer(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
}
