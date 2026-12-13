// File: backend/src/modules/roles/dto/role.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PERMISSIONS } from '../../../common/authz/permissions';

export const WAREHOUSE_SCOPES = ['ALL', 'VIEW_ALL', 'ASSIGNED'] as const;

export class RoleDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'WAREHOUSE_STAFF' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ enum: PERMISSIONS, isArray: true }) permissions!: string[];
  @ApiProperty() isSystem!: boolean;
  @ApiProperty({ description: 'Number of users (active and inactive) with this role' }) userCount!: number;
  @ApiProperty({ enum: WAREHOUSE_SCOPES, description: 'ALL: every warehouse; VIEW_ALL: view all, operate where granted; ASSIGNED: granted warehouses only' })
  warehouseScope!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty() version!: string;
}

export class PermissionInfoDto {
  @ApiProperty({ enum: PERMISSIONS }) code!: string;
  @ApiProperty({ example: 'stock', description: 'Grouping for the permission editor' }) group!: string;
}

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UpdateRoleDto {
  @ApiPropertyOptional({ description: 'Locked for system roles' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : trim({ value })))
  @IsString()
  @MaxLength(100)
  nameTh?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : trim({ value })))
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ enum: PERMISSIONS, isArray: true, description: 'Replaces the whole permission set. Locked for SUPER_ADMIN.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PERMISSIONS.length)
  @ArrayUnique()
  @IsIn(PERMISSIONS, { each: true, message: 'unknown permission: $value' })
  permissions?: string[];

  @ApiPropertyOptional({ enum: WAREHOUSE_SCOPES, description: 'Custom roles only' })
  @IsOptional()
  @IsIn(WAREHOUSE_SCOPES)
  warehouseScope?: string;
}

export class CreateRoleDto {
  @ApiProperty({ example: 'STORE_SUPERVISOR', description: 'Permanent: upper case letters, digits and _' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,49}$/, { message: 'code must be 2-50 characters: A-Z, 0-9 and _, starting with a letter' })
  code!: string;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : trim({ value })))
  @IsString()
  @MaxLength(100)
  nameTh?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : trim({ value })))
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiProperty({ enum: WAREHOUSE_SCOPES })
  @IsIn(WAREHOUSE_SCOPES)
  warehouseScope!: string;

  @ApiProperty({ enum: PERMISSIONS, isArray: true })
  @IsArray()
  @ArrayMaxSize(PERMISSIONS.length)
  @ArrayUnique()
  @IsIn(PERMISSIONS, { each: true, message: 'unknown permission: $value' })
  permissions!: string[];
}
