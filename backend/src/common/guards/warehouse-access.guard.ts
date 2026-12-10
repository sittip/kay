// File: backend/src/common/guards/warehouse-access.guard.ts
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { canAccessWarehouse } from '../auth/auth-user';
import { IS_PUBLIC_KEY, WAREHOUSE_ACCESS_KEY, WarehouseAccessRequirement } from '../decorators/auth.decorators';
import { AppException } from '../errors/app-exception';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Warehouse-level permission: checks @RequireWarehouseAccess against the user's warehouse scope/grants. */
@Injectable()
export class WarehouseAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    const requirement = this.reflector.getAllAndOverride<WarehouseAccessRequirement | undefined>(WAREHOUSE_ACCESS_KEY, targets);
    if (!requirement) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const user = req.user;
    if (!user) throw new AppException('UNAUTHENTICATED');

    const container = (req[requirement.source] ?? {}) as Record<string, unknown>;
    const warehouseId = container[requirement.key];
    if (typeof warehouseId !== 'string' || !UUID.test(warehouseId)) {
      throw new AppException('VALIDATION_ERROR', {
        details: [{ field: requirement.key, messages: [`${requirement.key} must be a UUID`] }],
      });
    }
    if (!canAccessWarehouse(user, warehouseId.toLowerCase(), requirement.level)) {
      throw new AppException('WAREHOUSE_ACCESS_DENIED', { details: { warehouseId, level: requirement.level } });
    }
    return true;
  }
}
