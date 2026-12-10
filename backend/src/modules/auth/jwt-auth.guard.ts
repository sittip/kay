// File: backend/src/modules/auth/jwt-auth.guard.ts
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RequestContext } from '../../common/context/request-context';
import { IS_PUBLIC_KEY } from '../../common/decorators/auth.decorators';
import { AppException } from '../../common/errors/app-exception';
import { AuthService } from './auth.service';

const BEARER = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/;

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = BEARER.exec(header.trim());
  return match ? match[1] : null;
}

/** Global guard: every route requires a valid Supabase access token unless marked @Public(). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest<Request>();
    const token = extractBearerToken(req.headers.authorization);
    if (!token) throw new AppException('UNAUTHENTICATED');
    const user = await this.auth.authenticate(token);
    req.user = user;
    RequestContext.setUser(user);
    return true;
  }
}
