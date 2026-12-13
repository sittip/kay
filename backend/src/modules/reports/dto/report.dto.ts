// File: backend/src/modules/reports/dto/report.dto.ts
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { PageMetaDto } from '../../../common/dto/pagination.dto';
import { QueryBoolean } from '../../../common/dto/transforms';
import { ASSET_STATUSES } from '../../assets/asset-rules';
import { REPAIR_PRIORITIES, REPAIR_PROBLEM_TYPES, REPAIR_STATUSES } from '../../repairs/repair-rules';
import { ITEM_TYPES } from '../../categories/dto/category.dto';
import { TRANSACTION_TYPES } from '../../products/dto/product.dto';
import { FILTER_KEYS, GROUP_BYS, REPORT_GROUPS, REPORT_KEYS, type GroupBy, type ReportFilters } from '../report-definitions';

const DateOnly = () => applyDecorators(IsISO8601({ strict: true }), Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '$property must be YYYY-MM-DD' }));

export const EXPORT_FORMATS = ['xlsx', 'csv', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Every report filter; each report uses the subset it declares (GET /reports) and ignores the rest. */
export class ReportFiltersDto implements ReportFilters {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() warehouseId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() productId?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Lot (stock-by-lot, stock-movement, stock-in, stock-out, assets, warranty-expiring, repair-parts)' })
  @IsOptional()
  @IsUUID()
  lotId?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Includes sub-categories' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ enum: ITEM_TYPES }) @IsOptional() @IsIn(ITEM_TYPES) itemType?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Requester (stock-out / employee-issues) or holder (assets)' })
  @IsOptional()
  @IsUUID()
  employeeId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() departmentId?: string;
  @ApiPropertyOptional({ enum: TRANSACTION_TYPES }) @IsOptional() @IsIn(TRANSACTION_TYPES) transactionType?: string;
  @ApiPropertyOptional({ enum: ASSET_STATUSES }) @IsOptional() @IsIn(ASSET_STATUSES) assetStatus?: string;
  @ApiPropertyOptional({ enum: ['NONE', 'ACTIVE', 'EXPIRING', 'EXPIRED'] })
  @IsOptional()
  @IsIn(['NONE', 'ACTIVE', 'EXPIRING', 'EXPIRED'])
  warrantyState?: 'NONE' | 'ACTIVE' | 'EXPIRING' | 'EXPIRED';
  @ApiPropertyOptional({ enum: ['LOW_STOCK', 'OUT_OF_STOCK'] }) @IsOptional() @IsIn(['LOW_STOCK', 'OUT_OF_STOCK']) stockStatus?: 'LOW_STOCK' | 'OUT_OF_STOCK';
  @ApiPropertyOptional({ enum: ['EMPTY', 'IN_USE', 'FULL'] }) @IsOptional() @IsIn(['EMPTY', 'IN_USE', 'FULL']) slotState?: 'EMPTY' | 'IN_USE' | 'FULL';
  @ApiPropertyOptional({ enum: GROUP_BYS, description: 'stock-summary (default PRODUCT), asset-status (default WAREHOUSE)' })
  @IsOptional()
  @IsIn(GROUP_BYS)
  groupBy?: GroupBy;
  @ApiPropertyOptional({ example: '2026-01-01', description: 'Document date (document reports) or Bangkok posting day (ledger reports), inclusive' })
  @IsOptional()
  @DateOnly()
  dateFrom?: string;
  @ApiPropertyOptional({ example: '2026-01-31', description: 'Inclusive' }) @IsOptional() @DateOnly() dateTo?: string;
  @ApiPropertyOptional({ example: '2026-01-31', description: 'Balance at the end of this Bangkok day (from the ledger); omit for now' })
  @IsOptional()
  @DateOnly()
  asOfDate?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'employee-issues: only lines not fully returned; asset-assignments: only open assignments' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  outstandingOnly?: boolean;
  @ApiPropertyOptional({ enum: ['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'POSTED', 'CANCELLED'] })
  @IsOptional()
  @IsIn(['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'POSTED', 'CANCELLED'])
  countStatus?: string;
  @ApiPropertyOptional({ enum: REPAIR_STATUSES }) @IsOptional() @IsIn(REPAIR_STATUSES) repairStatus?: string;
  @ApiPropertyOptional({ enum: REPAIR_PRIORITIES }) @IsOptional() @IsIn(REPAIR_PRIORITIES) priority?: string;
  @ApiPropertyOptional({ enum: REPAIR_PROBLEM_TYPES }) @IsOptional() @IsIn(REPAIR_PROBLEM_TYPES) problemType?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() technicianId?: string;
  @ApiPropertyOptional({ description: 'repair-requests: only requests not yet completed / closed / cancelled' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  activeOnly?: boolean;
  @ApiPropertyOptional({ example: '-quantity', description: 'Column key to sort by; prefix "-" for descending. Unknown keys are ignored.' })
  @IsOptional()
  @IsString()
  @Matches(/^-?[a-z][a-z0-9_]{0,40}$/)
  sort?: string;
}

export class ReportQueryDto extends ReportFiltersDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize: number = 50;
}

export class ExportQueryDto extends ReportFiltersDto {
  @ApiProperty({ enum: EXPORT_FORMATS }) @IsIn(EXPORT_FORMATS) format!: ExportFormat;
}

export class CreateReportJobDto {
  @ApiProperty({ enum: REPORT_KEYS }) @IsIn(REPORT_KEYS) reportKey!: string;
  @ApiProperty({ enum: EXPORT_FORMATS }) @IsIn(EXPORT_FORMATS) format!: ExportFormat;
  @ApiPropertyOptional({ type: ReportFiltersDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ReportFiltersDto)
  filters?: ReportFiltersDto;
}

export class ReportColumnDto {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['text', 'code', 'int', 'qty', 'percent', 'date', 'datetime'] }) type!: string;
  @ApiProperty() width!: number;
  @ApiProperty() total!: boolean;
}

export class ReportLimitsDto {
  @ApiProperty({ description: 'Largest export served directly by GET /reports/:key/export' }) syncRows!: number;
  @ApiProperty() pdfRows!: number;
  @ApiProperty() xlsxRows!: number;
}

export class ReportInfoDto {
  @ApiProperty({ enum: REPORT_KEYS }) key!: string;
  @ApiProperty({ enum: REPORT_GROUPS }) group!: string;
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: FILTER_KEYS, isArray: true }) filters!: string[];
  @ApiProperty({ type: ReportColumnDto, isArray: true, description: 'Columns for the default filters (stock-summary and asset-status change with groupBy)' })
  columns!: ReportColumnDto[];
  @ApiProperty() canExport!: boolean;
}

export class ReportCatalogueDto {
  @ApiProperty({ type: ReportInfoDto, isArray: true }) reports!: ReportInfoDto[];
  @ApiProperty({ type: ReportLimitsDto }) limits!: ReportLimitsDto;
}

export class ReportResultDto {
  @ApiProperty({ enum: REPORT_KEYS }) key!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: ReportColumnDto, isArray: true }) columns!: ReportColumnDto[];
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Rows keyed by column key (decimals as strings)' })
  data!: Record<string, unknown>[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true, description: 'Sums of the total columns over every matching row' })
  totals!: Record<string, unknown> | null;
  @ApiProperty({ type: [String], description: 'Human-readable filters in effect' }) filterLines!: string[];
}

export class ReportJobDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: REPORT_KEYS }) reportKey!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: EXPORT_FORMATS }) format!: string;
  @ApiProperty({ enum: ['QUEUED', 'RUNNING', 'DONE', 'FAILED'] }) status!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) filters!: Record<string, unknown>;
  @ApiProperty({ nullable: true, type: Number }) rowCount!: number | null;
  @ApiProperty({ nullable: true, type: String }) fileName!: string | null;
  @ApiProperty({ nullable: true, type: Number }) fileSize!: number | null;
  @ApiProperty({ nullable: true, type: String }) errorCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) errorMessage!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ nullable: true, type: String }) startedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) finishedAt!: string | null;
  @ApiProperty() expiresAt!: string;
}

// ------------------------------------------------------------------------------------------ dashboard

export class DashboardQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One warehouse (must be in your scope); omit for every warehouse you can view' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

export class MonthlyQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 24, default: 12 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24) months: number = 12;
}

export class TopQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, default: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days: number = 30;
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 10 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit: number = 10;
}

export class LimitQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 10 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit: number = 10;
}

export class RecentQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({ enum: TRANSACTION_TYPES, description: 'Only documents of this type (recent stock in / out / returns / transfers)' })
  @IsOptional()
  @IsIn(TRANSACTION_TYPES)
  type?: string;
}

export const DISTRIBUTION_BYS = ['CATEGORY', 'WAREHOUSE'] as const;

export class DistributionQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({ enum: DISTRIBUTION_BYS, default: 'CATEGORY' }) @IsOptional() @IsIn(DISTRIBUTION_BYS) by: 'CATEGORY' | 'WAREHOUSE' = 'CATEGORY';
}

export const ASSET_BREAKDOWN_BYS = ['CATEGORY', 'DEPARTMENT'] as const;

export class AssetBreakdownQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({ enum: ASSET_BREAKDOWN_BYS, default: 'CATEGORY' }) @IsOptional() @IsIn(ASSET_BREAKDOWN_BYS) by: 'CATEGORY' | 'DEPARTMENT' = 'CATEGORY';
}

export class RepairDashboardQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 24, default: 12 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24) months: number = 12;
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 10 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit: number = 10;
}

export class WarrantyQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, description: 'Default: asset.warranty_alert_days' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

export class DashboardSummaryDto {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) warehouseId!: string | null;
  @ApiProperty() activeProducts!: number;
  @ApiProperty() newProductsThisMonth!: number;
  @ApiProperty({ description: 'Products with stock > 0 in scope' }) productsInStock!: number;
  @ApiProperty({ description: 'Σ on-hand quantity (all units)' }) totalStockQty!: string;
  @ApiProperty() totalAssets!: number;
  @ApiProperty({ description: 'IN_STOCK: available (usable, on a store slot)' }) assetsInStock!: number;
  @ApiProperty() assignedAssets!: number;
  @ApiProperty({ description: 'DAMAGED: on a store slot, condition DAMAGED / BROKEN, cannot be issued' }) assetsDamaged!: number;
  @ApiProperty({ description: 'REPAIR_REQUESTED + UNDER_REPAIR + WAITING_PARTS + REPAIRED' }) assetsInRepair!: number;
  @ApiProperty() assetsUnderRepair!: number;
  @ApiProperty() assetsWaitingParts!: number;
  @ApiProperty() assetsRetired!: number;
  @ApiProperty() assetsDisposed!: number;
  @ApiProperty() totalWarehouses!: number;
  @ApiProperty() branchCount!: number;
  @ApiProperty() lowStockCount!: number;
  @ApiProperty() outOfStockCount!: number;
  @ApiProperty() documentsThisMonth!: number;
  @ApiProperty({ description: 'Quantity received (STOCK_IN) this Bangkok month' }) monthStockInQty!: string;
  @ApiProperty({ description: 'Quantity issued (STOCK_OUT) this Bangkok month' }) monthStockOutQty!: string;
  @ApiProperty({ type: () => RepairKpiDto, nullable: true, description: 'Null without repair.read' }) repairs!: RepairKpiDto | null;
  @ApiProperty() warrantyExpiring!: number;
  @ApiProperty({ description: 'Lots with a quantity > 0 in scope' }) lotsInStock!: number;
  @ApiProperty() asOf!: string;
}

export class RepairKpiDto {
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'REPAIR_REQUESTED (New)' }) pending!: number;
  @ApiProperty() received!: number;
  @ApiProperty({ description: 'DIAGNOSING' }) diagnosing!: number;
  @ApiProperty({ description: 'UNDER_REPAIR (In Progress)' }) inProgress!: number;
  @ApiProperty() waitingParts!: number;
  @ApiProperty({ description: 'COMPLETED (repaired, not closed yet)' }) completed!: number;
  @ApiProperty({ description: 'UNREPAIRABLE (not closed yet)' }) unrepairable!: number;
  @ApiProperty() closed!: number;
  @ApiProperty() overdue!: number;
}

export class StockDistributionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() products!: number;
  @ApiProperty() quantity!: string;
}

export class RepairMonthDto {
  @ApiProperty({ example: '2026-01' }) month!: string;
  @ApiProperty() requested!: number;
  @ApiProperty() completed!: number;
}

export class RepairProblemCountDto {
  @ApiProperty({ enum: REPAIR_PROBLEM_TYPES }) problemType!: string;
  @ApiProperty() count!: number;
}

export class FrequentRepairDto {
  @ApiProperty({ format: 'uuid' }) assetId!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() count!: number;
}

export class RecentRepairDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() repairNo!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ enum: REPAIR_STATUSES }) status!: string;
  @ApiProperty({ enum: REPAIR_PRIORITIES }) priority!: string;
  @ApiProperty() reportedAt!: string;
  @ApiProperty() overdue!: boolean;
}

export class RepairCategoryDto {
  @ApiProperty({ format: 'uuid' }) categoryId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Repair requests (not cancelled) reported in the period' }) requests!: number;
  @ApiProperty({ description: 'Distinct assets with such a request' }) repairedAssets!: number;
  @ApiProperty({ description: 'Assets of the category in scope (not voided)' }) assets!: number;
  @ApiProperty({ nullable: true, type: String, description: 'repairedAssets / assets × 100, one decimal' }) failureRate!: string | null;
}

export class RepairPartUsageDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty() unit!: string;
  @ApiProperty({ description: 'Used = issued − returned on posted spare-part issues in the period' }) quantity!: string;
  @ApiProperty({ description: 'Repair requests that used the part' }) repairs!: number;
}

export class RepairDashboardDto {
  @ApiProperty({ type: RepairKpiDto }) kpis!: RepairKpiDto;
  @ApiProperty({ nullable: true, type: String, description: 'Average hours from report to completion' }) avgRepairHours!: string | null;
  @ApiProperty({ type: RepairMonthDto, isArray: true, description: 'Oldest month first; empty months are zero' }) byMonth!: RepairMonthDto[];
  @ApiProperty({ type: RepairProblemCountDto, isArray: true }) byProblemType!: RepairProblemCountDto[];
  @ApiProperty({ type: FrequentRepairDto, isArray: true }) topAssets!: FrequentRepairDto[];
  @ApiProperty({ type: RecentRepairDto, isArray: true }) recent!: RecentRepairDto[];
  @ApiProperty({ type: RepairCategoryDto, isArray: true, description: 'Per equipment category with failure rate, most requests first' }) byCategory!: RepairCategoryDto[];
  @ApiProperty({ type: RepairPartUsageDto, isArray: true, description: 'Most-used spare parts' }) topParts!: RepairPartUsageDto[];
}

export class DashboardLotBalanceDto {
  @ApiProperty({ format: 'uuid' }) lotId!: string;
  @ApiProperty() lotNo!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ description: 'On-hand quantity of the lot (all slots in scope)' }) quantity!: string;
  @ApiProperty() receivedAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyEnd!: string | null;
}

export class AssetBreakdownDto {
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Null: assets without a holder department' }) id!: string | null;
  @ApiProperty({ nullable: true, type: String }) code!: string | null;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty({ description: 'Assets not retired / disposed' }) total!: number;
  @ApiProperty() inStock!: number;
  @ApiProperty() assigned!: number;
  @ApiProperty({ description: 'REPAIR_REQUESTED + UNDER_REPAIR + WAITING_PARTS + REPAIRED' }) inRepair!: number;
  @ApiProperty() damaged!: number;
}

export class AssetActivityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) assetId!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() eventType!: string;
  @ApiProperty() occurredAt!: string;
  @ApiProperty({ nullable: true, type: String }) transactionNo!: string | null;
  @ApiProperty({ nullable: true, type: String }) performedBy!: string | null;
}

export class MonthlyMovementDto {
  @ApiProperty({ example: '2026-01' }) month!: string;
  @ApiProperty({ description: 'Quantity received (STOCK_IN)' }) receivedQty!: string;
  @ApiProperty({ description: 'Quantity issued (STOCK_OUT)' }) issuedQty!: string;
  @ApiProperty({ description: 'Quantity returned (RETURN)' }) returnedQty!: string;
  @ApiProperty({ description: 'Quantity moved between locations / warehouses (TRANSFER)' }) transferredQty!: string;
}

export class TopIssuedDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty() unit!: string;
  @ApiProperty() quantity!: string;
  @ApiProperty() documents!: number;
}

export class AssetStatusCountDto {
  @ApiProperty({ enum: ASSET_STATUSES }) status!: string;
  @ApiProperty() count!: number;
}

export class LowStockItemDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() onHand!: string;
  @ApiProperty() minStock!: string;
  @ApiProperty() suggestedQty!: string;
  @ApiProperty({ enum: ['LOW_STOCK', 'OUT_OF_STOCK'] }) stockStatus!: string;
}

export class LowStockListDto {
  @ApiProperty() total!: number;
  @ApiProperty({ type: LowStockItemDto, isArray: true }) items!: LowStockItemDto[];
}

export class RecentActivityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() transactionNo!: string;
  @ApiProperty({ enum: TRANSACTION_TYPES }) transactionType!: string;
  @ApiProperty() status!: string;
  @ApiProperty() postedAt!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ nullable: true, type: String }) toWarehouseCode!: string | null;
  @ApiProperty() totalQuantity!: string;
  @ApiProperty({ nullable: true, type: String }) postedBy!: string | null;
  @ApiProperty({ nullable: true, type: String }) requester!: string | null;
}

export class WarrantyItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty({ nullable: true, type: String }) serialNumber!: string | null;
  @ApiProperty() productName!: string;
  @ApiProperty() status!: string;
  @ApiProperty() warrantyEnd!: string;
  @ApiProperty() daysLeft!: number;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ nullable: true, type: String }) holder!: string | null;
}

export class WarrantyListDto {
  @ApiProperty() days!: number;
  @ApiProperty() expiringCount!: number;
  @ApiProperty() expiredCount!: number;
  @ApiProperty({ type: WarrantyItemDto, isArray: true }) items!: WarrantyItemDto[];
}

/** Employee filter of the reports (ASSET HUB): search by name, code or e-mail, or resolve one id. */
export class ReportEmployeeQueryDto {
  @ApiPropertyOptional({ description: 'Name, Thai name, employee code or e-mail (at most 20 matches)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Resolve one employee (e.g. a filter restored from the URL)' })
  @IsOptional()
  @IsUUID()
  id?: string;
}

export class ReportEmployeeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ nullable: true, type: String }) fullNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String }) employeeCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentName!: string | null;
  @ApiProperty({ nullable: true, type: String }) departmentNameTh!: string | null;
  @ApiProperty({ description: 'False for former employees (still searchable: reports cover history)' }) isActive!: boolean;
}
