// File: backend/src/modules/departments/dto/department.dto.ts
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { MasterCode } from '../../master-data/shared';

export class DepartmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'IT' }) code!: string;
  @ApiProperty({ example: 'Information Technology' }) name!: string;
  @ApiProperty({ nullable: true, type: String, example: 'เทคโนโลยีสารสนเทศ' }) nameTh!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) parentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) parentCode!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'CC-100' }) costCenter!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Active users in this department' }) userCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class ListDepartmentsQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active departments' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeInactive?: boolean;

  @ApiPropertyOptional({ maxLength: 100, description: 'Matches code, name or Thai name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreateDepartmentDto {
  @ApiProperty({ example: 'PUR', maxLength: 30 })
  @MasterCode()
  code!: string;

  @ApiProperty({ example: 'Purchasing', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'จัดซื้อ', maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  nameTh?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  parentId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'CC-700', maxLength: 50 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(50)
  costCenter?: string | null;
}

export class UpdateDepartmentDto extends PartialType(CreateDepartmentDto) {}
