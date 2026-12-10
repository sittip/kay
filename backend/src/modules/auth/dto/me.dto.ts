// File: backend/src/modules/auth/dto/me.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PERMISSIONS } from '../../../common/authz/permissions';
import { DepartmentRefDto, RoleRefDto } from '../../users/dto/user.dto';

export class MyWarehouseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'WH-BKK-HQ' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ example: 'BKK' }) branchCode!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() canView!: boolean;
  @ApiProperty() canOperate!: boolean;
  @ApiProperty() canAdjust!: boolean;
  @ApiProperty() isCustodian!: boolean;
}

export class MeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'somchai@example.com' }) email!: string;
  @ApiProperty({ nullable: true, type: String, example: 'EMP-0101' }) employeeCode!: string | null;
  @ApiProperty({ example: 'Somchai Jaidee' }) fullName!: string;
  @ApiProperty({ nullable: true, type: String, example: 'สมชาย ใจดี' }) fullNameTh!: string | null;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ nullable: true, type: String }) position!: string | null;
  @ApiProperty({ enum: ['th', 'en'] }) locale!: 'th' | 'en';
  @ApiProperty({ type: RoleRefDto }) role!: RoleRefDto;
  @ApiProperty({ type: DepartmentRefDto, nullable: true }) department!: DepartmentRefDto | null;
  @ApiProperty({ enum: PERMISSIONS, isArray: true }) permissions!: string[];
  @ApiProperty({ enum: ['ALL', 'VIEW_ALL', 'ASSIGNED'] }) warehouseScope!: 'ALL' | 'VIEW_ALL' | 'ASSIGNED';
  @ApiProperty({ type: MyWarehouseDto, isArray: true }) warehouses!: MyWarehouseDto[];
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastLoginAt!: string | null;
}

export class UpdateMeDto {
  @ApiPropertyOptional({ enum: ['th', 'en'] })
  @IsOptional()
  @IsIn(['th', 'en'])
  locale?: 'th' | 'en';

  @ApiPropertyOptional({ example: '081-234-5678', nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  @Matches(/^[0-9+\-() ]*$/, { message: 'phone may contain digits, spaces and + - ( ) only' })
  phone?: string | null;
}
