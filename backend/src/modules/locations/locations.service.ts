// File: backend/src/modules/locations/locations.service.ts
// Warehouse location tree (ZONE > RACK > SHELF > SLOT): queries, creation (single and grid),
// rename (rewrites the subtree's full codes / QR payloads), activation and slot contents.
//
// Locking (see also migration 0014):
//   * receipts lock the slot and warehouse rows FOR SHARE (fn_ledger_apply);
//   * deactivation locks the location, then (in a new statement, so rows committed meanwhile are
//     seen) its whole subtree FOR UPDATE before checking for stock — a receipt and a deactivation
//     of the same slot are therefore serialised, and the loser gets a clear 409.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, canAccessWarehouse, hasPermission } from '../../common/auth/auth-user';
import { applyChanges, auditValues, collectChanges, type FieldChange } from '../../common/crud/changes';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, fieldError, iso, notFound } from '../master-data/shared';
import { normalizeDecimal } from '../products/product-rules';
import { WarehousesService } from '../warehouses/warehouses.service';
import {
  BulkCreateLocationsDto,
  BulkCreateResultDto,
  CreateLocationDto,
  ListLocationsQueryDto,
  LocationAncestorDto,
  LocationContentsDto,
  LocationContentsQueryDto,
  LocationDetailDto,
  LocationDto,
  LocationTreeNodeDto,
  LocationTreeQueryDto,
  LookupLocationQueryDto,
  UpdateLocationDto,
} from './dto/location.dto';
import { BulkPlanError, childLevel, fullCodeOf, LocationLevel, locationQr, parseLocationQr, planBulk } from './location-codes';

/** Asset statuses that occupy a location. */
const ASSET_IN_LOCATION = `('IN_STOCK', 'IN_REPAIR', 'DAMAGED')`;
const CONTENTS_LIMIT = 500;

interface LocationRow {
  id: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  warehouse_active: boolean;
  parent_id: string | null;
  level: LocationLevel;
  code: string;
  full_code: string;
  name: string | null;
  path: string;
  qr_code: string;
  capacity: string | null;
  capacity_unit_id: string | null;
  cu_code: string | null;
  cu_name: string | null;
  cu_name_th: string | null;
  max_weight_kg: string | null;
  sort_order: number;
  is_active: boolean;
  child_count: number;
  created_at: Date;
  updated_at: Date;
  version: string;
}

interface StatsRow {
  quantity: string;
  product_count: number;
  asset_count: number;
}

const BASE_COLUMNS = `
  l.id, l.warehouse_id, w.code::text AS warehouse_code, w.name AS warehouse_name, w.is_active AS warehouse_active,
  l.parent_id, l.level, l.code::text AS code, l.full_code::text AS full_code, l.name, l.path, l.qr_code,
  trim_scale(l.capacity)::text AS capacity, l.capacity_unit_id, u.code::text AS cu_code, u.name AS cu_name, u.name_th AS cu_name_th,
  trim_scale(l.max_weight_kg)::text AS max_weight_kg, l.sort_order, l.is_active,
  (SELECT count(*)::int FROM warehouse_locations c WHERE c.parent_id = l.id) AS child_count,
  l.created_at, l.updated_at, ${versionSql('l.updated_at')} AS version`;

/** Stock in the location and everything below it. */
const STATS_COLUMNS = `
  (SELECT trim_scale(COALESCE(sum(b.quantity), 0))::text
     FROM stock_balances b JOIN warehouse_locations s ON s.id = b.location_id
    WHERE s.warehouse_id = l.warehouse_id AND (s.id = l.id OR s.path LIKE l.path || '/%') AND b.quantity > 0) AS quantity,
  (SELECT count(DISTINCT b.product_id)::int
     FROM stock_balances b JOIN warehouse_locations s ON s.id = b.location_id
    WHERE s.warehouse_id = l.warehouse_id AND (s.id = l.id OR s.path LIKE l.path || '/%') AND b.quantity > 0) AS product_count,
  (SELECT count(*)::int
     FROM assets a JOIN warehouse_locations s ON s.id = a.location_id
    WHERE s.warehouse_id = l.warehouse_id AND (s.id = l.id OR s.path LIKE l.path || '/%') AND a.status IN ${ASSET_IN_LOCATION}) AS asset_count`;

const FROM = `
  FROM warehouse_locations l
  JOIN warehouses w ON w.id = l.warehouse_id
  LEFT JOIN units u ON u.id = l.capacity_unit_id`;

const SORTABLE: Readonly<Record<string, string>> = {
  fullCode: 'l.full_code',
  level: 'l.level',
  sortOrder: 'l.sort_order',
  updatedAt: 'l.updated_at',
};

const UPDATABLE = [
  ['name', 'name'],
  ['capacity', 'capacity'],
  ['capacityUnitId', 'capacity_unit_id'],
  ['maxWeightKg', 'max_weight_kg'],
  ['sortOrder', 'sort_order'],
] as const;

function toDto(r: LocationRow, stats: StatsRow): LocationDto {
  return {
    id: r.id,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    parentId: r.parent_id,
    level: r.level,
    code: r.code,
    fullCode: r.full_code,
    name: r.name,
    qrCode: r.qr_code,
    capacity: r.capacity,
    capacityUnit: r.capacity_unit_id ? { id: r.capacity_unit_id, code: r.cu_code!, name: r.cu_name!, nameTh: r.cu_name_th } : null,
    maxWeightKg: r.max_weight_kg,
    sortOrder: r.sort_order,
    isActive: r.is_active,
    childCount: r.child_count,
    quantity: stats.quantity,
    productCount: stats.product_count,
    assetCount: stats.asset_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

const positive = (value: string) => new Decimal(value).greaterThan(0);

@Injectable()
export class LocationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly warehouses: WarehousesService,
  ) {}

  // --- access ------------------------------------------------------------------------------------

  private assertView(user: AuthUser, warehouseId: string): void {
    this.warehouses.assertCanView(user, warehouseId);
  }

  /** Changing the layout of a warehouse needs location.manage (checked by the guard) and operate access to it. */
  private assertManage(user: AuthUser, warehouseId: string): void {
    if (canAccessWarehouse(user, warehouseId, 'operate') || hasPermission(user, 'warehouse.manage')) return;
    throw new AppException('WAREHOUSE_ACCESS_DENIED', { details: { warehouseId, level: 'operate' } });
  }

  // --- queries -----------------------------------------------------------------------------------

  /** Whole tree of a warehouse with stock totals per node (each node includes its descendants). */
  async tree(user: AuthUser, warehouseId: string, query: LocationTreeQueryDto): Promise<LocationTreeNodeDto[]> {
    this.assertView(user, warehouseId);
    await this.assertWarehouseExists(warehouseId);
    const includeInactive = query.includeInactive ?? false;
    const [{ rows }, { rows: stock }, { rows: assets }] = await Promise.all([
      this.db.query<LocationRow>(
        `SELECT ${BASE_COLUMNS} ${FROM} WHERE l.warehouse_id = $1 AND ($2::boolean OR l.is_active) ORDER BY l.sort_order, l.code`,
        [warehouseId, includeInactive],
      ),
      this.db.query<{ location_id: string; quantity: string; products: string[] }>(
        `SELECT location_id, sum(quantity)::text AS quantity, array_agg(DISTINCT product_id::text) AS products
           FROM stock_balances WHERE warehouse_id = $1 AND quantity > 0 GROUP BY location_id`,
        [warehouseId],
      ),
      this.db.query<{ location_id: string; n: number }>(
        `SELECT location_id, count(*)::int AS n FROM assets
          WHERE warehouse_id = $1 AND location_id IS NOT NULL AND status IN ${ASSET_IN_LOCATION} GROUP BY location_id`,
        [warehouseId],
      ),
    ]);

    interface Acc {
      node: LocationTreeNodeDto;
      qty: Decimal;
      products: Set<string>;
      assets: number;
    }
    const stockBy = new Map(stock.map((s) => [s.location_id, s]));
    const assetsBy = new Map(assets.map((a) => [a.location_id, a.n]));
    const byId = new Map<string, Acc>();
    for (const r of rows) {
      const own = stockBy.get(r.id);
      byId.set(r.id, {
        node: { ...toDto(r, { quantity: '0', product_count: 0, asset_count: 0 }), children: [] },
        qty: new Decimal(own?.quantity ?? 0),
        products: new Set(own?.products ?? []),
        assets: assetsBy.get(r.id) ?? 0,
      });
    }
    const roots: Acc[] = [];
    const childrenOf = new Map<string, Acc[]>();
    for (const r of rows) {
      const acc = byId.get(r.id)!;
      if (r.parent_id === null) roots.push(acc);
      else if (byId.has(r.parent_id)) {
        const list = childrenOf.get(r.parent_id) ?? [];
        list.push(acc);
        childrenOf.set(r.parent_id, list);
      }
      // else: the parent is filtered out (inactive), so the node is not shown either.
    }
    const finish = (acc: Acc): Acc => {
      for (const child of (childrenOf.get(acc.node.id) ?? []).map(finish)) {
        acc.node.children.push(child.node);
        acc.qty = acc.qty.plus(child.qty);
        child.products.forEach((p) => acc.products.add(p));
        acc.assets += child.assets;
      }
      acc.node.quantity = acc.qty.toFixed();
      acc.node.productCount = acc.products.size;
      acc.node.assetCount = acc.assets;
      return acc;
    };
    return roots.map((r) => finish(r).node);
  }

  async list(user: AuthUser, warehouseId: string, query: ListLocationsQueryDto): Promise<Page<LocationDto>> {
    this.assertView(user, warehouseId);
    await this.assertWarehouseExists(warehouseId);
    const params: unknown[] = [warehouseId];
    const where = ['l.warehouse_id = $1'];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (!query.includeInactive) where.push('l.is_active');
    if (query.level) add((p) => `l.level = ${p}::location_level`, query.level);
    if (query.search?.trim()) add((p) => `(l.full_code ILIKE ${p} OR l.name ILIKE ${p})`, likePattern(query.search));
    if (query.withinId) {
      add(
        (p) => `EXISTS (SELECT 1 FROM warehouse_locations r WHERE r.id = ${p} AND r.warehouse_id = l.warehouse_id AND (l.id = r.id OR l.path LIKE r.path || '/%'))`,
        query.withinId,
      );
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const orderBy = buildOrderBy(query.sort, SORTABLE, 'fullCode:asc', 'l.id ASC');
    const [{ rows: count }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${FROM} ${whereSql}`, params),
      this.db.query<LocationRow & StatsRow>(
        `SELECT ${BASE_COLUMNS}, ${STATS_COLUMNS} ${FROM} ${whereSql} ORDER BY ${orderBy}
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
    ]);
    return toPage(
      rows.map((r) => toDto(r, r)),
      count[0].total,
      query,
    );
  }

  async findOne(user: AuthUser, id: string, client?: TxClient): Promise<LocationDetailDto> {
    const row = await this.loadDetail(id, client);
    this.assertView(user, row.warehouseId);
    return row;
  }

  /** Scanner lookup: "LOC:<warehouse>:<full code>", or a full code with warehouseId. */
  async lookup(user: AuthUser, query: LookupLocationQueryDto): Promise<LocationDetailDto> {
    const qr = parseLocationQr(query.code);
    let id: string | undefined;
    if (qr) {
      const { rows } = await this.db.query<{ id: string }>(
        `SELECT l.id FROM warehouse_locations l JOIN warehouses w ON w.id = l.warehouse_id WHERE w.code = $1 AND l.full_code = $2`,
        [qr.warehouseCode, qr.fullCode],
      );
      id = rows[0]?.id;
    } else {
      if (!query.warehouseId) throw fieldError('warehouseId', 'warehouseId is required when code is not a location QR payload');
      const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = $2`, [
        query.warehouseId,
        query.code.toUpperCase(),
      ]);
      id = rows[0]?.id;
    }
    if (!id) throw new AppException('NOT_FOUND', { details: { entity: 'location', code: query.code } });
    return this.findOne(user, id);
  }

  async contents(user: AuthUser, id: string, query: LocationContentsQueryDto): Promise<LocationContentsDto> {
    const loc = await this.loadRow(id);
    this.assertView(user, loc.warehouse_id);
    const params = [loc.warehouse_id, loc.id, query.includeChildren ?? true, loc.path, CONTENTS_LIMIT + 1];
    const scope = `s.warehouse_id = $1 AND (s.id = $2 OR ($3::boolean AND s.path LIKE $4 || '/%'))`;
    const [{ rows: stock }, { rows: assets }] = await Promise.all([
      this.db.query<{
        location_id: string;
        location_code: string;
        product_id: string;
        sku: string;
        name: string;
        name_th: string | null;
        tracking_type: 'QUANTITY' | 'SERIALIZED';
        unit_id: string;
        unit_code: string;
        unit_name: string;
        unit_name_th: string | null;
        quantity: string;
        avg_cost: string;
        total_value: string;
        last_movement_at: Date | null;
      }>(
        `SELECT b.location_id, s.full_code::text AS location_code, p.id AS product_id, p.sku::text AS sku, p.name, p.name_th, p.tracking_type,
                un.id AS unit_id, un.code::text AS unit_code, un.name AS unit_name, un.name_th AS unit_name_th,
                trim_scale(b.quantity)::text AS quantity, trim_scale(b.avg_cost)::text AS avg_cost,
                trim_scale(b.total_value)::text AS total_value, b.last_movement_at
           FROM stock_balances b
           JOIN warehouse_locations s ON s.id = b.location_id
           JOIN products p ON p.id = b.product_id
           JOIN units un ON un.id = p.unit_id
          WHERE b.quantity > 0 AND ${scope}
          ORDER BY s.full_code, p.sku
          LIMIT $5`,
        params,
      ),
      this.db.query<{
        id: string;
        asset_code: string;
        serial_number: string;
        status: string;
        product_id: string;
        sku: string;
        product_name: string;
        product_name_th: string | null;
        location_code: string;
      }>(
        `SELECT a.id, a.asset_code::text AS asset_code, a.serial_number::text AS serial_number, a.status::text AS status,
                p.id AS product_id, p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th, s.full_code::text AS location_code
           FROM assets a
           JOIN warehouse_locations s ON s.id = a.location_id
           JOIN products p ON p.id = a.product_id
          WHERE a.status IN ${ASSET_IN_LOCATION} AND ${scope}
          ORDER BY s.full_code, p.sku, a.asset_code
          LIMIT $5`,
        params,
      ),
    ]);
    return {
      stock: stock.slice(0, CONTENTS_LIMIT).map((s) => ({
        locationId: s.location_id,
        locationCode: s.location_code,
        productId: s.product_id,
        sku: s.sku,
        name: s.name,
        nameTh: s.name_th,
        trackingType: s.tracking_type,
        unit: { id: s.unit_id, code: s.unit_code, name: s.unit_name, nameTh: s.unit_name_th },
        quantity: s.quantity,
        avgCost: s.avg_cost,
        totalValue: s.total_value,
        lastMovementAt: iso(s.last_movement_at),
      })),
      assets: assets.slice(0, CONTENTS_LIMIT).map((a) => ({
        id: a.id,
        assetCode: a.asset_code,
        serialNumber: a.serial_number,
        status: a.status,
        productId: a.product_id,
        sku: a.sku,
        productName: a.product_name,
        productNameTh: a.product_name_th,
        locationCode: a.location_code,
      })),
      truncated: stock.length > CONTENTS_LIMIT || assets.length > CONTENTS_LIMIT,
    };
  }

  // --- commands ----------------------------------------------------------------------------------

  async create(actor: AuthUser, warehouseId: string, dto: CreateLocationDto): Promise<LocationDetailDto> {
    this.assertManage(actor, warehouseId);
    return this.db.withTransaction(async (client) => {
      const warehouse = await this.lockWarehouse(client, warehouseId);
      const parent = dto.parentId ? await this.lockParent(client, dto.parentId, warehouseId) : null;
      const level = childLevel(parent?.level ?? null);
      if (!level) throw new AppException('LOCATION_LEVEL_FULL');
      const capacity = dto.capacity ? normalizeDecimal(dto.capacity) : null;
      await this.checkCapacity(client, level, capacity, dto.capacityUnitId ?? null, 'capacity', 'capacityUnitId');
      const fullCode = fullCodeOf(parent?.full_code ?? null, dto.code);

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO warehouse_locations
           (warehouse_id, parent_id, level, code, full_code, name, qr_code, capacity, capacity_unit_id, max_weight_kg, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 COALESCE($11, (SELECT COALESCE(max(sort_order), 0) + 1 FROM warehouse_locations
                                 WHERE warehouse_id = $1 AND parent_id IS NOT DISTINCT FROM $2::uuid)),
                 $12, $12)
         RETURNING id`,
        [
          warehouseId,
          parent?.id ?? null,
          level,
          dto.code,
          fullCode,
          dto.name ?? null,
          locationQr(warehouse.code, fullCode),
          capacity,
          dto.capacityUnitId ?? null,
          dto.maxWeightKg ? normalizeDecimal(dto.maxWeightKg) : null,
          dto.sortOrder ?? null,
          actor.id,
        ],
      );
      const id = rows[0].id;
      await this.audit.record(
        { action: 'LOCATION.CREATE', entityType: 'warehouse_locations', entityId: id, warehouseId, newValues: { ...dto, level, fullCode }, actorId: actor.id },
        client,
      );
      return this.loadDetail(id, client);
    });
  }

  /**
   * Creates a grid of locations below `parentId` (or zones at the root) in one transaction.
   * Locations of the grid that already exist are kept, so a grid can be extended or re-run.
   */
  async bulkCreate(actor: AuthUser, warehouseId: string, dto: BulkCreateLocationsDto): Promise<BulkCreateResultDto> {
    this.assertManage(actor, warehouseId);
    return this.db.withTransaction(async (client) => {
      const warehouse = await this.lockWarehouse(client, warehouseId);
      const parent = dto.parentId ? await this.lockParent(client, dto.parentId, warehouseId) : null;
      let plan;
      try {
        plan = planBulk(parent ? { level: parent.level, fullCode: parent.full_code } : null, dto.levels);
      } catch (err) {
        if (!(err instanceof BulkPlanError)) throw err;
        if (err.reason === 'TOO_LARGE') throw new AppException('LOCATION_BULK_TOO_LARGE', { params: { max: err.detail.max as number, count: err.detail.count as number } });
        if (err.reason === 'TOO_DEEP') throw new AppException('LOCATION_LEVEL_FULL');
        throw new AppException('VALIDATION_ERROR', { details: [{ field: 'levels', messages: [`${err.reason}: ${JSON.stringify(err.detail)}`] }] });
      }
      const slotCapacity = dto.slotCapacity ? normalizeDecimal(dto.slotCapacity) : null;
      const hasSlots = plan.some((p) => p.level === 'SLOT');
      if ((slotCapacity || dto.slotCapacityUnitId) && !hasSlots) throw fieldError('slotCapacity', 'slotCapacity applies only when the grid creates slots');
      await this.checkCapacity(client, 'SLOT', slotCapacity, dto.slotCapacityUnitId ?? null, 'slotCapacity', 'slotCapacityUnitId');

      const { rows: existingRows } = await client.query<{ id: string; full_code: string }>(
        `SELECT id, full_code::text AS full_code FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = ANY($2::citext[])`,
        [warehouseId, plan.map((p) => p.fullCode)],
      );
      const idByCode = new Map(existingRows.map((r) => [r.full_code.toUpperCase(), r.id]));
      if (parent) idByCode.set(parent.full_code.toUpperCase(), parent.id);
      const existing = existingRows.length;
      const createdIds: string[] = [];

      for (const level of ['ZONE', 'RACK', 'SHELF', 'SLOT'] as const) {
        const batch = plan.filter((p) => p.level === level && !idByCode.has(p.fullCode));
        if (batch.length === 0) continue;
        const isSlot = level === 'SLOT';
        const { rows } = await client.query<{ id: string; full_code: string }>(
          `INSERT INTO warehouse_locations
             (warehouse_id, parent_id, level, code, full_code, qr_code, capacity, capacity_unit_id, sort_order, created_by, updated_by)
           SELECT $1, t.parent_id, $2::location_level, t.code, t.full_code, t.qr, $3, $4, t.sort_order, $5, $5
             FROM unnest($6::uuid[], $7::text[], $8::text[], $9::text[], $10::int[]) WITH ORDINALITY AS t(parent_id, code, full_code, qr, sort_order, n)
            ORDER BY t.n
           RETURNING id, full_code::text AS full_code`,
          [
            warehouseId,
            level,
            isSlot ? slotCapacity : null,
            isSlot ? (dto.slotCapacityUnitId ?? null) : null,
            actor.id,
            batch.map((p) => (p.parentFullCode ? idByCode.get(p.parentFullCode)! : null)),
            batch.map((p) => p.code),
            batch.map((p) => p.fullCode),
            batch.map((p) => locationQr(warehouse.code, p.fullCode)),
            batch.map((p) => p.sortOrder),
          ],
        );
        for (const r of rows) {
          idByCode.set(r.full_code.toUpperCase(), r.id);
          createdIds.push(r.id);
        }
      }

      await this.audit.record(
        {
          action: 'LOCATION.BULK_CREATE',
          entityType: 'warehouse_locations',
          entityId: parent?.id ?? null,
          warehouseId,
          newValues: { parentId: parent?.id ?? null, levels: dto.levels, slotCapacity, created: createdIds.length, existing },
          actorId: actor.id,
        },
        client,
      );
      return { created: createdIds.length, existing, createdIds };
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateLocationDto, ifMatch?: string): Promise<LocationDetailDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lockRow(client, id);
      this.assertManage(actor, current.warehouse_id);
      assertVersion(ifMatch, current.version);

      const normalized: UpdateLocationDto = {
        ...dto,
        capacity: dto.capacity ? normalizeDecimal(dto.capacity) : dto.capacity,
        maxWeightKg: dto.maxWeightKg ? normalizeDecimal(dto.maxWeightKg) : dto.maxWeightKg,
      };
      const changes = collectChanges(normalized, current as unknown as Record<string, unknown>, UPDATABLE);
      const renamed = dto.code !== undefined && dto.code !== current.code.toUpperCase() ? dto.code : null;
      if (changes.length === 0 && !renamed) return this.loadDetail(id, client);

      const finalCapacity = normalized.capacity !== undefined ? normalized.capacity : current.capacity;
      const finalUnit = normalized.capacityUnitId !== undefined ? normalized.capacityUnitId : current.capacity_unit_id;
      if (changes.some((c) => c.field === 'capacity' || c.field === 'capacityUnitId')) {
        await this.checkCapacity(client, current.level, finalCapacity, finalUnit, 'capacity', 'capacityUnitId', normalized.capacityUnitId !== undefined);
        if (finalUnit && !finalCapacity) throw fieldError('capacity', 'capacity is required with a capacity unit');
      }
      await applyChanges(client, 'warehouse_locations', id, changes, actor.id);

      const allChanges: FieldChange[] = [...changes];
      if (renamed) {
        const parentFull = current.parent_id ? current.full_code.slice(0, current.full_code.length - current.code.length - 1) : null;
        const newFull = fullCodeOf(parentFull, renamed);
        // Lock the subtree first (fresh statement), then rewrite codes, full codes and QR payloads.
        await client.query(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND path LIKE $2 || '/%' FOR UPDATE`, [
          current.warehouse_id,
          current.path,
        ]);
        const { rowCount } = await client.query(
          `UPDATE warehouse_locations
              SET full_code = $3 || substr(full_code::text, length($2) + 1),
                  qr_code = 'LOC:' || $4 || ':' || $3 || substr(full_code::text, length($2) + 1),
                  code = CASE WHEN id = $5 THEN $6::citext ELSE code END,
                  updated_by = $7
            WHERE warehouse_id = $1 AND (id = $5 OR path LIKE $8 || '/%')`,
          [current.warehouse_id, current.full_code, newFull, current.warehouse_code, id, renamed, actor.id, current.path],
        );
        allChanges.push({ field: 'code', column: 'code', before: current.code, after: renamed });
        allChanges.push({ field: 'fullCode', column: 'full_code', before: current.full_code, after: newFull });
        allChanges.push({ field: 'relabelledLocations', column: '-', before: null, after: rowCount });
      }
      await this.audit.record(
        { action: 'LOCATION.UPDATE', entityType: 'warehouse_locations', entityId: id, warehouseId: current.warehouse_id, ...auditValues(allChanges), actorId: actor.id },
        client,
      );
      return this.loadDetail(id, client);
    });
  }

  /** Deactivating also deactivates everything below; activating needs an active parent and warehouse. */
  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<LocationDetailDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lockRow(client, id);
      this.assertManage(actor, current.warehouse_id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return this.loadDetail(id, client);

      let affected = 1;
      if (!isActive) {
        const { rows: below } = await client.query<{ id: string }>(
          `SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND path LIKE $2 || '/%' AND is_active FOR UPDATE`,
          [current.warehouse_id, current.path],
        );
        const ids = [id, ...below.map((r) => r.id)];
        const { rows } = await client.query<{ lines: number; assets: number }>(
          `SELECT (SELECT count(*)::int FROM stock_balances WHERE location_id = ANY($1::uuid[]) AND quantity > 0) AS lines,
                  (SELECT count(*)::int FROM assets WHERE location_id = ANY($1::uuid[]) AND status IN ${ASSET_IN_LOCATION}) AS assets`,
          [ids],
        );
        if (rows[0].lines > 0 || rows[0].assets > 0) {
          throw new AppException('LOCATION_HAS_STOCK', { details: { stockLines: rows[0].lines, assets: rows[0].assets } });
        }
        await client.query(`UPDATE warehouse_locations SET is_active = false, updated_by = $2 WHERE id = ANY($1::uuid[])`, [ids, actor.id]);
        affected = ids.length;
      } else {
        await client.query(`UPDATE warehouse_locations SET is_active = true, updated_by = $2 WHERE id = $1`, [id, actor.id]);
      }
      await this.audit.record(
        {
          action: isActive ? 'LOCATION.ACTIVATE' : 'LOCATION.DEACTIVATE',
          entityType: 'warehouse_locations',
          entityId: id,
          warehouseId: current.warehouse_id,
          oldValues: { isActive: current.is_active },
          newValues: { isActive, locations: affected },
          actorId: actor.id,
        },
        client,
      );
      return this.loadDetail(id, client);
    });
  }

  // --- helpers -----------------------------------------------------------------------------------

  private async assertWarehouseExists(id: string): Promise<void> {
    const { rowCount } = await this.db.query(`SELECT 1 FROM warehouses WHERE id = $1`, [id]);
    if (!rowCount) throw notFound('warehouse', id);
  }

  /** FOR SHARE: the warehouse cannot be deactivated while locations are being added to it. */
  private async lockWarehouse(client: TxClient, id: string): Promise<{ id: string; code: string }> {
    const { rows } = await client.query<{ id: string; code: string; is_active: boolean }>(
      `SELECT id, code::text AS code, is_active FROM warehouses WHERE id = $1 FOR SHARE`,
      [id],
    );
    if (!rows[0]) throw notFound('warehouse', id);
    if (!rows[0].is_active) throw new AppException('WAREHOUSE_INACTIVE');
    return rows[0];
  }

  private async lockParent(
    client: TxClient,
    parentId: string,
    warehouseId: string,
  ): Promise<{ id: string; level: LocationLevel; full_code: string; is_active: boolean }> {
    const { rows } = await client.query<{ id: string; warehouse_id: string; level: LocationLevel; full_code: string; is_active: boolean }>(
      `SELECT id, warehouse_id, level, full_code::text AS full_code, is_active FROM warehouse_locations WHERE id = $1 FOR SHARE`,
      [parentId],
    );
    const parent = rows[0];
    if (!parent || parent.warehouse_id !== warehouseId) throw fieldError('parentId', 'parentId must be a location of this warehouse');
    if (!parent.is_active) throw new AppException('LOCATION_PARENT_INACTIVE');
    return parent;
  }

  private async checkCapacity(
    client: TxClient,
    level: LocationLevel,
    capacity: string | null,
    unitId: string | null,
    capacityField: string,
    unitField: string,
    checkUnit = true,
  ): Promise<void> {
    if (level !== 'SLOT' && (capacity || unitId)) throw fieldError(capacityField, 'capacity applies to slots only');
    if (capacity && !positive(capacity)) throw fieldError(capacityField, `${capacityField} must be greater than 0`);
    if (unitId && checkUnit) await assertActiveRef(client, 'units', unitId, unitField);
  }

  private async loadRow(id: string, client?: TxClient): Promise<LocationRow> {
    const sql = `SELECT ${BASE_COLUMNS} ${FROM} WHERE l.id = $1`;
    const { rows } = client ? await client.query<LocationRow>(sql, [id]) : await this.db.query<LocationRow>(sql, [id]);
    if (!rows[0]) throw notFound('location', id);
    return rows[0];
  }

  private async lockRow(client: TxClient, id: string): Promise<LocationRow> {
    const { rows } = await client.query<LocationRow>(`SELECT ${BASE_COLUMNS} ${FROM} WHERE l.id = $1 FOR UPDATE OF l`, [id]);
    if (!rows[0]) throw notFound('location', id);
    return rows[0];
  }

  private async loadDetail(id: string, client?: TxClient): Promise<LocationDetailDto> {
    const sql = `SELECT ${BASE_COLUMNS}, ${STATS_COLUMNS} ${FROM} WHERE l.id = $1`;
    const { rows } = client
      ? await client.query<LocationRow & StatsRow>(sql, [id])
      : await this.db.query<LocationRow & StatsRow>(sql, [id]);
    const row = rows[0];
    if (!row) throw notFound('location', id);
    const ancestorIds = row.path.split('/').filter((p) => p && p !== row.id);
    let ancestors: LocationAncestorDto[] = [];
    if (ancestorIds.length > 0) {
      const q = `SELECT id, level, code::text AS code, full_code::text AS full_code, name, is_active
                   FROM warehouse_locations WHERE id = ANY($1::uuid[]) ORDER BY length(path)`;
      const { rows: a } = client
        ? await client.query<{ id: string; level: LocationLevel; code: string; full_code: string; name: string | null; is_active: boolean }>(q, [ancestorIds])
        : await this.db.query<{ id: string; level: LocationLevel; code: string; full_code: string; name: string | null; is_active: boolean }>(q, [ancestorIds]);
      ancestors = a.map((x) => ({ id: x.id, level: x.level, code: x.code, fullCode: x.full_code, name: x.name, isActive: x.is_active }));
    }
    return { ...toDto(row, row), ancestors, warehouseName: row.warehouse_name };
  }
}
