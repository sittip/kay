// File: backend/src/common/decorators/auth.decorators.ts
import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser, WarehouseAccessLevel } from '../auth/auth-user';
import type { Permission } from '../authz/permissions';

export const IS_PUBLIC_KEY = 'iams:isPublic';
export const PERMISSIONS_KEY = 'iams:permissions';
export const WAREHOUSE_ACCESS_KEY = 'iams:warehouseAccess';

/** Skips authentication (health checks, docs). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export interface PermissionRequirement {
  mode: 'all' | 'any';
  permissions: Permission[];
}

/** The user must hold ALL listed permissions. */
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata<string, PermissionRequirement>(PERMISSIONS_KEY, { mode: 'all', permissions });

/** The user must hold AT LEAST ONE of the listed permissions. */
export const RequireAnyPermission = (...permissions: Permission[]) =>
  SetMetadata<string, PermissionRequirement>(PERMISSIONS_KEY, { mode: 'any', permissions });

export interface WarehouseAccessRequirement {
  level: WarehouseAccessLevel;
  /** Where the warehouse id is read from. */
  source: 'params' | 'query' | 'body';
  key: string;
}

/**
 * Requires access to the warehouse whose id is in the request, e.g.
 *   @RequireWarehouseAccess('operate', 'body', 'warehouseId')
 * Endpoints touching several warehouses (transfers) also check in the service layer.
 */
export const RequireWarehouseAccess = (level: WarehouseAccessLevel, source: WarehouseAccessRequirement['source'] = 'params', key = 'warehouseId') =>
  SetMetadata<string, WarehouseAccessRequirement>(WAREHOUSE_ACCESS_KEY, { level, source, key });

/** Injects the authenticated user (set by JwtAuthGuard). */
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.user) throw new Error('CurrentUser used on a route without authentication');
  return req.user;
});
