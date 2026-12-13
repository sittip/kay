// File: backend/src/modules/stock/stock-counts.service.ts
// Stock counts: DRAFT -> start (snapshot) -> IN_PROGRESS (count / scan) -> COMPLETED -> POSTED
// (COUNT_ADJUSTMENT document CNA-...), or CANCELLED. The life cycle is also enforced in the database
// (migration 0017).
//
// Movements during a count: when a line is counted the balance at that moment is stored as book_qty
// (read under a share lock, so it includes every committed movement and waits for running ones).
// The adjustment posted at the end is counted_qty - book_qty, applied to the balance at posting time.
// Movements before the line was counted are therefore part of the counted figure, movements after it
// stay on top of the adjustment: nothing is lost and nothing is counted twice.
import { AssetCondition, SHELF_ASSET_STATUSES, shelfStatus } from '../assets/asset-rules';
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasPermission } from '../../common/auth/auth-user';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError, iso, notFound } from '../master-data/shared';
import {
  CreateStockCountDto,
  ListStockCountsQueryDto,
  PostStockCountResultDto,
  ScanCountDto,
  StockCountDetailDto,
  StockCountDto,
  StockCountItemDto,
  StockCountItemsQueryDto,
  StockCountStatus,
  UpdateCountItemsDto,
} from './dto/stock-count.dto';
import { balanceKey, EngineLine, StockEngine } from './stock-engine.service';
import { StockMovementsService } from './stock-movements.service';
import { AssetHistoryEntry, StockSupport } from './stock-support.service';

const OPEN_STATUSES: StockCountStatus[] = ['DRAFT', 'IN_PROGRESS', 'COMPLETED'];
/** Assets a count expects on their slot (V3: assets in repair are not counted; lost ones become RETIRED / LOST). */
const SHELF_STATUSES: readonly string[] = SHELF_ASSET_STATUSES;

interface CountRow {
  id: string;
  count_no: string;
  status: StockCountStatus;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  scope_location_id: string | null;
  scope_location_code: string | null;
  scope_path: string | null;
  is_blind: boolean;
  remarks: string | null;
  snapshot_at: Date | null;
  completed_at: Date | null;
  posted_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  adjustment_transaction_id: string | null;
  adjustment_transaction_no: string | null;
  created_at: Date;
  created_by_name: string;
  completed_by_name: string | null;
  posted_by_name: string | null;
  total_lines: number;
  counted_lines: number;
  variance_lines: number;
}

const COUNT_SELECT = `
  SELECT c.id, c.count_no, c.status, c.warehouse_id, w.code::text AS warehouse_code, w.name AS warehouse_name,
         c.scope_location_id, sl.full_code::text AS scope_location_code, sl.path AS scope_path, c.is_blind, c.remarks,
         c.snapshot_at, c.completed_at, c.posted_at, c.cancelled_at, c.cancel_reason,
         c.adjustment_transaction_id, at.transaction_no AS adjustment_transaction_no,
         c.created_at, cb.full_name AS created_by_name, comp.full_name AS completed_by_name, pb.full_name AS posted_by_name,
         (SELECT count(*)::int FROM stock_count_items i WHERE i.stock_count_id = c.id) AS total_lines,
         (SELECT count(*)::int FROM stock_count_items i WHERE i.stock_count_id = c.id AND i.counted_qty IS NOT NULL) AS counted_lines,
         (SELECT count(*)::int FROM stock_count_items i WHERE i.stock_count_id = c.id AND i.counted_qty IS NOT NULL AND i.variance_qty <> 0) AS variance_lines
    FROM stock_counts c
    JOIN warehouses w ON w.id = c.warehouse_id
    LEFT JOIN warehouse_locations sl ON sl.id = c.scope_location_id
    LEFT JOIN stock_transactions at ON at.id = c.adjustment_transaction_id
    JOIN users cb ON cb.id = c.created_by
    LEFT JOIN users comp ON comp.id = c.completed_by
    LEFT JOIN users pb ON pb.id = c.posted_by`;

const ITEM_SELECT = `
  SELECT i.id, i.product_id, p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th, u.code::text AS unit_code,
         i.location_id, l.full_code::text AS location_code, i.asset_id, a.asset_code::text AS asset_code, a.serial_number::text AS serial_number,
         trim_scale(i.system_qty)::text AS system_qty, trim_scale(i.book_qty)::text AS book_qty, trim_scale(i.counted_qty)::text AS counted_qty,
         trim_scale(i.variance_qty)::text AS variance_qty, i.counted_condition, a.condition AS asset_condition,
         i.is_unexpected, cu.full_name AS counted_by_name, i.counted_at, i.remarks
    FROM stock_count_items i
    JOIN products p ON p.id = i.product_id
    JOIN units u ON u.id = p.unit_id
    JOIN warehouse_locations l ON l.id = i.location_id
    LEFT JOIN assets a ON a.id = i.asset_id
    LEFT JOIN users cu ON cu.id = i.counted_by`;

interface ItemRow {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  product_name_th: string | null;
  unit_code: string;
  location_id: string;
  location_code: string;
  asset_id: string | null;
  asset_code: string | null;
  serial_number: string | null;
  system_qty: string;
  book_qty: string | null;
  counted_qty: string | null;
  variance_qty: string | null;
  counted_condition: AssetCondition | null;
  asset_condition: AssetCondition | null;
  is_unexpected: boolean;
  counted_by_name: string | null;
  counted_at: Date | null;
  remarks: string | null;
}

interface LockedCount {
  id: string;
  count_no: string;
  status: StockCountStatus;
  warehouse_id: string;
  scope_location_id: string | null;
  scope_path: string | null;
}

/** SQL condition: location `l` is a slot inside the count's scope (params: warehouse, scope path or null). */
const IN_SCOPE = (wh: string, path: string) => `l.warehouse_id = ${wh} AND l.level = 'SLOT' AND (${path}::text IS NULL OR l.path = ${path} OR l.path LIKE ${path} || '/%')`;

const SORTS = { createdAt: 'c.created_at', countNo: 'c.count_no', status: 'c.status' };
const ITEM_SORTS = { location: 'l.full_code', sku: 'p.sku', countedAt: 'i.counted_at' };

@Injectable()
export class StockCountsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly engine: StockEngine,
    private readonly support: StockSupport,
    private readonly movements: StockMovementsService,
    private readonly audit: AuditService,
  ) {}

  // --------------------------------------------------------------------------------------------- reads

  async list(user: AuthUser, query: ListStockCountsQueryDto): Promise<Page<StockCountDto>> {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    const scope = accessibleWarehouseIds(user, 'view');
    if (scope !== 'ALL') add((p) => `c.warehouse_id = ANY(${p}::uuid[])`, scope);
    if (query.warehouseId) add((p) => `c.warehouse_id = ${p}`, query.warehouseId);
    if (query.status) add((p) => `c.status = ${p}::stock_count_status`, query.status);
    if (query.open) where.push(`c.status IN ('DRAFT', 'IN_PROGRESS', 'COMPLETED')`);
    if (query.search?.trim()) add((p) => `(c.count_no ILIKE ${p} OR c.remarks ILIKE ${p})`, likePattern(query.search));
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM stock_counts c ${whereSql}`, params);
    params.push(query.pageSize, (query.page - 1) * query.pageSize);
    const { rows } = await this.db.query<CountRow>(
      `${COUNT_SELECT} ${whereSql} ORDER BY ${buildOrderBy(query.sort, SORTS, 'createdAt:desc', 'c.id DESC')} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(
      rows.map((r) => toCountDto(r)),
      count[0].total,
      query,
    );
  }

  async findOne(user: AuthUser, id: string): Promise<StockCountDetailDto> {
    const row = await this.requireVisible(user, id);
    const manage = hasPermission(user, 'stock.count.manage') && canAccessWarehouse(user, row.warehouse_id, 'operate');
    const open = OPEN_STATUSES.includes(row.status);
    return {
      ...toCountDto(row),
      actions: {
        start: manage && row.status === 'DRAFT',
        count: manage && row.status === 'IN_PROGRESS',
        complete: manage && row.status === 'IN_PROGRESS',
        reopen: manage && row.status === 'COMPLETED',
        post: row.status === 'COMPLETED' && hasPermission(user, 'stock.count.post') && canAccessWarehouse(user, row.warehouse_id, 'adjust'),
        cancel: manage && open,
        seeBook: seesBook(row),
      },
    };
  }

  async items(user: AuthUser, id: string, query: StockCountItemsQueryDto): Promise<Page<StockCountItemDto>> {
    const count = await this.requireVisible(user, id);
    const visible = seesBook(count);
    const params: unknown[] = [count.id];
    const where = ['i.stock_count_id = $1'];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (query.locationId) {
      add((p) => `(l.id = ${p} OR l.path LIKE (SELECT path FROM warehouse_locations WHERE id = ${p}) || '/%')`, query.locationId);
    }
    if (query.uncounted) where.push('i.counted_qty IS NULL');
    if (query.hasVariance && visible) where.push('i.counted_qty IS NOT NULL AND i.variance_qty <> 0');
    if (query.search?.trim()) {
      add((p) => `(p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR l.full_code ILIKE ${p})`, likePattern(query.search));
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const { rows: total } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM stock_count_items i JOIN products p ON p.id = i.product_id
         JOIN warehouse_locations l ON l.id = i.location_id LEFT JOIN assets a ON a.id = i.asset_id ${whereSql}`,
      params,
    );
    params.push(query.pageSize, (query.page - 1) * query.pageSize);
    const { rows } = await this.db.query<ItemRow>(
      `${ITEM_SELECT} ${whereSql} ORDER BY ${buildOrderBy(query.sort, ITEM_SORTS, 'location:asc,sku:asc', 'i.id')}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(
      rows.map((r) => toItemDto(r, visible)),
      total[0].total,
      query,
    );
  }

  // ------------------------------------------------------------------------------------------- writes

  async create(actor: AuthUser, dto: CreateStockCountDto): Promise<StockCountDetailDto> {
    if (!canAccessWarehouse(actor, dto.warehouseId, 'operate')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const id = await this.db.withTransaction(async (client) => {
      const warehouseId = await this.support.lockWarehouse(client, dto.warehouseId);
      // One count creation per warehouse at a time, so the overlap check below cannot race.
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('stock-count:' || $1, 0))`, [warehouseId]);
      let scopePath: string | null = null;
      if (dto.scopeLocationId) {
        const { rows } = await client.query<{ id: string; warehouse_id: string; path: string; is_active: boolean }>(
          'SELECT id, warehouse_id, path, is_active FROM warehouse_locations WHERE id = $1',
          [dto.scopeLocationId],
        );
        if (!rows[0] || rows[0].warehouse_id !== warehouseId) throw fieldError('scopeLocationId', 'scopeLocationId is not a location of this warehouse');
        if (!rows[0].is_active) throw new AppException('LOCATION_INACTIVE', { details: [{ field: 'scopeLocationId', messages: ['the location is inactive'] }] });
        scopePath = rows[0].path;
      }
      const { rows: overlap } = await client.query<{ count_no: string }>(
        `SELECT c.count_no FROM stock_counts c LEFT JOIN warehouse_locations s ON s.id = c.scope_location_id
          WHERE c.warehouse_id = $1 AND c.status IN ('DRAFT', 'IN_PROGRESS', 'COMPLETED')
            AND (c.scope_location_id IS NULL OR $2::text IS NULL OR s.path = $2 OR $2 LIKE s.path || '/%' OR s.path LIKE $2 || '/%')
          LIMIT 1`,
        [warehouseId, scopePath],
      );
      if (overlap[0]) throw new AppException('COUNT_SCOPE_BUSY', { details: { countNo: overlap[0].count_no } });
      const today = await this.support.today(client);
      const { rows } = await client.query<{ id: string; count_no: string }>(
        `INSERT INTO stock_counts(count_no, warehouse_id, scope_location_id, is_blind, remarks, created_by)
         VALUES (fn_next_document_no('CNT', to_char($1::date, 'YYYY'), 6), $2, $3, $4, $5, $6) RETURNING id, count_no`,
        [today, warehouseId, dto.scopeLocationId ?? null, dto.isBlind ?? false, dto.remarks ?? null, actor.id],
      );
      await this.audit.record(
        {
          action: 'STOCK_COUNT.CREATE',
          entityType: 'stock_counts',
          entityId: rows[0].id,
          warehouseId,
          newValues: { countNo: rows[0].count_no, scopeLocationId: dto.scopeLocationId ?? null, isBlind: dto.isBlind ?? false },
          actorId: actor.id,
        },
        client,
      );
      return rows[0].id;
    });
    return this.findOne(actor, id);
  }

  /** Freezes the book quantities of the scope: one line per (product, slot) with stock and one per asset on the shelf. */
  async start(actor: AuthUser, id: string): Promise<StockCountDetailDto> {
    await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR UPDATE', 'operate');
      expectStatus(count, ['DRAFT']);
      await this.support.lockWarehouse(client, count.warehouse_id);
      const { rowCount: quantityLines } = await client.query(
        `INSERT INTO stock_count_items(stock_count_id, product_id, location_id, system_qty)
         SELECT $1, b.product_id, b.location_id, b.quantity
           FROM stock_balances b
           JOIN products p ON p.id = b.product_id AND p.tracking_type = 'QUANTITY'
           JOIN warehouse_locations l ON l.id = b.location_id
          WHERE b.quantity > 0 AND ${IN_SCOPE('$2', '$3')}`,
        [count.id, count.warehouse_id, count.scope_path],
      );
      const { rowCount: assetLines } = await client.query(
        `INSERT INTO stock_count_items(stock_count_id, product_id, location_id, asset_id, system_qty)
         SELECT $1, a.product_id, a.location_id, a.id, 1
           FROM assets a
           JOIN warehouse_locations l ON l.id = a.location_id
          WHERE a.status IN ('IN_STOCK', 'DAMAGED') AND ${IN_SCOPE('$2', '$3')}`,
        [count.id, count.warehouse_id, count.scope_path],
      );
      await client.query(`UPDATE stock_counts SET status = 'IN_PROGRESS', snapshot_at = now(), started_at = now() WHERE id = $1`, [count.id]);
      await this.audit.record(
        {
          action: 'STOCK_COUNT.START',
          entityType: 'stock_counts',
          entityId: count.id,
          warehouseId: count.warehouse_id,
          newValues: { countNo: count.count_no, quantityLines, assetLines },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.findOne(actor, id);
  }

  /** Records counted quantities (bulk). The book quantity is read under a share lock at the same moment. */
  async record(actor: AuthUser, id: string, dto: UpdateCountItemsDto): Promise<StockCountItemDto[]> {
    const ids = [...new Set(dto.items.map((i) => i.itemId.toLowerCase()))];
    if (ids.length !== dto.items.length) throw fieldError('items', 'the same line appears twice');
    const visible = await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR SHARE', 'operate');
      expectStatus(count, ['IN_PROGRESS']);
      const { rows: lines } = await client.query<{ id: string; product_id: string; location_id: string; asset_id: string | null; allow_decimal: boolean }>(
        `SELECT i.id, i.product_id, i.location_id, i.asset_id, u.allow_decimal
           FROM stock_count_items i JOIN products p ON p.id = i.product_id JOIN units u ON u.id = p.unit_id
          WHERE i.stock_count_id = $1 AND i.id = ANY($2::uuid[])`,
        [count.id, ids],
      );
      const byId = new Map(lines.map((l) => [l.id, l]));
      const issues = dto.items.flatMap((u, i) => {
        const line = byId.get(u.itemId.toLowerCase());
        if (!line) return [{ field: `items.${i}.itemId`, messages: ['itemId is not a line of this count'] }];
        const found = line.asset_id !== null && u.countedQty !== null && new Decimal(u.countedQty).equals(1);
        if (u.condition && !found) return [{ field: `items.${i}.condition`, messages: ['condition is recorded only for an asset counted as found (1)'] }];
        if (u.countedQty === null) return [];
        const qty = new Decimal(u.countedQty);
        if (line.asset_id && !qty.equals(0) && !qty.equals(1)) return [{ field: `items.${i}.countedQty`, messages: ['an asset is counted as 0 (missing) or 1 (found)'] }];
        if (!qty.isInteger() && !line.allow_decimal) return [{ field: `items.${i}.countedQty`, messages: ['countedQty must be a whole number for this unit'] }];
        return [];
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });

      const book = await this.bookQuantities(client, lines.filter((l) => dto.items.some((u) => u.itemId.toLowerCase() === l.id && u.countedQty !== null)));
      for (const u of dto.items) {
        const line = byId.get(u.itemId.toLowerCase())!;
        if (u.countedQty === null) {
          await client.query(
            `UPDATE stock_count_items SET counted_qty = NULL, book_qty = NULL, counted_condition = NULL, counted_by = NULL, counted_at = NULL,
                                          remarks = COALESCE($2, remarks) WHERE id = $1`,
            [line.id, u.remarks ?? null],
          );
          continue;
        }
        const b = book.get(line.id)!;
        await client.query(
          `UPDATE stock_count_items SET counted_qty = $2::numeric, book_qty = $3::numeric, counted_condition = $6,
                                        counted_by = $4, counted_at = now(), remarks = COALESCE($5, remarks)
            WHERE id = $1`,
          [line.id, new Decimal(u.countedQty).toFixed(4), b.qty, actor.id, u.remarks ?? null, u.condition ?? null],
        );
      }
      return seesBookStatus(count.status, await this.isBlind(client, count.id));
    });
    const { rows } = await this.db.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = ANY($1::uuid[]) ORDER BY l.full_code, p.sku`, [ids]);
    return rows.map((r) => toItemDto(r, visible));
  }

  /** Scan-to-count: a slot label plus an asset label / serial, or a product barcode / SKU. */
  async scan(actor: AuthUser, id: string, dto: ScanCountDto): Promise<StockCountItemDto> {
    const result = await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR SHARE', 'operate');
      expectStatus(count, ['IN_PROGRESS']);
      const { rows: slots } = await client.query<{ id: string; full_code: string }>(
        `SELECT l.id, l.full_code::text AS full_code FROM warehouse_locations l WHERE l.id = $1 AND ${IN_SCOPE('$2', '$3')}`,
        [dto.locationId, count.warehouse_id, count.scope_path],
      );
      if (!slots[0]) throw new AppException('COUNT_ITEM_NOT_IN_SCOPE', { details: { field: 'locationId', reason: 'LOCATION_OUTSIDE_SCOPE' } });
      const slot = slots[0];
      const code = dto.code.replace(/^AST:/i, '').trim();

      const { rows: assets } = await client.query<{
        id: string;
        product_id: string;
        asset_code: string;
        status: string;
        retirement_code: string | null;
        warehouse_id: string | null;
        location_id: string | null;
      }>(
        `SELECT id, product_id, asset_code::text AS asset_code, status, retirement_code, warehouse_id, location_id
           FROM assets WHERE voided_at IS NULL AND (asset_code = $1 OR qr_code = $2 OR serial_number = $1) ORDER BY id LIMIT 2`,
        [code, dto.code],
      );
      if (assets.length > 1) throw fieldError('code', 'the serial number matches several assets: scan the asset label');
      if (assets[0]) {
        const asset = assets[0];
        await client.query('SELECT id FROM assets WHERE id = $1 FOR SHARE', [asset.id]);
        const { rows: existing } = await client.query<{ id: string; location_id: string; location_code: string }>(
          `SELECT i.id, i.location_id, l.full_code::text AS location_code FROM stock_count_items i JOIN warehouse_locations l ON l.id = i.location_id
            WHERE i.stock_count_id = $1 AND i.asset_id = $2`,
          [count.id, asset.id],
        );
        let itemId: string;
        if (existing[0]) {
          if (existing[0].location_id !== slot.id) {
            throw new AppException('COUNT_ITEM_NOT_IN_SCOPE', {
              details: { reason: 'ASSET_IN_OTHER_SLOT', assetCode: asset.asset_code, expectedLocationCode: existing[0].location_code, scannedLocationCode: slot.full_code },
            });
          }
          itemId = existing[0].id;
        } else if (asset.status === 'RETIRED' && asset.retirement_code === 'LOST' && (asset.warehouse_id === null || asset.warehouse_id === count.warehouse_id)) {
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO stock_count_items(stock_count_id, product_id, location_id, asset_id, system_qty, is_unexpected)
             VALUES ($1, $2, $3, $4, 0, true) RETURNING id`,
            [count.id, asset.product_id, slot.id, asset.id],
          );
          itemId = rows[0].id;
        } else {
          throw new AppException('COUNT_ITEM_NOT_IN_SCOPE', { details: { reason: 'ASSET_NOT_IN_COUNT', assetCode: asset.asset_code, status: asset.status } });
        }
        const book = await this.bookQuantities(client, [{ id: itemId, product_id: asset.product_id, location_id: slot.id, asset_id: asset.id }]);
        await client.query(
          `UPDATE stock_count_items SET counted_qty = 1, book_qty = $2::numeric, counted_condition = COALESCE($4, counted_condition),
                                        counted_by = $3, counted_at = now() WHERE id = $1`,
          [itemId, book.get(itemId)!.qty, actor.id, dto.condition ?? null],
        );
        return { itemId, blind: await this.isBlind(client, count.id), status: count.status };
      }

      const { rows: products } = await client.query<{ id: string; tracking_type: string; allow_decimal: boolean }>(
        `SELECT p.id, p.tracking_type, u.allow_decimal FROM products p JOIN units u ON u.id = p.unit_id
          WHERE p.barcode = $1 OR p.sku = $1 ORDER BY (p.barcode = $1) DESC LIMIT 1`,
        [code],
      );
      const product = products[0];
      if (!product) throw new AppException('NOT_FOUND', { details: { entity: 'code', id: dto.code } });
      if (product.tracking_type === 'SERIALIZED') throw fieldError('code', 'serialized products are counted per asset: scan the asset label');
      if (dto.condition) throw fieldError('condition', 'condition is recorded only for assets');
      const qty = new Decimal(dto.quantity ?? '1');
      const { rows: lines } = await client.query<{ id: string; counted_qty: string | null }>(
        `SELECT id, counted_qty::text AS counted_qty FROM stock_count_items
          WHERE stock_count_id = $1 AND product_id = $2 AND location_id = $3 AND asset_id IS NULL FOR UPDATE`,
        [count.id, product.id, slot.id],
      );
      let itemId = lines[0]?.id;
      if (!itemId) {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO stock_count_items(stock_count_id, product_id, location_id, system_qty, is_unexpected)
           VALUES ($1, $2, $3, 0, true) RETURNING id`,
          [count.id, product.id, slot.id],
        );
        itemId = rows[0].id;
      }
      const counted = dto.mode === 'SET' ? qty : qty.plus(lines[0]?.counted_qty ?? 0);
      if (!counted.isInteger() && !product.allow_decimal) throw fieldError('quantity', 'quantity must be a whole number for this unit');
      const book = await this.bookQuantities(client, [{ id: itemId, product_id: product.id, location_id: slot.id, asset_id: null }]);
      const b = book.get(itemId)!;
      await client.query(
        `UPDATE stock_count_items SET counted_qty = $2::numeric, book_qty = $3::numeric,
                                      counted_by = $4, counted_at = now()
          WHERE id = $1`,
        [itemId, counted.toFixed(4), b.qty, actor.id],
      );
      return { itemId, blind: await this.isBlind(client, count.id), status: count.status };
    });
    const { rows } = await this.db.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = $1`, [result.itemId]);
    return toItemDto(rows[0], seesBookStatus(result.status, result.blind));
  }

  async complete(actor: AuthUser, id: string): Promise<StockCountDetailDto> {
    await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR UPDATE', 'operate');
      expectStatus(count, ['IN_PROGRESS']);
      const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM stock_count_items WHERE stock_count_id = $1 AND counted_qty IS NULL', [count.id]);
      if (rows[0].n > 0) throw new AppException('COUNT_INCOMPLETE', { params: { count: rows[0].n }, details: { uncounted: rows[0].n } });
      await client.query(`UPDATE stock_counts SET status = 'COMPLETED', completed_at = now(), completed_by = $2 WHERE id = $1`, [count.id, actor.id]);
      await this.audit.record({ action: 'STOCK_COUNT.COMPLETE', entityType: 'stock_counts', entityId: count.id, warehouseId: count.warehouse_id, newValues: { countNo: count.count_no }, actorId: actor.id }, client);
    });
    return this.findOne(actor, id);
  }

  async reopen(actor: AuthUser, id: string): Promise<StockCountDetailDto> {
    await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR UPDATE', 'operate');
      expectStatus(count, ['COMPLETED']);
      await client.query(`UPDATE stock_counts SET status = 'IN_PROGRESS', completed_at = NULL, completed_by = NULL WHERE id = $1`, [count.id]);
      await this.audit.record({ action: 'STOCK_COUNT.REOPEN', entityType: 'stock_counts', entityId: count.id, warehouseId: count.warehouse_id, newValues: { countNo: count.count_no }, actorId: actor.id }, client);
    });
    return this.findOne(actor, id);
  }

  async cancel(actor: AuthUser, id: string, reason: string): Promise<StockCountDetailDto> {
    await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR UPDATE', 'operate');
      expectStatus(count, OPEN_STATUSES);
      await client.query(`UPDATE stock_counts SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 WHERE id = $1`, [count.id, actor.id, reason]);
      await this.audit.record(
        { action: 'STOCK_COUNT.CANCEL', entityType: 'stock_counts', entityId: count.id, warehouseId: count.warehouse_id, oldValues: { status: count.status }, newValues: { countNo: count.count_no, reason }, actorId: actor.id },
        client,
      );
    });
    return this.findOne(actor, id);
  }

  /** Posts the variances as one COUNT_ADJUSTMENT document (none when nothing differs). */
  async post(actor: AuthUser, id: string): Promise<PostStockCountResultDto> {
    const outcome = await this.db.withTransaction(async (client) => {
      const count = await this.lockCount(client, actor, id, 'FOR UPDATE', 'adjust');
      expectStatus(count, ['COMPLETED']);
      await this.support.lockWarehouse(client, count.warehouse_id);
      const { rows: variances } = await client.query<{
        id: string;
        product_id: string;
        location_id: string;
        asset_id: string | null;
        counted_qty: string;
        book_qty: string;
        location_active: boolean;
        counted_condition: AssetCondition | null;
      }>(
        `SELECT i.id, i.product_id, i.location_id, i.asset_id, i.counted_qty::text AS counted_qty, i.book_qty::text AS book_qty,
                l.is_active AS location_active, i.counted_condition
           FROM stock_count_items i JOIN warehouse_locations l ON l.id = i.location_id
          WHERE i.stock_count_id = $1 AND i.counted_qty IS DISTINCT FROM i.book_qty
          ORDER BY i.id`,
        [count.id],
      );
      // Assets found where the book has them, with a condition recorded: only the condition may change.
      const { rows: conditionLines } = await client.query<{ id: string; asset_id: string; location_id: string; counted_condition: AssetCondition }>(
        `SELECT i.id, i.asset_id, i.location_id, i.counted_condition FROM stock_count_items i
          WHERE i.stock_count_id = $1 AND i.asset_id IS NOT NULL AND i.counted_condition IS NOT NULL AND i.counted_qty = i.book_qty
          ORDER BY i.id`,
        [count.id],
      );
      const foundCondition = new Map(variances.filter((v) => v.asset_id && v.counted_condition).map((v) => [v.asset_id!, v.counted_condition!]));
      const notes: { itemId: string; reason: string }[] = [];
      const wh = count.warehouse_id;

      const assets = await this.support.lockAssets(client, [
        ...variances.map((v) => v.asset_id).filter((a): a is string => Boolean(a)),
        ...conditionLines.map((c) => c.asset_id),
      ]);
      const balances = await this.engine.lockBalances(
        client,
        variances.map((v) => ({ productId: v.product_id, locationId: v.location_id })),
      );
      const lines: (EngineLine & { countItemId: string })[] = [];
      for (const v of variances) {
        const delta = new Decimal(v.counted_qty).minus(v.book_qty);
        const base = { requestIndex: lines.length, productId: v.product_id, countItemId: v.id, remarks: `Count ${count.count_no}` };
        if (v.asset_id) {
          const asset = assets.get(v.asset_id)!;
          if (delta.lessThan(0)) {
            if (!SHELF_STATUSES.includes(asset.status) || asset.location_id !== v.location_id) {
              notes.push({ itemId: v.id, reason: 'ASSET_MOVED' });
              continue;
            }
            lines.push({ ...base, quantity: '1', from: { warehouseId: wh, locationId: v.location_id }, assetId: asset.id, serialNumber: asset.serial_number });
          } else {
            if (asset.status !== 'RETIRED' || asset.retirement_code !== 'LOST') {
              notes.push({ itemId: v.id, reason: 'ASSET_MOVED' });
              continue;
            }
            if (!v.location_active) {
              notes.push({ itemId: v.id, reason: 'LOCATION_INACTIVE' });
              continue;
            }
            lines.push({
              ...base,
              quantity: '1',
              to: { warehouseId: wh, locationId: v.location_id },
              assetId: asset.id,
              serialNumber: asset.serial_number,
            });
          }
          continue;
        }
        if (delta.lessThan(0)) {
          // Never below zero: stock issued after the line was counted already reduced the balance.
          const current = balances.get(balanceKey(v.product_id, v.location_id))?.quantity ?? new Decimal(0);
          const out = Decimal.min(delta.negated(), current);
          if (out.lessThan(delta.negated())) notes.push({ itemId: v.id, reason: 'CLAMPED_TO_ZERO' });
          if (out.isZero()) continue;
          lines.push({ ...base, quantity: out.toFixed(), from: { warehouseId: wh, locationId: v.location_id } });
        } else {
          if (!v.location_active) {
            notes.push({ itemId: v.id, reason: 'LOCATION_INACTIVE' });
            continue;
          }
          lines.push({ ...base, quantity: delta.toFixed(), to: { warehouseId: wh, locationId: v.location_id } });
        }
      }

      let transaction: { id: string; transactionNo: string } | null = null;
      if (lines.length) {
        const header = await this.engine.createHeader(client, {
          type: 'COUNT_ADJUSTMENT',
          idempotencyKey: null,
          requestHash: null,
          transactionDate: await this.support.today(client),
          warehouseId: wh,
          referenceDocNo: count.count_no,
          remarks: `Stock count ${count.count_no}`,
          actorId: actor.id,
        });
        const posted = await this.engine.postLines(client, header, actor.id, lines, balances);
        await this.movements.recordAdjustments(
          client,
          header.id,
          actor.id,
          posted.lines.map((l) => ({
            itemId: l.itemId,
            reasonCode: 'COUNT_VARIANCE',
            reason: `Stock count ${count.count_no}`,
            stockCountId: count.id,
            stockCountItemId: lines[l.requestIndex].countItemId,
          })),
        );
        const history: AssetHistoryEntry[] = [];
        for (const line of posted.lines) {
          if (!line.assetId) continue;
          const asset = assets.get(line.assetId)!;
          // A found asset comes back in the condition the counter recorded (else as it was).
          const found = foundCondition.get(asset.id) ?? asset.condition;
          if (line.from) {
            await client.query(
              `UPDATE assets SET status = 'RETIRED', location_id = NULL, retired_at = now(), retirement_code = 'LOST', retirement_note = $3,
                                 version = version + 1, updated_by = $2
                WHERE id = $1`,
              [asset.id, actor.id, `Count ${count.count_no}`],
            );
          } else {
            await client.query(
              `UPDATE assets SET status = $5, condition = $6, warehouse_id = $2, location_id = $3, retired_at = NULL, retirement_code = NULL, retirement_note = NULL,
                                 version = version + 1, updated_by = $4
                WHERE id = $1`,
              [asset.id, wh, line.to!.locationId, actor.id, shelfStatus(found), found],
            );
          }
          history.push({
            assetId: asset.id,
            eventType: 'ADJUSTED',
            fromStatus: asset.status,
            toStatus: line.from ? 'RETIRED' : shelfStatus(found),
            fromWarehouseId: line.from ? wh : null,
            fromLocationId: line.from?.locationId ?? null,
            toWarehouseId: line.to ? wh : null,
            toLocationId: line.to?.locationId ?? null,
            condition: line.from ? asset.condition : found,
            transactionId: header.id,
            details: {
              transactionNo: header.transactionNo,
              countNo: count.count_no,
              reasonCode: 'COUNT_VARIANCE',
              ...(!line.from && found !== asset.condition ? { changes: { condition: { from: asset.condition, to: found } } } : {}),
            },
          });
        }
        await this.support.assetHistory(client, actor.id, history);
        transaction = { id: header.id, transactionNo: header.transactionNo };
      }

      // Condition seen on the shelf: IN_STOCK <-> DAMAGED follows it (no stock movement, the asset stays in its slot).
      const conditionHistory: AssetHistoryEntry[] = [];
      let conditionChanges = 0;
      for (const c of conditionLines) {
        const asset = assets.get(c.asset_id)!;
        if (c.counted_condition === asset.condition) continue;
        if (!SHELF_STATUSES.includes(asset.status) || asset.location_id !== c.location_id) {
          notes.push({ itemId: c.id, reason: 'ASSET_MOVED' });
          continue;
        }
        const next = shelfStatus(c.counted_condition);
        await client.query(`UPDATE assets SET condition = $2, status = $3, version = version + 1, updated_by = $4 WHERE id = $1`, [
          asset.id,
          c.counted_condition,
          next,
          actor.id,
        ]);
        conditionChanges += 1;
        conditionHistory.push({
          assetId: asset.id,
          eventType: next === asset.status ? 'UPDATED' : 'STATUS_CHANGED',
          fromStatus: asset.status,
          toStatus: next,
          fromWarehouseId: wh,
          fromLocationId: c.location_id,
          toWarehouseId: wh,
          toLocationId: c.location_id,
          condition: c.counted_condition,
          details: { countNo: count.count_no, reasonCode: 'COUNT_CONDITION', changes: { condition: { from: asset.condition, to: c.counted_condition } } },
        });
      }
      await this.support.assetHistory(client, actor.id, conditionHistory);

      await client.query(`UPDATE stock_counts SET status = 'POSTED', posted_at = now(), posted_by = $2, adjustment_transaction_id = $3 WHERE id = $1`, [
        count.id,
        actor.id,
        transaction?.id ?? null,
      ]);
      await this.audit.record(
        {
          action: 'STOCK_COUNT.POST',
          entityType: 'stock_counts',
          entityId: count.id,
          warehouseId: wh,
          newValues: { countNo: count.count_no, transactionNo: transaction?.transactionNo ?? null, adjustedLines: lines.length, conditionChanges, notes },
          actorId: actor.id,
        },
        client,
      );
      return { transaction, adjustedLines: lines.length, conditionChanges, notes };
    });
    return {
      count: await this.findOne(actor, id),
      transactionId: outcome.transaction?.id ?? null,
      transactionNo: outcome.transaction?.transactionNo ?? null,
      adjustedLines: outcome.adjustedLines,
      conditionChanges: outcome.conditionChanges,
      notes: outcome.notes,
    };
  }

  // ------------------------------------------------------------------------------------------ helpers

  private async requireVisible(user: AuthUser, id: string): Promise<CountRow> {
    const { rows } = await this.db.query<CountRow>(`${COUNT_SELECT} WHERE c.id = $1`, [id]);
    const row = rows[0];
    if (!row || !canAccessWarehouse(user, row.warehouse_id, 'view')) throw notFound('stock_count', id);
    return row;
  }

  private async lockCount(client: TxClient, actor: AuthUser, id: string, mode: 'FOR UPDATE' | 'FOR SHARE', level: 'operate' | 'adjust'): Promise<LockedCount> {
    const { rows } = await client.query<LockedCount>(
      `SELECT c.id, c.count_no, c.status, c.warehouse_id, c.scope_location_id, sl.path AS scope_path
         FROM stock_counts c LEFT JOIN warehouse_locations sl ON sl.id = c.scope_location_id
        WHERE c.id = $1 ${mode} OF c`,
      [id],
    );
    const count = rows[0];
    if (!count || !canAccessWarehouse(actor, count.warehouse_id, 'view')) throw notFound('stock_count', id);
    if (!canAccessWarehouse(actor, count.warehouse_id, level)) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    return count;
  }

  private async isBlind(client: TxClient, id: string): Promise<boolean> {
    const { rows } = await client.query<{ is_blind: boolean }>('SELECT is_blind FROM stock_counts WHERE id = $1', [id]);
    return rows[0].is_blind;
  }

  /**
   * Book quantity of each line right now: assets (share-locked, by id) count 1 when they are on the
   * shelf in the line's slot; quantity lines read their balance under a share lock (product, location
   * order) — the same order movements lock in, so this waits for running documents instead of racing them.
   */
  private async bookQuantities(
    client: TxClient,
    lines: ReadonlyArray<{ id: string; product_id: string; location_id: string; asset_id: string | null }>,
  ): Promise<Map<string, { qty: string }>> {
    const result = new Map<string, { qty: string }>();
    const assetLines = lines.filter((l) => l.asset_id);
    if (assetLines.length) {
      const { rows } = await client.query<{ id: string; status: string; location_id: string | null }>(
        'SELECT id, status, location_id FROM assets WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
        [[...new Set(assetLines.map((l) => l.asset_id!))].sort()],
      );
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const l of assetLines) {
        const a = byId.get(l.asset_id!);
        result.set(l.id, { qty: a && SHELF_STATUSES.includes(a.status) && a.location_id === l.location_id ? '1' : '0' });
      }
    }
    const qtyLines = lines.filter((l) => !l.asset_id);
    if (qtyLines.length) {
      const { rows } = await client.query<{ product_id: string; location_id: string; quantity: string }>(
        `SELECT b.product_id, b.location_id, b.quantity::text AS quantity
           FROM stock_balances b JOIN unnest($1::uuid[], $2::uuid[]) AS k(product_id, location_id)
             ON b.product_id = k.product_id AND b.location_id = k.location_id
          ORDER BY b.product_id, b.location_id
            FOR SHARE OF b`,
        [qtyLines.map((l) => l.product_id), qtyLines.map((l) => l.location_id)],
      );
      const byKey = new Map(rows.map((r) => [balanceKey(r.product_id, r.location_id), r]));
      for (const l of qtyLines) {
        const b = byKey.get(balanceKey(l.product_id, l.location_id));
        result.set(l.id, { qty: b?.quantity ?? '0' });
      }
    }
    return result;
  }
}

function expectStatus(count: { status: StockCountStatus }, allowed: readonly StockCountStatus[]): void {
  if (!allowed.includes(count.status)) throw new AppException('COUNT_INVALID_STATUS', { details: { status: count.status, allowed } });
}

function seesBookStatus(status: StockCountStatus, blind: boolean): boolean {
  return !blind || !['DRAFT', 'IN_PROGRESS'].includes(status);
}

function seesBook(row: Pick<CountRow, 'status' | 'is_blind'>): boolean {
  return seesBookStatus(row.status, row.is_blind);
}

function toCountDto(r: CountRow): StockCountDto {
  const visible = seesBook(r);
  return {
    id: r.id,
    countNo: r.count_no,
    status: r.status,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    scopeLocationId: r.scope_location_id,
    scopeLocationCode: r.scope_location_code,
    isBlind: r.is_blind,
    remarks: r.remarks,
    snapshotAt: iso(r.snapshot_at),
    completedAt: iso(r.completed_at),
    postedAt: iso(r.posted_at),
    cancelledAt: iso(r.cancelled_at),
    cancelReason: r.cancel_reason,
    adjustmentTransactionId: r.adjustment_transaction_id,
    adjustmentTransactionNo: r.adjustment_transaction_no,
    createdAt: r.created_at.toISOString(),
    createdByName: r.created_by_name,
    completedByName: r.completed_by_name,
    postedByName: r.posted_by_name,
    summary: {
      totalLines: r.total_lines,
      countedLines: r.counted_lines,
      varianceLines: visible ? r.variance_lines : null,
    },
  };
}

function toItemDto(r: ItemRow, visible: boolean): StockCountItemDto {
  return {
    id: r.id,
    productId: r.product_id,
    sku: r.sku,
    productName: r.product_name,
    productNameTh: r.product_name_th,
    unitCode: r.unit_code,
    locationId: r.location_id,
    locationCode: r.location_code,
    assetId: r.asset_id,
    assetCode: r.asset_code,
    serialNumber: r.serial_number,
    systemQty: visible ? r.system_qty : null,
    bookQty: visible ? r.book_qty : null,
    countedQty: r.counted_qty,
    countedCondition: r.counted_condition,
    assetCondition: r.asset_condition,
    varianceQty: visible ? r.variance_qty : null,
    isUnexpected: r.is_unexpected,
    countedByName: r.counted_by_name,
    countedAt: iso(r.counted_at),
    remarks: r.remarks,
  };
}
