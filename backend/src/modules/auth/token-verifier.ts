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
  /** Supabase `session_id`: one per sign-in, kept across token refreshes. Null when absent or malformed. */
  sessionId: string | null;
  /** Most recent `amr` entry: how and when the user authenticated (password, otp, oauth, ...). */
  authMethod: string | null;
  authenticatedAt: number | null;
}

const AMR_METHOD = /^[a-z0-9_/-]{1,40}$/i;

/** Latest authentication method from Supabase's `amr` claim ([{ method, timestamp }]). */
export function latestAmr(amr: unknown): { method: string | null; timestamp: number | null } {
  if (!Array.isArray(amr)) return { method: null, timestamp: null };
  let best: { method: string | null; timestamp: number | null } = { method: null, timestamp: null };
  for (const entry of amr as Array<Record<string, unknown>>) {
    if (!entry || typeof entry !== 'object') continue;
    const method = typeof entry.method === 'string' && AMR_METHOD.test(entry.method) ? entry.method.toLowerCase() : null;
    const ts = typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp) && entry.timestamp > 0 ? Math.floor(entry.timestamp) : null;
    if (method && (best.method === null || (ts ?? 0) >= (best.timestamp ?? 0))) best = { method, timestamp: ts };
  }
  return best;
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
    const amr = latestAmr(payload.amr);
    return {
      sub: payload.sub.toLowerCase(),
      email: typeof payload.email === 'string' && payload.email ? payload.email.toLowerCase() : null,
      expiresAt: typeof payload.exp === 'number' ? payload.exp : null,
      sessionId: typeof payload.session_id === 'string' && UUID.test(payload.session_id) ? payload.session_id.toLowerCase() : null,
      authMethod: amr.method,
      authenticatedAt: amr.timestamp,
    };
  }
}

export function supabaseJwksUrl(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json`;
}

export function supabaseIssuer(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
}
