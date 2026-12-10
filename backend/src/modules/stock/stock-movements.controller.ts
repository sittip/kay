// File: backend/src/modules/stock/stock-movements.controller.ts
// Transfers, returns, adjustments, reversals and stock counts (Phase 8).
import { Body, Controller, Get, Headers, HttpCode, Patch, Post, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { ApiPageResponse, Page } from '../../common/dto/pagination.dto';
import { UuidParam } from '../../common/pipes/uuid-param';
import {
  CancelStockCountDto,
  CreateStockCountDto,
  ListStockCountsQueryDto,
  PostStockCountResultDto,
  ScanCountDto,
  StockCountDetailDto,
  StockCountDto,
  StockCountItemDto,
  StockCountItemsQueryDto,
  UpdateCountItemsDto,
} from './dto/stock-count.dto';
import { StockTransactionDetailDto } from './dto/stock-document.dto';
import { CreateAdjustmentDto, CreateReturnDto, CreateTransferDto, ReturnableItemDto, ReturnableQueryDto, ReverseDocumentDto } from './dto/stock-movement.dto';
import { IDEMPOTENCY_HEADER, requireIdempotencyKey } from './idempotency';
import { StockCountsService } from './stock-counts.service';
import { CreateResult } from './stock-documents.service';
import { StockMovementsService } from './stock-movements.service';
import { StockReversalService } from './stock-reversal.service';

function respond(res: Response, result: CreateResult): StockTransactionDetailDto {
  if (result.replayed) {
    res.status(200);
    res.setHeader('Idempotent-Replay', 'true');
  }
  return result.document;
}

const POSTED = { type: StockTransactionDetailDto, description: 'Posted (200 with Idempotent-Replay: true when replayed)' };

@ApiTags('Transfers')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED (operate access to both warehouses)' })
@Controller('transfers')
export class TransfersController {
  constructor(private readonly movements: StockMovementsService) {}

  @Post()
  @RequirePermissions('stock.transfer.create')
  @ApiOperation({
    summary: 'Move stock slot -> slot or warehouse -> warehouse (posted immediately, all or nothing)',
    description:
      'Creates and posts a TRANSFER document (TRF-YYYYMM-NNNNN): one ledger OUT at the source and one IN at the destination per line, ' +
      'the destination valued at the average cost that left the source. Assets (IN_STOCK / DAMAGED) move with their line. ' +
      'If any line fails nothing is posted.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse(POSTED)
  @ApiConflictResponse({ type: ApiErrorDto, description: 'INSUFFICIENT_STOCK / ASSET_NOT_AVAILABLE / SLOT_CAPACITY_EXCEEDED / IDEMPOTENCY_KEY_REUSED / WAREHOUSE_INACTIVE / LOCATION_INACTIVE' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'DOCUMENT_DATE_OUT_OF_RANGE' })
  async create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateTransferDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockTransactionDetailDto> {
    return respond(res, await this.movements.createTransfer(actor, dto, requireIdempotencyKey(key)));
  }
}

@ApiTags('Returns')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('returns')
export class ReturnsController {
  constructor(private readonly movements: StockMovementsService) {}

  @Get('returnable')
  @RequirePermissions('stock.return.create')
  @ApiOperation({ summary: 'Issued lines not fully returned yet (of the issue warehouses I can view; at most 200)' })
  @ApiOkResponse({ type: ReturnableItemDto, isArray: true })
  returnable(@CurrentUser() user: AuthUser, @Query() query: ReturnableQueryDto): Promise<ReturnableItemDto[]> {
    return this.movements.returnable(user, query);
  }

  @Post()
  @RequirePermissions('stock.return.create')
  @ApiOperation({
    summary: 'Receive issued goods back (posted immediately)',
    description:
      'Creates and posts a RETURN document (RTN-YYYYMM-NNNNN) linked line by line to the issue. Valued at the cost of the issue line. ' +
      'Returning more than is still out: 409 RETURN_EXCEEDS_ISSUED. Assets go back IN_STOCK (or DAMAGED for DAMAGED / BROKEN) and their assignment is closed.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse(POSTED)
  @ApiConflictResponse({ type: ApiErrorDto, description: 'RETURN_EXCEEDS_ISSUED / ASSET_NOT_RETURNABLE / SLOT_CAPACITY_EXCEEDED / IDEMPOTENCY_KEY_REUSED / LOCATION_INACTIVE' })
  async create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateReturnDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockTransactionDetailDto> {
    return respond(res, await this.movements.createReturn(actor, dto, requireIdempotencyKey(key)));
  }
}

@ApiTags('Adjustments')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED (needs adjust access)' })
@Controller('adjustments')
export class AdjustmentsController {
  constructor(private readonly movements: StockMovementsService) {}

  @Post()
  @RequirePermissions('stock.adjust.create')
  @ApiOperation({
    summary: 'Set the quantity of a slot / write off a lost asset / bring back a found one (posted immediately)',
    description:
      'Creates and posts an ADJUSTMENT document (ADJ-YYYYMM-NNNNN). Each line gives the quantity after the adjustment; the server reads the ' +
      'balance under lock and posts the difference, keeping before / after / reason in stock_adjustments. Asset lines: newQuantity 0 + LOST ' +
      '(asset becomes LOST) or 1 + FOUND (a LOST asset is put back into a slot).',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse(POSTED)
  @ApiConflictResponse({ type: ApiErrorDto, description: 'BALANCE_CHANGED / ASSET_NOT_AVAILABLE / INSUFFICIENT_STOCK / IDEMPOTENCY_KEY_REUSED / LOCATION_INACTIVE' })
  async create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateAdjustmentDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockTransactionDetailDto> {
    return respond(res, await this.movements.createAdjustment(actor, dto, requireIdempotencyKey(key)));
  }
}

@ApiTags('Stock Documents')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED (adjust access to every warehouse of the document)' })
@Controller('stock-transactions')
export class StockReversalController {
  constructor(private readonly reversal: StockReversalService) {}

  @Post(':id/reverse')
  @RequirePermissions('stock.reverse')
  @ApiOperation({
    summary: 'Cancel a POSTED document with a reversal document (REV-YYYYMM-NNNNN)',
    description:
      'Every line is moved back; the original becomes REVERSED. Refused with 409 ALREADY_REVERSED (second reversal), ' +
      'REVERSAL_NOT_ALLOWED (details.reason: IS_REVERSAL, NOT_POSTED, HAS_RETURNS, ASSET_MOVED, ASSET_STATE, ASSET_DISPOSED) or ' +
      'INSUFFICIENT_STOCK (received stock already issued).',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: StockTransactionDetailDto, description: 'The reversal document (200 with Idempotent-Replay: true when replayed)' })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'ALREADY_REVERSED / REVERSAL_NOT_ALLOWED / INSUFFICIENT_STOCK / LOCATION_INACTIVE / IDEMPOTENCY_KEY_REUSED' })
  async reverse(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: ReverseDocumentDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockTransactionDetailDto> {
    return respond(res, await this.reversal.reverse(actor, id, dto, requireIdempotencyKey(key)));
  }
}

const COUNT_READERS = ['stock.count.manage', 'stock.count.post', 'inventory.read'] as const;

@ApiTags('Stock Counts')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@ApiNotFoundResponse({ type: ApiErrorDto })
@Controller('stock-counts')
export class StockCountsController {
  constructor(private readonly counts: StockCountsService) {}

  @Get()
  @RequireAnyPermission(...COUNT_READERS)
  @ApiOperation({ summary: 'Stock counts of the warehouses I can view' })
  @ApiPageResponse(StockCountDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListStockCountsQueryDto): Promise<Page<StockCountDto>> {
    return this.counts.list(user, query);
  }

  @Post()
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Plan a count of a warehouse or of one location subtree (DRAFT, CNT-YYYYMM-NNNNN)' })
  @ApiCreatedResponse({ type: StockCountDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'COUNT_SCOPE_BUSY (an open count overlaps) / WAREHOUSE_INACTIVE / LOCATION_INACTIVE' })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateStockCountDto): Promise<StockCountDetailDto> {
    return this.counts.create(actor, dto);
  }

  @Get(':id')
  @RequireAnyPermission(...COUNT_READERS)
  @ApiOperation({ summary: 'Count with progress summary and the actions I may take' })
  @ApiOkResponse({ type: StockCountDetailDto })
  findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<StockCountDetailDto> {
    return this.counts.findOne(user, id);
  }

  @Get(':id/items')
  @RequireAnyPermission(...COUNT_READERS)
  @ApiOperation({ summary: 'Count lines (book quantities and variances are hidden while a blind count is open)' })
  @ApiPageResponse(StockCountItemDto)
  items(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Query() query: StockCountItemsQueryDto): Promise<Page<StockCountItemDto>> {
    return this.counts.items(user, id, query);
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Snapshot the book quantities and start counting (DRAFT -> IN_PROGRESS)' })
  @ApiOkResponse({ type: StockCountDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'COUNT_INVALID_STATUS' })
  start(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string): Promise<StockCountDetailDto> {
    return this.counts.start(actor, id);
  }

  @Patch(':id/items')
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Record counted quantities (bulk; null clears a line). The book quantity is taken at the same moment' })
  @ApiOkResponse({ type: StockCountItemDto, isArray: true })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'COUNT_INVALID_STATUS' })
  record(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string, @Body() dto: UpdateCountItemsDto): Promise<StockCountItemDto[]> {
    return this.counts.record(actor, id, dto);
  }

  @Post(':id/items/scan')
  @HttpCode(200)
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Scan-to-count: slot + asset label / serial (counted 1) or product barcode / SKU (adds the quantity)' })
  @ApiOkResponse({ type: StockCountItemDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'COUNT_INVALID_STATUS' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'COUNT_ITEM_NOT_IN_SCOPE (details.reason: LOCATION_OUTSIDE_SCOPE, ASSET_IN_OTHER_SLOT, ASSET_NOT_IN_COUNT)' })
  scan(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string, @Body() dto: ScanCountDto): Promise<StockCountItemDto> {
    return this.counts.scan(actor, id, dto);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Finish counting (every line counted) -> COMPLETED; variances become visible' })
  @ApiOkResponse({ type: StockCountDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'COUNT_INCOMPLETE / COUNT_INVALID_STATUS' })
  complete(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string): Promise<StockCountDetailDto> {
    return this.counts.complete(actor, id);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Recount: COMPLETED -> IN_PROGRESS' })
  @ApiOkResponse({ type: StockCountDetailDto })
  reopen(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string): Promise<StockCountDetailDto> {
    return this.counts.reopen(actor, id);
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermissions('stock.count.post')
  @ApiOperation({
    summary: 'Post the variances as a COUNT_ADJUSTMENT document (CNA-YYYYMM-NNNNN) -> POSTED',
    description: 'Adjustment per line = counted - book quantity at counting time, applied to the current balance (never below zero).',
  })
  @ApiOkResponse({ type: PostStockCountResultDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'COUNT_INVALID_STATUS' })
  post(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string): Promise<PostStockCountResultDto> {
    return this.counts.post(actor, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('stock.count.manage')
  @ApiOperation({ summary: 'Cancel an open count (no stock changes)' })
  @ApiOkResponse({ type: StockCountDetailDto })
  cancel(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string, @Body() dto: CancelStockCountDto): Promise<StockCountDetailDto> {
    return this.counts.cancel(actor, id, dto.reason);
  }
}
