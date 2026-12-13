// File: backend/src/modules/stock/dto/inventory.dto.ts
// Inventory queries: balances per product per slot, availability for issuing, and the stock ledger.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';
import { ITEM_TYPES, type ItemType } from '../../categories/dto/category.dto';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { QueryBoolean } from '../../../common/dto/transforms';
import { DOCUMENT_TYPES, type DocumentType } from './stock-document.dto';
import { ASSET_STATUSES, type AssetStatus } from '../../assets/asset-rules';


export class InventoryBalancesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'A location: balances in it and everything below it' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Category and its sub-categories' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: ITEM_TYPES, enumName: 'ItemType' })
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: ItemType;

  @ApiPropertyOptional({ type: Boolean, description: 'Include empty balances (quantity 0); default false' })
  @IsOptional()
  @QueryBoolean()
  includeZero?: boolean;
}

export class InventoryBalanceDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ enum: ITEM_TYPES, enumName: 'ItemType' }) itemType!: ItemType;
  @ApiProperty({ enum: ['QUANTITY', 'SERIALIZED'] }) trackingType!: 'QUANTITY' | 'SERIALIZED';
  @ApiProperty() unitCode!: string;
  @ApiProperty() unitAllowsDecimal!: boolean;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastMovementAt!: string | null;
}

export class AvailabilityQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId!: string;

  @ApiPropertyOptional({
    enum: ['issue', 'transfer'],
    description: 'issue (default): IN_STOCK assets (never DAMAGED) · transfer: also DAMAGED, REPAIRED and on-shelf assets in repair (those need asset.override)',
  })
  @IsOptional()
  @IsIn(['issue', 'transfer'])
  purpose?: 'issue' | 'transfer';
}

export class AvailableSlotDto {
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty() locationActive!: boolean;
  @ApiProperty({ description: 'Decimal string' }) quantity!: string;
}

export class AvailableAssetDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() assetCode!: string;
  @ApiProperty() serialNumber!: string;
  @ApiProperty() condition!: string;
  @ApiProperty({ enum: ASSET_STATUSES, enumName: 'AssetStatus' }) status!: AssetStatus;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) warrantyEnd!: string | null;
}

export class AvailabilityDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ nullable: true, type: String }) productNameTh!: string | null;
  @ApiProperty({ enum: ['QUANTITY', 'SERIALIZED'] }) trackingType!: 'QUANTITY' | 'SERIALIZED';
  @ApiProperty() unitCode!: string;
  @ApiProperty() unitAllowsDecimal!: boolean;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ description: 'Decimal string: total on hand in the warehouse' }) totalQuantity!: string;
  @ApiProperty({ type: [AvailableSlotDto], description: 'Slots with quantity > 0, largest first' }) slots!: AvailableSlotDto[];
  @ApiProperty({ type: [AvailableAssetDto], description: 'SERIALIZED: IN_STOCK assets in the warehouse (plus DAMAGED / repair statuses for a transfer)' }) assets!: AvailableAssetDto[];
}

export class LedgerQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Exact slot' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  transactionId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Movements of one lot' })
  @IsOptional()
  @IsUUID()
  lotId?: string;

  @ApiPropertyOptional({ enum: DOCUMENT_TYPES, enumName: 'TransactionType' })
  @IsOptional()
  @IsIn(DOCUMENT_TYPES)
  transactionType?: DocumentType;

  @ApiPropertyOptional({ format: 'date', description: 'Posted on or after (Asia/Bangkok)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateFrom?: string;

  @ApiPropertyOptional({ format: 'date', description: 'Posted on or before (Asia/Bangkok)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateTo?: string;
}

export class LedgerEntryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'Strictly increasing posting order' }) entryNo!: number;
  @ApiProperty({ format: 'date-time' }) postedAt!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty() transactionNo!: string;
  @ApiProperty({ enum: DOCUMENT_TYPES, enumName: 'TransactionType' }) transactionType!: DocumentType;
  @ApiProperty({ enum: ['IN', 'OUT'] }) direction!: 'IN' | 'OUT';
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() locationCode!: string;
  @ApiProperty({ nullable: true, type: String }) assetCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid', description: 'Lot the quantity moved in or out of (null only for rows posted before lots existed)' }) lotId!: string | null;
  @ApiProperty({ nullable: true, type: String }) lotNo!: string | null;
  @ApiProperty({ description: 'Decimal string, signed' }) quantityChange!: string;
  @ApiProperty({ description: 'Decimal string' }) balanceQtyAfter!: string;
  @ApiProperty() createdByName!: string;
}
