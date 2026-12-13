// File: backend/src/modules/assets/dto/asset.dto.ts
// Requests and responses of the assets API (repair requests: repairs/dto/repair.dto.ts).
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { ITEM_TYPES, type ItemType } from '../../categories/dto/category.dto';
import { DECIMAL_PATTERN } from '../../products/dto/product.dto';
import {
  ASSET_CONDITIONS,
  ASSET_EVENT_TYPES,
  ASSET_STATUSES,
  DISPOSAL_METHODS,
  ASSET_RETIREMENT_CODES,
  RETIREMENT_CODES,
  WARRANTY_STATES,
  type AssetCondition,
  type AssetEventType,
  type AssetStatus,
  type DisposalMethod,
  type AssetRetirementCode,
  type RetirementCode,
  type WarrantyState,
} from '../asset-rules';
import { RepairSummaryDto } from '../../repairs/dto/repair.dto';

const toDecimalString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : value;

const DateOnly = () => applyDecorators(IsISO8601({ strict: true }), Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '$property must be YYYY-MM-DD' }));

const Reason = () => applyDecorators(Trim(), IsString(), MinLength(3), MaxLength(500));

// ---------------------------------------------------------------------------------------------- queries

export const ASSET_SORTS = ['assetCode', 'serialNumber', 'status', 'warrantyEnd', 'purchaseDate', 'updatedAt', 'sku'] as const;

export class ListAssetsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ASSET_STATUSES, enumName: 'AssetStatus' })
  @IsOptional()
  @IsIn(ASSET_STATUSES)
  status?: AssetStatus;

  @ApiPropertyOptional({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition' })
  @IsOptional()
  @IsIn(ASSET_CONDITIONS)
  condition?: AssetCondition;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Category and its sub-categories' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: ITEM_TYPES, enumName: 'ItemType' })
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: ItemType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'A location: assets in it and everything below it' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Current holder (ASSIGNED assets)' })
  @IsOptional()
  @IsUUID()
  holderId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Department of the current holder' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Assets received in one lot' })
  @IsOptional()
  @IsUUID()
  lotId?: string;

  @ApiPropertyOptional({ enum: WARRANTY_STATES, enumName: 'WarrantyState', description: 'EXPIRING = ends within the alert window (setting asset.warranty_alert_days)' })
  @IsOptional()
  @IsIn(WARRANTY_STATES)
  warranty?: WarrantyState;

  @ApiPropertyOptional({ type: Boolean, description: 'Only assets I currently hold' })
  @IsOptional()
  @QueryBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Include RETIRED and DISPOSED assets when no status is given (default false)' })
  @IsOptional()
  @QueryBoolean()
  includeInactive?: boolean;
}

export class AssetLookupQueryDto {
  @ApiProperty({ description: 'Scanned QR (AST:<code>), asset code, serial number or barcode', example: 'AST:AST-000101' })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  code!: string;
}

// --------------------------------------------------------------------------------------------- requests

export class UpdateAssetDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100 })
  @IsOptional()
  @Trim()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  barcode?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  purchaseDate?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  warrantyStart?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  warrantyEnd?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @ApiPropertyOptional({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition', description: 'Physical condition (status changes only through documents and repairs)' })
  @IsOptional()
  @IsIn(ASSET_CONDITIONS)
  condition?: AssetCondition;
}

export class RetireAssetDto {
  @ApiProperty({ enum: RETIREMENT_CODES, enumName: 'RetirementCode', description: 'LOST, UNREPAIRABLE, OBSOLETE or OTHER' })
  @IsIn(RETIREMENT_CODES)
  code!: RetirementCode;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Reason()
  reason!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @Trim()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class DisposeAssetDto {
  @ApiProperty({ enum: DISPOSAL_METHODS, enumName: 'DisposalMethod' })
  @IsIn(DISPOSAL_METHODS)
  method!: DisposalMethod;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Reason()
  reason!: string;
}

// -------------------------------------------------------------------------------------------- responses

export class AssetDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'AST-000101' }) assetCode!: string;
  @ApiProperty({ example: 'AST:AST-000101' }) qrCode!: string;
  @ApiProperty() serialNumber!: string;
  @ApiProperty({ nullable: true, type: String }) barcode!: string | null;
  @ApiProperty({ enum: ASSET_STATUSES, enumName: 'AssetStatus' }) status!: AssetStatus;
  @ApiProperty({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition' }) condition!: AssetCondition;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ enum: ITEM_TYPES, enumName: 'ItemType' }) itemType!: ItemType;
  @ApiProperty({ nullable: true, type: String }) categoryName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) warehouseId!: string | null;
  @ApiProperty({ nullable: true, type: String }) warehouseCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) warehouseName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) locationId!: string | null;
  @ApiProperty({ nullable: true, type: String }) locationCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) holderId!: string | null;
  @ApiProperty({ nullable: true, type: String }) holderName!: string | null;
  @ApiProperty({ nullable: true, type: String }) holderEmployeeCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) departmentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) supplierId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Lot the asset was received in' }) lotId!: string | null;
  @ApiProperty({ nullable: true, type: String }) lotNo!: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) purchaseDate!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyStart!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyEnd!: string | null;
  @ApiProperty({ enum: WARRANTY_STATES, enumName: 'WarrantyState' }) warrantyState!: WarrantyState;
  @ApiProperty({ nullable: true, type: Number, description: 'Days until the warranty ends (negative = expired)' }) warrantyDaysLeft!: number | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) disposedAt!: string | null;
  @ApiProperty({ nullable: true, enum: DISPOSAL_METHODS, enumName: 'DisposalMethod' }) disposalMethod!: DisposalMethod | null;
  @ApiProperty({ nullable: true, type: String }) disposalReason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) retiredAt!: string | null;
  @ApiProperty({ nullable: true, enum: ASSET_RETIREMENT_CODES, enumName: 'AssetRetirementCode', description: 'USED_IN_REPAIR: issued as a spare part of a repair' })
  retirementCode!: AssetRetirementCode | null;
  @ApiProperty({ nullable: true, type: String }) retirementNote!: string | null;
  @ApiProperty({ nullable: true, type: String }) notes!: string | null;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class AssetAssignmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) assetId!: string;
  @ApiProperty({ format: 'uuid' }) assigneeId!: string;
  @ApiProperty() assigneeName!: string;
  @ApiProperty({ nullable: true, type: String }) assigneeEmployeeCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentName!: string | null;
  @ApiProperty({ format: 'uuid' }) issueTransactionId!: string;
  @ApiProperty() issueTransactionNo!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) returnTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) returnTransactionNo!: string | null;
  @ApiProperty({ format: 'date-time' }) assignedAt!: string;
  @ApiProperty() assignedByName!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) expectedReturnAt!: string | null;
  @ApiProperty({ description: 'Open and past its expected return date (Asia/Bangkok)' }) overdue!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) returnedAt!: string | null;
  @ApiProperty({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition' }) conditionOnIssue!: AssetCondition;
  @ApiProperty({ nullable: true, enum: ASSET_CONDITIONS, enumName: 'AssetCondition' }) conditionOnReturn!: AssetCondition | null;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
}

export class AssetActionsDto {
  @ApiProperty({ description: 'May edit notes / warranty / barcode / condition' }) edit!: boolean;
  @ApiProperty({ description: 'May report a repair (POST /repairs)' }) repair!: boolean;
  @ApiProperty({ description: 'May retire (IN_STOCK or DAMAGED -> RETIRED, ADJUSTMENT OUT)' }) retire!: boolean;
  @ApiProperty({ description: 'May dispose (IN_STOCK or DAMAGED with ADJUSTMENT OUT, or RETIRED)' }) dispose!: boolean;
}

export class AssetDetailDto extends AssetDto {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) receiptTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) receiptTransactionNo!: string | null;
  @ApiProperty({ nullable: true, type: AssetAssignmentDto }) currentAssignment!: AssetAssignmentDto | null;
  @ApiProperty({ nullable: true, type: RepairSummaryDto, description: 'Repair request not yet closed / cancelled' }) activeRepair!: RepairSummaryDto | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'ADJUSTMENT document of the disposal (none after retirement)' }) disposalTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) disposalTransactionNo!: string | null;
  @ApiProperty({ type: AssetActionsDto, description: 'What the current user may do now (status + permissions + warehouse access)' })
  actions!: AssetActionsDto;
}

export class AssetHistoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ASSET_EVENT_TYPES, enumName: 'AssetEventType' }) eventType!: AssetEventType;
  @ApiProperty({ nullable: true, enum: ASSET_STATUSES, enumName: 'AssetStatus' }) fromStatus!: AssetStatus | null;
  @ApiProperty({ nullable: true, enum: ASSET_STATUSES, enumName: 'AssetStatus' }) toStatus!: AssetStatus | null;
  @ApiProperty({ nullable: true, type: String }) fromWarehouseCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) toWarehouseCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) fromLocationCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) toLocationCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) fromHolderName!: string | null;
  @ApiProperty({ nullable: true, type: String }) toHolderName!: string | null;
  @ApiProperty({ nullable: true, enum: ASSET_CONDITIONS, enumName: 'AssetCondition' }) condition!: AssetCondition | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) transactionNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) repairId!: string | null;
  @ApiProperty({ nullable: true, type: String }) repairNo!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true }) details!: Record<string, unknown>;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty() performedByName!: string;
}

export class AssetStatsDto {
  @ApiProperty() total!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, description: 'Count per status' }) byStatus!: Record<AssetStatus, number>;
  @ApiProperty({ description: 'Warranty ends within the alert window (not retired / disposed)' }) warrantyExpiring!: number;
  @ApiProperty({ description: 'Warranty already ended (not retired / disposed)' }) warrantyExpired!: number;
  @ApiProperty({ description: 'Assets in a repair status (requested, under repair, waiting parts, repaired)' }) openRepairs!: number;
  @ApiProperty({ description: 'Assigned assets past their expected return date' }) overdueReturns!: number;
  @ApiProperty({ description: 'Setting asset.warranty_alert_days' }) warrantyAlertDays!: number;
}

export class DisposeResultDto {
  @ApiProperty({ type: AssetDetailDto }) asset!: AssetDetailDto;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'ADJUSTMENT OUT document; null when a retired asset is disposed' })
  transactionId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'ADJ-202612-00001' }) transactionNo!: string | null;
}

export class HistoryQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit: number = 200;
}
