// File: backend/src/modules/assets/dto/asset.dto.ts
// Requests and responses of the assets and repairs API.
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
  MANUAL_STATUS_TARGETS,
  REPAIR_STATUSES,
  WARRANTY_STATES,
  type AssetCondition,
  type AssetEventType,
  type AssetStatus,
  type DisposalMethod,
  type ManualStatusTarget,
  type RepairStatus,
  type WarrantyState,
} from '../asset-rules';

const toDecimalString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : value;

/** Non-negative NUMERIC(18,4) as a string. */
const Money = () =>
  applyDecorators(
    Transform(toDecimalString),
    IsString(),
    Matches(DECIMAL_PATTERN, { message: '$property must be a non-negative number with at most 4 decimals' }),
  );

const DateOnly = () => applyDecorators(IsISO8601({ strict: true }), Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '$property must be YYYY-MM-DD' }));

const Reason = () => applyDecorators(Trim(), IsString(), MinLength(3), MaxLength(500));

// ---------------------------------------------------------------------------------------------- queries

export const ASSET_SORTS = ['assetCode', 'serialNumber', 'status', 'warrantyEnd', 'purchaseDate', 'purchaseCost', 'updatedAt', 'sku'] as const;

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

  @ApiPropertyOptional({ enum: WARRANTY_STATES, enumName: 'WarrantyState', description: 'EXPIRING = ends within the alert window (setting asset.warranty_alert_days)' })
  @IsOptional()
  @IsIn(WARRANTY_STATES)
  warranty?: WarrantyState;

  @ApiPropertyOptional({ type: Boolean, description: 'Only assets I currently hold' })
  @IsOptional()
  @QueryBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Include DISPOSED and LOST assets when no status is given (default false)' })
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

export class ListRepairsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REPAIR_STATUSES, enumName: 'RepairStatus' })
  @IsOptional()
  @IsIn(REPAIR_STATUSES)
  status?: RepairStatus;

  @ApiPropertyOptional({ type: Boolean, description: 'Only OPEN / IN_PROGRESS repairs' })
  @IsOptional()
  @QueryBoolean()
  open?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assetId?: string;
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
}

export class SendToRepairDto {
  @ApiProperty({ maxLength: 1000, example: 'เปิดไม่ติด ไฟไม่เข้า' })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  problem!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200, description: 'Repair shop (free text)' })
  @IsOptional()
  @Trim()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  vendorName?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Supplier doing the repair (e.g. warranty claim)' })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  supplierId?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isWarrantyClaim?: boolean;
}

export class CompleteRepairDto {
  @ApiProperty({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition', description: 'DAMAGED / BROKEN -> asset DAMAGED; otherwise IN_STOCK' })
  @IsIn(ASSET_CONDITIONS)
  conditionAfter!: AssetCondition;

  @ApiPropertyOptional({ example: '1500.00', default: '0', description: 'Repair cost (decimal string >= 0)' })
  @IsOptional()
  @Money()
  cost?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000, example: 'เปลี่ยนแบตเตอรี่' })
  @IsOptional()
  @Trim()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  result?: string | null;
}

export class CancelRepairDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Reason()
  reason!: string;
}

export class ChangeAssetStatusDto {
  @ApiProperty({ enum: MANUAL_STATUS_TARGETS, description: 'IN_STOCK <-> DAMAGED only; other changes go through their documents' })
  @IsIn(MANUAL_STATUS_TARGETS)
  status!: ManualStatusTarget;

  @ApiPropertyOptional({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition', description: 'Default DAMAGED (to DAMAGED) or GOOD (to IN_STOCK)' })
  @IsOptional()
  @IsIn(ASSET_CONDITIONS)
  condition?: AssetCondition;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Reason()
  reason!: string;
}

export class DisposeAssetDto {
  @ApiProperty({ enum: DISPOSAL_METHODS, enumName: 'DisposalMethod' })
  @IsIn(DISPOSAL_METHODS)
  method!: DisposalMethod;

  @ApiPropertyOptional({ example: '2500.00', description: 'Money received (SOLD); default 0' })
  @IsOptional()
  @Money()
  value?: string;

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
  @ApiProperty({ nullable: true, type: String }) supplierName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) purchaseDate!: string | null;
  @ApiProperty({ description: 'Decimal string' }) purchaseCost!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyStart!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyEnd!: string | null;
  @ApiProperty({ enum: WARRANTY_STATES, enumName: 'WarrantyState' }) warrantyState!: WarrantyState;
  @ApiProperty({ nullable: true, type: Number, description: 'Days until the warranty ends (negative = expired)' }) warrantyDaysLeft!: number | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) disposedAt!: string | null;
  @ApiProperty({ nullable: true, enum: DISPOSAL_METHODS, enumName: 'DisposalMethod' }) disposalMethod!: DisposalMethod | null;
  @ApiProperty({ nullable: true, type: String }) disposalValue!: string | null;
  @ApiProperty({ nullable: true, type: String }) disposalReason!: string | null;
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

export class RepairDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'RPR-202612-00001' }) repairNo!: string;
  @ApiProperty({ enum: REPAIR_STATUSES, enumName: 'RepairStatus' }) status!: RepairStatus;
  @ApiProperty({ format: 'uuid' }) assetId!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() serialNumber!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) warehouseId!: string | null;
  @ApiProperty({ nullable: true, type: String }) warehouseCode!: string | null;
  @ApiProperty({ nullable: true, enum: ASSET_STATUSES, enumName: 'AssetStatus' }) statusBefore!: AssetStatus | null;
  @ApiProperty() problem!: string;
  @ApiProperty({ nullable: true, type: String }) vendorName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) supplierId!: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierName!: string | null;
  @ApiProperty() isWarrantyClaim!: boolean;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) completedAt!: string | null;
  @ApiProperty({ description: 'Decimal string' }) cost!: string;
  @ApiProperty({ nullable: true, type: String }) result!: string | null;
  @ApiProperty({ nullable: true, enum: ASSET_CONDITIONS, enumName: 'AssetCondition' }) conditionAfter!: AssetCondition | null;
  @ApiProperty() createdByName!: string;
  @ApiProperty({ nullable: true, type: String }) completedByName!: string | null;
}

export class AssetActionsDto {
  @ApiProperty({ description: 'May edit notes / warranty / barcode' }) edit!: boolean;
  @ApiProperty() repair!: boolean;
  @ApiProperty() completeRepair!: boolean;
  @ApiProperty() markDamaged!: boolean;
  @ApiProperty() markInStock!: boolean;
  @ApiProperty() dispose!: boolean;
}

export class AssetDetailDto extends AssetDto {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) receiptTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) receiptTransactionNo!: string | null;
  @ApiProperty({ nullable: true, type: AssetAssignmentDto }) currentAssignment!: AssetAssignmentDto | null;
  @ApiProperty({ nullable: true, type: RepairDto }) openRepair!: RepairDto | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'ADJUSTMENT document of the disposal' }) disposalTransactionId!: string | null;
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
  @ApiProperty({ description: 'Warranty ends within the alert window (not disposed / lost)' }) warrantyExpiring!: number;
  @ApiProperty({ description: 'Warranty already ended (not disposed / lost)' }) warrantyExpired!: number;
  @ApiProperty() openRepairs!: number;
  @ApiProperty({ description: 'Assigned assets past their expected return date' }) overdueReturns!: number;
  @ApiProperty({ description: 'Setting asset.warranty_alert_days' }) warrantyAlertDays!: number;
}

export class DisposeResultDto {
  @ApiProperty({ type: AssetDetailDto }) asset!: AssetDetailDto;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ example: 'ADJ-202612-00001' }) transactionNo!: string;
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
