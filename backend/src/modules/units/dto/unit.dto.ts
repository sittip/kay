// File: backend/src/modules/units/dto/unit.dto.ts
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { MasterCode } from '../../master-data/shared';

export class UnitDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'PCS' }) code!: string;
  @ApiProperty({ example: 'Piece' }) name!: string;
  @ApiProperty({ nullable: true, type: String, example: 'ชิ้น' }) nameTh!: string | null;
  @ApiProperty({ description: 'Quantities may have decimals (e.g. metres of cable)' }) allowDecimal!: boolean;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Products using this unit' }) productCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class ListUnitsQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active units' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeInactive?: boolean;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreateUnitDto {
  @ApiProperty({ example: 'KG', maxLength: 30 })
  @MasterCode()
  code!: string;

  @ApiProperty({ example: 'Kilogram', maxLength: 100 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'กิโลกรัม', maxLength: 100 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  nameTh?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  allowDecimal?: boolean;
}

export class UpdateUnitDto extends PartialType(CreateUnitDto) {}
