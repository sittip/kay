// File: backend/src/modules/stock/dto/stock-document.dto.ts
// Requests and responses of the stock documents API (stock-in, stock-out, document list / detail, attachments).
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { DECIMAL_PATTERN, TRANSACTION_TYPES } from '../../products/dto/product.dto';

export const MAX_DOCUMENT_LINES = 200;
export const MAX_SERIALS_PER_LINE = 500;
export const DOCUMENT_TYPES = TRANSACTION_TYPES;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export const DOCUMENT_STATUSES = ['DRAFT', 'POSTED', 'REVERSED', 'CANCELLED'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export const ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
export type AttachmentMimeType = (typeof ATTACHMENT_MIME_TYPES)[number];

/** Idempotency-Key header: client-generated, 8-100 visible characters (a UUID is recommended). */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

export const toDecimalString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : value;

/** Required positive NUMERIC(18,4) as a string. */
export const Quantity = () =>
  applyDecorators(
    Transform(toDecimalString),
    IsString(),
    Matches(DECIMAL_PATTERN, { message: '$property must be a number with at most 4 decimals' }),
    Matches(/[1-9]/, { message: '$property must be greater than 0' }),
  );

export const DateOnly = () => applyDecorators(IsISO8601({ strict: true }), Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '$property must be YYYY-MM-DD' }));

/** Optional lot to move (QUANTITY lines); without it the engine takes the oldest lots first (FIFO). */
export const LotIdProperty = () =>
  applyDecorators(
    ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'QUANTITY lines: the lot to take; default FIFO (oldest lots first, split when needed)' }),
    IsOptional(),
    EmptyToNull(),
    IsUUID(),
  );

const OptionalText = (max: number) => applyDecorators(IsOptional(), EmptyToNull(), IsString(), MaxLength(max));

// ---------------------------------------------------------------------------------------------- requests

export class StockInLineDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiProperty({ format: 'uuid', description: 'Active SLOT in the document warehouse' })
  @IsUUID()
  toLocationId!: string;

  @ApiProperty({ example: '10', description: 'Decimal string > 0; whole numbers unless the unit allows decimals' })
  @Quantity()
  quantity!: string;

  @ApiPropertyOptional({ type: [String], description: 'SERIALIZED products: exactly `quantity` unique serial numbers' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SERIALS_PER_LINE)
  @Transform(({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v.trim() : v)) : value))
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(100, { each: true })
  serialNumbers?: string[];

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true, description: 'Warranty start of the lot (SERIALIZED: of its items; default the receipt date)' })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  warrantyStart?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true, description: 'Warranty end of the lot (SERIALIZED: of its items; default: receipt date + product warranty months)' })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  warrantyEnd?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 60, description: 'Lot number; default "<receipt no>-<line>". Unique per product' })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @Matches(/^\S(.*\S)?$/, { message: '$property must not start or end with spaces' })
  @MaxLength(60)
  lotNo?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, description: 'Lot brand (default: the product brand)' })
  @OptionalText(100)
  brand?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, description: 'Lot model (default: the product model)' })
  @OptionalText(100)
  model?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @OptionalText(1000)
  specification?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(500)
  remarks?: string | null;
}

export class CreateStockInDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ type: String, format: 'date', description: 'Document date (Asia/Bangkok); default today. May be back-dated by stock.allow_backdate_days' })
  @IsOptional()
  @DateOnly()
  transactionDate?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  supplierId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, description: 'PO / invoice / delivery note no.' })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  referenceDocNo?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  remarks?: string | null;

  @ApiProperty({ type: [StockInLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => StockInLineDto)
  lines!: StockInLineDto[];
}

export class StockOutLineDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'QUANTITY products: the SLOT to issue from' })
  @IsOptional()
  @IsUUID()
  fromLocationId?: string;

  @ApiPropertyOptional({ example: '2', description: 'QUANTITY products: decimal string > 0 (SERIALIZED lines are always 1)' })
  @IsOptional()
  @Quantity()
  quantity?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'SERIALIZED products: the IN_STOCK asset to hand over (DAMAGED assets cannot be issued: 409 ASSET_NOT_AVAILABLE)' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @LotIdProperty()
  lotId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true, description: 'SERIALIZED: expected return date' })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  expectedReturnAt?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(500)
  remarks?: string | null;
}

export class CreateStockOutDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ type: String, format: 'date', description: 'Document date (Asia/Bangkok); default today' })
  @IsOptional()
  @DateOnly()
  transactionDate?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'Employee receiving the items; default: the caller' })
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: "Default: the requester's department" })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  departmentId?: string | null;

  @ApiProperty({ maxLength: 500, example: 'ใช้งานโครงการ ERP' })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  purpose!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  referenceDocNo?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  remarks?: string | null;

  @ApiProperty({ type: [StockOutLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => StockOutLineDto)
  lines!: StockOutLineDto[];
}

export class ListStockTransactionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DOCUMENT_TYPES, enumName: 'TransactionType' })
  @IsOptional()
  @IsIn(DOCUMENT_TYPES)
  type?: DocumentType;

  @ApiPropertyOptional({ enum: DOCUMENT_STATUSES, enumName: 'TransactionStatus' })
  @IsOptional()
  @IsIn(DOCUMENT_STATUSES)
  status?: DocumentStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Documents with a line for this product' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @DateOnly()
  dateFrom?: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @DateOnly()
  dateTo?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'Only documents I created or requested' })
  @IsOptional()
  @QueryBoolean()
  mine?: boolean;
}

export class AttachmentUploadRequestDto {
  @ApiProperty({ maxLength: 200, example: 'invoice-0012.pdf' })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName!: string;

  @ApiProperty({ enum: ATTACHMENT_MIME_TYPES })
  @IsIn(ATTACHMENT_MIME_TYPES)
  mimeType!: AttachmentMimeType;

  @ApiProperty({ example: 120000, description: 'Size in bytes (checked again after upload)' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20971520)
  sizeBytes!: number;
}

export class AttachmentUploadTicketDto {
  @ApiProperty() uploadUrl!: string;
  @ApiProperty({ example: 'STOCK_TRANSACTION/<id>/<uuid>.pdf' }) storagePath!: string;
  @ApiProperty() bucket!: string;
  @ApiProperty({ enum: ATTACHMENT_MIME_TYPES }) mimeType!: AttachmentMimeType;
}

export class ConfirmAttachmentDto {
  @ApiProperty()
  @IsString()
  @MaxLength(300)
  storagePath!: string;

  @ApiProperty({ maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 300 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(300)
  description?: string | null;

  @ApiPropertyOptional({ enum: ['BEFORE', 'AFTER'], nullable: true, description: 'Repair photos: before / after the repair' })
  @IsOptional()
  @EmptyToNull()
  @IsIn(['BEFORE', 'AFTER'])
  tag?: 'BEFORE' | 'AFTER' | null;
}

export class RequesterQueryDto {
  @ApiPropertyOptional({ maxLength: 100, description: 'Name, Thai name, employee code or e-mail' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;
}

// --------------------------------------------------------------------------------------------- responses

export class RequesterDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ nullable: true, type: String }) fullNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String }) employeeCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) departmentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentName!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentNameTh!: string | null;
}

export class AttachmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty({ enum: ATTACHMENT_MIME_TYPES }) mimeType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty() checksumSha256!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ nullable: true, enum: ['BEFORE', 'AFTER'] }) tag!: 'BEFORE' | 'AFTER' | null;
  @ApiProperty({ format: 'date-time' }) uploadedAt!: string;
  @ApiProperty({ format: 'uuid' }) uploadedById!: string;
  @ApiProperty() uploadedByName!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Short-lived download URL (null when storage is not configured)' }) downloadUrl!: string | null;
}

export class StockTransactionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'IN-2026-000012' }) transactionNo!: string;
  @ApiProperty({ enum: DOCUMENT_TYPES, enumName: 'TransactionType' }) type!: DocumentType;
  @ApiProperty({ enum: DOCUMENT_STATUSES, enumName: 'TransactionStatus' }) status!: DocumentStatus;
  @ApiProperty({ format: 'date' }) transactionDate!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ nullable: true, type: String }) warehouseNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'TRANSFER: destination warehouse' }) toWarehouseId!: string | null;
  @ApiProperty({ nullable: true, type: String }) toWarehouseCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) toWarehouseName!: string | null;
  @ApiProperty({ nullable: true, type: String }) toWarehouseNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'RETURN: the issue document' }) referenceTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) referenceTransactionNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'REVERSAL: the reversed document' }) reversalOfId!: string | null;
  @ApiProperty({ nullable: true, type: String }) reversalOfNo!: string | null;
  @ApiProperty({ nullable: true, type: String }) reversalReason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'REVERSED documents: their reversal' }) reversedById!: string | null;
  @ApiProperty({ nullable: true, type: String }) reversedByNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) supplierId!: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierName!: string | null;
  @ApiProperty({ nullable: true, type: String }) referenceDocNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) requesterId!: string | null;
  @ApiProperty({ nullable: true, type: String }) requesterName!: string | null;
  @ApiProperty({ nullable: true, type: String }) requesterEmployeeCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) departmentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) issuedById!: string | null;
  @ApiProperty({ nullable: true, type: String }) issuedByName!: string | null;
  @ApiProperty({ nullable: true, type: String }) purpose!: string | null;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
  @ApiProperty({ description: 'Decimal string' }) totalQuantity!: string;
  @ApiProperty() lineCount!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) postedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) postedByName!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'uuid' }) createdById!: string;
  @ApiProperty() createdByName!: string;
}

export class StockTransactionItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() lineNo!: number;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ enum: ['QUANTITY', 'SERIALIZED'] }) trackingType!: 'QUANTITY' | 'SERIALIZED';
  @ApiProperty() unitCode!: string;
  @ApiProperty({ nullable: true, type: String }) unitName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) assetId!: string | null;
  @ApiProperty({ nullable: true, type: String }) assetCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) serialNumber!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) fromLocationId!: string | null;
  @ApiProperty({ nullable: true, type: String }) fromLocationCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) toLocationId!: string | null;
  @ApiProperty({ nullable: true, type: String }) toLocationCode!: string | null;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Lot moved by this line (null for lines posted before lots existed)' }) lotId!: string | null;
  @ApiProperty({ nullable: true, type: String }) lotNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) expectedReturnAt!: string | null;
  @ApiProperty({ nullable: true, enum: ['NEW', 'GOOD', 'FAIR', 'DAMAGED', 'BROKEN'], enumName: 'AssetCondition', description: 'RETURN: inspected condition' })
  condition!: 'NEW' | 'GOOD' | 'FAIR' | 'DAMAGED' | 'BROKEN' | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'RETURN: the issued line' }) referenceItemId!: string | null;
  @ApiProperty({ description: 'STOCK_OUT: quantity returned so far (decimal string)' }) returnedQuantity!: string;
  @ApiProperty({ nullable: true, type: String, description: 'ADJUSTMENT / COUNT_ADJUSTMENT: reason code' }) reasonCode!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'ADJUSTMENT / COUNT_ADJUSTMENT: quantity before (decimal string)' }) qtyBefore!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'ADJUSTMENT / COUNT_ADJUSTMENT: quantity after (decimal string)' }) qtyAfter!: string | null;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
}

export class StockWarningDto {
  @ApiProperty({ example: 'SLOT_CAPACITY_EXCEEDED' }) code!: string;
  @ApiProperty({ type: [Number], description: 'Request line indexes (0-based)' }) lines!: number[];
  @ApiProperty() message!: string;
}

export class StockTransactionDetailDto extends StockTransactionDto {
  @ApiProperty({ type: [StockTransactionItemDto] }) items!: StockTransactionItemDto[];
  @ApiProperty({ type: [AttachmentDto] }) attachments!: AttachmentDto[];
  @ApiProperty({ description: 'Caller may add / remove attachments' }) canManageAttachments!: boolean;
  @ApiProperty({ description: 'Caller may reverse this document (stock.reverse + adjust access; POSTED, not a reversal)' }) canReverse!: boolean;
  @ApiProperty({ type: [StockWarningDto], description: 'Only on the create response (e.g. capacity exceeded in WARN mode)' })
  warnings!: StockWarningDto[];
}
