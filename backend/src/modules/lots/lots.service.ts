// File: backend/src/modules/lots/lots.service.ts
// Lots: read side (list, detail, FIFO balances for pickers) and editing of the descriptive fields.
// Quantities are never edited here: they move only through stock documents (ledger -> lot_balances).
import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasPermission } from '../../common/auth/auth-user';
import { applyChanges, auditValues, collectChanges } from '../../common/crud/changes';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError, iso, notFound } from '../master-data/shared';
import {
  LotBalanceDto,
  LotBalancesQueryDto,
  LotDetailDto,
  LotDto,
  LotKind,
  ListLotsQueryDto,
  LotLocationBalanceDto,
  UpdateLotDto,
} from './dto/lot.dto';

/** Permission needed (with operate access to the lot's warehouse) to edit a lot's descriptive fields. */
export const LOT_EDIT_PERMISSION = 'stock.in.create';

interface LotRow {
  id: string;
  lot_no: string;
  kind: LotKind;
  product_id: string;
  sku: string;
  product_name: string;
  product_name_th: string | null;
  tracking_type: 'QUANTITY' | 'SERIALIZED';
  unit_code: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  receipt_transaction_id: string | null;
  receipt_transaction_no: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  received_at: Date;
  received_quantity: string | null;
  on_hand: string;
  brand: string | null;
  model: string | null;
  specification: string | null;
  warranty_start: string | null;
  warranty_end: string | null;
  remarks: string | null;
  created_at: Date;
  updated_at: Date;
  version: string;
}

const FROM = `
  FROM lots lt
  JOIN products p ON p.id = lt.product_id
  JOIN units u ON u.id = p.unit_id
  JOIN warehouses w ON w.id = lt.warehouse_id
  LEFT JOIN stock_transactions t ON t.id = lt.receipt_transaction_id
  LEFT JOIN suppliers s ON s.id = lt.supplier_id
  CROSS JOIN LATERAL (SELECT COALESCE(sum(lb.quantity), 0) AS qty FROM lot_balances lb WHERE lb.lot_id = lt.id) oh`;

const COLUMNS = `
  lt.id, lt.lot_no::text AS lot_no, lt.kind, lt.product_id, p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th,
  p.tracking_type, u.code::text AS unit_code, lt.warehouse_id, w.code::text AS warehouse_code, w.name AS warehouse_name,
  lt.receipt_transaction_id, t.transaction_no AS receipt_transaction_no, lt.supplier_id, s.name AS supplier_name,
  lt.received_at, trim_scale(lt.received_quantity)::text AS received_quantity, trim_scale(oh.qty)::text AS on_hand,
  lt.brand, lt.model, lt.specification, to_char(lt.warranty_start, 'YYYY-MM-DD') AS warranty_start,
  to_char(lt.warranty_end, 'YYYY-MM-DD') AS warranty_end, lt.remarks, lt.created_at, lt.updated_at,
  ${versionSql('lt.updated_at')} AS version`;

const SORTS: Readonly<Record<string, string>> = {
  lotNo: 'lt.lot_no',
  receivedAt: 'lt.received_at',
  sku: 'p.sku',
  warrantyEnd: 'lt.warranty_end',
  onHand: 'oh.qty',
};

const UPDATABLE = [
  ['brand', 'brand'],
  ['model', 'model'],
  ['specification', 'specification'],
  ['warrantyStart', 'warranty_start'],
  ['warrantyEnd', 'warranty_end'],
  ['remarks', 'remarks'],
] as const;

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

/** A lot is visible from the warehouse it was received into and from any warehouse holding some of it. */
const inWarehouses = (p: string, op: '=' | '= ANY') =>
  `(lt.warehouse_id ${op}(${p}) OR EXISTS (SELECT 1 FROM lot_balances xb WHERE xb.lot_id = lt.id AND xb.quantity > 0 AND xb.warehouse_id ${op}(${p})))`;

function toDto(r: LotRow): LotDto {
  return {
    id: r.id,
    lotNo: r.lot_no,
    kind: r.kind,
    productId: r.product_id,
    sku: r.sku,
    productName: r.product_name,
    productNameTh: r.product_name_th,
    trackingType: r.tracking_type,
    unitCode: r.unit_code,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    receiptTransactionId: r.receipt_transaction_id,
    receiptTransactionNo: r.receipt_transaction_no,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    receivedAt: iso(r.received_at) as string,
    receivedQuantity: r.received_quantity,
    onHandQuantity: r.on_hand,
    brand: r.brand,
    model: r.model,
    specification: r.specification,
    warrantyStart: r.warranty_start,
    warrantyEnd: r.warranty_end,
    remarks: r.remarks,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

@Injectable()
export class LotsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser, query: ListLotsQueryDto): Promise<Page<LotDto>> {
    const where = new Where();
    if (query.warehouseId) {
      if (!canAccessWarehouse(user, query.warehouseId, 'view')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
      where.add((p) => inWarehouses(p, '='), query.warehouseId);
    } else {
      const ids = accessibleWarehouseIds(user, 'view');
      if (ids !== 'ALL') where.add((p) => inWarehouses(`${p}::uuid[]`, '= ANY'), ids);
    }
    if (query.productId) where.add((p) => `lt.product_id = ${p}`, query.productId);
    if (query.kind) where.add((p) => `lt.kind = ${p}`, query.kind);
    if (query.hasStock) where.clauses.push('oh.qty > 0');
    if (query.search?.trim()) {
      where.add(
        (p) => `(lt.lot_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR t.transaction_no ILIKE ${p}
                 OR lt.brand ILIKE ${p} OR lt.model ILIKE ${p} OR s.name ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${FROM} ${where.sql}`, where.params);
    const orderBy = buildOrderBy(query.sort, SORTS, 'receivedAt:desc,lotNo:asc', 'lt.id');
    const params = [...where.params, query.pageSize, (query.page - 1) * query.pageSize];
    const { rows } = await this.db.query<LotRow>(
      `SELECT ${COLUMNS} ${FROM} ${where.sql} ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(rows.map(toDto), count[0].total, query);
  }

  async findOne(user: AuthUser, id: string, client?: TxClient): Promise<LotDetailDto> {
    const db = { query: <R extends QueryResultRow>(sql: string, params: unknown[]) => (client ? client.query<R>(sql, params) : this.db.query<R>(sql, params)) };
    const { rows } = await db.query<LotRow>(`SELECT ${COLUMNS} ${FROM} WHERE lt.id = $1`, [id]);
    const lot = rows[0];
    if (!lot) throw notFound('lot', id);
    const { rows: balances } = await db.query<{ warehouse_id: string; warehouse_code: string; location_id: string; location_code: string; quantity: string }>(
      `SELECT lb.warehouse_id, w.code::text AS warehouse_code, lb.location_id, l.full_code::text AS location_code,
              trim_scale(lb.quantity)::text AS quantity
         FROM lot_balances lb
         JOIN warehouses w ON w.id = lb.warehouse_id
         JOIN warehouse_locations l ON l.id = lb.location_id
        WHERE lb.lot_id = $1 AND lb.quantity > 0
        ORDER BY w.code, l.full_code`,
      [id],
    );
    const visible =
      canAccessWarehouse(user, lot.warehouse_id, 'view') || balances.some((b) => canAccessWarehouse(user, b.warehouse_id, 'view'));
    if (!visible) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const { rows: counts } = await db.query<{ assets: number; movements: number }>(
      `SELECT (SELECT count(*)::int FROM assets WHERE lot_id = $1) AS assets,
              (SELECT count(*)::int FROM stock_ledger WHERE lot_id = $1) AS movements`,
      [id],
    );
    return {
      ...toDto(lot),
      balances: balances.map(
        (b): LotLocationBalanceDto => ({
          warehouseId: b.warehouse_id,
          warehouseCode: b.warehouse_code,
          locationId: b.location_id,
          locationCode: b.location_code,
          quantity: b.quantity,
        }),
      ),
      assetCount: counts[0].assets,
      movementCount: counts[0].movements,
      canEdit: this.canEdit(user, lot.warehouse_id),
    };
  }

  /** Brand, model, specification, warranty and remarks; identity and quantities are immutable (DB-enforced). */
  async update(user: AuthUser, id: string, dto: UpdateLotDto, ifMatch?: string): Promise<LotDetailDto> {
    return this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{
        warehouse_id: string;
        brand: string | null;
        model: string | null;
        specification: string | null;
        warranty_start: string | null;
        warranty_end: string | null;
        remarks: string | null;
        version: string;
      }>(
        `SELECT warehouse_id, brand, model, specification, to_char(warranty_start, 'YYYY-MM-DD') AS warranty_start,
                to_char(warranty_end, 'YYYY-MM-DD') AS warranty_end, remarks, ${versionSql('updated_at')} AS version
           FROM lots WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const current = rows[0];
      if (!current) throw notFound('lot', id);
      if (!this.canEdit(user, current.warehouse_id)) throw new AppException('WAREHOUSE_ACCESS_DENIED');
      assertVersion(ifMatch, current.version);
      const start = dto.warrantyStart !== undefined ? dto.warrantyStart : current.warranty_start;
      const end = dto.warrantyEnd !== undefined ? dto.warrantyEnd : current.warranty_end;
      if (start && end && end < start) throw fieldError('warrantyEnd', 'warrantyEnd must not be before warrantyStart');
      const changes = collectChanges(dto, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length > 0) {
        await applyChanges(client, 'lots', id, changes, user.id);
        await this.audit.record(
          { action: 'LOT.UPDATE', entityType: 'lots', entityId: id, warehouseId: current.warehouse_id, ...auditValues(changes), actorId: user.id },
          client,
        );
      }
      return this.findOne(user, id, client);
    });
  }

  /** Lots of one product with stock in a warehouse (or one slot), in the FIFO order the engine issues them. */
  async balances(user: AuthUser, query: LotBalancesQueryDto): Promise<LotBalanceDto[]> {
    if (!canAccessWarehouse(user, query.warehouseId, 'view')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const params: unknown[] = [query.productId, query.warehouseId];
    let slot = '';
    if (query.locationId) {
      params.push(query.locationId);
      slot = 'AND lb.location_id = $3';
    }
    const { rows } = await this.db.query<{
      lot_id: string;
      lot_no: string;
      kind: LotKind;
      received_at: Date;
      warranty_end: string | null;
      location_id: string;
      location_code: string;
      quantity: string;
    }>(
      `SELECT lb.lot_id, lt.lot_no::text AS lot_no, lt.kind, lt.received_at, to_char(lt.warranty_end, 'YYYY-MM-DD') AS warranty_end,
              lb.location_id, l.full_code::text AS location_code, trim_scale(lb.quantity)::text AS quantity
         FROM lot_balances lb
         JOIN lots lt ON lt.id = lb.lot_id
         JOIN warehouse_locations l ON l.id = lb.location_id
        WHERE lb.product_id = $1 AND lb.warehouse_id = $2 AND lb.quantity > 0 ${slot}
        ORDER BY lt.kind <> 'OPENING', lt.received_at, lt.lot_no, l.full_code`,
      params,
    );
    return rows.map((r) => ({
      lotId: r.lot_id,
      lotNo: r.lot_no,
      kind: r.kind,
      receivedAt: iso(r.received_at) as string,
      warrantyEnd: r.warranty_end,
      locationId: r.location_id,
      locationCode: r.location_code,
      quantity: r.quantity,
    }));
  }

  private canEdit(user: AuthUser, warehouseId: string): boolean {
    return hasPermission(user, LOT_EDIT_PERMISSION) && canAccessWarehouse(user, warehouseId, 'operate');
  }
}
