// File: backend/src/modules/lots/lots.controller.ts
import { Body, Controller, Get, Headers, Module, Patch, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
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
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { ApiPageResponse, Page } from '../../common/dto/pagination.dto';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { ListLotsQueryDto, LotBalanceDto, LotBalancesQueryDto, LotDetailDto, LotDto, UpdateLotDto } from './dto/lot.dto';
import { LOT_EDIT_PERMISSION, LotsService } from './lots.service';

@ApiTags('Lots')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller()
export class LotsController {
  constructor(private readonly lots: LotsService) {}

  @Get('lots')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'List lots (search: lot no, SKU, product, receipt no, brand, model, supplier)' })
  @ApiPageResponse(LotDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListLotsQueryDto): Promise<Page<LotDto>> {
    return this.lots.list(user, query);
  }

  @Get('lots/:id')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Lot with where it is now; history: GET /inventory/ledger?lotId=, items: GET /assets?lotId=. Returns ETag' })
  @ApiOkResponse({ type: LotDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<LotDetailDto> {
    return withEtag(res, await this.lots.findOne(user, id));
  }

  @Patch('lots/:id')
  @RequirePermissions(LOT_EDIT_PERMISSION)
  @ApiOperation({ summary: 'Edit brand, model, specification, warranty, remarks (audited). Lot number, product and quantities never change' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'ETag from GET; 412 if the lot changed since' })
  @ApiOkResponse({ type: LotDetailDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateLotDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LotDetailDto> {
    return withEtag(res, await this.lots.update(user, id, dto, ifMatch));
  }

  @Get('inventory/lot-balances')
  @RequireAnyPermission('inventory.read', 'repair.parts.issue') // a technician picks the lot of a spare part
  @ApiOperation({ summary: 'Lots of a product with stock in a warehouse (or one slot), in FIFO issue order (inventory.read or repair.parts.issue)' })
  @ApiOkResponse({ type: [LotBalanceDto] })
  balances(@CurrentUser() user: AuthUser, @Query() query: LotBalancesQueryDto): Promise<LotBalanceDto[]> {
    return this.lots.balances(user, query);
  }
}

@Module({ controllers: [LotsController], providers: [LotsService] })
export class LotsModule {}
