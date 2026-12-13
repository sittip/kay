// File: backend/src/modules/stock/dto/stock-movement.dto.ts
// Requests and responses of transfers, returns, adjustments and reversals (Phase 8).
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { EmptyToNull, Trim } from '../../../common/dto/transforms';
import { DECIMAL_PATTERN } from '../../products/dto/product.dto';
import { DateOnly, LotIdProperty, MAX_DOCUMENT_LINES, Quantity, toDecimalString } from './stock-document.dto';

export const ASSET_CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'DAMAGED', 'BROKEN'] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];

/** Reason codes a person may choose; COUNT_VARIANCE is reserved for stock count postings. */
export const ADJUSTMENT_REASON_CODES = ['DAMAGED', 'LOST', 'FOUND', 'DATA_CORRECTION', 'EXPIRED', 'OTHER'] as const;
export type AdjustmentReasonCode = (typeof ADJUSTMENT_REASON_CODES)[number];

const NonNegativeDecimal = (property: string) => [
  Transform(toDecimalString),
  IsString(),
  Matches(DECIMAL_PATTERN, { message: `${property} must be a non-negative number with at most 4 decimals` }),
];

function apply(decorators: PropertyDecorator[]): PropertyDecorator {
  return (target, key) => decorators.forEach((d) => d(target, key));
}

class DocumentHeaderFields {
  @ApiPropertyOptional({ type: String, format: 'date', description: 'Document date (Asia/Bangkok); default today. May be back-dated by stock.allow_backdate_days' })
  @IsOptional()
  @DateOnly()
  transactionDate?: string;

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
}

class LineRemarks {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(500)
  remarks?: string | null;
}

// ---------------------------------------------------------------------------------------------- transfer

export class TransferLineDto extends LineRemarks {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'QUANTITY products: the SLOT (of fromWarehouseId) to move from' })
  @IsOptional()
  @IsUUID()
  fromLocationId?: string;

  @ApiPropertyOptional({ example: '10', description: 'QUANTITY products: decimal string > 0 (SERIALIZED lines are always 1)' })
  @IsOptional()
  @Quantity()
  quantity?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'SERIALIZED products: the asset to move (IN_STOCK, DAMAGED or REPAIRED in fromWarehouseId; in repair only with overrideReason)' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @LotIdProperty()
  lotId?: string | null;

  @ApiProperty({ format: 'uuid', description: 'Active SLOT of toWarehouseId' })
  @IsUUID()
  toLocationId!: string;
}

export class CreateTransferDto extends DocumentHeaderFields {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  fromWarehouseId!: string;

  @ApiProperty({ format: 'uuid', description: 'Same as fromWarehouseId for a slot-to-slot move' })
  @IsUUID()
  toWarehouseId!: string;

  @ApiProperty({ type: [TransferLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => TransferLineDto)
  lines!: TransferLineDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'Required to move an asset that is being repaired (asset.override only); recorded in its history and the audit log',
  })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  overrideReason?: string | null;
}

// ------------------------------------------------------------------------------------------------ return

export class ReturnLineDto extends LineRemarks {
  @ApiProperty({ format: 'uuid', description: 'The issued line (of a POSTED STOCK_OUT of the requester) being returned' })
  @IsUUID()
  referenceItemId!: string;

  @ApiProperty({ format: 'uuid', description: 'Active SLOT of the return warehouse' })
  @IsUUID()
  toLocationId!: string;

  @ApiPropertyOptional({ example: '5', description: 'QUANTITY lines: decimal string > 0, at most what is still out. Serialized lines are 1' })
  @IsOptional()
  @Quantity()
  quantity?: string;

  @ApiProperty({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition', description: 'Inspected condition: the asset comes back IN_STOCK, or DAMAGED (cannot be issued) when DAMAGED / BROKEN' })
  @IsIn(ASSET_CONDITIONS)
  condition!: AssetCondition;
}

export class CreateReturnDto extends DocumentHeaderFields {
  @ApiProperty({ format: 'uuid', description: 'Warehouse the goods come back to' })
  @IsUUID()
  warehouseId!: string;

  @ApiProperty({ format: 'uuid', description: 'Employee returning the goods (the requester of the issues)' })
  @IsUUID()
  requesterId!: string;

  @ApiProperty({ type: [ReturnLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  lines!: ReturnLineDto[];
}

export class ReturnableQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Employee holding the items' })
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ maxLength: 100, description: 'Document no., SKU, product name, asset code or serial number' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class ReturnableItemDto {
  @ApiProperty({ format: 'uuid', description: 'Use as referenceItemId' }) itemId!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty() transactionNo!: string;
  @ApiProperty({ format: 'date' }) transactionDate!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ format: 'uuid' }) requesterId!: string;
  @ApiProperty() requesterName!: string;
  @ApiProperty({ nullable: true, type: String }) purpose!: string | null;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ enum: ['QUANTITY', 'SERIALIZED'] }) trackingType!: 'QUANTITY' | 'SERIALIZED';
  @ApiProperty() unitCode!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) assetId!: string | null;
  @ApiProperty({ nullable: true, type: String }) assetCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) serialNumber!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Slot it was issued from (suggested return slot)' }) fromLocationId!: string | null;
  @ApiProperty({ nullable: true, type: String }) fromLocationCode!: string | null;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
  @ApiProperty({ description: 'Decimal string' }) returnedQuantity!: string;
  @ApiProperty({ description: 'Decimal string: quantity - returnedQuantity' }) remainingQuantity!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) expectedReturnAt!: string | null;
}

// -------------------------------------------------------------------------------------------- adjustment

export class AdjustmentLineDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'QUANTITY: the SLOT to adjust. SERIALIZED found (newQuantity 1): the SLOT it is put into' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'SERIALIZED: the asset (newQuantity 0 = lost, 1 = found)' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'QUANTITY: the lot the difference is taken from / put into; default FIFO (decrease) or the OPENING lot (increase)' })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  lotId?: string | null;

  @ApiProperty({ example: '48', description: 'Quantity after the adjustment (decimal string >= 0)' })
  @apply(NonNegativeDecimal('newQuantity'))
  newQuantity!: string;

  @ApiPropertyOptional({ example: '50', description: 'QUANTITY: the balance the user saw; when it changed meanwhile the request is refused (409 BALANCE_CHANGED)' })
  @IsOptional()
  @apply(NonNegativeDecimal('expectedQuantity'))
  expectedQuantity?: string;

  @ApiProperty({ enum: ADJUSTMENT_REASON_CODES, enumName: 'AdjustmentReasonCode', description: 'Assets: LOST (newQuantity 0) or FOUND (newQuantity 1)' })
  @IsIn(ADJUSTMENT_REASON_CODES)
  reasonCode!: AdjustmentReasonCode;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class CreateAdjustmentDto extends DocumentHeaderFields {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiProperty({ type: [AdjustmentLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => AdjustmentLineDto)
  lines!: AdjustmentLineDto[];
}

// ---------------------------------------------------------------------------------------------- reversal

export class ReverseDocumentDto {
  @ApiProperty({ minLength: 3, maxLength: 500, example: 'บันทึกจำนวนผิด' })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({ type: String, format: 'date', description: 'Date of the reversal document; default today' })
  @IsOptional()
  @DateOnly()
  transactionDate?: string;
}
