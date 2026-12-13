// File: backend/src/modules/repairs/dto/repair.dto.ts
// Requests and responses of the repair management API (V3-C). No price, labour or value fields.
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { ASSET_CONDITIONS, ASSET_STATUSES, type AssetCondition, type AssetStatus } from '../../assets/asset-rules';
import { LotIdProperty, MAX_DOCUMENT_LINES, Quantity } from '../../stock/dto/stock-document.dto';
import {
  REPAIR_OUTCOMES,
  REPAIR_PRIORITIES,
  REPAIR_PROBLEM_TYPES,
  REPAIR_STATUSES,
  type RepairOutcome,
  type RepairPriority,
  type RepairProblemType,
  type RepairStatus,
} from '../repair-rules';

const toDecimalString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : value;

const OptionalText = (max: number) => applyDecorators(IsOptional(), Trim(), EmptyToNull(), IsString(), MaxLength(max));

// ---------------------------------------------------------------------------------------------- queries

export const REPAIR_SORTS = ['reportedAt', 'repairNo', 'priority', 'dueAt', 'status', 'completedAt'] as const;

export class ListRepairsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REPAIR_STATUSES, enumName: 'RepairStatus' })
  @IsOptional()
  @IsIn(REPAIR_STATUSES)
  status?: RepairStatus;

  @ApiPropertyOptional({ type: Boolean, description: 'Only active requests (requested / received / under repair / waiting parts)' })
  @IsOptional()
  @QueryBoolean()
  active?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Only active requests past their due time' })
  @IsOptional()
  @QueryBoolean()
  overdue?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Only requests I reported' })
  @IsOptional()
  @QueryBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Only requests assigned to me' })
  @IsOptional()
  @QueryBoolean()
  assignedToMe?: boolean;

  @ApiPropertyOptional({ enum: REPAIR_PRIORITIES, enumName: 'RepairPriority' })
  @IsOptional()
  @IsIn(REPAIR_PRIORITIES)
  priority?: RepairPriority;

  @ApiPropertyOptional({ enum: REPAIR_PROBLEM_TYPES, enumName: 'RepairProblemType' })
  @IsOptional()
  @IsIn(REPAIR_PROBLEM_TYPES)
  problemType?: RepairProblemType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  technicianId?: string;
}

export class RepairStatsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

/** A decimal > 0 with up to 4 places (the database checks quantity > 0 as well). */
const POSITIVE_DECIMAL = /^(?!0+(\.0+)?$)\d{1,14}(\.\d{1,4})?$/;

export class TechnicianQueryDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only technicians who can see this warehouse' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

// --------------------------------------------------------------------------------------------- requests

export class CreateRepairDto {
  @ApiProperty({ format: 'uuid', description: 'Asset (find it by code, serial number or QR scan through GET /assets/lookup)' })
  @IsUUID()
  assetId!: string;

  @ApiProperty({ enum: REPAIR_PROBLEM_TYPES, enumName: 'RepairProblemType' })
  @IsIn(REPAIR_PROBLEM_TYPES)
  problemType!: RepairProblemType;

  @ApiPropertyOptional({ enum: REPAIR_PRIORITIES, enumName: 'RepairPriority', default: 'NORMAL' })
  @IsOptional()
  @IsIn(REPAIR_PRIORITIES)
  priority?: RepairPriority;

  @ApiProperty({ minLength: 3, maxLength: 2000, example: 'เปิดไม่ติด ไฟไม่เข้า' })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  problemDetail!: string;
}

export class RepairRemarkDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @OptionalText(1000)
  remark?: string | null;
}

export class ReceiveRepairDto extends RepairRemarkDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Technician (default: me when I can repair)' })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  technicianId?: string | null;
}

export class AssignRepairDto extends RepairRemarkDto {
  @ApiProperty({ format: 'uuid', description: 'An active user who can repair (repair.manage)' })
  @IsUUID()
  technicianId!: string;
}

export class StartRepairDto extends RepairRemarkDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200, description: 'External repair shop (free text)' })
  @IsOptional()
  @Trim()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  vendorName?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  supplierId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isWarrantyClaim?: boolean;
}

export class CompleteRepairDto extends RepairRemarkDto {
  @ApiProperty({ enum: REPAIR_OUTCOMES, enumName: 'RepairOutcome', description: 'NOT_REPAIRED: the asset goes straight back with its condition' })
  @IsIn(REPAIR_OUTCOMES)
  outcome!: RepairOutcome;

  @ApiProperty({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition' })
  @IsIn(ASSET_CONDITIONS)
  conditionAfter!: AssetCondition;

  @ApiProperty({ minLength: 3, maxLength: 2000, example: 'เปลี่ยนพาวเวอร์ซัพพลาย ทดสอบใช้งานได้ปกติ' })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  result!: string;
}

export class CancelRepairDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class RepairPartDto {
  @ApiProperty({ maxLength: 200, example: 'Power supply 65W' })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  partName!: string;

  @ApiProperty({ type: String, example: '1', description: 'Quantity > 0 (up to 4 decimals)' })
  @Transform(toDecimalString)
  @IsString()
  @Matches(POSITIVE_DECIMAL, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 50 })
  @IsOptional()
  @Trim()
  @EmptyToNull()
  @IsString()
  @MaxLength(50)
  unit?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Product from the catalogue, when it is one' })
  @IsOptional()
  @EmptyToNull()
  @IsUUID()
  productId?: string | null;
}

export class CreateRepairLogDto {
  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'Default now' })
  @IsOptional()
  @IsISO8601({ strict: true })
  inspectedAt?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000, description: 'Symptoms found' })
  @OptionalText(2000)
  findings?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000, description: 'How it was fixed' })
  @OptionalText(2000)
  actionTaken?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @OptionalText(2000)
  result?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @OptionalText(1000)
  remarks?: string | null;

  @ApiPropertyOptional({
    type: [RepairPartDto],
    deprecated: true,
    description: 'No longer accepted (400): spare parts must move real stock — issue them with POST /repairs/{id}/parts. Kept for older clients; send nothing or [].',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => RepairPartDto)
  parts?: RepairPartDto[];
}

// -------------------------------------------------------------------------------------------- responses

export class RepairDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'REP-2026-000001' }) repairNo!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Number before V3 (RPR-YYYYMM-#####)' }) legacyNo!: string | null;
  @ApiProperty({ enum: REPAIR_STATUSES, enumName: 'RepairStatus' }) status!: RepairStatus;
  @ApiProperty({ enum: REPAIR_PROBLEM_TYPES, enumName: 'RepairProblemType' }) problemType!: RepairProblemType;
  @ApiProperty() problemDetail!: string;
  @ApiProperty({ enum: REPAIR_PRIORITIES, enumName: 'RepairPriority' }) priority!: RepairPriority;
  @ApiProperty({ format: 'uuid' }) assetId!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() serialNumber!: string;
  @ApiProperty({ enum: ASSET_STATUSES, enumName: 'AssetStatus' }) assetStatus!: AssetStatus;
  @ApiProperty({ enum: ASSET_CONDITIONS, enumName: 'AssetCondition', description: 'Current condition; DAMAGED / BROKEN sends a shelf asset back DAMAGED' })
  assetCondition!: AssetCondition;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Who holds the asset (it goes back to them when the request ends)' })
  holderId!: string | null;
  @ApiProperty({ nullable: true, type: String }) holderName!: string | null;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) warehouseId!: string | null;
  @ApiProperty({ nullable: true, type: String }) warehouseCode!: string | null;
  @ApiProperty({ format: 'uuid' }) reporterId!: string;
  @ApiProperty() reporterName!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) departmentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) technicianId!: string | null;
  @ApiProperty({ nullable: true, type: String }) technicianName!: string | null;
  @ApiProperty({ nullable: true, enum: REPAIR_OUTCOMES, enumName: 'RepairOutcome' }) outcome!: RepairOutcome | null;
  @ApiProperty({ nullable: true, type: String }) result!: string | null;
  @ApiProperty({ nullable: true, enum: ASSET_CONDITIONS, enumName: 'AssetCondition' }) conditionAfter!: AssetCondition | null;
  @ApiProperty({ nullable: true, type: String }) vendorName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) supplierId!: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierName!: string | null;
  @ApiProperty() isWarrantyClaim!: boolean;
  @ApiProperty({ format: 'date-time' }) reportedAt!: string;
  @ApiProperty({ format: 'date-time' }) dueAt!: string;
  @ApiProperty({ description: 'Active and past its due time' }) overdue!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) receivedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) diagnosedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) startedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) completedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) closedByName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class RepairPartViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() partName!: string;
  @ApiProperty({ type: String, example: '1' }) quantity!: string;
  @ApiProperty({ nullable: true, type: String }) unit!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) productId!: string | null;
  @ApiProperty({ nullable: true, type: String }) productSku!: string | null;
}

export class RepairLogDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) inspectedAt!: string;
  @ApiProperty() performedByName!: string;
  @ApiProperty({ nullable: true, type: String }) findings!: string | null;
  @ApiProperty({ nullable: true, type: String }) actionTaken!: string | null;
  @ApiProperty({ nullable: true, type: String }) result!: string | null;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
  @ApiProperty({ type: [RepairPartViewDto] }) parts!: RepairPartViewDto[];
}

export class RepairStatusChangeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, enum: REPAIR_STATUSES, enumName: 'RepairStatus' }) fromStatus!: RepairStatus | null;
  @ApiProperty({ enum: REPAIR_STATUSES, enumName: 'RepairStatus' }) toStatus!: RepairStatus;
  @ApiProperty({ nullable: true, type: String }) remark!: string | null;
  @ApiProperty() changedByName!: string;
  @ApiProperty({ format: 'date-time' }) changedAt!: string;
}

export class RepairActionsDto {
  @ApiProperty() receive!: boolean;
  @ApiProperty() assign!: boolean;
  @ApiProperty() diagnose!: boolean;
  @ApiProperty() start!: boolean;
  @ApiProperty() waitParts!: boolean;
  @ApiProperty() complete!: boolean;
  @ApiProperty() close!: boolean;
  @ApiProperty() cancel!: boolean;
  @ApiProperty({ description: 'Add a repair log' }) log!: boolean;
  @ApiProperty({ description: 'Issue spare parts from stock (stock.out.create + operate access to a warehouse)' }) issueParts!: boolean;
  @ApiProperty({ description: 'Return unused spare parts (stock.return.create, parts still out)' }) returnParts!: boolean;
  @ApiProperty({ description: 'Add or remove photos / files' }) attach!: boolean;
}

export class IssuedPartDto {
  @ApiProperty({ format: 'uuid', description: 'The STOCK_OUT line (referenceItemId of a parts return)' }) itemId!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ example: 'OUT-2026-000001' }) transactionNo!: string;
  @ApiProperty({ enum: ['POSTED', 'REVERSED'], description: 'REVERSED issues count as nothing used' }) documentStatus!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) postedAt!: string | null;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ nullable: true, type: String }) locationCode!: string | null;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty() unitCode!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) lotId!: string | null;
  @ApiProperty({ nullable: true, type: String }) lotNo!: string | null;
  @ApiProperty({ example: '2' }) quantity!: string;
  @ApiProperty({ example: '1', description: 'Returned unused so far' }) returnedQuantity!: string;
  @ApiProperty({ example: '1', description: 'Used in the repair: quantity - returned (0 when the issue was reversed)' }) usedQuantity!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Requester of the parts document (the person holding the parts)' })
  issuedToId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Serialized part: the asset (retired as USED_IN_REPAIR while used)' })
  assetId!: string | null;
  @ApiProperty({ nullable: true, type: String }) assetCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) serialNumber!: string | null;
}

export class PartDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() transactionNo!: string;
  @ApiProperty({ enum: ['STOCK_OUT', 'RETURN'] }) type!: string;
  @ApiProperty({ enum: ['POSTED', 'REVERSED'] }) status!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) postedAt!: string | null;
}

export class RepairDetailDto extends RepairDto {
  @ApiProperty({ type: [RepairStatusChangeDto] }) statusHistory!: RepairStatusChangeDto[];
  @ApiProperty({ type: [RepairLogDto] }) logs!: RepairLogDto[];
  @ApiProperty({ type: [IssuedPartDto], description: 'Spare parts issued from stock for this repair' }) parts!: IssuedPartDto[];
  @ApiProperty({ type: [PartDocumentDto], description: 'Stock documents of the spare parts (issues and returns)' }) partDocuments!: PartDocumentDto[];
  @ApiProperty({ type: RepairActionsDto, description: 'What the current user may do now' }) actions!: RepairActionsDto;
}

export class RepairSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() repairNo!: string;
  @ApiProperty({ enum: REPAIR_STATUSES, enumName: 'RepairStatus' }) status!: RepairStatus;
  @ApiProperty({ enum: REPAIR_PROBLEM_TYPES, enumName: 'RepairProblemType' }) problemType!: RepairProblemType;
  @ApiProperty() problemDetail!: string;
  @ApiProperty({ enum: REPAIR_PRIORITIES, enumName: 'RepairPriority' }) priority!: RepairPriority;
  @ApiProperty({ nullable: true, enum: REPAIR_OUTCOMES, enumName: 'RepairOutcome' }) outcome!: RepairOutcome | null;
  @ApiProperty({ nullable: true, type: String }) result!: string | null;
  @ApiProperty() reporterName!: string;
  @ApiProperty({ nullable: true, type: String }) technicianName!: string | null;
  @ApiProperty({ format: 'date-time' }) reportedAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) completedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) closedAt!: string | null;
}

export class RepairCountDto {
  @ApiProperty() assetId!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() repairs!: number;
}

export class RepairStatsDto {
  @ApiProperty() total!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, description: 'Count per request status' })
  byStatus!: Record<RepairStatus, number>;
  @ApiProperty({ description: 'Active requests past their due time' }) overdue!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Average hours from report to completion (completed / closed)' })
  averageHours!: number | null;
  @ApiProperty({ type: [RepairCountDto], description: 'Assets repaired most often (top 10)' }) mostRepaired!: RepairCountDto[];
}

export class TechnicianDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ nullable: true, type: String }) employeeCode!: string | null;
  @ApiProperty({ description: 'Active requests assigned now' }) activeRepairs!: number;
}

// ------------------------------------------------------------------------------------------- spare parts

export class IssuePartLineDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The part: a QUANTITY product (slot + quantity) or a SERIALIZED one (assetId; the asset is retired as USED_IN_REPAIR)',
  })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'QUANTITY parts: SLOT of warehouseId to take the parts from (required)' })
  @IsOptional()
  @IsUUID()
  fromLocationId?: string;

  @ApiPropertyOptional({ example: '2', description: 'QUANTITY parts: decimal string > 0 (required); serialized parts are always 1' })
  @IsOptional()
  @Quantity()
  quantity?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'SERIALIZED parts: the IN_STOCK asset used (required)' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @LotIdProperty()
  lotId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @OptionalText(500)
  remarks?: string | null;
}

export class IssuePartsDto {
  @ApiProperty({ format: 'uuid', description: 'Warehouse the parts come from (operate access needed)' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @OptionalText(1000)
  remarks?: string | null;

  @ApiProperty({ type: [IssuePartLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => IssuePartLineDto)
  lines!: IssuePartLineDto[];
}

export class ReturnPartLineDto {
  @ApiProperty({ format: 'uuid', description: 'itemId of an issued part of this repair' })
  @IsUUID()
  referenceItemId!: string;

  @ApiProperty({ format: 'uuid', description: 'SLOT of warehouseId the unused parts go back to' })
  @IsUUID()
  toLocationId!: string;

  @ApiPropertyOptional({ example: '1', description: 'At most what is still out on that line (required for QUANTITY parts; serialized: 1)' })
  @IsOptional()
  @Quantity()
  quantity?: string;
}

export class ReturnPartsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @OptionalText(1000)
  remarks?: string | null;

  @ApiProperty({ type: [ReturnPartLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReturnPartLineDto)
  lines!: ReturnPartLineDto[];
}

export class RepairPartsResultDto {
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ example: 'OUT-2026-000001' }) transactionNo!: string;
  @ApiProperty({ type: RepairDetailDto }) repair!: RepairDetailDto;
}
