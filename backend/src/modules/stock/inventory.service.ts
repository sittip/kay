// File: backend/src/modules/stock/inventory.service.ts
// Read side of the stock engine: balances, availability for issuing and the ledger.
import { Injectable } from '@nestjs/common';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse } from '../../common/auth/auth-user';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService } from '../../database/database.service';
import { iso, notFound } from '../master-data/shared';
import { REPAIR_ASSET_STATUSES, TRANSFERABLE_FROM, type AssetStatus } from '../assets/asset-rules';
import {
  AvailabilityDto,
  AvailabilityQueryDto,
  InventoryBalanceDto,
  InventoryBalancesQueryDto,
  LedgerEntryDto,
  LedgerQueryDto,
} from './dto/inventory.dto';

const BALANCE_SORTS = {
  sku: 'p.sku',
  productName: 'p.name',
  warehouseCode: 'w.code',
  locationCode: 'l.full_code',
  quantity: 'b.quantity',
  lastMovementAt: 'b.last_movement_at',
};

const BKK_DAY_START = (p: string) => `(${p}::date::timestamp AT TIME ZONE 'Asia/Bangkok')`;

class Where {
  readonly params: unknown[] = [];
  readonly clauses: string[] = [];
  add(sql: (p: string) => string, value: unknown): void {
    this.params.push(value);
    this.clauses.push(sql(`$${this.params.length}`));
  }
  get sql(): string {
    return this.clauses.length ? `WHERE ${this.clauses.join(' AND ')}` : '';
  }
}

@Injectable()
export class InventoryService {
  constructor(private readonly db: DatabaseService) {}

  async balances(user: AuthUser, query: InventoryBalancesQueryDto): Promise<Page<InventoryBalanceDto>> {
    const where = new Where();
    this.scope(user, where, 'b.warehouse_id', query.warehouseId);
    if (!query.includeZero) where.clauses.push('b.quantity > 0');
    if (query.locationId) {
      where.add((p) => `(l.id = ${p} OR l.path LIKE (SELECT path FROM warehouse_locations WHERE id = ${p}) || '/%')`, query.locationId);
    }
    if (query.productId) where.add((p) => `b.product_id = ${p}`, query.productId);
    if (query.itemType) where.add((p) => `p.item_type = ${p}::item_type`, query.itemType);
    if (query.categoryId) {
      where.add(
        (p) => `p.category_id IN (WITH RECURSIVE sub AS (SELECT id FROM categories WHERE id = ${p}
                                  UNION ALL SELECT k.id FROM categories k JOIN sub ON k.parent_id = sub.id) SELECT id FROM sub)`,
        query.categoryId,
      );
    }
    if (query.search?.trim()) {
      where.add((p) => `(p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR p.barcode ILIKE ${p} OR l.full_code ILIKE ${p})`, likePattern(query.search));
    }
    const from = `FROM stock_balances b
      JOIN products p ON p.id = b.product_id
      JOIN units u ON u.id = p.unit_id
      JOIN warehouses w ON w.id = b.warehouse_id
      JOIN warehouse_locations l ON l.id = b.location_id`;
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${from} ${where.sql}`, where.params);
    const orderBy = buildOrderBy(query.sort, BALANCE_SORTS, 'sku:asc,warehouseCode:asc,locationCode:asc', 'b.id');
    const params = [...where.params, query.pageSize, (query.page - 1) * query.pageSize];
    const { rows } = await this.db.query<{
      product_id: string;
      sku: string;
      name: string;
      name_th: string | null;
      item_type: InventoryBalanceDto['itemType'];
      tracking_type: 'QUANTITY' | 'SERIALIZED';
      unit_code: string;
      allow_decimal: boolean;
      warehouse_id: string;
      warehouse_code: string;
      location_id: string;
      location_code: string;
      quantity: string;
      last_movement_at: Date | null;
    }>(
      `SELECT b.product_id, p.sku::text AS sku, p.name, p.name_th, p.item_type, p.tracking_type, u.code::text AS unit_code, u.allow_decimal,
              b.warehouse_id, w.code::text AS warehouse_code, b.location_id, l.full_code::text AS location_code,
              trim_scale(b.quantity)::text AS quantity,
              b.last_movement_at
         ${from} ${where.sql}
        ORDER BY ${orderBy}
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(
      rows.map((r) => ({
        productId: r.product_id,
        sku: r.sku,
        productName: r.name,
        productNameTh: r.name_th,
        itemType: r.item_type,
        trackingType: r.tracking_type,
        unitCode: r.unit_code,
        unitAllowsDecimal: r.allow_decimal,
        warehouseId: r.warehouse_id,
        warehouseCode: r.warehouse_code,
        locationId: r.location_id,
        locationCode: r.location_code,
        quantity: r.quantity,
        lastMovementAt: iso(r.last_movement_at),
      })),
      count[0].total,
      query,
    );
  }

  /**
   * What can be issued (or moved): slots with stock and (serialized) the assets of one product in one warehouse —
   * IN_STOCK for an issue (never DAMAGED); for a transfer also DAMAGED, REPAIRED and assets in repair that sit on a slot.
   */
  async availability(user: AuthUser, query: AvailabilityQueryDto): Promise<AvailabilityDto> {
    if (!canAccessWarehouse(user, query.warehouseId, 'view')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const { rows: products } = await this.db.query<{
      id: string;
      sku: string;
      name: string;
      name_th: string | null;
      tracking_type: 'QUANTITY' | 'SERIALIZED';
      unit_code: string;
      allow_decimal: boolean;
      is_active: boolean;
    }>(
      `SELECT p.id, p.sku::text AS sku, p.name, p.name_th, p.tracking_type, u.code::text AS unit_code, u.allow_decimal, p.is_active
         FROM products p JOIN units u ON u.id = p.unit_id WHERE p.id = $1`,
      [query.productId],
    );
    const product = products[0];
    if (!product) throw notFound('product', query.productId);
    const { rows: slots } = await this.db.query<{ location_id: string; location_code: string; is_active: boolean; quantity: string }>(
      `SELECT b.location_id, l.full_code::text AS location_code, l.is_active, trim_scale(b.quantity)::text AS quantity
         FROM stock_balances b JOIN warehouse_locations l ON l.id = b.location_id
        WHERE b.product_id = $1 AND b.warehouse_id = $2 AND b.quantity > 0
        ORDER BY b.quantity DESC, l.full_code`,
      [product.id, query.warehouseId],
    );
    const { rows: assets } =
      product.tracking_type === 'SERIALIZED'
        ? await this.db.query<{
            id: string;
            asset_code: string;
            serial_number: string;
            condition: string;
            status: AssetStatus;
            location_id: string;
            location_code: string;
            warranty_end: string | null;
          }>(
            `SELECT a.id, a.asset_code::text AS asset_code, a.serial_number::text AS serial_number, a.condition, a.status, a.location_id,
                    l.full_code::text AS location_code, to_char(a.warranty_end, 'YYYY-MM-DD') AS warranty_end
               FROM assets a JOIN warehouse_locations l ON l.id = a.location_id
              WHERE a.product_id = $1 AND a.warehouse_id = $2 AND a.status = ANY($3::asset_status[])
              ORDER BY a.status <> 'IN_STOCK', l.full_code, a.asset_code`,
            [product.id, query.warehouseId, query.purpose === 'transfer' ? [...new Set([...TRANSFERABLE_FROM, ...REPAIR_ASSET_STATUSES])] : ['IN_STOCK']],
          )
        : { rows: [] };
    const { rows: totalRows } = await this.db.query<{ total: string }>(
      `SELECT trim_scale(COALESCE(sum(quantity), 0))::text AS total FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2`,
      [product.id, query.warehouseId],
    );
    return {
      productId: product.id,
      sku: product.sku,
      productName: product.name,
      productNameTh: product.name_th,
      trackingType: product.tracking_type,
      unitCode: product.unit_code,
      unitAllowsDecimal: product.allow_decimal,
      isActive: product.is_active,
      warehouseId: query.warehouseId,
      totalQuantity: totalRows[0].total,
      slots: slots.map((s) => ({ locationId: s.location_id, locationCode: s.location_code, locationActive: s.is_active, quantity: s.quantity })),
      assets: assets.map((a) => ({
        id: a.id,
        assetCode: a.asset_code,
        serialNumber: a.serial_number,
        condition: a.condition,
        status: a.status,
        locationId: a.location_id,
        locationCode: a.location_code,
        warrantyEnd: a.warranty_end,
      })),
    };
  }

  async ledger(user: AuthUser, query: LedgerQueryDto): Promise<Page<LedgerEntryDto>> {
    const where = new Where();
    this.scope(user, where, 'g.warehouse_id', query.warehouseId);
    if (query.productId) where.add((p) => `g.product_id = ${p}`, query.productId);
    if (query.locationId) where.add((p) => `g.location_id = ${p}`, query.locationId);
    if (query.transactionId) where.add((p) => `g.transaction_id = ${p}`, query.transactionId);
    if (query.lotId) where.add((p) => `g.lot_id = ${p}`, query.lotId);
    if (query.transactionType) where.add((p) => `g.transaction_type = ${p}::transaction_type`, query.transactionType);
    if (query.dateFrom) where.add((p) => `g.posted_at >= ${BKK_DAY_START(p)}`, query.dateFrom);
    if (query.dateTo) where.add((p) => `g.posted_at < ${BKK_DAY_START(`(${p}::date + 1)`)}`, query.dateTo);
    if (query.search?.trim()) where.add((p) => `(t.transaction_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p})`, likePattern(query.search));
    if (query.sort) throw new AppException('VALIDATION_ERROR', { details: [{ field: 'sort', messages: ['the ledger is always ordered by entryNo (newest first)'] }] });
    const from = `FROM stock_ledger g
      JOIN stock_transactions t ON t.id = g.transaction_id
      JOIN products p ON p.id = g.product_id
      JOIN warehouses w ON w.id = g.warehouse_id
      JOIN warehouse_locations l ON l.id = g.location_id
      LEFT JOIN assets a ON a.id = g.asset_id
      LEFT JOIN lots lt ON lt.id = g.lot_id
      JOIN users u ON u.id = g.created_by`;
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${from} ${where.sql}`, where.params);
    const params = [...where.params, query.pageSize, (query.page - 1) * query.pageSize];
    const { rows } = await this.db.query<{
      id: string;
      entry_no: string;
      posted_at: Date;
      transaction_id: string;
      transaction_no: string;
      transaction_type: LedgerEntryDto['transactionType'];
      direction: 'IN' | 'OUT';
      product_id: string;
      sku: string;
      name: string;
      warehouse_id: string;
      warehouse_code: string;
      location_id: string;
      location_code: string;
      asset_code: string | null;
      lot_id: string | null;
      lot_no: string | null;
      quantity_change: string;
      balance_qty_after: string;
      created_by_name: string;
    }>(
      `SELECT g.id, g.entry_no::text AS entry_no, g.posted_at, g.transaction_id, t.transaction_no, g.transaction_type, g.direction,
              g.product_id, p.sku::text AS sku, p.name, g.warehouse_id, w.code::text AS warehouse_code, g.location_id,
              l.full_code::text AS location_code, a.asset_code::text AS asset_code,
              g.lot_id, lt.lot_no::text AS lot_no,
              trim_scale(g.quantity_change)::text AS quantity_change, trim_scale(g.balance_qty_after)::text AS balance_qty_after,
              u.full_name AS created_by_name
         ${from} ${where.sql}
        ORDER BY g.entry_no DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(
      rows.map((r) => ({
        id: r.id,
        entryNo: Number(r.entry_no),
        postedAt: r.posted_at.toISOString(),
        transactionId: r.transaction_id,
        transactionNo: r.transaction_no,
        transactionType: r.transaction_type,
        direction: r.direction,
        productId: r.product_id,
        sku: r.sku,
        productName: r.name,
        warehouseId: r.warehouse_id,
        warehouseCode: r.warehouse_code,
        locationId: r.location_id,
        locationCode: r.location_code,
        assetCode: r.asset_code,
        lotId: r.lot_id,
        lotNo: r.lot_no,
        quantityChange: r.quantity_change,
        balanceQtyAfter: r.balance_qty_after,
        createdByName: r.created_by_name,
      })),
      count[0].total,
      query,
    );
  }

  /** Restricts to the warehouses the user can view; a requested warehouse outside that set is refused. */
  private scope(user: AuthUser, where: Where, column: string, warehouseId: string | undefined): void {
    if (warehouseId) {
      if (!canAccessWarehouse(user, warehouseId, 'view')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
      where.add((p) => `${column} = ${p}`, warehouseId);
      return;
    }
    const ids = accessibleWarehouseIds(user, 'view');
    if (ids !== 'ALL') where.add((p) => `${column} = ANY(${p}::uuid[])`, ids);
  }
}
