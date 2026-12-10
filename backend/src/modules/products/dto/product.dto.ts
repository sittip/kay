// File: backend/src/modules/products/dto/product.dto.ts
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { ITEM_TYPES, ItemType } from '../../categories/dto/category.dto';

export const TRACKING_TYPES = ['QUANTITY', 'SERIALIZED'] as const;
export type TrackingType = (typeof TRACKING_TYPES)[number];
export const STOCK_STATUSES = ['OUT_OF_STOCK', 'LOW_STOCK', 'NORMAL'] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];
export const TRANSACTION_TYPES = ['STOCK_IN', 'STOCK_OUT', 'TRANSFER', 'RETURN', 'ADJUSTMENT', 'COUNT_ADJUSTMENT', 'REVERSAL'] as const;

/** Non-negative NUMERIC(18,4) sent as a string (or a JSON number) — never parsed into a float on the server. */
export const DECIMAL_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;
export const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;
export const BARCODE_PATTERN = /^[\x21-\x7E]+$/;

const toDecimalString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : value;

/** Optional decimal (nullable when `nullable`); "" means null. */
export const DecimalField = (nullable: boolean) =>
  applyDecorators(
    IsOptional(),
    Transform(({ value }) => (value === '' && nullable ? null : toDecimalString({ value }))),
    ...(nullable ? [ValidateIf((_: unknown, v: unknown) => v !== null)] : []),
    IsString(),
    Matches(DECIMAL_PATTERN, { message: '$property must be a non-negative number with at most 4 decimals' }),
  );

export class CategoryRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'IT-NB' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
}

export class UnitRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'PCS' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty() allowDecimal!: boolean;
}

export class SupplierRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'SUP-ITS' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
}

export class ProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'NB-DELL-5440' }) sku!: string;
  @ApiProperty({ nullable: true, type: String, example: '8850000000017' }) barcode!: string | null;
  @ApiProperty({ example: 'Dell Latitude 5440' }) name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ enum: ITEM_TYPES, enumName: 'ItemType' }) itemType!: ItemType;
  @ApiProperty({ enum: TRACKING_TYPES, enumName: 'TrackingType' }) trackingType!: TrackingType;
  @ApiProperty({ type: CategoryRefDto }) category!: CategoryRefDto;
  @ApiProperty({ type: UnitRefDto }) unit!: UnitRefDto;
  @ApiProperty({ nullable: true, type: String }) brand!: string | null;
  @ApiProperty({ nullable: true, type: String }) model!: string | null;
  @ApiProperty({ description: 'Decimal string', example: '32900' }) unitPrice!: string;
  @ApiProperty({ description: 'Decimal string', example: '2' }) minStock!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Decimal string' }) maxStock!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Decimal string' }) reorderPoint!: string | null;
  @ApiProperty({ type: SupplierRefDto, nullable: true }) defaultSupplier!: SupplierRefDto | null;
  @ApiProperty({ nullable: true, type: Number }) warrantyMonths!: number | null;
  @ApiProperty({ description: 'Each received unit becomes an asset (requires SERIALIZED)' }) isAsset!: boolean;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() hasImage!: boolean;
  @ApiProperty({ description: 'On hand in the warehouses the caller may view (decimal string)', example: '12' }) totalQuantity!: string;
  @ApiProperty({ enum: STOCK_STATUSES, enumName: 'StockStatus', description: 'OUT_OF_STOCK when 0, LOW_STOCK when <= minStock' })
  stockStatus!: StockStatus;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class WarehouseStockDto {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ example: 'WH-BKK-HQ' }) warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
  @ApiProperty({ description: 'Decimal string' }) totalValue!: string;
}

export class ProductDetailDto extends ProductDto {
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] } })
  specifications!: Record<string, string | number | boolean>;
  @ApiProperty({ nullable: true, type: String, description: 'Signed image URL, valid ~1 hour' }) imageUrl!: string | null;
  @ApiProperty({ description: 'Stock movements exist: trackingType, unit and isAsset are locked' }) hasMovements!: boolean;
  @ApiProperty({ type: WarehouseStockDto, isArray: true, description: 'Only warehouses the caller may view' })
  stockByWarehouse!: WarehouseStockDto[];
}

export class LocationStockDto {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty({ example: 'A-01-03-05' }) locationCode!: string;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
  @ApiProperty({ description: 'Moving-average cost (decimal string)' }) avgCost!: string;
  @ApiProperty({ description: 'Decimal string' }) totalValue!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastMovementAt!: string | null;
}

export class MovementDto {
  @ApiProperty({ description: 'Ledger entry number (strictly increasing)' }) entryNo!: string;
  @ApiProperty({ format: 'date-time' }) postedAt!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty() transactionNo!: string;
  @ApiProperty({ enum: TRANSACTION_TYPES, enumName: 'TransactionType' }) transactionType!: (typeof TRANSACTION_TYPES)[number];
  @ApiProperty({ enum: ['IN', 'OUT'] }) direction!: 'IN' | 'OUT';
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ description: 'Decimal string, always positive' }) quantity!: string;
  @ApiProperty({ description: 'Signed decimal string' }) quantityChange!: string;
  @ApiProperty({ description: 'Decimal string' }) unitCost!: string;
  @ApiProperty({ description: 'Signed decimal string' }) valueChange!: string;
  @ApiProperty({ description: 'Balance at the location after this entry' }) balanceQtyAfter!: string;
  @ApiProperty({ nullable: true, type: String }) createdByName!: string | null;
}

export class ListProductsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ITEM_TYPES, enumName: 'ItemType' })
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: ItemType;

  @ApiPropertyOptional({ format: 'uuid', description: 'Includes sub-categories' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: TRACKING_TYPES, enumName: 'TrackingType' })
  @IsOptional()
  @IsIn(TRACKING_TYPES)
  trackingType?: TrackingType;

  @ApiPropertyOptional({ enum: STOCK_STATUSES, enumName: 'StockStatus' })
  @IsOptional()
  @IsIn(STOCK_STATUSES)
  stockStatus?: StockStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Stock figures for this warehouse only (requires view access)' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Default supplier' })
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'Omit for active and inactive' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  isAsset?: boolean;
}

/** Same filters as the list, without paging (export). */
export class ExportProductsQueryDto extends ListProductsQueryDto {}

export class LookupProductQueryDto {
  @ApiProperty({ description: 'Exact SKU or barcode (case-insensitive), e.g. from a scanner', maxLength: 64 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  code!: string;
}

export class CreateProductDto {
  @ApiProperty({ example: 'NB-LEN-T14', maxLength: 50 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  @Matches(SKU_PATTERN, { message: 'sku may contain letters, digits and . _ - / only' })
  sku!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: '8850000000123', maxLength: 64 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(64)
  @Matches(BARCODE_PATTERN, { message: 'barcode must not contain spaces or non-ASCII characters' })
  barcode?: string | null;

  @ApiProperty({ example: 'Lenovo ThinkPad T14', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  nameTh?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 2000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiProperty({ format: 'uuid', description: 'Item type is taken from the category' })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  unitId!: string;

  @ApiPropertyOptional({ enum: TRACKING_TYPES, enumName: 'TrackingType', default: 'QUANTITY' })
  @IsOptional()
  @IsIn(TRACKING_TYPES)
  trackingType?: TrackingType;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 100 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  brand?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 100 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  model?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
    description: 'Up to 50 attributes; keys ≤ 100 chars, text values ≤ 500 chars',
    example: { cpu: 'Intel Core i5-1345U', ramGb: 16 },
  })
  @IsOptional()
  @IsObject()
  specifications?: Record<string, string | number | boolean>;

  @ApiPropertyOptional({ type: String, example: '32900.00', description: 'Reference price (decimal string)' })
  @DecimalField(false)
  unitPrice?: string;

  @ApiPropertyOptional({ type: String, example: '2' })
  @DecimalField(false)
  minStock?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: '20' })
  @DecimalField(true)
  maxStock?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '4' })
  @DecimalField(true)
  reorderPoint?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  defaultSupplierId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number, minimum: 0, maximum: 600 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(600)
  warrantyMonths?: number | null;

  @ApiPropertyOptional({ default: false, description: 'Requires trackingType SERIALIZED' })
  @IsOptional()
  @IsBoolean()
  isAsset?: boolean;
}

export class UpdateProductDto extends PartialType(CreateProductDto) {}

export class ImageUploadRequestDto {
  @ApiProperty({ example: 'laptop.jpg', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName!: string;

  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] })
  @IsIn(['image/jpeg', 'image/png', 'image/webp'])
  mimeType!: 'image/jpeg' | 'image/png' | 'image/webp';

  @ApiProperty({ maximum: 5 * 1024 * 1024 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5 * 1024 * 1024)
  sizeBytes!: number;
}

export class ImageUploadTicketDto {
  @ApiProperty({ description: 'PUT the file here (Content-Type = mimeType) within 2 hours' }) uploadUrl!: string;
  @ApiProperty({ example: 'PRODUCT/<productId>/<uuid>.jpg' }) storagePath!: string;
  @ApiProperty() bucket!: string;
  @ApiProperty({ example: 'image/jpeg' }) mimeType!: string;
}

export class ConfirmImageDto {
  @ApiProperty({ description: 'storagePath returned by POST /products/:id/image/upload-url' })
  @IsString()
  @MaxLength(300)
  storagePath!: string;

  @ApiProperty({ example: 'laptop.jpg', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName!: string;
}

export class ImportQueryDto {
  @ApiPropertyOptional({ type: Boolean, default: true, description: 'Validate only (default). Send false to save.' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ enum: ['create', 'upsert'], default: 'create', description: 'upsert updates products whose SKU exists' })
  @IsOptional()
  @IsIn(['create', 'upsert'])
  mode?: 'create' | 'upsert';
}

export class ImportErrorDto {
  @ApiProperty({ description: 'Excel row number' }) row!: number;
  @ApiProperty({ nullable: true, type: String, description: 'Column key, e.g. sku' }) column!: string | null;
  @ApiProperty({ example: 'DUPLICATE_SKU' }) code!: string;
  @ApiProperty() message!: string;
}

export class ImportResultDto {
  @ApiProperty() dryRun!: boolean;
  @ApiProperty({ enum: ['create', 'upsert'] }) mode!: 'create' | 'upsert';
  @ApiProperty({ description: 'Data rows read (empty rows skipped)' }) totalRows!: number;
  @ApiProperty({ description: 'No errors: the file can be (or was) imported' }) valid!: boolean;
  @ApiProperty({ description: 'Rows that create a product' }) toCreate!: number;
  @ApiProperty({ description: 'Rows that update an existing product (upsert)' }) toUpdate!: number;
  @ApiProperty({ description: 'Rows identical to the existing product' }) unchanged!: number;
  @ApiProperty({ description: 'Saved (false for dry runs)' }) committed!: boolean;
  @ApiProperty({ type: ImportErrorDto, isArray: true, description: 'At most 500 errors' }) errors!: ImportErrorDto[];
  @ApiProperty() errorCount!: number;
}
