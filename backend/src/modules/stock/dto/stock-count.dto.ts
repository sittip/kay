// File: backend/src/modules/stock/dto/stock-count.dto.ts
// Requests and responses of the stock count API (Phase 8).
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { DECIMAL_PATTERN } from '../../products/dto/product.dto';
import { Quantity, toDecimalString } from './stock-document.dto';
import { ASSET_CONDITIONS, type AssetCondition } from './stock-movement.dto';

export const STOCK_COUNT_STATUSES = ['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'POSTED', 'CANCELLED'] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];
export const MAX_COUNT_UPDATES = 500;

export class CreateStockCountDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Count only this location and everything below it (default: the whole warehouse)' })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  scopeLocationId?: string | null;

  @ApiPropertyOptional({ default: false, description: 'Blind count: counters do not see the book quantities' })
  @IsOptional()
  @IsBoolean()
  isBlind?: boolean;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  remarks?: string | null;
}

export class ListStockCountsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ enum: STOCK_COUNT_STATUSES, enumName: 'StockCountStatus' })
  @IsOptional()
  @IsIn(STOCK_COUNT_STATUSES)
  status?: StockCountStatus;

  @ApiPropertyOptional({ type: Boolean, description: 'Only counts that are not POSTED / CANCELLED' })
  @IsOptional()
  @QueryBoolean()
  open?: boolean;
}

export class StockCountItemsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Lines of this slot (or below this location)' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @QueryBoolean()
  uncounted?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Counted lines whose count differs from the book quantity (hidden on blind counts until completed)' })
  @IsOptional()
  @QueryBoolean()
  hasVariance?: boolean;
}

export class CountUpdateDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  itemId!: string;

  @ApiProperty({ type: String, nullable: true, example: '12', description: 'Counted quantity (decimal string >= 0); null clears the count. Assets: 0 or 1' })
  @Transform(toDecimalString)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(DECIMAL_PATTERN, { message: 'countedQty must be a non-negative number with at most 4 decimals' })
  countedQty!: string | null;

  @ApiPropertyOptional({
    enum: ASSET_CONDITIONS,
    nullable: true,
    description: 'Asset lines counted 1 (found): the condition seen; applied when the count is posted. Omitted / null: condition unchanged',
  })
  @IsOptional()
  @IsIn(ASSET_CONDITIONS)
  condition?: AssetCondition | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(500)
  remarks?: string | null;
}

export class UpdateCountItemsDto {
  @ApiProperty({ type: [CountUpdateDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_COUNT_UPDATES)
  @ValidateNested({ each: true })
  @Type(() => CountUpdateDto)
  items!: CountUpdateDto[];
}

export class ScanCountDto {
  @ApiProperty({ format: 'uuid', description: 'The SLOT being counted (scanned location label)' })
  @IsUUID()
  locationId!: string;

  @ApiProperty({ maxLength: 120, example: 'AST:AST-000012', description: 'Asset QR / asset code / serial number, or product barcode / SKU' })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  code!: string;

  @ApiPropertyOptional({ example: '1', description: 'Quantity products: how many were found (added to the line, default 1)' })
  @IsOptional()
  @Quantity()
  quantity?: string;

  @ApiPropertyOptional({ enum: ['ADD', 'SET'], default: 'ADD', description: 'ADD to the counted quantity, or SET it' })
  @IsOptional()
  @IsIn(['ADD', 'SET'])
  mode?: 'ADD' | 'SET';

  @ApiPropertyOptional({ enum: ASSET_CONDITIONS, description: 'Assets only: the condition seen (applied when the count is posted); omitted: unchanged' })
  @IsOptional()
  @IsIn(ASSET_CONDITIONS)
  condition?: AssetCondition;
}

export class CancelStockCountDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

// --------------------------------------------------------------------------------------------- responses

export class StockCountSummaryDto {
  @ApiProperty() totalLines!: number;
  @ApiProperty() countedLines!: number;
  @ApiProperty({ description: 'Counted lines with a variance (null on a blind count until it is completed)', nullable: true, type: Number })
  varianceLines!: number | null;
}

export class StockCountDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'CNT-202612-00001' }) countNo!: string;
  @ApiProperty({ enum: STOCK_COUNT_STATUSES, enumName: 'StockCountStatus' }) status!: StockCountStatus;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) scopeLocationId!: string | null;
  @ApiProperty({ nullable: true, type: String }) scopeLocationCode!: string | null;
  @ApiProperty() isBlind!: boolean;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) snapshotAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) completedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) postedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) adjustmentTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) adjustmentTransactionNo!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() createdByName!: string;
  @ApiProperty({ nullable: true, type: String }) completedByName!: string | null;
  @ApiProperty({ nullable: true, type: String }) postedByName!: string | null;
  @ApiProperty({ type: StockCountSummaryDto }) summary!: StockCountSummaryDto;
}

export class StockCountActionsDto {
  @ApiProperty() start!: boolean;
  @ApiProperty() count!: boolean;
  @ApiProperty() complete!: boolean;
  @ApiProperty() reopen!: boolean;
  @ApiProperty() post!: boolean;
  @ApiProperty() cancel!: boolean;
  @ApiProperty({ description: 'Book quantities and variances are visible to the caller' }) seeBook!: boolean;
}

export class StockCountDetailDto extends StockCountDto {
  @ApiProperty({ type: StockCountActionsDto }) actions!: StockCountActionsDto;
}

export class StockCountItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty() unitCode!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) assetId!: string | null;
  @ApiProperty({ nullable: true, type: String }) assetCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) serialNumber!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Snapshot quantity at start (null when hidden)' }) systemQty!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Book quantity when the line was counted (null when hidden / not counted)' }) bookQty!: string | null;
  @ApiProperty({ nullable: true, type: String }) countedQty!: string | null;
  @ApiProperty({ enum: ASSET_CONDITIONS, nullable: true, description: 'Asset lines: the condition recorded by the counter (null: unchanged / not an asset)' })
  countedCondition!: AssetCondition | null;
  @ApiProperty({ enum: ASSET_CONDITIONS, nullable: true, description: 'Asset lines: the condition in the register now' })
  assetCondition!: AssetCondition | null;
  @ApiProperty({ nullable: true, type: String, description: 'countedQty - bookQty (null when hidden / not counted)' }) varianceQty!: string | null;
  @ApiProperty({ description: 'Found during the count, not in the snapshot' }) isUnexpected!: boolean;
  @ApiProperty({ nullable: true, type: String }) countedByName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) countedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
}

export class PostStockCountResultDto {
  @ApiProperty({ type: StockCountDetailDto }) count!: StockCountDetailDto;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) transactionNo!: string | null;
  @ApiProperty({ description: 'Lines adjusted' }) adjustedLines!: number;
  @ApiProperty({ description: 'Assets whose condition was changed to the one recorded in the count' }) conditionChanges!: number;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', properties: { itemId: { type: 'string' }, reason: { type: 'string' } } },
    description: 'Lines not adjusted because the stock / asset changed after it was counted (ASSET_MOVED, CLAMPED_TO_ZERO)',
  })
  notes!: { itemId: string; reason: string }[];
}
