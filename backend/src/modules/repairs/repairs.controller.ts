// File: backend/src/modules/repairs/repairs.controller.ts
// Repair Management API (V3-C): report, workflow, logs, photos, stats and technicians.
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
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { NotificationsModule } from '../notifications/notifications.module';
import { AttachmentDto, AttachmentUploadRequestDto, AttachmentUploadTicketDto, ConfirmAttachmentDto } from '../stock/dto/stock-document.dto';
import { IDEMPOTENCY_HEADER, requireIdempotencyKey } from '../stock/idempotency';
import { StockAttachmentsService } from '../stock/stock-attachments.service';
import { StockModule } from '../stock/stock.controller';
import {
  AssignRepairDto,
  CancelRepairDto,
  CompleteRepairDto,
  CreateRepairDto,
  CreateRepairLogDto,
  IssuePartsDto,
  ListRepairsQueryDto,
  ReceiveRepairDto,
  RepairDetailDto,
  RepairDto,
  RepairPartsResultDto,
  RepairRemarkDto,
  ReturnPartsDto,
  RepairStatsDto,
  RepairStatsQueryDto,
  StartRepairDto,
  TechnicianDto,
  TechnicianQueryDto,
} from './dto/repair.dto';
import { RepairsService } from './repairs.service';

/** Anyone who takes part in repairs: reporters see their own requests, staff the requests of their warehouses. */
const REPAIR_USERS = ['repair.request', 'repair.read', 'repair.manage', 'repair.assign', 'repair.close'] as const;

function replayable<T>(res: Response, out: { result: T; replayed: boolean }): T {
  if (out.replayed) {
    res.status(200);
    res.setHeader('Idempotent-Replay', 'true');
  }
  return out.result;
}

@ApiTags('Repairs')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('repairs')
export class RepairsController {
  constructor(
    private readonly repairs: RepairsService,
    private readonly attachments: StockAttachmentsService,
  ) {}

  @Get()
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Repair requests: of the warehouses I can view (repair.read), reported by me or assigned to me' })
  @ApiPageResponse(RepairDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListRepairsQueryDto): Promise<Page<RepairDto>> {
    return this.repairs.list(user, query);
  }

  @Get('stats')
  @RequirePermissions('repair.read')
  @ApiOperation({ summary: 'Repair dashboard: counts per status, overdue, average duration, most repaired assets (same scope as the list)' })
  @ApiOkResponse({ type: RepairStatsDto })
  stats(@CurrentUser() user: AuthUser, @Query() query: RepairStatsQueryDto): Promise<RepairStatsDto> {
    return this.repairs.stats(user, query.warehouseId);
  }

  @Get('technicians')
  @RequireAnyPermission('repair.assign', 'repair.manage')
  @ApiOperation({ summary: 'Active users who can repair (repair.manage), with their active workload' })
  @ApiOkResponse({ type: [TechnicianDto] })
  technicians(@Query() query: TechnicianQueryDto): Promise<TechnicianDto[]> {
    return this.repairs.technicians(query.search, query.warehouseId);
  }

  @Post()
  @RequirePermissions('repair.request')
  @ApiOperation({ summary: 'Report a broken asset: REP-YYYY-######, asset -> REPAIR_REQUESTED; employees only for assets they hold' })
  @ApiCreatedResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_ALREADY_OPEN / INVALID_ASSET_TRANSITION' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateRepairDto, @Res({ passthrough: true }) res: Response): Promise<RepairDetailDto> {
    return withEtag(res, await this.repairs.create(user, dto));
  }

  @Get(':id')
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Repair request with status history, logs (parts) and the actions I may take' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<RepairDetailDto> {
    return withEtag(res, await this.repairs.findOne(user, id));
  }

  @Post(':id/receive')
  @HttpCode(200)
  @RequireAnyPermission('repair.manage', 'repair.assign')
  @ApiOperation({ summary: 'Receive: REPAIR_REQUESTED -> RECEIVED (technician defaults to me)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  receive(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: ReceiveRepairDto): Promise<RepairDetailDto> {
    return this.repairs.receive(user, id, dto);
  }

  @Post(':id/assign')
  @HttpCode(200)
  @RequirePermissions('repair.assign')
  @ApiOperation({ summary: 'Assign a technician to an active request (notifies the technician)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  assign(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: AssignRepairDto): Promise<RepairDetailDto> {
    return this.repairs.assign(user, id, dto);
  }

  @Post(':id/diagnose')
  @HttpCode(200)
  @RequirePermissions('repair.manage')
  @ApiOperation({ summary: 'Diagnose: RECEIVED -> DIAGNOSING (asset UNDER_REPAIR; optional step before start)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  diagnose(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: RepairRemarkDto): Promise<RepairDetailDto> {
    return this.repairs.diagnose(user, id, dto);
  }

  @Post(':id/parts')
  @RequireAnyPermission('stock.out.create', 'repair.parts.issue')
  @ApiOperation({
    summary: 'Issue spare parts (business rule 12): posts a STOCK_OUT linked to the repair (lot FIFO or chosen lot)',
    description:
      'Quantity-tracked products only, issued to the assigned technician (else the caller). With repair.parts.issue (no stock.out.create) ' +
      'only the assigned technician may issue. Stock is cut in the same transaction; ' +
      'it can never go negative. The request must be RECEIVED, DIAGNOSING, UNDER_REPAIR or WAITING_PARTS.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: RepairPartsResultDto, description: 'Posted (200 with Idempotent-Replay: true when replayed)' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS / INSUFFICIENT_STOCK / IDEMPOTENCY_KEY_REUSED' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'INACTIVE_REFERENCE' })
  async issueParts(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: IssuePartsDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RepairPartsResultDto> {
    const out = await this.repairs.issueParts(user, id, dto, requireIdempotencyKey(key));
    return replayable(res, out);
  }

  @Post(':id/parts/return')
  @RequireAnyPermission('stock.return.create', 'repair.parts.issue')
  @ApiOperation({
    summary: 'Return unused spare parts: posts a RETURN of lines issued for this repair (condition GOOD)',
    description:
      'Lines reference the issued STOCK_OUT items (referenceItemId); one technician per document. Allowed in any status. ' +
      'With repair.parts.issue (no stock.return.create) technicians return only parts issued to themselves.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: RepairPartsResultDto, description: 'Posted (200 with Idempotent-Replay: true when replayed)' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'RETURN_EXCEEDS_ISSUED / IDEMPOTENCY_KEY_REUSED' })
  async returnParts(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: ReturnPartsDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RepairPartsResultDto> {
    const out = await this.repairs.returnParts(user, id, dto, requireIdempotencyKey(key));
    return replayable(res, out);
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermissions('repair.manage')
  @ApiOperation({ summary: 'Start / resume (In Progress): RECEIVED, DIAGNOSING or WAITING_PARTS -> UNDER_REPAIR (asset UNDER_REPAIR)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  start(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: StartRepairDto): Promise<RepairDetailDto> {
    return this.repairs.start(user, id, dto);
  }

  @Post(':id/wait-parts')
  @HttpCode(200)
  @RequirePermissions('repair.manage')
  @ApiOperation({ summary: 'Waiting for parts: DIAGNOSING or UNDER_REPAIR -> WAITING_PARTS (asset WAITING_PARTS)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  waitParts(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: RepairRemarkDto): Promise<RepairDetailDto> {
    return this.repairs.waitParts(user, id, dto);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermissions('repair.manage')
  @ApiOperation({ summary: 'Complete: REPAIRED -> COMPLETED (asset REPAIRED); NOT_REPAIRED -> UNREPAIRABLE (asset back to IN_STOCK / DAMAGED / ASSIGNED)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  complete(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: CompleteRepairDto): Promise<RepairDetailDto> {
    return this.repairs.complete(user, id, dto);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermissions('repair.close')
  @ApiOperation({ summary: 'Close a COMPLETED or UNREPAIRABLE request: asset back to IN_STOCK / DAMAGED (or ASSIGNED to its holder)' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  close(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: RepairRemarkDto): Promise<RepairDetailDto> {
    return this.repairs.close(user, id, dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Cancel an active request (staff, or the reporter before it is received): the asset goes back' })
  @ApiOkResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  cancel(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: CancelRepairDto): Promise<RepairDetailDto> {
    return this.repairs.cancel(user, id, dto);
  }

  @Post(':id/logs')
  @RequirePermissions('repair.manage')
  @ApiOperation({ summary: 'Add a repair log: findings, action taken, result, remarks and parts replaced (quantity only)' })
  @ApiCreatedResponse({ type: RepairDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'REPAIR_INVALID_STATUS' })
  addLog(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: CreateRepairLogDto): Promise<RepairDetailDto> {
    return this.repairs.addLog(user, id, dto);
  }

  @Get(':id/attachments')
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Photos and files of the request (tag BEFORE / AFTER) with short-lived download URLs' })
  @ApiOkResponse({ type: AttachmentDto, isArray: true })
  async listAttachments(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<AttachmentDto[]> {
    const owner = await this.repairs.attachmentOwner(user, id, false);
    return this.attachments.listFor(owner.id, owner.entityType);
  }

  @Post(':id/attachments/upload-url')
  @HttpCode(200)
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Signed upload URL for a photo or file (max 20 MB)' })
  @ApiOkResponse({ type: AttachmentUploadTicketDto })
  async requestUpload(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: AttachmentUploadRequestDto): Promise<AttachmentUploadTicketDto> {
    return this.attachments.requestUpload(await this.repairs.attachmentOwner(user, id, true), dto);
  }

  @Post(':id/attachments')
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Confirm an uploaded photo / file (size, real type and checksum are verified)' })
  @ApiCreatedResponse({ type: AttachmentDto })
  async confirmAttachment(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Body() dto: ConfirmAttachmentDto): Promise<AttachmentDto> {
    return this.attachments.confirm(user, await this.repairs.attachmentOwner(user, id, true), dto);
  }

  @Delete(':id/attachments/:attachmentId')
  @HttpCode(204)
  @RequireAnyPermission(...REPAIR_USERS)
  @ApiOperation({ summary: 'Remove a photo / file (soft delete, kept for audit)' })
  @ApiNoContentResponse()
  async removeAttachment(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @UuidParam('attachmentId') attachmentId: string): Promise<void> {
    await this.attachments.remove(user, await this.repairs.attachmentOwner(user, id, true), attachmentId);
  }
}

@Module({
  imports: [StockModule, NotificationsModule],
  controllers: [RepairsController],
  providers: [RepairsService],
  exports: [RepairsService],
})
export class RepairsModule {}
