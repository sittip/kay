import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';
import { CONFIG, type Config } from '../../config.js';
import { AppError } from '../../common/errors.js';

export interface Claims { sub: string; email: string; displayName: string }

/** Verifies Supabase access tokens: asymmetric keys through JWKS, or HS256 where a secret is configured. */
@Injectable()
export class TokenVerifier {
  private readonly jwks;
  private readonly secret;
  constructor(@Inject(CONFIG) private readonly config: Config) {
    this.jwks = createRemoteJWKSet(new URL(`${config.authUrl}/.well-known/jwks.json`));
    this.secret = config.SUPABASE_JWT_SECRET ? new TextEncoder().encode(config.SUPABASE_JWT_SECRET) : null;
  }

  async verify(token: string): Promise<Claims> {
    const options = { issuer: this.config.issuer, audience: 'authenticated' };
    let payload: JWTPayload;
    try {
      const symmetric = decodeProtectedHeader(token).alg === 'HS256';
      if (symmetric && !this.secret) throw new Error('HS256 is not enabled');
      payload = symmetric
        ? (await jwtVerify(token, this.secret!, { ...options, algorithms: ['HS256'] })).payload
        : (await jwtVerify(token, this.jwks, { ...options, algorithms: ['ES256', 'RS256', 'EdDSA'] })).payload;
    } catch {
      throw new AppError(401, 'UNAUTHORIZED', 'Your session has expired. Sign in again');
    }
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
    if (!payload.sub || !email || payload.role !== 'authenticated' || payload.is_anonymous === true) throw new AppError(401, 'UNAUTHORIZED', 'This account cannot be used here');
    const name = (payload.user_metadata as { display_name?: unknown } | undefined)?.display_name;
    return { sub: payload.sub, email, displayName: (typeof name === 'string' && name.trim() ? name.trim() : email.split('@')[0]!).slice(0, 80) };
  }
}
