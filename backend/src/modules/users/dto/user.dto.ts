// File: backend/src/modules/users/dto/user.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

/** Query-string booleans: only the literals "true"/"false" are accepted. */
const toBoolean = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const emptyToNull = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? null : typeof value === 'string' ? value.trim() : value);

export class RoleRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'WAREHOUSE_STAFF' }) code!: string;
  @ApiProperty({ example: 'Warehouse Staff' }) name!: string;
  @ApiProperty({ nullable: true, type: String, example: 'เจ้าหน้าที่คลัง' }) nameTh!: string | null;
}

export class DepartmentRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'IT' }) code!: string;
  @ApiProperty({ example: 'Information Technology' }) name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String, example: 'EMP-0101' }) employeeCode!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'somchai@example.com' }) email!: string | null;
  @ApiProperty({ example: 'Somchai Jaidee' }) fullName!: string;
  @ApiProperty({ nullable: true, type: String }) fullNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ nullable: true, type: String }) position!: string | null;
  @ApiProperty({ enum: ['th', 'en'] }) locale!: 'th' | 'en';
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Linked to a Supabase login' }) isLinked!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastLoginAt!: string | null;
  @ApiProperty({ type: RoleRefDto }) role!: RoleRefDto;
  @ApiProperty({ type: DepartmentRefDto, nullable: true }) department!: DepartmentRefDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)', example: '1765335600123456' }) version!: string;
}

export class WarehouseAccessDto {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ example: 'WH-BKK-HQ' }) warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty() canView!: boolean;
  @ApiProperty() canOperate!: boolean;
  @ApiProperty() canAdjust!: boolean;
  @ApiProperty() isCustodian!: boolean;
}

export class UserDetailDto extends UserDto {
  @ApiProperty({ type: WarehouseAccessDto, isArray: true }) warehouseAccess!: WarehouseAccessDto[];
}

export class ListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Has a Supabase login' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isLinked?: boolean;
}

export class CreateUserDto {
  @ApiPropertyOptional({ example: 'EMP-0201', nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Za-z0-9._-]+$/, { message: 'employeeCode may contain letters, digits, . _ - only' })
  employeeCode?: string | null;

  @ApiPropertyOptional({ example: 'new.user@example.com', nullable: true, type: String, description: 'Required to log in or to send an invitation' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : trimLower({ value })))
  @IsEmail({}, { message: 'email must be a valid e-mail address' })
  @MaxLength(254)
  email?: string | null;

  @ApiProperty({ example: 'Wanna Suksai' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName!: string;

  @ApiPropertyOptional({ example: 'วรรณา สุขใส', nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(150)
  fullNameTh?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(30)
  @Matches(/^[0-9+\-() ]*$/, { message: 'phone may contain digits, spaces and + - ( ) only' })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(100)
  position?: string | null;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  roleId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  @IsOptional()
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ enum: ['th', 'en'], default: 'th' })
  @IsOptional()
  @IsIn(['th', 'en'])
  locale?: 'th' | 'en';

  @ApiPropertyOptional({ default: false, description: 'Send a Supabase invitation e-mail after creating the user' })
  @IsOptional()
  @IsBoolean()
  sendInvite?: boolean;
}

export class UpdateUserDto {
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Za-z0-9._-]+$/, { message: 'employeeCode may contain letters, digits, . _ - only' })
  employeeCode?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : trimLower({ value })))
  @IsEmail({}, { message: 'email must be a valid e-mail address' })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(150)
  fullNameTh?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(30)
  @Matches(/^[0-9+\-() ]*$/, { message: 'phone may contain digits, spaces and + - ( ) only' })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(100)
  position?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  @IsOptional()
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ enum: ['th', 'en'] })
  @IsOptional()
  @IsIn(['th', 'en'])
  locale?: 'th' | 'en';

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class WarehouseAccessItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ default: false, description: 'Stock in / out / transfer / return / count' })
  @IsOptional()
  @IsBoolean()
  canOperate?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Adjustments and posting stock counts (requires canOperate)' })
  @IsOptional()
  @IsBoolean()
  canAdjust?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCustodian?: boolean;
}

export class ReplaceWarehouseAccessDto {
  @ApiProperty({ type: WarehouseAccessItemDto, isArray: true, description: 'Replaces the whole set; [] removes all access' })
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique((i: WarehouseAccessItemDto) => i.warehouseId, { message: 'warehouseId must be unique' })
  @ValidateNested({ each: true })
  @Type(() => WarehouseAccessItemDto)
  items!: WarehouseAccessItemDto[];
}

export class InviteResultDto {
  @ApiProperty({ enum: ['NOT_REQUESTED', 'SENT', 'FAILED'] }) status!: 'NOT_REQUESTED' | 'SENT' | 'FAILED';
  @ApiPropertyOptional({ example: 'SUPABASE_NOT_CONFIGURED' }) errorCode?: string;
}

export class CreateUserResultDto {
  @ApiProperty({ type: UserDetailDto }) user!: UserDetailDto;
  @ApiProperty({ type: InviteResultDto }) invite!: InviteResultDto;
}
