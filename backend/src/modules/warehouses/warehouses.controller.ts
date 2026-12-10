// File: backend/src/modules/warehouses/warehouses.controller.ts
// Read-only in Phase 3 (warehouse pickers for access management); CRUD and locations arrive in Phase 4.
import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { accessibleWarehouseIds, AuthUser, effectiveWarehouseFlags, hasPermission } from '../../common/auth/auth-user';
import { CurrentUser, RequireAnyPermission } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

export class WarehouseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'WH-BKK-HQ' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ example: 'BKK' }) branchCode!: string;
  @ApiProperty({ nullable: true, type: String }) branchName!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Effective for the caller' }) canOperate!: boolean;
  @ApiProperty({ description: 'Effective for the caller' }) canAdjust!: boolean;
}

export class ListWarehousesQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active warehouses' })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  includeInactive?: boolean;
}

@Injectable()
export class WarehousesService {
  constructor(private readonly db: DatabaseService) {}

  /** Warehouses visible to the caller. User administrators see all of them, to grant access. */
  async list(user: AuthUser, query: ListWarehousesQueryDto): Promise<WarehouseDto[]> {
    const ids = hasPermission(user, 'user.manage') ? 'ALL' : accessibleWarehouseIds(user, 'view');
    if (ids !== 'ALL' && ids.length === 0) return [];
    const { rows } = await this.db.query<Omit<WarehouseDto, 'canOperate' | 'canAdjust'>>(
      `SELECT id, code, name, name_th AS "nameTh", branch_code AS "branchCode", branch_name AS "branchName", is_active AS "isActive"
         FROM warehouses
        WHERE ($1::boolean OR is_active)
          AND ($2::boolean OR id = ANY($3::uuid[]))
        ORDER BY code`,
      [query.includeInactive ?? false, ids === 'ALL', ids === 'ALL' ? [] : ids],
    );
    return rows.map((w) => {
      const flags = effectiveWarehouseFlags(user, w.id);
      return { ...w, canOperate: w.isActive && flags.canView && flags.canOperate, canAdjust: w.isActive && flags.canView && flags.canAdjust };
    });
  }
}

@ApiTags('Warehouses')
@ApiBearerAuth()
@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Get()
  @RequireAnyPermission('warehouse.read', 'user.manage')
  @ApiOperation({ summary: 'Warehouses the caller can see' })
  @ApiOkResponse({ type: WarehouseDto, isArray: true })
  list(@CurrentUser() user: AuthUser, @Query() query: ListWarehousesQueryDto): Promise<WarehouseDto[]> {
    return this.warehouses.list(user, query);
  }
}

@Module({ controllers: [WarehousesController], providers: [WarehousesService] })
export class WarehousesModule {}
