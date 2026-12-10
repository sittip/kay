// File: backend/src/modules/warehouses/warehouses.controller.ts
import { Body, Controller, Get, Headers, Module, Patch, Post, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPreconditionFailedResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { SetActiveDto } from '../../common/dto/status.dto';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { CreateWarehouseDto, ListWarehousesQueryDto, UpdateWarehouseDto, WarehouseDto } from './dto/warehouse.dto';
import { WarehousesService } from './warehouses.service';

export { WarehouseDto } from './dto/warehouse.dto';
export { WarehousesService } from './warehouses.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET; 412 if the record changed since' };

@ApiTags('Warehouses')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Get()
  @RequireAnyPermission('warehouse.read', 'user.manage')
  @ApiOperation({ summary: 'Warehouses the caller can see (all of them for user / warehouse administrators)' })
  @ApiOkResponse({ type: WarehouseDto, isArray: true })
  list(@CurrentUser() user: AuthUser, @Query() query: ListWarehousesQueryDto): Promise<WarehouseDto[]> {
    return this.warehouses.list(user, query);
  }

  @Get(':id')
  @RequireAnyPermission('warehouse.read', 'warehouse.manage')
  @ApiOperation({ summary: 'Warehouse with stock summary; returns ETag (requires view access to it)' })
  @ApiOkResponse({ type: WarehouseDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<WarehouseDto> {
    return withEtag(res, await this.warehouses.findOne(user, id));
  }

  @Post()
  @RequirePermissions('warehouse.manage')
  @ApiOperation({ summary: 'Create a warehouse' })
  @ApiCreatedResponse({ type: WarehouseDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateWarehouseDto, @Res({ passthrough: true }) res: Response): Promise<WarehouseDto> {
    return withEtag(res, await this.warehouses.create(actor, dto));
  }

  @Patch(':id')
  @RequirePermissions('warehouse.manage')
  @ApiOperation({ summary: 'Update a warehouse (the code cannot change)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: WarehouseDto })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateWarehouseDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WarehouseDto> {
    return withEtag(res, await this.warehouses.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('warehouse.manage')
  @ApiOperation({ summary: 'Activate / deactivate (refused while it holds stock or in-stock assets)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: WarehouseDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'WAREHOUSE_HAS_STOCK' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WarehouseDto> {
    return withEtag(res, await this.warehouses.setActive(actor, id, dto.isActive, ifMatch));
  }
}

@Module({ controllers: [WarehousesController], providers: [WarehousesService], exports: [WarehousesService] })
export class WarehousesModule {}
