// File: backend/src/modules/stock/stock-support.service.ts
// Validation and locking helpers shared by every stock document service (stock-in / -out, transfer,
// return, adjustment, stock count, reversal). All methods run inside the caller's transaction.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AppException } from '../../common/errors/app-exception';
import type { TxClient } from '../../database/database.service';
import { fieldError } from '../master-data/shared';
import { Balance } from './balances';
import type { StockWarningDto } from './dto/stock-document.dto';
import { balanceKey, EngineLine } from './stock-engine.service';
import { isDocumentDateAllowed, StockSettings } from './stock-rules';

export interface ProductRow {
  id: string;
  sku: string;
  is_active: boolean;
  tracking_type: 'QUANTITY' | 'SERIALIZED';
  unit_id: string;
  allow_decimal: boolean;
}

export interface LocationRow {
  id: string;
  warehouse_id: string;
  level: string;
  is_active: boolean;
  full_code: string;
  capacity: string | null;
  capacity_unit_id: string | null;
}

export interface LockedAsset {
  id: string;
  asset_code: string;
  product_id: string;
  status: string;
  condition: 'NEW' | 'GOOD' | 'FAIR' | 'DAMAGED' | 'BROKEN';
  warehouse_id: string | null;
  location_id: string | null;
  current_holder_id: string | null;
  current_department_id: string | null;
  serial_number: string;
  retirement_code: string | null;
}

export interface ValidationIssue {
  field: string;
  messages: string[];
}

export interface AssetHistoryEntry {
  assetId: string;
  eventType: 'RECEIVED' | 'ASSIGNED' | 'RETURNED' | 'TRANSFERRED' | 'STATUS_CHANGED' | 'UPDATED' | 'ADJUSTED' | 'DISPOSED' | 'RETIRED';
  fromStatus?: string | null;
  toStatus?: string | null;
  fromWarehouseId?: string | null;
  toWarehouseId?: string | null;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  fromHolderId?: string | null;
  toHolderId?: string | null;
  condition?: string | null;
  transactionId?: string | null;
  assignmentId?: string | null;
  details?: Record<string, unknown>;
}

export const TODAY_SQL = `SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date, 'YYYY-MM-DD') AS today`;

@Injectable()
export class StockSupport {
  async today(client: TxClient): Promise<string> {
    const { rows } = await client.query<{ today: string }>(TODAY_SQL);
    return rows[0].today;
  }

  /** The requested document date (default today, Asia/Bangkok) within the back-dating window. */
  async resolveDate(client: TxClient, requested: string | undefined, settings: StockSettings): Promise<string> {
    const today = await this.today(client);
    const date = requested ?? today;
    if (!isDocumentDateAllowed(date, today, settings.allowBackdateDays)) {
      throw new AppException('DOCUMENT_DATE_OUT_OF_RANGE', {
        params: { days: settings.allowBackdateDays },
        details: [{ field: 'transactionDate', messages: [`transactionDate must be between ${today} minus ${settings.allowBackdateDays} day(s) and ${today}`] }],
      });
    }
    return date;
  }

  /** The warehouses must exist and be active; locked FOR SHARE (by id) so they cannot be closed mid-posting. */
  async lockWarehouses(client: TxClient, ids: ReadonlyArray<{ id: string; field: string }>): Promise<void> {
    const unique = [...new Map(ids.map((w) => [w.id.toLowerCase(), w])).values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const w of unique) {
      const { rows } = await client.query<{ id: string; is_active: boolean }>('SELECT id, is_active FROM warehouses WHERE id = $1 FOR SHARE', [w.id]);
      if (!rows[0]) throw fieldError(w.field, `${w.field} does not exist`);
      if (!rows[0].is_active) throw new AppException('WAREHOUSE_INACTIVE', { details: [{ field: w.field, messages: [`${w.field} is inactive`] }] });
    }
  }

  async lockWarehouse(client: TxClient, id: string, field = 'warehouseId'): Promise<string> {
    await this.lockWarehouses(client, [{ id, field }]);
    return id.toLowerCase();
  }

  /** Products of the document, locked FOR SHARE (by id) so they cannot be changed or deactivated mid-posting. */
  async loadProducts(client: TxClient, ids: string[]): Promise<Map<string, ProductRow>> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    const { rows } = await client.query<ProductRow>(
      `SELECT p.id, p.sku::text AS sku, p.is_active, p.tracking_type, p.unit_id, u.allow_decimal
         FROM products p JOIN units u ON u.id = p.unit_id
        WHERE p.id = ANY($1::uuid[])
        ORDER BY p.id
          FOR SHARE OF p`,
      [unique],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  requireProduct(products: Map<string, ProductRow>, id: string, field: string, mustBeActive = true): ProductRow {
    const product = products.get(id.toLowerCase());
    if (!product) throw fieldError(field, `${field} does not exist`);
    if (mustBeActive && !product.is_active) {
      throw new AppException('INACTIVE_REFERENCE', { params: { field: 'productId' }, details: [{ field, messages: [`product ${product.sku} is inactive`] }] });
    }
    return product;
  }

  quantityAllowed(product: ProductRow, qty: Decimal): boolean {
    return qty.greaterThan(0) && (qty.isInteger() || (product.allow_decimal && product.tracking_type === 'QUANTITY'));
  }

  async loadLocations(client: TxClient, ids: string[]): Promise<Map<string, LocationRow>> {
    const unique = [...new Set(ids.filter(Boolean).map((id) => id.toLowerCase()))];
    if (!unique.length) return new Map();
    const { rows } = await client.query<LocationRow>(
      `SELECT id, warehouse_id, level, is_active, full_code::text AS full_code, capacity::text AS capacity, capacity_unit_id
         FROM warehouse_locations WHERE id = ANY($1::uuid[])`,
      [unique],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  requireSlot(locations: Map<string, LocationRow>, id: string, warehouseId: string, field: string, mustBeActive: boolean): LocationRow {
    const location = locations.get(id.toLowerCase());
    if (!location || location.warehouse_id !== warehouseId) throw fieldError(field, `${field} is not a location of this warehouse`);
    if (location.level !== 'SLOT') throw fieldError(field, `${field} must be a SLOT (stock is kept in slots only)`);
    if (mustBeActive && !location.is_active) throw new AppException('LOCATION_INACTIVE', { details: [{ field, messages: [`location ${location.full_code} is inactive`] }] });
    return location;
  }

  /** Locks assets FOR UPDATE in id order (the first lock of every document that touches assets). */
  async lockAssets(client: TxClient, ids: string[]): Promise<Map<string, LockedAsset>> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))].sort();
    if (!unique.length) return new Map();
    const { rows } = await client.query<LockedAsset>(
      `SELECT id, asset_code::text AS asset_code, product_id, status, condition, warehouse_id, location_id, current_holder_id,
              current_department_id, serial_number::text AS serial_number, retirement_code
         FROM assets WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [unique],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Reports every (product, slot) whose document OUT total exceeds the locked balance. */
  assertAvailable(lines: readonly EngineLine[], balances: ReadonlyMap<string, Balance>): void {
    const requested = new Map<string, { productId: string; locationId: string; qty: Decimal; lines: number[] }>();
    for (const line of lines) {
      if (!line.from) continue;
      const key = balanceKey(line.productId, line.from.locationId);
      const entry = requested.get(key) ?? { productId: line.productId, locationId: line.from.locationId, qty: new Decimal(0), lines: [] };
      entry.qty = entry.qty.plus(line.quantity);
      if (!entry.lines.includes(line.requestIndex)) entry.lines.push(line.requestIndex);
      requested.set(key, entry);
    }
    const shortages = [...requested.entries()]
      .map(([key, r]) => ({ ...r, available: balances.get(key)?.quantity ?? new Decimal(0) }))
      .filter((r) => r.available.lessThan(r.qty))
      .map((r) => ({ lines: r.lines, productId: r.productId, locationId: r.locationId, available: r.available.toFixed(), requested: r.qty.toFixed() }));
    if (shortages.length) throw new AppException('INSUFFICIENT_STOCK', { details: { shortages } });
  }

  /**
   * Slot capacity of the IN sides: on-hand quantity (of products in the slot's capacity unit, or all
   * products when no unit is set) plus what enters must not exceed the capacity. The slots are locked
   * (in id order) so two documents cannot both pass the check. BLOCK refuses, WARN posts with a warning.
   */
  async checkCapacity(
    client: TxClient,
    settings: StockSettings,
    products: Map<string, ProductRow>,
    locations: Map<string, LocationRow>,
    lines: readonly EngineLine[],
  ): Promise<StockWarningDto[]> {
    if (settings.capacityMode === 'OFF') return [];
    const incoming = new Map<string, { qty: Decimal; lines: Set<number> }>();
    for (const line of lines) {
      if (!line.to) continue;
      const location = locations.get(line.to.locationId);
      if (!location || location.capacity === null) continue;
      if (location.capacity_unit_id && location.capacity_unit_id !== products.get(line.productId)?.unit_id) continue;
      const entry = incoming.get(location.id) ?? { qty: new Decimal(0), lines: new Set<number>() };
      entry.qty = entry.qty.plus(line.quantity);
      entry.lines.add(line.requestIndex);
      incoming.set(location.id, entry);
    }
    if (!incoming.size) return [];
    const ids = [...incoming.keys()].sort();
    await client.query('SELECT id FROM warehouse_locations WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [ids]);
    const { rows } = await client.query<{ location_id: string; on_hand: string }>(
      `SELECT l.id AS location_id, COALESCE(sum(b.quantity), 0)::text AS on_hand
         FROM warehouse_locations l
         LEFT JOIN stock_balances b ON b.location_id = l.id
         LEFT JOIN products p ON p.id = b.product_id
        WHERE l.id = ANY($1::uuid[]) AND (b.id IS NULL OR l.capacity_unit_id IS NULL OR p.unit_id = l.capacity_unit_id)
        GROUP BY l.id`,
      [ids],
    );
    const onHand = new Map(rows.map((r) => [r.location_id, new Decimal(r.on_hand)]));
    const warnings: StockWarningDto[] = [];
    for (const id of ids) {
      const location = locations.get(id)!;
      const entry = incoming.get(id)!;
      const current = onHand.get(id) ?? new Decimal(0);
      const capacity = new Decimal(location.capacity!);
      if (current.plus(entry.qty).lte(capacity)) continue;
      const lineIdx = [...entry.lines].sort((a, b) => a - b);
      const detail = { lines: lineIdx, locationId: id, locationCode: location.full_code, capacity: capacity.toFixed(), onHand: current.toFixed(), incoming: entry.qty.toFixed() };
      if (settings.capacityMode === 'BLOCK') throw new AppException('SLOT_CAPACITY_EXCEEDED', { params: { capacity: capacity.toFixed() }, details: detail });
      warnings.push({
        code: 'SLOT_CAPACITY_EXCEEDED',
        lines: lineIdx,
        message: `${location.full_code}: ${current.plus(entry.qty).toFixed()} > capacity ${capacity.toFixed()}`,
      });
    }
    return warnings;
  }

  /** Appends asset timeline events (asset_history is append-only). */
  async assetHistory(client: TxClient, actorId: string, entries: readonly AssetHistoryEntry[]): Promise<void> {
    for (const e of entries) {
      await client.query(
        `INSERT INTO asset_history(asset_id, event_type, from_status, to_status, from_warehouse_id, to_warehouse_id, from_location_id, to_location_id,
                                   from_holder_id, to_holder_id, condition, transaction_id, assignment_id, details, performed_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)`,
        [
          e.assetId,
          e.eventType,
          e.fromStatus ?? null,
          e.toStatus ?? null,
          e.fromWarehouseId ?? null,
          e.toWarehouseId ?? null,
          e.fromLocationId ?? null,
          e.toLocationId ?? null,
          e.fromHolderId ?? null,
          e.toHolderId ?? null,
          e.condition ?? null,
          e.transactionId ?? null,
          e.assignmentId ?? null,
          JSON.stringify(e.details ?? {}),
          actorId,
        ],
      );
    }
  }
}
