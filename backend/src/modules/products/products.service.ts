// File: backend/src/modules/products/products.service.ts
import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse } from '../../common/auth/auth-user';
import { applyChanges, auditValues, collectChanges, FieldChange, hasChange } from '../../common/crud/changes';
import { Page, PaginationQueryDto, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, notFound } from '../master-data/shared';
import { StorageService } from '../storage/storage.service';
import {
  ConfirmImageDto,
  CreateProductDto,
  ImageUploadRequestDto,
  ImageUploadTicketDto,
  ListProductsQueryDto,
  LocationStockDto,
  MovementDto,
  ProductDetailDto,
  ProductDto,
  StockStatus,
  TrackingType,
  UpdateProductDto,
  WarehouseStockDto,
} from './dto/product.dto';
import { normalizeDecimal, productRuleViolations, RuleViolation } from './product-rules';
import type { ItemType } from '../categories/dto/category.dto';

export interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  name_th: string | null;
  description: string | null;
  item_type: ItemType;
  tracking_type: TrackingType;
  category_id: string;
  category_code: string;
  category_name: string;
  category_name_th: string | null;
  unit_id: string;
  unit_code: string;
  unit_name: string;
  unit_name_th: string | null;
  unit_allow_decimal: boolean;
  brand: string | null;
  model: string | null;
  specifications: Record<string, string | number | boolean>;
  image_path: string | null;
  unit_price: string;
  min_stock: string;
  max_stock: string | null;
  reorder_point: string | null;
  default_supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  supplier_is_active: boolean | null;
  warranty_months: number | null;
  is_asset: boolean;
  is_active: boolean;
  total_quantity: string;
  stock_status: StockStatus;
  created_at: Date;
  updated_at: Date;
  version: string;
}

/** Stock totals restricted to $1 (uuid[] of warehouses, NULL = all). */
const STOCK_CTE = `
  WITH st AS (
    SELECT b.product_id, SUM(b.quantity) AS qty
      FROM stock_balances b
     WHERE ($1::uuid[] IS NULL OR b.warehouse_id = ANY($1::uuid[]))
     GROUP BY b.product_id
  )`;

const STATUS_SQL = `CASE WHEN COALESCE(st.qty, 0) = 0 THEN 'OUT_OF_STOCK'
                         WHEN COALESCE(st.qty, 0) <= p.min_stock THEN 'LOW_STOCK'
                         ELSE 'NORMAL' END`;

const FROM_SQL = `
    FROM products p
    JOIN categories c ON c.id = p.category_id
    JOIN units u ON u.id = p.unit_id
    LEFT JOIN suppliers s ON s.id = p.default_supplier_id
    LEFT JOIN st ON st.product_id = p.id`;

export const PRODUCT_COLUMNS = `
  p.id, p.sku::text AS sku, p.barcode::text AS barcode, p.name, p.name_th, p.description, p.item_type, p.tracking_type,
  c.id AS category_id, c.code::text AS category_code, c.name AS category_name, c.name_th AS category_name_th,
  u.id AS unit_id, u.code::text AS unit_code, u.name AS unit_name, u.name_th AS unit_name_th, u.allow_decimal AS unit_allow_decimal,
  p.brand, p.model, p.specifications, p.image_path,
  trim_scale(p.unit_price)::text AS unit_price, trim_scale(p.min_stock)::text AS min_stock,
  trim_scale(p.max_stock)::text AS max_stock, trim_scale(p.reorder_point)::text AS reorder_point,
  p.default_supplier_id, s.code::text AS supplier_code, s.name AS supplier_name, s.is_active AS supplier_is_active,
  p.warranty_months, p.is_asset, p.is_active,
  trim_scale(COALESCE(st.qty, 0))::text AS total_quantity, ${STATUS_SQL} AS stock_status,
  p.created_at, p.updated_at, ${versionSql('p.updated_at')} AS version`;

const SORTABLE: Readonly<Record<string, string>> = {
  sku: 'p.sku',
  name: 'p.name',
  nameTh: 'COALESCE(p.name_th, p.name)',
  category: 'c.code',
  itemType: 'p.item_type',
  totalQuantity: 'COALESCE(st.qty, 0)',
  unitPrice: 'p.unit_price',
  createdAt: 'p.created_at',
  updatedAt: 'p.updated_at',
};

/** API field -> products column, for PATCH /products/:id. */
const UPDATABLE = [
  ['sku', 'sku'],
  ['barcode', 'barcode'],
  ['name', 'name'],
  ['nameTh', 'name_th'],
  ['description', 'description'],
  ['categoryId', 'category_id'],
  ['unitId', 'unit_id'],
  ['trackingType', 'tracking_type'],
  ['brand', 'brand'],
  ['model', 'model'],
  ['specifications', 'specifications'],
  ['unitPrice', 'unit_price'],
  ['minStock', 'min_stock'],
  ['maxStock', 'max_stock'],
  ['reorderPoint', 'reorder_point'],
  ['defaultSupplierId', 'default_supplier_id'],
  ['warrantyMonths', 'warranty_months'],
  ['isAsset', 'is_asset'],
] as const;

/** Fields that change the meaning of existing stock movements. */
export const LOCKED_AFTER_MOVEMENT = ['trackingType', 'unitId', 'isAsset'] as const;

const REQUIRED_ON_UPDATE = ['sku', 'name', 'categoryId', 'unitId', 'trackingType', 'unitPrice', 'minStock', 'isAsset', 'specifications'] as const;

export const HAS_MOVEMENTS_SQL = (alias: string) => `(
  EXISTS (SELECT 1 FROM stock_ledger l WHERE l.product_id = ${alias}.id)
  OR EXISTS (SELECT 1 FROM stock_transaction_items i WHERE i.product_id = ${alias}.id)
  OR EXISTS (SELECT 1 FROM assets a WHERE a.product_id = ${alias}.id))`;

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const IMAGE_URL_TTL_SECONDS = 3600;

export function toProductDto(r: ProductRow): ProductDto {
  return {
    id: r.id,
    sku: r.sku,
    barcode: r.barcode,
    name: r.name,
    nameTh: r.name_th,
    itemType: r.item_type,
    trackingType: r.tracking_type,
    category: { id: r.category_id, code: r.category_code, name: r.category_name, nameTh: r.category_name_th },
    unit: { id: r.unit_id, code: r.unit_code, name: r.unit_name, nameTh: r.unit_name_th, allowDecimal: r.unit_allow_decimal },
    brand: r.brand,
    model: r.model,
    unitPrice: r.unit_price,
    minStock: r.min_stock,
    maxStock: r.max_stock,
    reorderPoint: r.reorder_point,
    defaultSupplier: r.default_supplier_id
      ? { id: r.default_supplier_id, code: r.supplier_code!, name: r.supplier_name!, isActive: r.supplier_is_active ?? false }
      : null,
    warrantyMonths: r.warranty_months,
    isAsset: r.is_asset,
    isActive: r.is_active,
    hasImage: r.image_path !== null,
    totalQuantity: r.total_quantity,
    stockStatus: r.stock_status,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

/** Detects the real image type from its first bytes (the declared MIME type is not trusted). */
export function sniffImageMime(data: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length >= 8 && png.every((b, i) => data[i] === b)) return 'image/png';
  const ascii = (from: number, to: number) => String.fromCharCode(...data.subarray(from, to));
  if (data.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '_').trim();
  return (cleaned || 'file').slice(0, 200);
}

function violationsError(violations: RuleViolation[]): AppException {
  const byField = new Map<string, string[]>();
  for (const v of violations) byField.set(v.field, [...(byField.get(v.field) ?? []), v.message]);
  return new AppException('VALIDATION_ERROR', { details: [...byField].map(([field, messages]) => ({ field, messages })) });
}

export interface ProductFilterSql {
  /** Parameters; $1 is always the warehouse filter used by STOCK_CTE. */
  params: unknown[];
  whereSql: string;
}

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  /** Warehouses whose stock the caller may see: null = all; [] = none. */
  visibleWarehouses(user: AuthUser, warehouseId?: string): string[] | null {
    if (warehouseId) {
      if (!canAccessWarehouse(user, warehouseId, 'view')) {
        throw new AppException('WAREHOUSE_ACCESS_DENIED', { details: { warehouseId } });
      }
      return [warehouseId];
    }
    const ids = accessibleWarehouseIds(user, 'view');
    return ids === 'ALL' ? null : ids;
  }

  /** WHERE clause for list / export filters. */
  buildFilter(user: AuthUser, query: ListProductsQueryDto): ProductFilterSql {
    const params: unknown[] = [this.visibleWarehouses(user, query.warehouseId)];
    const where: string[] = [];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (query.search?.trim()) {
      add(
        (p) => `(p.sku ILIKE ${p} OR p.barcode ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR p.brand ILIKE ${p} OR p.model ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    if (query.itemType) add((p) => `p.item_type = ${p}::item_type`, query.itemType);
    if (query.categoryId) {
      add(
        (p) => `p.category_id IN (
          WITH RECURSIVE sub AS (
            SELECT id FROM categories WHERE id = ${p}
            UNION ALL
            SELECT k.id FROM categories k JOIN sub ON k.parent_id = sub.id
          ) SELECT id FROM sub)`,
        query.categoryId,
      );
    }
    if (query.trackingType) add((p) => `p.tracking_type = ${p}::tracking_type`, query.trackingType);
    if (query.stockStatus) add((p) => `${STATUS_SQL} = ${p}`, query.stockStatus);
    if (query.supplierId) add((p) => `p.default_supplier_id = ${p}`, query.supplierId);
    if (query.isActive !== undefined) add((p) => `p.is_active = ${p}`, query.isActive);
    if (query.isAsset !== undefined) add((p) => `p.is_asset = ${p}`, query.isAsset);
    return { params, whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '' };
  }

  async list(user: AuthUser, query: ListProductsQueryDto): Promise<Page<ProductDto>> {
    const { params, whereSql } = this.buildFilter(user, query);
    const orderBy = buildOrderBy(query.sort, SORTABLE, 'sku:asc', 'p.id ASC');
    const [{ rows: count }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`${STOCK_CTE} SELECT count(*)::int AS total ${FROM_SQL} ${whereSql}`, params),
      this.db.query<ProductRow>(
        `${STOCK_CTE} SELECT ${PRODUCT_COLUMNS} ${FROM_SQL} ${whereSql}
          ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
    ]);
    return toPage(rows.map(toProductDto), count[0].total, query);
  }

  /** Rows for export: same filters and order as the list, up to `limit` rows. */
  async exportRows(user: AuthUser, query: ListProductsQueryDto, limit: number): Promise<ProductRow[]> {
    const { params, whereSql } = this.buildFilter(user, query);
    const orderBy = buildOrderBy(query.sort, SORTABLE, 'sku:asc', 'p.id ASC');
    const { rows } = await this.db.query<ProductRow>(
      `${STOCK_CTE} SELECT ${PRODUCT_COLUMNS} ${FROM_SQL} ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length + 1}`,
      [...params, limit],
    );
    return rows;
  }

  async lookup(user: AuthUser, code: string): Promise<ProductDto> {
    const { rows } = await this.db.query<ProductRow>(
      `${STOCK_CTE} SELECT ${PRODUCT_COLUMNS} ${FROM_SQL} WHERE p.sku = $2::citext OR p.barcode = $2::citext ORDER BY (p.sku = $2::citext) DESC LIMIT 1`,
      [this.visibleWarehouses(user), code],
    );
    if (!rows[0]) throw new AppException('NOT_FOUND', { details: { entity: 'product', code } });
    return toProductDto(rows[0]);
  }

  async findOne(user: AuthUser, id: string, client?: TxClient): Promise<ProductDetailDto> {
    const warehouses = this.visibleWarehouses(user);
    const sql = `${STOCK_CTE} SELECT ${PRODUCT_COLUMNS}, ${HAS_MOVEMENTS_SQL('p')} AS has_movements ${FROM_SQL} WHERE p.id = $2`;
    const stockSql = `
      SELECT w.id AS "warehouseId", w.code::text AS "warehouseCode", w.name AS "warehouseName",
             trim_scale(SUM(b.quantity))::text AS quantity, trim_scale(SUM(b.total_value))::text AS "totalValue"
        FROM stock_balances b JOIN warehouses w ON w.id = b.warehouse_id
       WHERE b.product_id = $1 AND ($2::uuid[] IS NULL OR b.warehouse_id = ANY($2::uuid[]))
       GROUP BY w.id
      HAVING SUM(b.quantity) > 0
       ORDER BY w.code`;
    const [{ rows }, { rows: stock }] = client
      ? [await client.query<ProductRow & { has_movements: boolean }>(sql, [warehouses, id]), await client.query<WarehouseStockDto>(stockSql, [id, warehouses])]
      : await Promise.all([
          this.db.query<ProductRow & { has_movements: boolean }>(sql, [warehouses, id]),
          this.db.query<WarehouseStockDto>(stockSql, [id, warehouses]),
        ]);
    const row = rows[0];
    if (!row) throw notFound('product', id);
    return {
      ...toProductDto(row),
      description: row.description,
      specifications: row.specifications,
      imageUrl: client ? null : await this.imageUrl(row.image_path),
      hasMovements: row.has_movements,
      stockByWarehouse: stock,
    };
  }

  private async imageUrl(path: string | null): Promise<string | null> {
    if (!path || !this.storage.isConfigured()) return null;
    try {
      return await this.storage.createSignedUrl(path, IMAGE_URL_TTL_SECONDS);
    } catch (err) {
      this.logger.warn(`Could not sign image URL for ${path}: ${(err as Error).message}`);
      return null;
    }
  }

  async create(actor: AuthUser, dto: CreateProductDto): Promise<ProductDetailDto> {
    const id = await this.db.withTransaction(async (client) => {
      const category = await assertActiveRef<{ id: string; item_type: ItemType }>(client, 'categories', dto.categoryId, 'categoryId', 'id, item_type');
      const unit = await assertActiveRef<{ id: string; allow_decimal: boolean }>(client, 'units', dto.unitId, 'unitId', 'id, allow_decimal');
      if (dto.defaultSupplierId) await assertActiveRef(client, 'suppliers', dto.defaultSupplierId, 'defaultSupplierId');
      const values = {
        trackingType: dto.trackingType ?? 'QUANTITY',
        isAsset: dto.isAsset ?? false,
        unitPrice: normalizeDecimal(dto.unitPrice ?? '0'),
        minStock: normalizeDecimal(dto.minStock ?? '0'),
        maxStock: dto.maxStock != null ? normalizeDecimal(dto.maxStock) : null,
        reorderPoint: dto.reorderPoint != null ? normalizeDecimal(dto.reorderPoint) : null,
        specifications: dto.specifications ?? {},
      };
      const violations = productRuleViolations({ ...values, unitAllowDecimal: unit.allow_decimal });
      if (violations.length) throw violationsError(violations);

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO products (sku, barcode, name, name_th, description, category_id, item_type, unit_id, tracking_type, brand, model,
                               specifications, unit_price, min_stock, max_stock, reorder_point, default_supplier_id, warranty_months,
                               is_asset, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $20)
         RETURNING id`,
        [
          dto.sku,
          dto.barcode ?? null,
          dto.name,
          dto.nameTh ?? null,
          dto.description ?? null,
          category.id,
          category.item_type,
          unit.id,
          values.trackingType,
          dto.brand ?? null,
          dto.model ?? null,
          JSON.stringify(values.specifications),
          values.unitPrice,
          values.minStock,
          values.maxStock,
          values.reorderPoint,
          dto.defaultSupplierId ?? null,
          dto.warrantyMonths ?? null,
          values.isAsset,
          actor.id,
        ],
      );
      await this.audit.record(
        { action: 'PRODUCT.CREATE', entityType: 'products', entityId: rows[0].id, newValues: { ...dto, ...values }, actorId: actor.id },
        client,
      );
      return rows[0].id;
    });
    return this.findOne(actor, id);
  }

  async update(actor: AuthUser, id: string, dto: UpdateProductDto, ifMatch?: string): Promise<ProductDetailDto> {
    for (const field of REQUIRED_ON_UPDATE) {
      if (dto[field] === null) throw violationsError([{ field, message: `${field} must not be empty` }]);
    }
    const normalized: UpdateProductDto = { ...dto };
    for (const field of ['unitPrice', 'minStock', 'maxStock', 'reorderPoint'] as const) {
      const v = normalized[field];
      if (typeof v === 'string') normalized[field] = normalizeDecimal(v);
    }

    await this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      const changes = collectChanges(normalized, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length === 0) return;
      await this.assertUnlocked(client, current, changes);

      let unitAllowDecimal = current.unit_allow_decimal;
      if (hasChange(changes, 'categoryId')) await assertActiveRef(client, 'categories', normalized.categoryId!, 'categoryId');
      if (hasChange(changes, 'unitId')) {
        unitAllowDecimal = (await assertActiveRef<{ id: string; allow_decimal: boolean }>(client, 'units', normalized.unitId!, 'unitId', 'id, allow_decimal'))
          .allow_decimal;
      }
      if (hasChange(changes, 'defaultSupplierId') && normalized.defaultSupplierId) {
        await assertActiveRef(client, 'suppliers', normalized.defaultSupplierId, 'defaultSupplierId');
      }
      const violations = productRuleViolations({
        trackingType: normalized.trackingType ?? current.tracking_type,
        isAsset: normalized.isAsset ?? current.is_asset,
        unitAllowDecimal,
        minStock: normalized.minStock ?? current.min_stock,
        maxStock: normalized.maxStock !== undefined ? normalized.maxStock : current.max_stock,
        reorderPoint: normalized.reorderPoint !== undefined ? normalized.reorderPoint : current.reorder_point,
        specifications: normalized.specifications ?? current.specifications,
      });
      if (violations.length) throw violationsError(violations);

      await applyChanges(client, 'products', id, changes, actor.id);
      await this.audit.record({ action: 'PRODUCT.UPDATE', entityType: 'products', entityId: id, ...auditValues(changes), actorId: actor.id }, client);
    });
    return this.findOne(actor, id);
  }

  /** trackingType / unit / isAsset cannot change once the product has documents, ledger entries or assets. */
  async assertUnlocked(client: TxClient, current: Pick<ProductRow, 'id'>, changes: readonly FieldChange[]): Promise<void> {
    const locked = changes.find((c) => (LOCKED_AFTER_MOVEMENT as readonly string[]).includes(c.field));
    if (!locked) return;
    const { rows } = await client.query<{ moved: boolean }>(`SELECT ${HAS_MOVEMENTS_SQL('p')} AS moved FROM products p WHERE p.id = $1`, [current.id]);
    if (rows[0]?.moved) throw new AppException('PRODUCT_FIELD_LOCKED', { params: { field: locked.field }, details: { field: locked.field } });
  }

  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<ProductDetailDto> {
    await this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return;
      if (isActive) {
        await assertActiveRef(client, 'categories', current.category_id, 'categoryId');
        await assertActiveRef(client, 'units', current.unit_id, 'unitId');
      } else {
        // Balances are locked FOR SHARE so stock cannot be received while we deactivate.
        const { rows } = await client.query<{ qty: string }>(
          `SELECT COALESCE(trim_scale(SUM(quantity)), 0)::text AS qty
             FROM (SELECT quantity FROM stock_balances WHERE product_id = $1 FOR SHARE) b`,
          [id],
        );
        if (rows[0].qty !== '0') throw new AppException('PRODUCT_HAS_STOCK', { details: { quantity: rows[0].qty } });
      }
      await client.query(`UPDATE products SET is_active = $2, updated_by = $3 WHERE id = $1`, [id, isActive, actor.id]);
      await this.audit.record(
        {
          action: isActive ? 'PRODUCT.ACTIVATE' : 'PRODUCT.DEACTIVATE',
          entityType: 'products',
          entityId: id,
          oldValues: { isActive: current.is_active },
          newValues: { isActive },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.findOne(actor, id);
  }

  async stock(user: AuthUser, id: string): Promise<LocationStockDto[]> {
    await this.assertExists(id);
    const { rows } = await this.db.query<LocationStockDto & { lastMovementAt: Date | null }>(
      `SELECT w.id AS "warehouseId", w.code::text AS "warehouseCode", w.name AS "warehouseName",
              l.id AS "locationId", l.full_code::text AS "locationCode",
              trim_scale(b.quantity)::text AS quantity, trim_scale(b.avg_cost)::text AS "avgCost",
              trim_scale(b.total_value)::text AS "totalValue", b.last_movement_at AS "lastMovementAt"
         FROM stock_balances b
         JOIN warehouses w ON w.id = b.warehouse_id
         JOIN warehouse_locations l ON l.id = b.location_id
        WHERE b.product_id = $1 AND b.quantity > 0
          AND ($2::uuid[] IS NULL OR b.warehouse_id = ANY($2::uuid[]))
        ORDER BY w.code, l.full_code`,
      [id, this.visibleWarehouses(user)],
    );
    return rows.map((r) => ({ ...r, lastMovementAt: r.lastMovementAt ? r.lastMovementAt.toISOString() : null }));
  }

  async movements(user: AuthUser, id: string, query: PaginationQueryDto & { warehouseId?: string }): Promise<Page<MovementDto>> {
    await this.assertExists(id);
    const params = [id, this.visibleWarehouses(user, query.warehouseId)];
    const where = `WHERE l.product_id = $1 AND ($2::uuid[] IS NULL OR l.warehouse_id = ANY($2::uuid[]))`;
    const [{ rows: count }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM stock_ledger l ${where}`, params),
      this.db.query<MovementDto & { postedAt: Date }>(
        `SELECT l.entry_no::text AS "entryNo", l.posted_at AS "postedAt", t.id AS "transactionId", t.transaction_no AS "transactionNo",
                l.transaction_type AS "transactionType", l.direction, w.code::text AS "warehouseCode", loc.full_code::text AS "locationCode",
                trim_scale(l.quantity)::text AS quantity, trim_scale(l.quantity_change)::text AS "quantityChange",
                trim_scale(l.unit_cost)::text AS "unitCost", trim_scale(l.value_change)::text AS "valueChange",
                trim_scale(l.balance_qty_after)::text AS "balanceQtyAfter", u.full_name AS "createdByName"
           FROM stock_ledger l
           JOIN stock_transactions t ON t.id = l.transaction_id
           JOIN warehouses w ON w.id = l.warehouse_id
           JOIN warehouse_locations loc ON loc.id = l.location_id
           LEFT JOIN users u ON u.id = l.created_by
           ${where}
          ORDER BY l.entry_no DESC
          LIMIT $3 OFFSET $4`,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
    ]);
    return toPage(
      rows.map((r) => ({ ...r, postedAt: r.postedAt.toISOString() })),
      count[0].total,
      query,
    );
  }

  // --- image -----------------------------------------------------------------------------------

  async requestImageUpload(id: string, dto: ImageUploadRequestDto): Promise<ImageUploadTicketDto> {
    await this.assertExists(id);
    const storagePath = `PRODUCT/${id}/${randomUUID()}.${IMAGE_EXT[dto.mimeType]}`;
    const { uploadUrl } = await this.storage.createSignedUploadUrl(storagePath);
    return { uploadUrl, storagePath, bucket: this.storage.bucket, mimeType: dto.mimeType };
  }

  /** Verifies the uploaded object (size, real type, checksum) and makes it the product image. */
  async confirmImage(actor: AuthUser, id: string, dto: ConfirmImageDto, ifMatch?: string): Promise<ProductDetailDto> {
    const match = new RegExp(`^PRODUCT/${id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$`).exec(dto.storagePath);
    if (!match) throw new AppException('INVALID_FILE', { details: { reason: 'INVALID_PATH' } });
    await this.assertExists(id);
    const data = await this.storage.download(dto.storagePath, IMAGE_MAX_BYTES);
    if (!data || data.length === 0) throw new AppException('INVALID_FILE', { details: { reason: 'NOT_UPLOADED' } });
    const mime = sniffImageMime(data);
    if (!mime || IMAGE_EXT[mime] !== match[1]) {
      await this.storage.remove([dto.storagePath]);
      throw new AppException('INVALID_FILE', { details: { reason: 'NOT_AN_IMAGE' } });
    }
    const checksum = createHash('sha256').update(data).digest('hex');

    await this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      await client.query(
        `UPDATE attachments SET deleted_at = now(), deleted_by = $2
          WHERE entity_type = 'PRODUCT' AND entity_id = $1 AND deleted_at IS NULL`,
        [id, actor.id],
      );
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO attachments (entity_type, entity_id, bucket, storage_path, file_name, mime_type, size_bytes, checksum_sha256, description, uploaded_by)
         VALUES ('PRODUCT', $1, $2, $3, $4, $5, $6, $7, 'product image', $8)
         RETURNING id`,
        [id, this.storage.bucket, dto.storagePath, sanitizeFileName(dto.fileName), mime, data.length, checksum, actor.id],
      );
      await client.query(`UPDATE products SET image_path = $2, updated_by = $3 WHERE id = $1`, [id, dto.storagePath, actor.id]);
      await this.audit.record(
        {
          action: 'PRODUCT.IMAGE_SET',
          entityType: 'products',
          entityId: id,
          oldValues: { imagePath: current.image_path },
          newValues: { imagePath: dto.storagePath, attachmentId: rows[0].id, mimeType: mime, sizeBytes: data.length, checksum },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.findOne(actor, id);
  }

  /** Removes the image from the product; the stored object is kept as history (attachment soft-deleted). */
  async removeImage(actor: AuthUser, id: string, ifMatch?: string): Promise<ProductDetailDto> {
    await this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (!current.image_path) return;
      await client.query(
        `UPDATE attachments SET deleted_at = now(), deleted_by = $2 WHERE entity_type = 'PRODUCT' AND entity_id = $1 AND deleted_at IS NULL`,
        [id, actor.id],
      );
      await client.query(`UPDATE products SET image_path = NULL, updated_by = $2 WHERE id = $1`, [id, actor.id]);
      await this.audit.record(
        { action: 'PRODUCT.IMAGE_REMOVE', entityType: 'products', entityId: id, oldValues: { imagePath: current.image_path }, actorId: actor.id },
        client,
      );
    });
    return this.findOne(actor, id);
  }

  private async assertExists(id: string): Promise<void> {
    const { rows } = await this.db.query(`SELECT 1 FROM products WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound('product', id);
  }

  private async lock(client: TxClient, id: string): Promise<ProductRow> {
    const { rows } = await client.query<ProductRow>(
      `${STOCK_CTE} SELECT ${PRODUCT_COLUMNS} ${FROM_SQL} WHERE p.id = $2 FOR UPDATE OF p`,
      [null, id],
    );
    if (!rows[0]) throw notFound('product', id);
    return rows[0];
  }
}
