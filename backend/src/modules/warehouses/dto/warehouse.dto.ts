// File: backend/src/modules/warehouses/dto/warehouse.dto.ts
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { MasterCode } from '../../master-data/shared';

export class UserRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ nullable: true, type: String }) fullNameTh!: string | null;
}

export class WarehouseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'WH-BKK-HQ', description: 'Never changes (QR codes of locations contain it)' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ example: 'BKK' }) branchCode!: string;
  @ApiProperty({ nullable: true, type: String }) branchName!: string | null;
  @ApiProperty({ nullable: true, type: String }) address!: string | null;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ type: UserRefDto, nullable: true }) manager!: UserRefDto | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Effective for the caller' }) canOperate!: boolean;
  @ApiProperty({ description: 'Effective for the caller' }) canAdjust!: boolean;
  @ApiProperty({ description: 'Active locations (all levels)' }) locationCount!: number;
  @ApiProperty({ description: 'Active slots (where stock is stored)' }) slotCount!: number;
  @ApiProperty({ description: 'Distinct products with stock on hand' }) productCount!: number;
  @ApiProperty({ description: 'Stock value at moving-average cost (decimal string)', example: '125000.5' }) totalValue!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class ListWarehousesQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active warehouses' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeInactive?: boolean;
}

const PHONE_PATTERN = /^[0-9+\-() ]*$/;

export class CreateWarehouseDto {
  @ApiProperty({ example: 'WH-RYG', maxLength: 30 })
  @MasterCode()
  code!: string;

  @ApiProperty({ example: 'Rayong Plant Store', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'คลังโรงงานระยอง', maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  nameTh?: string | null;

  @ApiProperty({ example: 'RYG', maxLength: 30, description: 'Branch / site code' })
  @MasterCode()
  branchCode!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'สาขาระยอง', maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  branchName?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 1000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  address?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: '038-000-000', maxLength: 30 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(30)
  @Matches(PHONE_PATTERN, { message: 'phone may contain digits, spaces and + - ( ) only' })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid', description: 'Active user in charge (custodian)' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  managerId?: string | null;
}

/** The code is not updatable (location QR codes contain it). */
export class UpdateWarehouseDto extends PartialType(OmitType(CreateWarehouseDto, ['code'] as const)) {}
