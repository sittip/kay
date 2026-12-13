// File: backend/src/modules/assets/assets.controller.ts
// Assets (list / lookup / detail / timeline / repair history / edit / retire / dispose).
import { Body, Controller, Get, Headers, HttpCode, Module, Patch, Post, Query, Res } from '@nestjs/common';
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
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import { RepairSummaryDto } from '../repairs/dto/repair.dto';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { ApiPageResponse, Page } from '../../common/dto/pagination.dto';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { IDEMPOTENCY_HEADER, requireIdempotencyKey } from '../stock/idempotency';
import { StockModule } from '../stock/stock.controller';
import { AssetLifecycleService } from './asset-lifecycle.service';
import { AssetsService } from './assets.service';
import {
  AssetAssignmentDto,
  AssetDetailDto,
  AssetDto,
  AssetHistoryDto,
  AssetLookupQueryDto,
  AssetStatsDto,
  DisposeAssetDto,
  DisposeResultDto,
  HistoryQueryDto,
  ListAssetsQueryDto,
  RetireAssetDto,
  UpdateAssetDto,
} from './dto/asset.dto';

const ASSET_READERS = ['asset.read', 'asset.read.own'] as const;
const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET /assets/:id; 412 if the asset changed since' };

@ApiTags('Assets')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('assets')
export class AssetsController {
  constructor(
    private readonly assets: AssetsService,
    private readonly lifecycle: AssetLifecycleService,
  ) {}

  @Get()
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Assets in the warehouses I can view (asset.read) and assets I hold (asset.read.own)' })
  @ApiPageResponse(AssetDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListAssetsQueryDto): Promise<Page<AssetDto>> {
    return this.assets.list(user, query);
  }

  @Get('stats')
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Counts per status, warranty alerts, open repairs and overdue returns (same scope as the list)' })
  @ApiQuery({ name: 'warehouseId', required: false, type: String, format: 'uuid' })
  @ApiOkResponse({ type: AssetStatsDto })
  stats(@CurrentUser() user: AuthUser, @Query('warehouseId') warehouseId?: string): Promise<AssetStatsDto> {
    return this.assets.stats(user, warehouseId && /^[0-9a-f-]{36}$/i.test(warehouseId) ? warehouseId : undefined);
  }

  @Get('lookup')
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Find assets by scanned QR (AST:<code>), asset code, barcode or serial number (max 10)' })
  @ApiOkResponse({ type: [AssetDto] })
  lookup(@CurrentUser() user: AuthUser, @Query() query: AssetLookupQueryDto): Promise<AssetDto[]> {
    return this.assets.lookup(user, query.code);
  }

  @Get(':id')
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Asset detail: current holder / location, active repair request, disposal and allowed actions' })
  @ApiOkResponse({ type: AssetDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<AssetDetailDto> {
    return withEtag(res, await this.assets.findOne(user, id));
  }

  @Patch(':id')
  @RequirePermissions('asset.manage')
  @ApiHeader(IF_MATCH)
  @ApiOperation({ summary: 'Edit barcode, purchase date, warranty, notes and condition (status and location change only through documents and repairs)' })
  @ApiOkResponse({ type: AssetDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_BARCODE / INVALID_ASSET_TRANSITION (disposed)' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateAssetDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AssetDetailDto> {
    return withEtag(res, await this.lifecycle.update(user, id, dto, ifMatch));
  }

  @Get(':id/history')
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Timeline of the asset (asset_history), newest first' })
  @ApiOkResponse({ type: [AssetHistoryDto] })
  history(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Query() query: HistoryQueryDto): Promise<AssetHistoryDto[]> {
    return this.assets.history(user, id, query.limit);
  }

  @Get(':id/assignments')
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Who held the asset and when (issue / return documents)' })
  @ApiOkResponse({ type: [AssetAssignmentDto] })
  assignments(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<AssetAssignmentDto[]> {
    return this.assets.assignments(user, id);
  }

  @Get(':id/repairs')
  @RequireAnyPermission(...ASSET_READERS)
  @ApiOperation({ summary: 'Every repair request of the asset (REP-YYYY-######), newest first' })
  @ApiOkResponse({ type: [RepairSummaryDto] })
  repairs(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<RepairSummaryDto[]> {
    return this.assets.assetRepairs(user, id);
  }

  @Post(':id/retire')
  @RequirePermissions('asset.dispose')
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Retire (lost / unrepairable / obsolete): IN_STOCK or DAMAGED -> RETIRED with an ADJUSTMENT OUT document' })
  @ApiCreatedResponse({ type: DisposeResultDto, description: '201 created; 200 + Idempotent-Replay: true when replayed' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'INVALID_ASSET_TRANSITION / IDEMPOTENCY_KEY_REUSED' })
  async retire(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: RetireAssetDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DisposeResultDto> {
    const outcome = await this.lifecycle.retire(user, id, dto, requireIdempotencyKey(key));
    if (outcome.replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replay', 'true');
    }
    return outcome.result;
  }

  @Post(':id/dispose')
  @RequirePermissions('asset.dispose')
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Dispose: IN_STOCK or DAMAGED -> DISPOSED with an ADJUSTMENT OUT document (ADJ-YYYY-######), or RETIRED -> DISPOSED' })
  @ApiCreatedResponse({ type: DisposeResultDto, description: '201 created; 200 + Idempotent-Replay: true when replayed' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'INVALID_ASSET_TRANSITION / IDEMPOTENCY_KEY_REUSED' })
  async dispose(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: DisposeAssetDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DisposeResultDto> {
    const outcome = await this.lifecycle.dispose(user, id, dto, requireIdempotencyKey(key));
    if (outcome.replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replay', 'true');
    }
    return outcome.result;
  }
}

@Module({
  imports: [StockModule],
  controllers: [AssetsController],
  providers: [AssetsService, AssetLifecycleService],
})
export class AssetsModule {}
