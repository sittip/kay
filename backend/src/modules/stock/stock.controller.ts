// File: backend/src/modules/stock/stock.controller.ts
// Stock-in, stock-out, stock documents (+ attachments) and inventory queries.
import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Post, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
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
import { StorageModule } from '../storage/storage.service';
import {
  AvailabilityDto,
  AvailabilityQueryDto,
  InventoryBalanceDto,
  InventoryBalancesQueryDto,
  LedgerEntryDto,
  LedgerQueryDto,
} from './dto/inventory.dto';
import {
  AttachmentDto,
  AttachmentUploadRequestDto,
  AttachmentUploadTicketDto,
  ConfirmAttachmentDto,
  CreateStockInDto,
  CreateStockOutDto,
  ListStockTransactionsQueryDto,
  RequesterDto,
  RequesterQueryDto,
  StockTransactionDetailDto,
  StockTransactionDto,
} from './dto/stock-document.dto';
import { InventoryService } from './inventory.service';
import { StockAttachmentsService } from './stock-attachments.service';
import { CreateResult, StockDocumentsService } from './stock-documents.service';
import { StockEngine } from './stock-engine.service';
import { StockSupport } from './stock-support.service';
import { StockCountsService } from './stock-counts.service';
import { AdjustmentsController, ReturnsController, StockCountsController, StockReversalController, TransfersController } from './stock-movements.controller';
import { StockMovementsService } from './stock-movements.service';
import { StockReversalService } from './stock-reversal.service';
import { IDEMPOTENCY_HEADER, requireIdempotencyKey } from './idempotency';

function respond(res: Response, result: CreateResult): StockTransactionDetailDto {
  if (result.replayed) {
    res.status(200);
    res.setHeader('Idempotent-Replay', 'true');
  }
  return result.document;
}

@ApiTags('Stock In')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('stock-in')
export class StockInController {
  constructor(private readonly documents: StockDocumentsService) {}

  @Post()
  @RequirePermissions('stock.in.create')
  @ApiOperation({
    summary: 'Receive goods into slots (posted immediately)',
    description:
      'Creates and posts a STOCK_IN document (IN-YYYY-NNNNNN). Serialized products need one serial number per unit and create IN_STOCK assets. ' +
      'Balances use the moving weighted average per product per slot.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: StockTransactionDetailDto, description: 'Posted (200 with Idempotent-Replay: true when replayed)' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_SERIAL / SLOT_CAPACITY_EXCEEDED / IDEMPOTENCY_KEY_REUSED / WAREHOUSE_INACTIVE / LOCATION_INACTIVE' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'DOCUMENT_DATE_OUT_OF_RANGE / INACTIVE_REFERENCE' })
  async create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateStockInDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockTransactionDetailDto> {
    return respond(res, await this.documents.createStockIn(actor, dto, requireIdempotencyKey(key)));
  }
}

@ApiTags('Stock Out')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED / SELF_SERVICE_ONLY / SELF_SERVICE_DISABLED' })
@Controller('stock-out')
export class StockOutController {
  constructor(private readonly documents: StockDocumentsService) {}

  @Post()
  @RequireAnyPermission('stock.out.create', 'stock.out.self', 'asset.issue')
  @ApiOperation({
    summary: 'Issue goods to an employee (posted immediately)',
    description:
      'Creates and posts a STOCK_OUT document (OUT-YYYY-NNNNNN). Quantity lines name the slot to issue from; serialized lines name the asset, ' +
      'which becomes ASSIGNED to the requester. Stock can never go negative (409 INSUFFICIENT_STOCK with the shortages). ' +
      'Employees with stock.out.self may only issue to themselves.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: StockTransactionDetailDto, description: 'Posted (200 with Idempotent-Replay: true when replayed)' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'INSUFFICIENT_STOCK / ASSET_NOT_AVAILABLE / IDEMPOTENCY_KEY_REUSED / WAREHOUSE_INACTIVE' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'DOCUMENT_DATE_OUT_OF_RANGE / INACTIVE_REFERENCE' })
  async create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateStockOutDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockTransactionDetailDto> {
    return respond(res, await this.documents.createStockOut(actor, dto, requireIdempotencyKey(key)));
  }

  @Get('requesters')
  @RequireAnyPermission('stock.out.create', 'asset.issue')
  @ApiOperation({ summary: 'Active employees to issue to (requester picker; at most 20 matches)' })
  @ApiOkResponse({ type: RequesterDto, isArray: true })
  requesters(@Query() query: RequesterQueryDto): Promise<RequesterDto[]> {
    return this.documents.requesters(query.search);
  }
}

const DOCUMENT_READERS = [
  'inventory.read',
  'stock.in.create',
  'stock.out.create',
  'stock.out.self',
  'stock.transfer.create',
  'stock.return.create',
  'stock.adjust.create',
  'stock.reverse',
  'stock.count.post',
  'asset.issue',
] as const;

@ApiTags('Stock Documents')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('stock-transactions')
export class StockTransactionsController {
  constructor(
    private readonly documents: StockDocumentsService,
    private readonly attachments: StockAttachmentsService,
  ) {}

  @Get()
  @RequireAnyPermission(...DOCUMENT_READERS)
  @ApiOperation({ summary: 'Stock documents: those of the warehouses I can view, plus the ones I created or requested' })
  @ApiPageResponse(StockTransactionDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListStockTransactionsQueryDto): Promise<Page<StockTransactionDto>> {
    return this.documents.list(user, query);
  }

  @Get(':id')
  @RequireAnyPermission(...DOCUMENT_READERS)
  @ApiOperation({ summary: 'Document with lines and attachments (also used by the print view)' })
  @ApiOkResponse({ type: StockTransactionDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<StockTransactionDetailDto> {
    return this.documents.findOne(user, id);
  }

  @Get(':id/attachments')
  @RequireAnyPermission(...DOCUMENT_READERS)
  @ApiOperation({ summary: 'Attachments with short-lived download URLs' })
  @ApiOkResponse({ type: AttachmentDto, isArray: true })
  async listAttachments(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<AttachmentDto[]> {
    const doc = await this.documents.requireDocument(user, id, false);
    return this.attachments.listFor(doc.id);
  }

  @Post(':id/attachments/upload-url')
  @HttpCode(200)
  @RequireAnyPermission(...DOCUMENT_READERS)
  @ApiOperation({ summary: 'Signed upload URL for a new attachment (PDF, image, xlsx, docx; max 20 MB)' })
  @ApiOkResponse({ type: AttachmentUploadTicketDto })
  async requestUpload(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: AttachmentUploadRequestDto): Promise<AttachmentUploadTicketDto> {
    const doc = await this.documents.requireDocument(user, id, true);
    return this.attachments.requestUpload(doc, dto);
  }

  @Post(':id/attachments')
  @RequireAnyPermission(...DOCUMENT_READERS)
  @ApiOperation({ summary: 'Confirm an uploaded file (size, real type and checksum are verified)' })
  @ApiCreatedResponse({ type: AttachmentDto })
  async confirmAttachment(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: ConfirmAttachmentDto): Promise<AttachmentDto> {
    const doc = await this.documents.requireDocument(user, id, true);
    return this.attachments.confirm(user, doc, dto);
  }

  @Delete(':id/attachments/:attachmentId')
  @HttpCode(204)
  @RequireAnyPermission(...DOCUMENT_READERS)
  @ApiOperation({ summary: 'Remove an attachment (soft delete, kept for audit)' })
  @ApiNoContentResponse()
  async removeAttachment(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @UuidParam('attachmentId') attachmentId: string): Promise<void> {
    const doc = await this.documents.requireDocument(user, id, true);
    await this.attachments.remove(user, doc, attachmentId);
  }
}

@ApiTags('Inventory')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('balances')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Balances per product per slot in the warehouses I can view' })
  @ApiPageResponse(InventoryBalanceDto)
  balances(@CurrentUser() user: AuthUser, @Query() query: InventoryBalancesQueryDto): Promise<Page<InventoryBalanceDto>> {
    return this.inventory.balances(user, query);
  }

  @Get('availability')
  @RequireAnyPermission('inventory.read', 'repair.parts.issue') // a technician picks the slot of a spare part
  @ApiOperation({ summary: 'What can be issued: slots with stock and IN_STOCK assets of a product in a warehouse (inventory.read or repair.parts.issue)' })
  @ApiOkResponse({ type: AvailabilityDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  availability(@CurrentUser() user: AuthUser, @Query() query: AvailabilityQueryDto): Promise<AvailabilityDto> {
    return this.inventory.availability(user, query);
  }

  @Get('ledger')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Stock ledger (append-only), newest first' })
  @ApiPageResponse(LedgerEntryDto)
  ledger(@CurrentUser() user: AuthUser, @Query() query: LedgerQueryDto): Promise<Page<LedgerEntryDto>> {
    return this.inventory.ledger(user, query);
  }
}

@Module({
  imports: [StorageModule],
  controllers: [
    StockInController,
    StockOutController,
    StockTransactionsController,
    StockReversalController,
    TransfersController,
    ReturnsController,
    AdjustmentsController,
    StockCountsController,
    InventoryController,
  ],
  providers: [
    StockEngine,
    StockSupport,
    StockDocumentsService,
    StockMovementsService,
    StockReversalService,
    StockCountsService,
    StockAttachmentsService,
    InventoryService,
  ],
  exports: [StockEngine, StockSupport, StockDocumentsService, StockMovementsService, StockAttachmentsService],
})
export class StockModule {}
