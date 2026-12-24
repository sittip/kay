import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../common/errors.js';
import { PUBLIC, type AuthRequest } from '../../common/http.js';
import { UsersService } from '../users/users.service.js';
import { TokenVerifier } from './token-verifier.js';

/** Global: every endpoint needs a valid access token unless it is marked public. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly verifier: TokenVerifier, private readonly users: UsersService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new AppError(401, 'UNAUTHORIZED', 'Sign in to continue');
    const claims = await this.verifier.verify(token);
    await this.users.ensure(claims);
    req.user = { id: claims.sub, email: claims.email, displayName: claims.displayName, token };
    return true;
  }
}
