// File: backend/src/modules/locations/dto/location.dto.ts
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim, TrimUpper } from '../../../common/dto/transforms';
import { DecimalField } from '../../products/dto/product.dto';
import { LOCATION_CODE_PATTERN, LOCATION_LEVELS, type LocationLevel } from '../location-codes';

export { LOCATION_LEVELS, type LocationLevel };

export class UnitRefLiteDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
}

export class LocationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ example: 'WH-BKK-HQ' }) warehouseCode!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) parentId!: string | null;
  @ApiProperty({ enum: LOCATION_LEVELS, enumName: 'LocationLevel' }) level!: LocationLevel;
  @ApiProperty({ example: '02' }) code!: string;
  @ApiProperty({ example: 'A-01-03-02' }) fullCode!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty({ example: 'LOC:WH-BKK-HQ:A-01-03-02', description: 'QR payload printed on the label' }) qrCode!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Slots only (decimal string)' }) capacity!: string | null;
  @ApiProperty({ type: UnitRefLiteDto, nullable: true }) capacityUnit!: UnitRefLiteDto | null;
  @ApiProperty({ nullable: true, type: String }) maxWeightKg!: string | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Direct children (active and inactive)' }) childCount!: number;
  @ApiProperty({ description: 'Units on hand in this location and below (all products, decimal string)' }) quantity!: string;
  @ApiProperty({ description: 'Distinct products on hand in this location and below' }) productCount!: number;
  @ApiProperty({ description: 'In-stock / in-repair / damaged assets in this location and below' }) assetCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class LocationTreeNodeDto extends LocationDto {
  @ApiProperty({ type: () => [LocationTreeNodeDto] }) children!: LocationTreeNodeDto[];
}

export class LocationAncestorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: LOCATION_LEVELS, enumName: 'LocationLevel' }) level!: LocationLevel;
  @ApiProperty() code!: string;
  @ApiProperty() fullCode!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty() isActive!: boolean;
}

export class LocationDetailDto extends LocationDto {
  @ApiProperty({ type: LocationAncestorDto, isArray: true, description: 'From the zone down to the parent' }) ancestors!: LocationAncestorDto[];
  @ApiProperty({ nullable: true, type: String }) warehouseName!: string | null;
}

export class LocationStockLineDto {
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ enum: ['QUANTITY', 'SERIALIZED'], enumName: 'TrackingType' }) trackingType!: 'QUANTITY' | 'SERIALIZED';
  @ApiProperty({ type: UnitRefLiteDto }) unit!: UnitRefLiteDto;
  @ApiProperty() quantity!: string;
  @ApiProperty() avgCost!: string;
  @ApiProperty() totalValue!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastMovementAt!: string | null;
}

export class LocationAssetDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'AST-000101' }) assetCode!: string;
  @ApiProperty() serialNumber!: string;
  @ApiProperty({ example: 'IN_STOCK' }) status!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty() locationCode!: string;
}

export class LocationContentsDto {
  @ApiProperty({ type: LocationStockLineDto, isArray: true }) stock!: LocationStockLineDto[];
  @ApiProperty({ type: LocationAssetDto, isArray: true }) assets!: LocationAssetDto[];
  @ApiProperty({ description: 'true when more than the returned rows exist' }) truncated!: boolean;
}

export class LocationTreeQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active locations' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeInactive?: boolean;
}

export class ListLocationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: LOCATION_LEVELS, enumName: 'LocationLevel' })
  @IsOptional()
  @IsIn(LOCATION_LEVELS)
  level?: LocationLevel;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only this location and its descendants' })
  @IsOptional()
  @IsUUID()
  withinId?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active locations' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeInactive?: boolean;
}

export class LocationContentsQueryDto {
  @ApiPropertyOptional({ type: Boolean, default: true, description: 'Include everything below the location' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeChildren?: boolean;
}

export class LookupLocationQueryDto {
  @ApiProperty({ description: 'QR payload "LOC:<warehouse>:<full code>", or a full code together with warehouseId', maxLength: 100 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  code!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Required when code is a plain full code' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

const LocationCode = () =>
  applyDecorators(TrimUpper(), IsString(), Matches(LOCATION_CODE_PATTERN, { message: '$property must be 1-10 letters A-Z or digits (no "-")' }));

export class CreateLocationDto {
  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid', description: 'null / omitted = a zone at the warehouse root' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  parentId?: string | null;

  @ApiProperty({ example: '05', description: 'Local code; the full code is parent full code + "-" + code' })
  @LocationCode()
  code!: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  name?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: '20', description: 'Slots only' })
  @DecimalField(true)
  capacity?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  capacityUnitId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: '150' })
  @DecimalField(true)
  maxWeightKg?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  sortOrder?: number;
}

/** The parent (and so the level) cannot change; renaming rewrites the subtree's full codes and QR payloads. */
export class UpdateLocationDto {
  @ApiPropertyOptional({ example: '05' })
  @IsOptional()
  @LocationCode()
  code?: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  name?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @DecimalField(true)
  capacity?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  capacityUnitId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @DecimalField(true)
  maxWeightKg?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  sortOrder?: number;
}

export class BulkLevelDto {
  @ApiPropertyOptional({ type: [String], example: ['A', 'B', 'C'], description: 'Explicit codes (instead of from/to)' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @Matches(/^\s*[A-Za-z0-9]{1,10}\s*$/, { each: true, message: 'each code must be 1-10 letters A-Z or digits' })
  codes?: string[];

  @ApiPropertyOptional({ example: 1, minimum: 0, maximum: 9999 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9999)
  from?: number;

  @ApiPropertyOptional({ example: 10, minimum: 0, maximum: 9999 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9999)
  to?: number;

  @ApiPropertyOptional({ example: 2, minimum: 1, maximum: 4, description: 'Zero padding (default 2): 2 -> 01, 02 …' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  pad?: number;

  @ApiPropertyOptional({ example: 'R', maxLength: 4 })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{0,4}$/, { message: 'prefix must be up to 4 letters or digits' })
  prefix?: string;
}

export class BulkCreateLocationsDto {
  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid', description: 'Grid parent; null = create zones at the root' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  parentId?: string | null;

  @ApiProperty({ type: [BulkLevelDto], description: 'One entry per level below the parent, e.g. racks, shelves, slots' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => BulkLevelDto)
  levels!: BulkLevelDto[];

  @ApiPropertyOptional({ nullable: true, type: String, example: '20', description: 'Capacity of each new slot' })
  @DecimalField(true)
  slotCapacity?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  slotCapacityUnitId?: string | null;
}

export class BulkCreateResultDto {
  @ApiProperty({ description: 'Locations created' }) created!: number;
  @ApiProperty({ description: 'Locations of the grid that already existed (kept as they are)' }) existing!: number;
  @ApiProperty({ type: [String], format: 'uuid', description: 'Ids of the created locations, parents first' }) createdIds!: string[];
}
