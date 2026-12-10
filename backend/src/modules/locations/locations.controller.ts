// File: backend/src/modules/locations/locations.controller.ts
// Location tree endpoints. Warehouse-scoped routes live under /warehouses/:warehouseId/locations,
// single-location routes under /locations/:id. Warehouse access (view / operate) is checked by the service
// because the warehouse of /locations/:id is only known after loading it.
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
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { ApiPageResponse, Page } from '../../common/dto/pagination.dto';
import { SetActiveDto } from '../../common/dto/status.dto';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { WarehousesModule } from '../warehouses/warehouses.controller';
import {
  BulkCreateLocationsDto,
  BulkCreateResultDto,
  CreateLocationDto,
  ListLocationsQueryDto,
  LocationContentsDto,
  LocationContentsQueryDto,
  LocationDetailDto,
  LocationDto,
  LocationTreeNodeDto,
  LocationTreeQueryDto,
  LookupLocationQueryDto,
  UpdateLocationDto,
} from './dto/location.dto';
import { LocationsService } from './locations.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET; 412 if the record changed since' };

@ApiTags('Locations')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('warehouses/:warehouseId/locations')
export class WarehouseLocationsController {
  constructor(private readonly locations: LocationsService) {}

  @Get('tree')
  @RequirePermissions('warehouse.read')
  @ApiOperation({ summary: 'Location tree of a warehouse; quantities include descendants' })
  @ApiOkResponse({ type: LocationTreeNodeDto, isArray: true })
  tree(@CurrentUser() user: AuthUser, @UuidParam('warehouseId') warehouseId: string, @Query() query: LocationTreeQueryDto): Promise<LocationTreeNodeDto[]> {
    return this.locations.tree(user, warehouseId, query);
  }

  @Get()
  @RequirePermissions('warehouse.read')
  @ApiOperation({ summary: 'Flat, paged list of locations (search by full code / name, filter by level or subtree)' })
  @ApiPageResponse(LocationDto)
  list(@CurrentUser() user: AuthUser, @UuidParam('warehouseId') warehouseId: string, @Query() query: ListLocationsQueryDto): Promise<Page<LocationDto>> {
    return this.locations.list(user, warehouseId, query);
  }

  @Post()
  @RequirePermissions('location.manage')
  @ApiOperation({ summary: 'Create a location; its level follows the parent (none → ZONE, ZONE → RACK, RACK → SHELF, SHELF → SLOT)' })
  @ApiCreatedResponse({ type: LocationDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE, WAREHOUSE_INACTIVE, LOCATION_PARENT_INACTIVE' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'LOCATION_LEVEL_FULL' })
  async create(
    @CurrentUser() actor: AuthUser,
    @UuidParam('warehouseId') warehouseId: string,
    @Body() dto: CreateLocationDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LocationDetailDto> {
    return withEtag(res, await this.locations.create(actor, warehouseId, dto));
  }

  @Post('bulk')
  @RequirePermissions('location.manage')
  @ApiOperation({ summary: 'Create a grid of locations (e.g. racks A–D × shelves 1–5 × slots 01–10); existing ones are kept' })
  @ApiCreatedResponse({ type: BulkCreateResultDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'LOCATION_BULK_TOO_LARGE, LOCATION_LEVEL_FULL' })
  bulk(@CurrentUser() actor: AuthUser, @UuidParam('warehouseId') warehouseId: string, @Body() dto: BulkCreateLocationsDto): Promise<BulkCreateResultDto> {
    return this.locations.bulkCreate(actor, warehouseId, dto);
  }
}

@ApiTags('Locations')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('locations')
export class LocationsController {
  constructor(private readonly locations: LocationsService) {}

  // Declared before ':id' so "lookup" is not taken for an id.
  @Get('lookup')
  @RequirePermissions('warehouse.read')
  @ApiOperation({ summary: 'Find a location by scanned QR payload (LOC:<warehouse>:<full code>) or by full code + warehouseId' })
  @ApiOkResponse({ type: LocationDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async lookup(@CurrentUser() user: AuthUser, @Query() query: LookupLocationQueryDto, @Res({ passthrough: true }) res: Response): Promise<LocationDetailDto> {
    return withEtag(res, await this.locations.lookup(user, query));
  }

  @Get(':id')
  @RequirePermissions('warehouse.read')
  @ApiOperation({ summary: 'Location with ancestors and stock summary; returns ETag' })
  @ApiOkResponse({ type: LocationDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<LocationDetailDto> {
    return withEtag(res, await this.locations.findOne(user, id));
  }

  @Get(':id/contents')
  @RequirePermissions('warehouse.read', 'inventory.read')
  @ApiOperation({ summary: 'Stock lines and assets in the location (and below it unless includeChildren=false)' })
  @ApiOkResponse({ type: LocationContentsDto })
  contents(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Query() query: LocationContentsQueryDto): Promise<LocationContentsDto> {
    return this.locations.contents(user, id, query);
  }

  @Patch(':id')
  @RequirePermissions('location.manage')
  @ApiOperation({ summary: 'Update a location; a new code relabels the whole subtree (reprint its QR labels)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: LocationDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateLocationDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LocationDetailDto> {
    return withEtag(res, await this.locations.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('location.manage')
  @ApiOperation({ summary: 'Activate (needs an active parent) / deactivate with its subtree (refused while it holds stock or assets)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: LocationDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'LOCATION_HAS_STOCK, LOCATION_PARENT_INACTIVE, WAREHOUSE_INACTIVE' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LocationDetailDto> {
    return withEtag(res, await this.locations.setActive(actor, id, dto.isActive, ifMatch));
  }
}

@Module({
  imports: [WarehousesModule],
  controllers: [WarehouseLocationsController, LocationsController],
  providers: [LocationsService],
  exports: [LocationsService],
})
export class LocationsModule {}
