// File: backend/src/modules/lots/dto/lot.dto.ts
// Lots: one receipt line of a product (or the OPENING lot holding stock from before lots existed).
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { applyDecorators } from '@nestjs/common';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { EmptyToNull, QueryBoolean } from '../../../common/dto/transforms';
import { DateOnly } from '../../stock/dto/stock-document.dto';

export const LOT_KINDS = ['RECEIPT', 'OPENING'] as const;
export type LotKind = (typeof LOT_KINDS)[number];
export const LOT_SORTS = ['lotNo', 'receivedAt', 'sku', 'warrantyEnd', 'onHand'] as const;

const OptionalText = (max: number) =>
  applyDecorators(ApiPropertyOptional({ type: String, nullable: true, maxLength: max }), IsOptional(), EmptyToNull(), IsString(), MaxLength(max));

export class ListLotsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Lots received into, or holding stock in, this warehouse' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ enum: LOT_KINDS, enumName: 'LotKind' })
  @IsOptional()
  @IsIn(LOT_KINDS)
  kind?: LotKind;

  @ApiPropertyOptional({ type: Boolean, description: 'Only lots with stock on hand' })
  @IsOptional()
  @QueryBoolean()
  hasStock?: boolean;
}

export class UpdateLotDto {
  @OptionalText(100) brand?: string | null;
  @OptionalText(100) model?: string | null;
  @OptionalText(1000) specification?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  warrantyStart?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @EmptyToNull()
  @DateOnly()
  warrantyEnd?: string | null;

  @OptionalText(500) remarks?: string | null;
}

export class LotDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() lotNo!: string;
  @ApiProperty({ enum: LOT_KINDS, enumName: 'LotKind' }) kind!: LotKind;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ enum: ['QUANTITY', 'SERIALIZED'] }) trackingType!: 'QUANTITY' | 'SERIALIZED';
  @ApiProperty() unitCode!: string;
  @ApiProperty({ format: 'uuid', description: 'Warehouse the lot was received into' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) receiptTransactionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) receiptTransactionNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) supplierId!: string | null;
  @ApiProperty({ nullable: true, type: String }) supplierName!: string | null;
  @ApiProperty({ format: 'date-time' }) receivedAt!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Decimal string; null for an OPENING lot' }) receivedQuantity!: string | null;
  @ApiProperty({ description: 'Decimal string: on hand now, all locations' }) onHandQuantity!: string;
  @ApiProperty({ nullable: true, type: String }) brand!: string | null;
  @ApiProperty({ nullable: true, type: String }) model!: string | null;
  @ApiProperty({ nullable: true, type: String }) specification!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyStart!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyEnd!: string | null;
  @ApiProperty({ nullable: true, type: String }) remarks!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty() version!: string;
}

export class LotLocationBalanceDto {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
}

export class LotDetailDto extends LotDto {
  @ApiProperty({ type: [LotLocationBalanceDto], description: 'Where the lot is now (quantity > 0)' }) balances!: LotLocationBalanceDto[];
  @ApiProperty({ description: 'SERIALIZED: items received in the lot' }) assetCount!: number;
  @ApiProperty({ description: 'Ledger movements of the lot' }) movementCount!: number;
  @ApiProperty({ description: 'Whether the user may edit the descriptive fields' }) canEdit!: boolean;
}

export class LotBalancesQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'One slot' })
  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class LotBalanceDto {
  @ApiProperty({ format: 'uuid' }) lotId!: string;
  @ApiProperty() lotNo!: string;
  @ApiProperty({ enum: LOT_KINDS, enumName: 'LotKind' }) kind!: LotKind;
  @ApiProperty({ format: 'date-time' }) receivedAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyEnd!: string | null;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
}
