import { changePasswordSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, type ChangePasswordInput, type ForgotPasswordInput, type LoginInput, type RegisterInput, type ResetPasswordInput } from '@jtrip/validation';
import type { Session } from '@jtrip/shared-types';
import { Controller, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { CONFIG, type Config } from '../../config.js';
import { Doc, PerMinute, User, ZBody, type AuthUser } from '../../common/http.js';
import { AuthService, type SignedIn } from './auth.service.js';

const COOKIE = 'jtrip_refresh';
const readCookie = (req: Request) => req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === COOKIE)?.[1];
const limit = { default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE ?? 10), ttl: 60_000 } };

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, @Inject(CONFIG) private readonly config: Config) {}

  @Post('register')
  @Throttle(limit)
  @Doc('Create an account', { status: 201, public: true, returns: 'A session, or { session: null } when the email has to be confirmed first' })
  async register(@ZBody(registerSchema) body: RegisterInput, @Res({ passthrough: true }) res: Response): Promise<{ session: Session | null }> {
    const r = await this.auth.register(body);
    return { session: r && this.start(res, r) };
  }

  @Post('login')
  @Throttle(limit)
  @Doc('Sign in with email and password', { public: true, description: 'Returns a short-lived access token. The refresh token is set as an HttpOnly cookie.' })
  async login(@ZBody(loginSchema) body: LoginInput, @Res({ passthrough: true }) res: Response): Promise<Session> {
    return this.start(res, await this.auth.login(body));
  }

  @Post('refresh')
  @PerMinute(60)
  @Doc('Exchange the refresh cookie for a new access token', { public: true })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Session> {
    try {
      return this.start(res, await this.auth.refresh(readCookie(req)));
    } catch (e) {
      if ((e as { code?: string }).code === 'NO_SESSION') res.clearCookie(COOKIE, this.cookie());
      throw e;
    }
  }

  @Post('logout')
  @Doc('Sign out of this device', { status: 204, public: true })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]);
    res.clearCookie(COOKIE, this.cookie());
  }

  @Post('forgot-password')
  @Throttle(limit)
  @Doc('Email a password reset link', { status: 204, public: true, description: 'Answers the same whether or not the account exists.' })
  forgot(@ZBody(forgotPasswordSchema) body: ForgotPasswordInput): Promise<void> {
    return this.auth.forgotPassword(body);
  }

  @Post('reset-password')
  @Throttle(limit)
  @Doc('Set a new password with the token from the reset link', { status: 204, public: true })
  reset(@ZBody(resetPasswordSchema) body: ResetPasswordInput): Promise<void> {
    return this.auth.resetPassword(body);
  }

  @Post('change-password')
  @Throttle(limit)
  @Doc('Change the password of the signed-in user', { status: 204 })
  change(@User() user: AuthUser, @ZBody(changePasswordSchema) body: ChangePasswordInput): Promise<void> {
    return this.auth.changePassword(user, body);
  }

  private start(res: Response, s: SignedIn): Session {
    res.cookie(COOKIE, s.refreshToken, { ...this.cookie(), maxAge: 30 * 864e5 });
    return s.session;
  }
  /** SameSite=Strict keeps other sites from using the cookie; the path keeps it off every other request. */
  private cookie(): CookieOptions {
    return { httpOnly: true, secure: this.config.WEB_URL.startsWith('https:'), sameSite: 'strict', path: '/api/auth' };
  }
}
