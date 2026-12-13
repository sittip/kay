// File: backend/src/modules/categories/dto/category.dto.ts
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { EmptyToNull, QueryBoolean, Trim } from '../../../common/dto/transforms';
import { MasterCode } from '../../master-data/shared';

export const ITEM_TYPES = [
  'IT_EQUIPMENT',
  'ELECTRONIC_EQUIPMENT',
  'SPARE_PART',
  'OFFICE_SUPPLY',
  'CONSUMABLE',
  'TOOL_EQUIPMENT',
  'GENERAL_ASSET',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export class CategoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'IT-NB' }) code!: string;
  @ApiProperty({ example: 'Notebooks' }) name!: string;
  @ApiProperty({ nullable: true, type: String, example: 'โน้ตบุ๊ก' }) nameTh!: string | null;
  @ApiProperty({ enum: ITEM_TYPES, enumName: 'ItemType' }) itemType!: ItemType;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) parentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) parentCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Products directly in this category' }) productCount!: number;
  @ApiProperty({ description: 'Direct sub-categories' }) childCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ description: 'Opaque version for If-Match (also sent as ETag)' }) version!: string;
}

export class CategoryTreeNodeDto extends CategoryDto {
  @ApiProperty({ type: () => [CategoryTreeNodeDto] }) children!: CategoryTreeNodeDto[];
}

export class ListCategoriesQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active categories' })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeInactive?: boolean;

  @ApiPropertyOptional({ enum: ITEM_TYPES, enumName: 'ItemType' })
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: ItemType;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreateCategoryDto {
  @ApiProperty({ example: 'IT-TAB', maxLength: 30 })
  @MasterCode()
  code!: string;

  @ApiProperty({ example: 'Tablets', maxLength: 200 })
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'แท็บเล็ต', maxLength: 200 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(200)
  nameTh?: string | null;

  @ApiPropertyOptional({ enum: ITEM_TYPES, enumName: 'ItemType', description: 'Required for a root category; a sub-category inherits it from the parent' })
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: ItemType;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  parentId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 1000 })
  @IsOptional()
  @EmptyToNull()
  @IsString()
  @MaxLength(1000)
  description?: string | null;
}

export class UpdateCategoryDto extends PartialType(CreateCategoryDto) {}
