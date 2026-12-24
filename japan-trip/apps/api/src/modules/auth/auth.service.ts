import type { ForgotPasswordInput, LoginInput, RegisterInput, ResetPasswordInput, ChangePasswordInput } from '@jtrip/validation';
import type { Session } from '@jtrip/shared-types';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG, type Config } from '../../config.js';
import { AppError, invalid } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { UsersService } from '../users/users.service.js';
import { TokenVerifier } from './token-verifier.js';

interface GoTrueSession { access_token: string; refresh_token: string; expires_at?: number; expires_in: number }
interface GoTrueError { error_code?: string; code?: string | number; msg?: string; message?: string; error_description?: string }
export interface SignedIn { session: Session; refreshToken: string }

/** Talks to Supabase Auth on the browser's behalf, so the refresh token never reaches JavaScript. */
@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');
  constructor(@Inject(CONFIG) private readonly config: Config, private readonly verifier: TokenVerifier, private readonly users: UsersService) {}

  /** null: Supabase sent a confirmation email (or the address is taken, which is not revealed). */
  async register(input: RegisterInput): Promise<SignedIn | null> {
    const r = await this.call<Partial<GoTrueSession>>(`signup?redirect_to=${encodeURIComponent(`${this.config.WEB_URL}/login`)}`, { email: input.email, password: input.password, data: { display_name: input.displayName } });
    return r.access_token ? this.signedIn(r as GoTrueSession) : null;
  }

  async login(input: LoginInput): Promise<SignedIn> {
    return this.signedIn(await this.call<GoTrueSession>('token?grant_type=password', input));
  }

  async refresh(refreshToken: string | undefined): Promise<SignedIn> {
    if (!refreshToken) throw new AppError(401, 'NO_SESSION', 'Sign in to continue');
    try {
      return await this.signedIn(await this.call<GoTrueSession>('token?grant_type=refresh_token', { refresh_token: refreshToken }));
    } catch (e) {
      if (e instanceof AppError && e.statusCode < 500 && e.statusCode !== 429) throw new AppError(401, 'NO_SESSION', 'Your session has ended. Sign in again');
      throw e;
    }
  }

  /** Ends this session at Supabase. An expired token has nothing left to revoke. */
  async logout(token: string | undefined): Promise<void> {
    if (token) await this.call('logout?scope=local', undefined, token).catch(() => undefined);
  }

  async forgotPassword({ email }: ForgotPasswordInput): Promise<void> {
    try {
      await this.call(`recover?redirect_to=${encodeURIComponent(`${this.config.WEB_URL}/reset-password`)}`, { email });
    } catch (e) {
      if (e instanceof AppError && e.statusCode === 429) throw e;
      this.log.warn(`Password recovery failed: ${(e as Error).message}`); // the answer must not reveal whether the account exists
    }
  }

  async resetPassword({ accessToken, password }: ResetPasswordInput): Promise<void> {
    await this.verifier.verify(accessToken).catch(() => Promise.reject(invalid('LINK_EXPIRED', 'This reset link has expired. Request a new one')));
    await this.call('user', { password }, accessToken, 'PUT');
  }

  async changePassword(user: AuthUser, { currentPassword, newPassword }: ChangePasswordInput): Promise<void> {
    const s = await this.call<GoTrueSession>('token?grant_type=password', { email: user.email, password: currentPassword }).catch((e) => {
      throw e instanceof AppError && e.code === 'INVALID_CREDENTIALS' ? invalid('WRONG_PASSWORD', 'The current password is not correct') : e;
    });
    try {
      await this.call('user', { password: newPassword }, s.access_token, 'PUT');
    } finally {
      await this.logout(s.access_token);
    }
  }

  private async signedIn(s: GoTrueSession): Promise<SignedIn> {
    const claims = await this.verifier.verify(s.access_token);
    await this.users.ensure(claims);
    const user = await this.users.profile(claims.sub);
    return { session: { accessToken: s.access_token, expiresAt: s.expires_at ?? Math.floor(Date.now() / 1000) + s.expires_in, user }, refreshToken: s.refresh_token };
  }

  private async call<T>(path: string, body?: unknown, token?: string, method = 'POST'): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.config.authUrl}/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', apikey: this.config.SUPABASE_PUBLISHABLE_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      this.log.error(`Supabase Auth unreachable: ${(e as Error).message}`);
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Sign-in is unavailable right now. Try again in a minute');
    }
    const data = (await res.json().catch(() => ({}))) as T & GoTrueError;
    if (res.ok) return data;
    throw this.translate(res.status, data);
  }

  private translate(status: number, e: GoTrueError): AppError {
    const code = e.error_code ?? String(e.code ?? '');
    switch (code) {
      case 'invalid_credentials':
        return new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is not correct');
      case 'email_not_confirmed':
        return new AppError(403, 'EMAIL_NOT_CONFIRMED', 'Confirm your email address first. Check your inbox');
      case 'user_already_exists':
      case 'email_exists':
        return new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead');
      case 'weak_password':
        return invalid('WEAK_PASSWORD', e.msg ?? 'Choose a stronger password');
      case 'same_password':
        return invalid('SAME_PASSWORD', 'Choose a password you have not used before');
      case 'signup_disabled':
        return new AppError(403, 'SIGNUP_DISABLED', 'New accounts are closed at the moment');
    }
    if (status === 429) return new AppError(429, 'TOO_MANY_REQUESTS', 'Too many attempts. Wait a minute and try again');
    if (status >= 500) {
      this.log.error(`Supabase Auth ${status}: ${JSON.stringify(e)}`);
      return new AppError(503, 'AUTH_UNAVAILABLE', 'Sign-in is unavailable right now. Try again in a minute');
    }
    return new AppError(400, 'AUTH_ERROR', e.msg ?? e.message ?? e.error_description ?? 'The request was not accepted');
  }
}
