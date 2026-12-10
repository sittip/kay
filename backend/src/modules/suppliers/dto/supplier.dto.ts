// File: backend/src/modules/suppliers/dto/supplier.dto.ts
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { MasterCode } from '../../master-data/shared';

export class SupplierDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'SUP-ITS' }) code!: string;
  @ApiProperty({ example: 'IT Supply Co., Ltd.' }) name!: string;
  @ApiProperty({ nullable: true, type: String, example: '0105500000011' }) taxId!: string | null;
  @ApiProperty({ nullable: true, type: String }) contactName!: string | null;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ nullable: true, type: String }) email!: string | null;
  @ApiProperty({ nullable: true, type: String }) address!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Net 30' }) paymentTerms!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Products with this default supplier' }) productCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class ListSuppliersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Omit for all suppliers' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateSupplierDto {
  @ApiProperty({ example: 'SUP-ABC', maxLength: 30 })
  @MasterCode()
  code!: string;

  @ApiProperty({ example: 'ABC Trading Co., Ltd.', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: '0105500000099', maxLength: 20 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(20)
  @Matches(/^[A-Za-z0-9-]+$/, { message: 'taxId may contain letters, digits and - only' })
  taxId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  contactName?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: '02-000-0000', maxLength: 30 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(30)
  @Matches(/^[0-9+\-() ]*$/, { message: 'phone may contain digits, spaces and + - ( ) only' })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'sales@abc.example.com', maxLength: 254 })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? (value.trim() === '' ? null : value.trim().toLowerCase()) : value))
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 1000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  address?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'Net 30', maxLength: 100 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(100)
  paymentTerms?: string | null;
}

export class UpdateSupplierDto extends PartialType(CreateSupplierDto) {}
