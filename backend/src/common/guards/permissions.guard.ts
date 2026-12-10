// File: backend/src/common/guards/permissions.guard.ts
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { hasAllPermissions, hasAnyPermission } from '../auth/auth-user';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY, PermissionRequirement } from '../decorators/auth.decorators';
import { AppException } from '../errors/app-exception';

/** Role-based access control: checks @RequirePermissions / @RequireAnyPermission metadata. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    const requirement = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(PERMISSIONS_KEY, targets);
    if (!requirement || requirement.permissions.length === 0) return true;

    const user = context.switchToHttp().getRequest<Request>().user;
    if (!user) throw new AppException('UNAUTHENTICATED');
    const ok =
      requirement.mode === 'all'
        ? hasAllPermissions(user, requirement.permissions)
        : hasAnyPermission(user, requirement.permissions);
    if (!ok) {
      throw new AppException('FORBIDDEN', { details: { required: requirement.permissions, mode: requirement.mode } });
    }
    return true;
  }
}
