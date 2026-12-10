// File: backend/src/modules/assets/assets.service.ts
// Read side of asset management: list (scope = warehouses I can view + assets I hold), stats,
// lookup by scan, detail with current assignment / open repair, timeline, assignments and repairs.
import { Injectable } from '@nestjs/common';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasPermission } from '../../common/auth/auth-user';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService } from '../../database/database.service';
import { iso, notFound } from '../master-data/shared';
import type { Queryable } from '../stock/stock-rules';
import {
  ASSET_STATUSES,
  availableActions,
  daysBetween,
  loadWarrantyAlertDays,
  warrantyState,
  type AssetCondition,
  type AssetEventType,
  type AssetStatus,
  type DisposalMethod,
  type RepairStatus,
} from './asset-rules';
import {
  AssetActionsDto,
  AssetAssignmentDto,
  AssetDetailDto,
  AssetDto,
  AssetHistoryDto,
  AssetStatsDto,
  ListAssetsQueryDto,
  ListRepairsQueryDto,
  RepairDto,
} from './dto/asset.dto';

export const TODAY_BKK = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;

const ASSET_SORTS = {
  assetCode: 'a.asset_code',
  serialNumber: 'a.serial_number',
  status: 'a.status',
  warrantyEnd: 'a.warranty_end',
  purchaseDate: 'a.purchase_date',
  purchaseCost: 'a.purchase_cost',
  updatedAt: 'a.updated_at',
  sku: 'p.sku',
};

const REPAIR_SORTS = {
  sentAt: 'r.sent_at',
  repairNo: 'r.repair_no',
  completedAt: 'r.completed_at',
  cost: 'r.cost',
};

export const ASSET_FROM = `
    FROM assets a
    JOIN products p ON p.id = a.product_id
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN warehouses w ON w.id = a.warehouse_id
    LEFT JOIN warehouse_locations l ON l.id = a.location_id
    LEFT JOIN users h ON h.id = a.current_holder_id
    LEFT JOIN departments d ON d.id = a.current_department_id
    LEFT JOIN suppliers s ON s.id = a.supplier_id`;

export const ASSET_COLUMNS = `
  a.id, a.asset_code::text AS asset_code, a.qr_code, a.serial_number::text AS serial_number, a.barcode::text AS barcode,
  a.status, a.condition, a.product_id, p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th, p.item_type,
  c.name AS category_name, a.warehouse_id, w.code::text AS warehouse_code, w.name AS warehouse_name,
  a.location_id, l.full_code::text AS location_code, a.current_holder_id, h.full_name AS holder_name,
  h.employee_code::text AS holder_employee_code, a.current_department_id, d.name AS department_name,
  a.supplier_id, s.name AS supplier_name, to_char(a.purchase_date, 'YYYY-MM-DD') AS purchase_date,
  trim_scale(a.purchase_cost)::text AS purchase_cost, to_char(a.warranty_start, 'YYYY-MM-DD') AS warranty_start,
  to_char(a.warranty_end, 'YYYY-MM-DD') AS warranty_end, a.disposed_at, a.disposal_method,
  trim_scale(a.disposal_value)::text AS disposal_value, a.disposal_reason, a.notes, a.version::text AS version,
  a.created_at, a.updated_at, a.receipt_transaction_id`;

export interface AssetRow {
  id: string;
  asset_code: string;
  qr_code: string;
  serial_number: string;
  barcode: string | null;
  status: AssetStatus;
  condition: AssetCondition;
  product_id: string;
  sku: string;
  product_name: string;
  product_name_th: string | null;
  item_type: AssetDto['itemType'];
  category_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  location_id: string | null;
  location_code: string | null;
  current_holder_id: string | null;
  holder_name: string | null;
  holder_employee_code: string | null;
  current_department_id: string | null;
  department_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  purchase_date: string | null;
  purchase_cost: string;
  warranty_start: string | null;
  warranty_end: string | null;
  disposed_at: Date | null;
  disposal_method: DisposalMethod | null;
  disposal_value: string | null;
  disposal_reason: string | null;
  notes: string | null;
  version: string;
  created_at: Date;
  updated_at: Date;
  receipt_transaction_id: string | null;
}

const REPAIR_SELECT = `
  SELECT r.id, r.repair_no, r.status, r.asset_id, a.asset_code::text AS asset_code, a.serial_number::text AS serial_number,
         p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th, a.warehouse_id, w.code::text AS warehouse_code,
         r.status_before, r.problem, r.vendor_name, r.supplier_id, s.name AS supplier_name, r.is_warranty_claim, r.sent_at,
         r.completed_at, trim_scale(r.cost)::text AS cost, r.result, r.condition_after,
         cb.full_name AS created_by_name, xb.full_name AS completed_by_name
    FROM asset_repairs r
    JOIN assets a ON a.id = r.asset_id
    JOIN products p ON p.id = a.product_id
    LEFT JOIN warehouses w ON w.id = a.warehouse_id
    LEFT JOIN suppliers s ON s.id = r.supplier_id
    JOIN users cb ON cb.id = r.created_by
    LEFT JOIN users xb ON xb.id = r.completed_by`;

interface RepairRow {
  id: string;
  repair_no: string;
  status: RepairStatus;
  asset_id: string;
  asset_code: string;
  serial_number: string;
  sku: string;
  product_name: string;
  product_name_th: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  status_before: AssetStatus | null;
  problem: string;
  vendor_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  is_warranty_claim: boolean;
  sent_at: Date;
  completed_at: Date | null;
  cost: string;
  result: string | null;
  condition_after: AssetCondition | null;
  created_by_name: string;
  completed_by_name: string | null;
}

const ASSIGNMENT_SELECT = `
  SELECT aa.id, aa.asset_id, aa.assignee_id, u.full_name AS assignee_name, u.employee_code::text AS assignee_employee_code,
         d.name AS department_name, aa.issue_transaction_id, it.transaction_no AS issue_transaction_no,
         aa.return_transaction_id, rt.transaction_no AS return_transaction_no, aa.assigned_at, ab.full_name AS assigned_by_name,
         to_char(aa.expected_return_at, 'YYYY-MM-DD') AS expected_return_at,
         (aa.returned_at IS NULL AND aa.expected_return_at IS NOT NULL AND aa.expected_return_at < ${TODAY_BKK}) AS overdue,
         aa.returned_at, aa.condition_on_issue, aa.condition_on_return, aa.remarks
    FROM asset_assignments aa
    JOIN users u ON u.id = aa.assignee_id
    LEFT JOIN departments d ON d.id = aa.department_id
    JOIN stock_transactions it ON it.id = aa.issue_transaction_id
    LEFT JOIN stock_transactions rt ON rt.id = aa.return_transaction_id
    JOIN users ab ON ab.id = aa.assigned_by`;

interface AssignmentRow {
  id: string;
  asset_id: string;
  assignee_id: string;
  assignee_name: string;
  assignee_employee_code: string | null;
  department_name: string | null;
  issue_transaction_id: string;
  issue_transaction_no: string;
  return_transaction_id: string | null;
  return_transaction_no: string | null;
  assigned_at: Date;
  assigned_by_name: string;
  expected_return_at: string | null;
  overdue: boolean;
  returned_at: Date | null;
  condition_on_issue: AssetCondition;
  condition_on_return: AssetCondition | null;
  remarks: string | null;
}

export class Where {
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

interface Clock {
  today: string;
  alertDays: number;
}

@Injectable()
export class AssetsService {
  constructor(private readonly db: DatabaseService) {}

  // ------------------------------------------------------------------------------------------- queries

  async list(user: AuthUser, query: ListAssetsQueryDto): Promise<Page<AssetDto>> {
    const clock = await this.clock(this.db);
    const where = new Where();
    this.scope(user, where);
    if (query.status) where.add((p) => `a.status = ${p}::asset_status`, query.status);
    else if (!query.includeInactive) where.clauses.push(`a.status NOT IN ('DISPOSED', 'LOST')`);
    if (query.condition) where.add((p) => `a.condition = ${p}::asset_condition`, query.condition);
    if (query.productId) where.add((p) => `a.product_id = ${p}`, query.productId);
    if (query.itemType) where.add((p) => `p.item_type = ${p}::item_type`, query.itemType);
    if (query.categoryId) {
      where.add(
        (p) => `p.category_id IN (WITH RECURSIVE sub AS (SELECT id FROM categories WHERE id = ${p}
                                  UNION ALL SELECT k.id FROM categories k JOIN sub ON k.parent_id = sub.id) SELECT id FROM sub)`,
        query.categoryId,
      );
    }
    if (query.warehouseId) where.add((p) => `a.warehouse_id = ${p}`, query.warehouseId);
    if (query.locationId) {
      where.add((p) => `(l.id = ${p} OR l.path LIKE (SELECT path FROM warehouse_locations WHERE id = ${p}) || '/%')`, query.locationId);
    }
    if (query.holderId) where.add((p) => `a.current_holder_id = ${p}`, query.holderId);
    if (query.departmentId) where.add((p) => `a.current_department_id = ${p}`, query.departmentId);
    if (query.mine) where.add((p) => `a.current_holder_id = ${p}`, user.id);
    if (query.warranty) this.warrantyFilter(where, query.warranty, clock.alertDays);
    if (query.search?.trim()) {
      where.add(
        (p) => `(a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR a.barcode ILIKE ${p} OR p.sku ILIKE ${p}
                 OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR h.full_name ILIKE ${p} OR h.employee_code ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${ASSET_FROM} ${where.sql}`, where.params);
    const orderBy = buildOrderBy(query.sort, ASSET_SORTS, 'assetCode:desc', 'a.id');
    const params = [...where.params, query.pageSize, (query.page - 1) * query.pageSize];
    const { rows } = await this.db.query<AssetRow>(
      `SELECT ${ASSET_COLUMNS} ${ASSET_FROM} ${where.sql}
        ORDER BY ${orderBy}
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(
      rows.map((r) => toAssetDto(r, clock)),
      count[0].total,
      query,
    );
  }

  async stats(user: AuthUser, warehouseId?: string): Promise<AssetStatsDto> {
    const clock = await this.clock(this.db);
    const where = new Where();
    this.scope(user, where);
    if (warehouseId) where.add((p) => `a.warehouse_id = ${p}`, warehouseId);
    where.params.push(clock.alertDays);
    const days = `$${where.params.length}`;
    const { rows } = await this.db.query<{ status: AssetStatus; total: number; expiring: number; expired: number; overdue: number }>(
      `SELECT a.status, count(*)::int AS total,
              count(*) FILTER (WHERE a.status NOT IN ('DISPOSED', 'LOST') AND a.warranty_end BETWEEN ${TODAY_BKK} AND ${TODAY_BKK} + ${days}::int)::int AS expiring,
              count(*) FILTER (WHERE a.status NOT IN ('DISPOSED', 'LOST') AND a.warranty_end < ${TODAY_BKK})::int AS expired,
              count(*) FILTER (WHERE a.status = 'ASSIGNED' AND EXISTS (
                SELECT 1 FROM asset_assignments aa WHERE aa.asset_id = a.id AND aa.returned_at IS NULL
                   AND aa.expected_return_at < ${TODAY_BKK}))::int AS overdue
         ${ASSET_FROM} ${where.sql}
        GROUP BY a.status`,
      where.params,
    );
    const byStatus = Object.fromEntries(ASSET_STATUSES.map((s) => [s, 0])) as Record<AssetStatus, number>;
    let total = 0;
    let warrantyExpiring = 0;
    let warrantyExpired = 0;
    let overdueReturns = 0;
    for (const r of rows) {
      byStatus[r.status] = r.total;
      total += r.total;
      warrantyExpiring += r.expiring;
      warrantyExpired += r.expired;
      overdueReturns += r.overdue;
    }
    return { total, byStatus, warrantyExpiring, warrantyExpired, openRepairs: byStatus.IN_REPAIR, overdueReturns, warrantyAlertDays: clock.alertDays };
  }

  /** Scan / type-in lookup: QR payload, asset code, barcode or serial number (up to 10 matches). */
  async lookup(user: AuthUser, code: string): Promise<AssetDto[]> {
    const clock = await this.clock(this.db);
    const value = code.trim();
    const where = new Where();
    this.scope(user, where);
    where.add((p) => `(a.qr_code = ${p} OR a.asset_code = ${p}::citext OR a.barcode = ${p}::citext OR a.serial_number = ${p}::citext)`, value);
    const { rows } = await this.db.query<AssetRow>(
      `SELECT ${ASSET_COLUMNS} ${ASSET_FROM} ${where.sql}
        ORDER BY (a.status IN ('DISPOSED', 'LOST')), a.asset_code
        LIMIT 10`,
      where.params,
    );
    return rows.map((r) => toAssetDto(r, clock));
  }

  async findOne(user: AuthUser, id: string): Promise<AssetDetailDto> {
    const clock = await this.clock(this.db);
    const row = await this.requireReadable(user, id);
    const [{ rows: receipt }, { rows: assignments }, { rows: repairs }, { rows: disposal }] = await Promise.all([
      this.db.query<{ transaction_no: string }>('SELECT transaction_no FROM stock_transactions WHERE id = $1', [row.receipt_transaction_id]),
      this.db.query<AssignmentRow>(`${ASSIGNMENT_SELECT} WHERE aa.asset_id = $1 AND aa.returned_at IS NULL`, [id]),
      this.db.query<RepairRow>(`${REPAIR_SELECT} WHERE r.asset_id = $1 AND r.status IN ('OPEN', 'IN_PROGRESS')`, [id]),
      this.db.query<{ id: string; transaction_no: string }>(
        `SELECT t.id, t.transaction_no FROM asset_history ah JOIN stock_transactions t ON t.id = ah.transaction_id
          WHERE ah.asset_id = $1 AND ah.event_type = 'DISPOSED' ORDER BY ah.occurred_at DESC LIMIT 1`,
        [id],
      ),
    ]);
    return {
      ...toAssetDto(row, clock),
      receiptTransactionId: row.receipt_transaction_id,
      receiptTransactionNo: receipt[0]?.transaction_no ?? null,
      currentAssignment: assignments[0] ? toAssignmentDto(assignments[0]) : null,
      openRepair: repairs[0] ? toRepairDto(repairs[0]) : null,
      disposalTransactionId: disposal[0]?.id ?? null,
      disposalTransactionNo: disposal[0]?.transaction_no ?? null,
      actions: this.actions(user, row),
    };
  }

  async history(user: AuthUser, id: string, limit: number): Promise<AssetHistoryDto[]> {
    await this.requireReadable(user, id);
    const { rows } = await this.db.query<{
      id: string;
      event_type: AssetEventType;
      from_status: AssetStatus | null;
      to_status: AssetStatus | null;
      from_warehouse_code: string | null;
      to_warehouse_code: string | null;
      from_location_code: string | null;
      to_location_code: string | null;
      from_holder_name: string | null;
      to_holder_name: string | null;
      condition: AssetCondition | null;
      transaction_id: string | null;
      transaction_no: string | null;
      repair_id: string | null;
      repair_no: string | null;
      details: Record<string, unknown>;
      occurred_at: Date;
      performed_by_name: string;
    }>(
      `SELECT ah.id, ah.event_type, ah.from_status, ah.to_status, fw.code::text AS from_warehouse_code, tw.code::text AS to_warehouse_code,
              fl.full_code::text AS from_location_code, tl.full_code::text AS to_location_code,
              fh.full_name AS from_holder_name, th.full_name AS to_holder_name, ah.condition,
              ah.transaction_id, t.transaction_no, ah.repair_id, r.repair_no, ah.details, ah.occurred_at, pb.full_name AS performed_by_name
         FROM asset_history ah
         LEFT JOIN warehouses fw ON fw.id = ah.from_warehouse_id
         LEFT JOIN warehouses tw ON tw.id = ah.to_warehouse_id
         LEFT JOIN warehouse_locations fl ON fl.id = ah.from_location_id
         LEFT JOIN warehouse_locations tl ON tl.id = ah.to_location_id
         LEFT JOIN users fh ON fh.id = ah.from_holder_id
         LEFT JOIN users th ON th.id = ah.to_holder_id
         LEFT JOIN stock_transactions t ON t.id = ah.transaction_id
         LEFT JOIN asset_repairs r ON r.id = ah.repair_id
         JOIN users pb ON pb.id = ah.performed_by
        WHERE ah.asset_id = $1
        ORDER BY ah.occurred_at DESC, ah.id DESC
        LIMIT $2`,
      [id, limit],
    );
    return rows.map((r) => ({
      id: r.id,
      eventType: r.event_type,
      fromStatus: r.from_status,
      toStatus: r.to_status,
      fromWarehouseCode: r.from_warehouse_code,
      toWarehouseCode: r.to_warehouse_code,
      fromLocationCode: r.from_location_code,
      toLocationCode: r.to_location_code,
      fromHolderName: r.from_holder_name,
      toHolderName: r.to_holder_name,
      condition: r.condition,
      transactionId: r.transaction_id,
      transactionNo: r.transaction_no,
      repairId: r.repair_id,
      repairNo: r.repair_no,
      details: r.details ?? {},
      occurredAt: r.occurred_at.toISOString(),
      performedByName: r.performed_by_name,
    }));
  }

  async assignments(user: AuthUser, id: string): Promise<AssetAssignmentDto[]> {
    await this.requireReadable(user, id);
    const { rows } = await this.db.query<AssignmentRow>(`${ASSIGNMENT_SELECT} WHERE aa.asset_id = $1 ORDER BY aa.assigned_at DESC`, [id]);
    return rows.map(toAssignmentDto);
  }

  async assetRepairs(user: AuthUser, id: string): Promise<RepairDto[]> {
    await this.requireReadable(user, id);
    const { rows } = await this.db.query<RepairRow>(`${REPAIR_SELECT} WHERE r.asset_id = $1 ORDER BY r.sent_at DESC, r.repair_no DESC`, [id]);
    return rows.map(toRepairDto);
  }

  async listRepairs(user: AuthUser, query: ListRepairsQueryDto): Promise<Page<RepairDto>> {
    const where = new Where();
    const ids = accessibleWarehouseIds(user, 'view');
    if (ids !== 'ALL') where.add((p) => `a.warehouse_id = ANY(${p}::uuid[])`, ids);
    if (query.status) where.add((p) => `r.status = ${p}::repair_status`, query.status);
    if (query.open) where.clauses.push(`r.status IN ('OPEN', 'IN_PROGRESS')`);
    if (query.warehouseId) where.add((p) => `a.warehouse_id = ${p}`, query.warehouseId);
    if (query.assetId) where.add((p) => `r.asset_id = ${p}`, query.assetId);
    if (query.search?.trim()) {
      where.add(
        (p) => `(r.repair_no ILIKE ${p} OR a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR p.sku ILIKE ${p}
                 OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR r.vendor_name ILIKE ${p} OR s.name ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    const from = REPAIR_SELECT.slice(REPAIR_SELECT.indexOf('FROM asset_repairs'));
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${from} ${where.sql}`, where.params);
    const orderBy = buildOrderBy(query.sort, REPAIR_SORTS, 'sentAt:desc', 'r.id');
    const params = [...where.params, query.pageSize, (query.page - 1) * query.pageSize];
    const { rows } = await this.db.query<RepairRow>(
      `${REPAIR_SELECT} ${where.sql} ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(rows.map(toRepairDto), count[0].total, query);
  }

  async findRepair(id: string, client: Queryable = this.db): Promise<RepairDto> {
    const { rows } = await client.query<RepairRow>(`${REPAIR_SELECT} WHERE r.id = $1`, [id]);
    if (!rows[0]) throw notFound('Repair', id);
    return toRepairDto(rows[0]);
  }

  // ----------------------------------------------------------------------------------------- helpers

  /** The asset row if the user may read it: 404 when it does not exist or is outside the user's scope. */
  async requireReadable(user: AuthUser, id: string): Promise<AssetRow> {
    const where = new Where();
    where.add((p) => `a.id = ${p}`, id);
    this.scope(user, where);
    const { rows } = await this.db.query<AssetRow>(`SELECT ${ASSET_COLUMNS} ${ASSET_FROM} ${where.sql}`, where.params);
    if (!rows[0]) throw notFound('Asset', id);
    return rows[0];
  }

  actions(user: AuthUser, row: Pick<AssetRow, 'status' | 'warehouse_id'>): AssetActionsDto {
    const operate = row.warehouse_id !== null && canAccessWarehouse(user, row.warehouse_id, 'operate');
    const adjust = row.warehouse_id !== null && canAccessWarehouse(user, row.warehouse_id, 'adjust');
    const byStatus = availableActions(row.status);
    const manage = hasPermission(user, 'asset.manage') && operate;
    const repair = hasPermission(user, 'asset.repair') && operate;
    return {
      edit: manage && row.status !== 'DISPOSED',
      repair: repair && byStatus.repair,
      completeRepair: repair && row.status === 'IN_REPAIR',
      markDamaged: manage && byStatus.markDamaged,
      markInStock: manage && byStatus.markInStock,
      dispose: hasPermission(user, 'asset.dispose') && adjust && byStatus.dispose,
    };
  }

  async clock(client: Queryable): Promise<Clock> {
    const [{ rows }, alertDays] = await Promise.all([
      client.query<{ today: string }>(`SELECT to_char(${TODAY_BKK}, 'YYYY-MM-DD') AS today`),
      loadWarrantyAlertDays(client),
    ]);
    return { today: rows[0].today, alertDays };
  }

  /** asset.read: assets of the warehouses I can view; asset.read.own: assets I hold. */
  private scope(user: AuthUser, where: Where): void {
    const parts: string[] = [];
    if (hasPermission(user, 'asset.read')) {
      const ids = accessibleWarehouseIds(user, 'view');
      if (ids === 'ALL') return; // everything is in scope: no condition, no parameter
      else {
        where.params.push(ids);
        parts.push(`a.warehouse_id = ANY($${where.params.length}::uuid[])`);
      }
    }
    if (hasPermission(user, 'asset.read.own')) {
      where.params.push(user.id);
      parts.push(`a.current_holder_id = $${where.params.length}`);
    }
    if (!parts.length) throw new AppException('FORBIDDEN');
    where.clauses.push(`(${parts.join(' OR ')})`);
  }

  private warrantyFilter(where: Where, state: NonNullable<ListAssetsQueryDto['warranty']>, alertDays: number): void {
    switch (state) {
      case 'NONE':
        where.clauses.push('a.warranty_end IS NULL');
        break;
      case 'EXPIRED':
        where.clauses.push(`a.warranty_end < ${TODAY_BKK}`);
        break;
      case 'EXPIRING':
        where.add((p) => `a.warranty_end BETWEEN ${TODAY_BKK} AND ${TODAY_BKK} + ${p}::int`, alertDays);
        break;
      case 'ACTIVE':
        where.add((p) => `a.warranty_end > ${TODAY_BKK} + ${p}::int`, alertDays);
        break;
    }
  }
}

export function toAssetDto(r: AssetRow, clock: Clock): AssetDto {
  return {
    id: r.id,
    assetCode: r.asset_code,
    qrCode: r.qr_code,
    serialNumber: r.serial_number,
    barcode: r.barcode,
    status: r.status,
    condition: r.condition,
    productId: r.product_id,
    sku: r.sku,
    productName: r.product_name,
    productNameTh: r.product_name_th,
    itemType: r.item_type,
    categoryName: r.category_name,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    locationId: r.location_id,
    locationCode: r.location_code,
    holderId: r.current_holder_id,
    holderName: r.holder_name,
    holderEmployeeCode: r.holder_employee_code,
    departmentId: r.current_department_id,
    departmentName: r.department_name,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    purchaseDate: r.purchase_date,
    purchaseCost: r.purchase_cost,
    warrantyStart: r.warranty_start,
    warrantyEnd: r.warranty_end,
    warrantyState: warrantyState(r.warranty_end, clock.today, clock.alertDays),
    warrantyDaysLeft: r.warranty_end ? daysBetween(clock.today, r.warranty_end) : null,
    disposedAt: iso(r.disposed_at),
    disposalMethod: r.disposal_method,
    disposalValue: r.disposal_value,
    disposalReason: r.disposal_reason,
    notes: r.notes,
    version: r.version,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

function toAssignmentDto(r: AssignmentRow): AssetAssignmentDto {
  return {
    id: r.id,
    assetId: r.asset_id,
    assigneeId: r.assignee_id,
    assigneeName: r.assignee_name,
    assigneeEmployeeCode: r.assignee_employee_code,
    departmentName: r.department_name,
    issueTransactionId: r.issue_transaction_id,
    issueTransactionNo: r.issue_transaction_no,
    returnTransactionId: r.return_transaction_id,
    returnTransactionNo: r.return_transaction_no,
    assignedAt: r.assigned_at.toISOString(),
    assignedByName: r.assigned_by_name,
    expectedReturnAt: r.expected_return_at,
    overdue: r.overdue,
    returnedAt: iso(r.returned_at),
    conditionOnIssue: r.condition_on_issue,
    conditionOnReturn: r.condition_on_return,
    remarks: r.remarks,
  };
}

function toRepairDto(r: RepairRow): RepairDto {
  return {
    id: r.id,
    repairNo: r.repair_no,
    status: r.status,
    assetId: r.asset_id,
    assetCode: r.asset_code,
    serialNumber: r.serial_number,
    sku: r.sku,
    productName: r.product_name,
    productNameTh: r.product_name_th,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    statusBefore: r.status_before,
    problem: r.problem,
    vendorName: r.vendor_name,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    isWarrantyClaim: r.is_warranty_claim,
    sentAt: r.sent_at.toISOString(),
    completedAt: iso(r.completed_at),
    cost: r.cost,
    result: r.result,
    conditionAfter: r.condition_after,
    createdByName: r.created_by_name,
    completedByName: r.completed_by_name,
  };
}
