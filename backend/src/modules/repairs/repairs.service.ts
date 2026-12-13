// File: backend/src/modules/repairs/repairs.service.ts
// Repair Management (V3-C, docs/05 §5.6). Every change locks the asset first, then the request (the same
// order as every other asset change), checks the workflow (repair-rules.ts), and writes in one transaction:
// the request, repair_status_history, the asset status, asset_history, the audit log and in-app
// notifications. Repairs move no stock: the asset keeps its slot (or its holder) the whole time.
//
// Who may do what (permission + view access to the asset's warehouse):
//   report      repair.request — any asset I can see (asset.read / repair.read), otherwise only assets I hold
//   receive     repair.manage or repair.assign      assign   repair.assign
//   diagnose / start / wait for parts / complete / log   repair.manage
//   close       repair.close                        cancel   repair.manage / repair.assign, or the reporter
//                                                            while the request is not yet received
//   read        repair.read (warehouses I can view), the reporter and the assigned technician
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasAnyPermission, hasPermission } from '../../common/auth/auth-user';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { insertAssetHistory } from '../assets/asset-history';
import { REPAIRABLE_FROM, serviceStatus, type AssetCondition, type AssetStatus } from '../assets/asset-rules';
import { TODAY_BKK, Where } from '../assets/assets.service';
import { assertActiveRef, iso, notFound } from '../master-data/shared';
import { NotificationsService } from '../notifications/notifications.module';
import { StockDocumentsService } from '../stock/stock-documents.service';
import { StockMovementsService } from '../stock/stock-movements.service';
import type { Queryable } from '../stock/stock-rules';
import {
  ACTIVE_REPAIR_STATUSES,
  assetStatusFor,
  PARTS_ISSUE_STATUSES,
  canApply,
  isActiveRepair,
  parseSlaHours,
  REPAIR_STATUSES,
  targetStatus,
  type RepairAction,
  type RepairOutcome,
  type RepairPriority,
  type RepairProblemType,
  type RepairStatus,
} from './repair-rules';
import {
  AssignRepairDto,
  CancelRepairDto,
  CompleteRepairDto,
  CreateRepairDto,
  CreateRepairLogDto,
  IssuedPartDto,
  IssuePartsDto,
  PartDocumentDto,
  RepairPartsResultDto,
  ReturnPartsDto,
  ListRepairsQueryDto,
  ReceiveRepairDto,
  RepairActionsDto,
  RepairDetailDto,
  RepairDto,
  RepairLogDto,
  RepairRemarkDto,
  RepairStatsDto,
  RepairStatusChangeDto,
  RepairSummaryDto,
  StartRepairDto,
  TechnicianDto,
} from './dto/repair.dto';

/** Column value meaning "the database clock" in a workflow update. */
const NOW = Symbol('now');

const ACTIVE_SQL = `(${ACTIVE_REPAIR_STATUSES.map((s) => `'${s}'`).join(', ')})`;

const REPAIR_SORTS = {
  reportedAt: 'r.reported_at',
  repairNo: 'r.repair_no',
  priority: `array_position(ARRAY['URGENT','HIGH','NORMAL','LOW']::repair_priority[], r.priority)`,
  dueAt: 'r.due_at',
  status: 'r.status',
  completedAt: 'r.completed_at',
};

const REPAIR_FROM = `
    FROM repair_requests r
    JOIN assets a ON a.id = r.asset_id
    JOIN products p ON p.id = a.product_id
    LEFT JOIN warehouses w ON w.id = r.warehouse_id
    JOIN users rp ON rp.id = r.reporter_id
    LEFT JOIN departments d ON d.id = r.department_id
    LEFT JOIN users tc ON tc.id = r.assigned_technician_id
    LEFT JOIN users cl ON cl.id = r.closed_by
    LEFT JOIN suppliers s ON s.id = r.supplier_id
    LEFT JOIN users hd ON hd.id = a.current_holder_id`;

const REPAIR_COLUMNS = `
  r.id, r.repair_no, r.legacy_no, r.status, r.problem_type, r.problem_detail, r.priority, r.asset_id,
  a.asset_code::text AS asset_code, a.serial_number::text AS serial_number, a.status AS asset_status, a.condition AS asset_condition, a.current_holder_id AS holder_id, hd.full_name AS holder_name, p.sku::text AS sku,
  p.name AS product_name, p.name_th AS product_name_th, r.warehouse_id, w.code::text AS warehouse_code, r.reporter_id,
  rp.full_name AS reporter_name, r.department_id, d.name AS department_name, r.assigned_technician_id, tc.full_name AS technician_name,
  r.outcome, r.result, r.condition_after, r.vendor_name, r.supplier_id, s.name AS supplier_name, r.is_warranty_claim,
  r.reported_at, r.due_at, (r.status IN ${ACTIVE_SQL} AND r.due_at < now()) AS overdue, r.received_at, r.diagnosed_at, r.started_at,
  r.completed_at, r.closed_at, cl.full_name AS closed_by_name, r.cancelled_at, r.cancel_reason, r.version::text AS version`;

interface RepairRow {
  id: string;
  repair_no: string;
  legacy_no: string | null;
  status: RepairStatus;
  problem_type: RepairProblemType;
  problem_detail: string;
  priority: RepairPriority;
  asset_id: string;
  asset_code: string;
  serial_number: string;
  asset_status: AssetStatus;
  asset_condition: AssetCondition;
  holder_id: string | null;
  holder_name: string | null;
  sku: string;
  product_name: string;
  product_name_th: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  reporter_id: string;
  reporter_name: string;
  department_id: string | null;
  department_name: string | null;
  assigned_technician_id: string | null;
  technician_name: string | null;
  outcome: RepairOutcome | null;
  result: string | null;
  condition_after: AssetCondition | null;
  vendor_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  is_warranty_claim: boolean;
  reported_at: Date;
  due_at: Date;
  overdue: boolean;
  received_at: Date | null;
  diagnosed_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  closed_at: Date | null;
  closed_by_name: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  version: string;
}

interface LockedAsset {
  id: string;
  asset_code: string;
  status: AssetStatus;
  condition: AssetCondition;
  warehouse_id: string | null;
  location_id: string | null;
  current_holder_id: string | null;
  current_department_id: string | null;
  repair_enabled: boolean;
}

interface LockedRepair {
  id: string;
  repair_no: string;
  status: RepairStatus;
  asset_id: string;
  reporter_id: string;
  warehouse_id: string | null;
  assigned_technician_id: string | null;
  outcome: RepairOutcome | null;
  started_at: Date | null;
}

/** SQL: the role `r` holds the permission given as a literal or parameter. */
/** The user may move stock in at least one warehouse. */
const operatesSomewhere = (user: AuthUser) => {
  const ids = accessibleWarehouseIds(user, 'operate');
  return ids === 'ALL' || ids.length > 0;
};

const roleHas = (permission: string) =>
  `EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_code = ${permission})`;

@Injectable()
export class RepairsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly stockDocuments: StockDocumentsService,
    private readonly stockMovements: StockMovementsService,
  ) {}

  // ------------------------------------------------------------------------------------------- queries

  async list(user: AuthUser, query: ListRepairsQueryDto): Promise<Page<RepairDto>> {
    const where = new Where();
    this.scope(user, where);
    if (query.status) where.add((p) => `r.status = ${p}::repair_request_status`, query.status);
    if (query.active) where.clauses.push(`r.status IN ${ACTIVE_SQL}`);
    if (query.overdue) where.clauses.push(`r.status IN ${ACTIVE_SQL} AND r.due_at < now()`);
    if (query.mine) where.add((p) => `r.reporter_id = ${p}`, user.id);
    if (query.assignedToMe) where.add((p) => `r.assigned_technician_id = ${p}`, user.id);
    if (query.priority) where.add((p) => `r.priority = ${p}::repair_priority`, query.priority);
    if (query.problemType) where.add((p) => `r.problem_type = ${p}::repair_problem_type`, query.problemType);
    if (query.warehouseId) where.add((p) => `r.warehouse_id = ${p}`, query.warehouseId);
    if (query.assetId) where.add((p) => `r.asset_id = ${p}`, query.assetId);
    if (query.technicianId) where.add((p) => `r.assigned_technician_id = ${p}`, query.technicianId);
    if (query.search?.trim()) {
      where.add(
        (p) => `(r.repair_no ILIKE ${p} OR r.legacy_no ILIKE ${p} OR a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p}
                 OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR rp.full_name ILIKE ${p} OR r.problem_detail ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${REPAIR_FROM} ${where.sql}`, where.params);
    const orderBy = buildOrderBy(query.sort, REPAIR_SORTS, 'reportedAt:desc', 'r.id');
    const params = [...where.params, query.pageSize, (query.page - 1) * query.pageSize];
    const { rows } = await this.db.query<RepairRow>(
      `SELECT ${REPAIR_COLUMNS} ${REPAIR_FROM} ${where.sql} ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(rows.map(toRepairDto), count[0].total, query);
  }

  async stats(user: AuthUser, warehouseId?: string): Promise<RepairStatsDto> {
    const where = new Where();
    this.scope(user, where);
    if (warehouseId) where.add((p) => `r.warehouse_id = ${p}`, warehouseId);
    const [{ rows }, { rows: avg }, { rows: top }] = await Promise.all([
      this.db.query<{ status: RepairStatus; n: number; overdue: number }>(
        `SELECT r.status, count(*)::int AS n, count(*) FILTER (WHERE r.status IN ${ACTIVE_SQL} AND r.due_at < now())::int AS overdue
           ${REPAIR_FROM} ${where.sql} GROUP BY r.status`,
        where.params,
      ),
      this.db.query<{ hours: string | null }>(
        `SELECT round((avg(extract(epoch FROM r.completed_at - r.reported_at)) / 3600)::numeric, 1)::text AS hours
           ${REPAIR_FROM} ${where.sql ? `${where.sql} AND` : 'WHERE'} r.completed_at IS NOT NULL`,
        where.params,
      ),
      this.db.query<{ asset_id: string; asset_code: string; product_name: string; n: number }>(
        `SELECT r.asset_id, a.asset_code::text AS asset_code, p.name AS product_name, count(*)::int AS n
           ${REPAIR_FROM} ${where.sql ? `${where.sql} AND` : 'WHERE'} r.status <> 'CANCELLED'
          GROUP BY r.asset_id, a.asset_code, p.name ORDER BY n DESC, a.asset_code LIMIT 10`,
        where.params,
      ),
    ]);
    const byStatus = Object.fromEntries(REPAIR_STATUSES.map((s) => [s, 0])) as Record<RepairStatus, number>;
    let total = 0;
    let overdue = 0;
    for (const r of rows) {
      byStatus[r.status] = r.n;
      total += r.n;
      overdue += r.overdue;
    }
    return {
      total,
      byStatus,
      overdue,
      averageHours: avg[0]?.hours === null || avg[0]?.hours === undefined ? null : Number(avg[0].hours),
      mostRepaired: top.map((t) => ({ assetId: t.asset_id, assetCode: t.asset_code, productName: t.product_name, repairs: t.n })),
    };
  }

  async findOne(user: AuthUser, id: string): Promise<RepairDetailDto> {
    const row = await this.requireReadable(user, id);
    const [{ rows: history }, logs, { parts, documents }] = await Promise.all([
      this.db.query<{ id: string; from_status: RepairStatus | null; to_status: RepairStatus; remark: string | null; changed_by_name: string; changed_at: Date }>(
        `SELECT h.id, h.from_status, h.to_status, h.remark, u.full_name AS changed_by_name, h.changed_at
           FROM repair_status_history h JOIN users u ON u.id = h.changed_by
          WHERE h.repair_id = $1 ORDER BY h.changed_at, h.id`,
        [id],
      ),
      this.logs(id),
      this.parts(id),
    ]);
    const actions = this.actions(user, row);
    // A full returner may return any outstanding part; a technician with
    // repair.parts.issue only the parts issued to them.
    const fullReturner = hasPermission(user, 'stock.return.create');
    actions.returnParts =
      (fullReturner || hasPermission(user, 'repair.parts.issue')) &&
      row.warehouse_id !== null &&
      canAccessWarehouse(user, row.warehouse_id, 'view') &&
      parts.some(
        (p) =>
          p.documentStatus === 'POSTED' &&
          Number(p.quantity) > Number(p.returnedQuantity) &&
          (fullReturner || p.issuedToId === user.id),
      );
    return {
      ...toRepairDto(row),
      statusHistory: history.map(
        (h): RepairStatusChangeDto => ({
          id: h.id,
          fromStatus: h.from_status,
          toStatus: h.to_status,
          remark: h.remark,
          changedByName: h.changed_by_name,
          changedAt: h.changed_at.toISOString(),
        }),
      ),
      logs,
      parts,
      partDocuments: documents,
      actions,
    };
  }

  /** Users who can be assigned a repair: active, with repair.manage, and able to view the warehouse. */
  async technicians(search?: string, warehouseId?: string | null): Promise<TechnicianDto[]> {
    const params: unknown[] = [];
    let filter = '';
    if (warehouseId) {
      params.push(warehouseId);
      filter += ` AND (r.warehouse_scope <> 'ASSIGNED' OR EXISTS (SELECT 1 FROM user_warehouse_access x WHERE x.user_id = u.id AND x.warehouse_id = $${params.length} AND x.can_view))`;
    }
    if (search?.trim()) {
      params.push(likePattern(search));
      filter += ` AND (u.full_name ILIKE $${params.length} OR u.employee_code ILIKE $${params.length} OR u.email ILIKE $${params.length})`;
    }
    const { rows } = await this.db.query<{ id: string; full_name: string; employee_code: string | null; active: number }>(
      `SELECT u.id, u.full_name, u.employee_code::text AS employee_code,
              (SELECT count(*)::int FROM repair_requests q WHERE q.assigned_technician_id = u.id AND q.status IN ${ACTIVE_SQL}) AS active
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.is_active AND ${roleHas("'repair.manage'")} ${filter}
        ORDER BY u.full_name LIMIT 100`,
      params,
    );
    return rows.map((r) => ({ id: r.id, fullName: r.full_name, employeeCode: r.employee_code, activeRepairs: r.active }));
  }

  /** Repair history of one asset (asset detail page), newest first. */
  async forAsset(assetId: string, client: Queryable = this.db): Promise<RepairSummaryDto[]> {
    return loadAssetRepairs(client, assetId);
  }

  // ------------------------------------------------------------------------------------------- report

  async create(actor: AuthUser, dto: CreateRepairDto): Promise<RepairDetailDto> {
    const id = await this.db.withTransaction(async (client) => {
      const asset = await this.lockAsset(client, dto.assetId);
      const staff =
        asset.warehouse_id !== null &&
        hasAnyPermission(actor, ['asset.read', 'repair.read']) &&
        canAccessWarehouse(actor, asset.warehouse_id, 'view');
      if (!staff && asset.current_holder_id !== actor.id) throw notFound('Asset', dto.assetId);
      // Business rules 13/14: only serialized electronic products switched on for repair (also enforced by the DB).
      if (!asset.repair_enabled) throw new AppException('REPAIR_NOT_ENABLED', { details: { assetCode: asset.asset_code } });
      if (!REPAIRABLE_FROM.includes(asset.status)) {
        const { rows: open } = await client.query<{ repair_no: string }>(
          `SELECT repair_no FROM repair_requests WHERE asset_id = $1 AND status IN ${ACTIVE_SQL}`,
          [asset.id],
        );
        if (open[0]) throw new AppException('REPAIR_ALREADY_OPEN', { details: { assetCode: asset.asset_code, repairNo: open[0].repair_no } });
        throw new AppException('INVALID_ASSET_TRANSITION', { details: { assetCode: asset.asset_code, from: asset.status, to: 'REPAIR_REQUESTED' } });
      }
      const priority = dto.priority ?? 'NORMAL';
      const sla = await loadSlaHours(client);
      const { rows } = await client.query<{ id: string; repair_no: string }>(
        `INSERT INTO repair_requests(repair_no, asset_id, reporter_id, department_id, warehouse_id, problem_type, problem_detail, priority,
                                     asset_status_before, due_at)
         VALUES (fn_next_document_no('REP', to_char(${TODAY_BKK}, 'YYYY'), 6), $1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(hours => $9::int))
         RETURNING id, repair_no`,
        [
          asset.id,
          actor.id,
          asset.current_department_id ?? actor.departmentId,
          asset.warehouse_id,
          dto.problemType,
          dto.problemDetail,
          priority,
          asset.status,
          sla[priority],
        ],
      );
      const repair = rows[0];
      await this.statusHistory(client, repair.id, null, 'REPAIR_REQUESTED', null, actor.id);
      await this.setAssetStatus(client, asset, 'REPAIR_REQUESTED', asset.condition, actor.id);
      await insertAssetHistory(client, {
        assetId: asset.id,
        eventType: 'REPAIR_REQUESTED',
        fromStatus: asset.status,
        toStatus: 'REPAIR_REQUESTED',
        fromWarehouseId: asset.warehouse_id,
        fromLocationId: asset.location_id,
        condition: asset.condition,
        repairId: repair.id,
        details: { repairNo: repair.repair_no, problemType: dto.problemType, priority, problemDetail: dto.problemDetail },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'REPAIR.CREATE',
          entityType: 'repair_requests',
          entityId: repair.id,
          warehouseId: asset.warehouse_id,
          newValues: { repairNo: repair.repair_no, assetCode: asset.asset_code, problemType: dto.problemType, priority, problemDetail: dto.problemDetail },
          actorId: actor.id,
        },
        client,
      );
      const managers = await this.recipients(client, ['repair.manage', 'repair.assign'], asset.warehouse_id);
      await this.notifications.notify(
        client,
        managers,
        {
          type: 'REPAIR_REQUESTED',
          title: `แจ้งซ่อมใหม่ ${repair.repair_no}`,
          body: `${asset.asset_code}: ${dto.problemDetail}`.slice(0, 300),
          link: `/repairs/${repair.id}`,
          entityType: 'repair_requests',
          entityId: repair.id,
        },
        actor.id,
      );
      return repair.id;
    });
    return this.findOne(actor, id);
  }

  // ---------------------------------------------------------------------------------------- workflow

  async receive(actor: AuthUser, id: string, dto: ReceiveRepairDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'receive', dto.remark, async (client, repair) => {
      let technician = repair.assigned_technician_id;
      if (dto.technicianId) technician = await this.assertTechnician(client, dto.technicianId, repair.warehouse_id);
      else if (!technician && hasPermission(actor, 'repair.manage')) technician = actor.id;
      return { set: { received_at: NOW, assigned_technician_id: technician }, technician };
    });
  }

  async diagnose(actor: AuthUser, id: string, dto: RepairRemarkDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'diagnose', dto.remark, async (_client, repair) => ({
      set: { diagnosed_at: NOW, ...(repair.assigned_technician_id ? {} : { assigned_technician_id: actor.id }) },
    }));
  }

  async start(actor: AuthUser, id: string, dto: StartRepairDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'start', dto.remark, async (client, repair) => {
      const supplierId = dto.supplierId ? (await assertActiveRef(client, 'suppliers', dto.supplierId, 'supplierId')).id : undefined;
      const set: Record<string, unknown> = { started_at: repair.started_at ? undefined : NOW };
      if (!repair.assigned_technician_id) set.assigned_technician_id = actor.id;
      if (dto.vendorName !== undefined) set.vendor_name = dto.vendorName;
      if (supplierId !== undefined) set.supplier_id = supplierId;
      if (dto.isWarrantyClaim !== undefined) set.is_warranty_claim = dto.isWarrantyClaim;
      return { set };
    });
  }

  async waitParts(actor: AuthUser, id: string, dto: RepairRemarkDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'waitParts', dto.remark, async () => ({ set: {} }));
  }

  async complete(actor: AuthUser, id: string, dto: CompleteRepairDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'complete', dto.remark, async () => ({
      set: { completed_at: NOW, completed_by: actor.id, outcome: dto.outcome, result: dto.result, condition_after: dto.conditionAfter },
      outcome: dto.outcome,
      condition: dto.conditionAfter,
    }));
  }

  async close(actor: AuthUser, id: string, dto: RepairRemarkDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'close', dto.remark, async () => ({ set: { closed_at: NOW, closed_by: actor.id } }));
  }

  async cancel(actor: AuthUser, id: string, dto: CancelRepairDto): Promise<RepairDetailDto> {
    return this.transition(actor, id, 'cancel', dto.reason, async () => ({
      set: { cancelled_at: NOW, cancelled_by: actor.id, cancel_reason: dto.reason },
    }));
  }

  async assign(actor: AuthUser, id: string, dto: AssignRepairDto): Promise<RepairDetailDto> {
    await this.db.withTransaction(async (client) => {
      const { asset, repair } = await this.lock(client, actor, id);
      if (!hasPermission(actor, 'repair.assign')) throw new AppException('FORBIDDEN');
      this.requireWarehouseView(actor, repair);
      if (!isActiveRepair(repair.status)) throw this.invalid(repair, 'assign');
      const technician = await this.assertTechnician(client, dto.technicianId, repair.warehouse_id);
      if (technician === repair.assigned_technician_id) return;
      await client.query(`UPDATE repair_requests SET assigned_technician_id = $2, version = version + 1 WHERE id = $1`, [repair.id, technician]);
      await insertAssetHistory(client, {
        assetId: asset.id,
        eventType: 'REPAIR_UPDATED',
        condition: asset.condition,
        repairId: repair.id,
        details: { repairNo: repair.repair_no, technicianId: technician, remark: dto.remark ?? null },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'REPAIR.ASSIGN',
          entityType: 'repair_requests',
          entityId: repair.id,
          warehouseId: repair.warehouse_id,
          oldValues: { technicianId: repair.assigned_technician_id },
          newValues: { repairNo: repair.repair_no, technicianId: technician, remark: dto.remark ?? null },
          actorId: actor.id,
        },
        client,
      );
      await this.notifications.notify(
        client,
        [technician],
        { type: 'REPAIR_ASSIGNED', title: `มอบหมายงานซ่อม ${repair.repair_no}`, body: asset.asset_code, link: `/repairs/${repair.id}`, entityType: 'repair_requests', entityId: repair.id },
        actor.id,
      );
    });
    return this.findOne(actor, id);
  }

  // -------------------------------------------------------------------------------------------- logs

  async addLog(actor: AuthUser, id: string, dto: CreateRepairLogDto): Promise<RepairDetailDto> {
    // Business rule 12: spare parts move real stock, so a log can no longer list parts by hand.
    if (dto.parts?.length) {
      throw new AppException('VALIDATION_ERROR', {
        details: [{ field: 'parts', messages: ['spare parts are issued from stock with POST /repairs/{id}/parts; a log only records the work'] }],
      });
    }
    if (![dto.findings, dto.actionTaken, dto.result, dto.remarks].some((v) => v)) {
      throw new AppException('VALIDATION_ERROR', { details: [{ field: 'findings', messages: ['a repair log needs findings, action, result or remarks'] }] });
    }
    await this.db.withTransaction(async (client) => {
      const { repair } = await this.lock(client, actor, id);
      if (!hasPermission(actor, 'repair.manage')) throw new AppException('FORBIDDEN');
      this.requireWarehouseView(actor, repair);
      if (repair.status === 'CLOSED' || repair.status === 'CANCELLED') throw this.invalid(repair, 'log');
      const productIds = [...new Set((dto.parts ?? []).map((p) => p.productId).filter((p): p is string => !!p))];
      if (productIds.length) {
        const { rows: found } = await client.query<{ id: string }>('SELECT id FROM products WHERE id = ANY($1::uuid[])', [productIds]);
        const missing = productIds.filter((p) => !found.some((f) => f.id === p));
        if (missing.length) throw new AppException('NOT_FOUND', { details: { entity: 'product', id: missing[0] } });
      }
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO repair_logs(repair_id, inspected_at, performed_by, findings, action_taken, result, remarks, created_by)
         VALUES ($1, coalesce($2::timestamptz, now()), $3, $4, $5, $6, $7, $3) RETURNING id`,
        [repair.id, dto.inspectedAt ?? null, actor.id, dto.findings ?? null, dto.actionTaken ?? null, dto.result ?? null, dto.remarks ?? null],
      );
      const logId = rows[0].id;
      if (dto.parts?.length) {
        await client.query(
          `INSERT INTO repair_log_parts(log_id, part_name, quantity, unit, product_id)
           SELECT $1, x.part_name, x.quantity::numeric, x.unit, x.product_id
             FROM jsonb_to_recordset($2::jsonb) AS x(part_name text, quantity text, unit text, product_id uuid)`,
          [logId, JSON.stringify(dto.parts.map((p) => ({ part_name: p.partName, quantity: p.quantity, unit: p.unit ?? null, product_id: p.productId ?? null })))],
        );
      }
      await client.query(`UPDATE repair_requests SET version = version + 1 WHERE id = $1`, [repair.id]);
      await this.audit.record(
        {
          action: 'REPAIR.LOG',
          entityType: 'repair_requests',
          entityId: repair.id,
          warehouseId: repair.warehouse_id,
          newValues: { repairNo: repair.repair_no, logId, findings: dto.findings ?? null, actionTaken: dto.actionTaken ?? null, parts: dto.parts ?? [] },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.findOne(actor, id);
  }

  // ------------------------------------------------------------------------------------- spare parts

  /**
   * Business rule 12: spare parts leave the stock through a normal STOCK_OUT linked to the repair (lot FIFO or
   * chosen, stock never negative), issued to the assigned technician (else the caller). Needs stock.out.create
   * and operate access to the parts warehouse; the request must still be worked on.
   */
  async issueParts(actor: AuthUser, id: string, dto: IssuePartsDto, idempotencyKey: string): Promise<{ result: RepairPartsResultDto; replayed: boolean }> {
    const row = await this.requireReadable(actor, id);
    this.requireWarehouseView(actor, row);
    // Technicians (repair.parts.issue without stock.out.create): only for a repair assigned to them, to themselves.
    const asTechnician = !hasPermission(actor, 'stock.out.create');
    if (asTechnician && (!hasPermission(actor, 'repair.parts.issue') || row.assigned_technician_id !== actor.id)) {
      throw new AppException('FORBIDDEN', { details: { required: ['stock.out.create'], reason: 'NOT_ASSIGNED_TECHNICIAN' } });
    }
    const out = await this.stockDocuments.createStockOut(
      actor,
      {
        warehouseId: dto.warehouseId,
        requesterId: row.assigned_technician_id ?? actor.id,
        purpose: `อะไหล่ซ่อม ${row.repair_no}`,
        referenceDocNo: row.repair_no,
        remarks: dto.remarks ?? null,
        lines: dto.lines.map((l) => ({
          productId: l.productId,
          fromLocationId: l.fromLocationId,
          quantity: l.quantity,
          assetId: l.assetId,
          lotId: l.lotId ?? null,
          remarks: l.remarks ?? null,
        })),
      },
      idempotencyKey,
      {
        repairId: row.id,
        repairNo: row.repair_no,
        partsIssuer: asTechnician,
        check: async (client) => {
          const { rows } = await client.query<{ status: RepairStatus; assigned_technician_id: string | null }>(
            'SELECT status, assigned_technician_id FROM repair_requests WHERE id = $1 FOR UPDATE',
            [row.id],
          );
          if (!PARTS_ISSUE_STATUSES.includes(rows[0].status)) throw this.invalid({ repair_no: row.repair_no, status: rows[0].status }, 'issueParts');
          if (asTechnician && rows[0].assigned_technician_id !== actor.id) {
            throw new AppException('FORBIDDEN', { details: { required: ['stock.out.create'], reason: 'NOT_ASSIGNED_TECHNICIAN' } });
          }
          // Serialized parts (decision A) are retired as USED_IN_REPAIR by the stock-out; the repaired asset itself is
          // never IN_STOCK while its request is open, so it cannot be issued as its own part.
        },
      },
    );
    return {
      result: { transactionId: out.document.id, transactionNo: out.document.transactionNo, repair: await this.findOne(actor, id) },
      replayed: out.replayed,
    };
  }

  /** Unused parts go back through a normal RETURN of the issued lines (stock.return.create, operate access). */
  async returnParts(actor: AuthUser, id: string, dto: ReturnPartsDto, idempotencyKey: string): Promise<{ result: RepairPartsResultDto; replayed: boolean }> {
    const row = await this.requireReadable(actor, id);
    this.requireWarehouseView(actor, row);
    const refIds = dto.lines.map((l) => l.referenceItemId.toLowerCase());
    // Serialized parts come back in the condition they left with (quantity parts: GOOD, unused).
    let conditions = new Map<string, AssetCondition | null>();
    const issuedHere = async (client: Queryable) => {
      const { rows } = await client.query<{ id: string; requester_id: string; asset_condition: AssetCondition | null }>(
        `SELECT i.id, t.requester_id, a.condition AS asset_condition
           FROM stock_transaction_items i JOIN stock_transactions t ON t.id = i.transaction_id LEFT JOIN assets a ON a.id = i.asset_id
          WHERE i.id = ANY($1::uuid[]) AND t.repair_id = $2 AND t.transaction_type = 'STOCK_OUT'`,
        [refIds, row.id],
      );
      conditions = new Map(rows.map((r) => [r.id, r.asset_condition]));
      const issues = refIds
        .map((ref, i) => ({ ref, i }))
        .filter(({ ref }) => !rows.some((r) => r.id === ref))
        .map(({ i }) => ({ field: `lines.${i}.referenceItemId`, messages: ['referenceItemId is not a spare part issued for this repair'] }));
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });
      const holders = [...new Set(rows.map((r) => r.requester_id))];
      if (holders.length > 1) {
        throw new AppException('VALIDATION_ERROR', { details: [{ field: 'lines', messages: ['return the parts of one technician at a time'] }] });
      }
      return holders[0];
    };
    const requesterId = await issuedHere(this.db);
    // Technicians (repair.parts.issue without stock.return.create): only parts that were issued to them.
    if (!hasPermission(actor, 'stock.return.create') && (!hasPermission(actor, 'repair.parts.issue') || requesterId !== actor.id)) {
      throw new AppException('FORBIDDEN', { details: { required: ['stock.return.create'], reason: 'NOT_PARTS_HOLDER' } });
    }
    const back = await this.stockMovements.createReturn(
      actor,
      {
        warehouseId: dto.warehouseId,
        requesterId,
        referenceDocNo: row.repair_no,
        remarks: dto.remarks ?? null,
        lines: dto.lines.map((l) => ({
          referenceItemId: l.referenceItemId,
          toLocationId: l.toLocationId,
          quantity: l.quantity,
          condition: conditions.get(l.referenceItemId.toLowerCase()) ?? ('GOOD' as const),
        })),
      },
      idempotencyKey,
      { repairId: row.id, check: async (client) => void (await issuedHere(client)) },
    );
    return {
      result: { transactionId: back.document.id, transactionNo: back.document.transactionNo, repair: await this.findOne(actor, id) },
      replayed: back.replayed,
    };
  }

  // ------------------------------------------------------------------------------------- attachments

  /** The request as an attachment owner; `write` checks the right to add / remove files. */
  async attachmentOwner(user: AuthUser, id: string, write: boolean): Promise<{ id: string; warehouseId: string | null; transactionNo: string; entityType: 'REPAIR_REQUEST' }> {
    const row = await this.requireReadable(user, id);
    if (write && !this.actions(user, row).attach) {
      if (row.status === 'CLOSED' || row.status === 'CANCELLED') throw new AppException('REPAIR_INVALID_STATUS', { details: { repairNo: row.repair_no, status: row.status } });
      throw new AppException('FORBIDDEN');
    }
    return { id: row.id, warehouseId: row.warehouse_id, transactionNo: row.repair_no, entityType: 'REPAIR_REQUEST' };
  }

  // ----------------------------------------------------------------------------------------- helpers

  /** What the user may do with the request now (status + permissions + warehouse access). */
  actions(user: AuthUser, row: Pick<RepairRow, 'status' | 'warehouse_id' | 'reporter_id' | 'assigned_technician_id'>): RepairActionsDto {
    const view = row.warehouse_id !== null && canAccessWarehouse(user, row.warehouse_id, 'view');
    const manage = view && hasPermission(user, 'repair.manage');
    const assign = view && hasPermission(user, 'repair.assign');
    const reporter = row.reporter_id === user.id;
    const open = row.status !== 'CLOSED' && row.status !== 'CANCELLED';
    return {
      receive: (manage || assign) && canApply('receive', row.status),
      assign: assign && isActiveRepair(row.status),
      diagnose: manage && canApply('diagnose', row.status),
      start: manage && canApply('start', row.status),
      waitParts: manage && canApply('waitParts', row.status),
      complete: manage && canApply('complete', row.status),
      close: view && hasPermission(user, 'repair.close') && canApply('close', row.status),
      cancel: canApply('cancel', row.status) && (manage || assign || (reporter && row.status === 'REPAIR_REQUESTED')),
      log: manage && open,
      issueParts:
        view &&
        (hasPermission(user, 'stock.out.create') || (hasPermission(user, 'repair.parts.issue') && row.assigned_technician_id === user.id)) &&
        PARTS_ISSUE_STATUSES.includes(row.status) &&
        operatesSomewhere(user),
      returnParts: false,
      attach: open && (manage || assign || reporter),
    };
  }

  /** The request if the user may read it: 404 when it does not exist or is outside the user's scope. */
  private async requireReadable(user: AuthUser, id: string, client: Queryable = this.db): Promise<RepairRow> {
    const where = new Where();
    where.add((p) => `r.id = ${p}`, id);
    this.scope(user, where);
    const { rows } = await client.query<RepairRow>(`SELECT ${REPAIR_COLUMNS} ${REPAIR_FROM} ${where.sql}`, where.params);
    if (!rows[0]) throw notFound('Repair', id);
    return rows[0];
  }

  /** repair.read: requests of the warehouses I can view; everyone: requests I reported or am assigned to. */
  private scope(user: AuthUser, where: Where): void {
    const parts: string[] = [];
    if (hasPermission(user, 'repair.read')) {
      const ids = accessibleWarehouseIds(user, 'view');
      if (ids === 'ALL') return;
      where.params.push(ids);
      parts.push(`r.warehouse_id = ANY($${where.params.length}::uuid[])`);
    }
    where.params.push(user.id);
    const me = `$${where.params.length}`;
    parts.push(`r.reporter_id = ${me}`, `r.assigned_technician_id = ${me}`);
    where.clauses.push(`(${parts.join(' OR ')})`);
  }

  private async transition(
    actor: AuthUser,
    id: string,
    action: RepairAction,
    remark: string | null | undefined,
    apply: (
      client: TxClient,
      repair: LockedRepair,
    ) => Promise<{ set: Record<string, unknown>; technician?: string | null; outcome?: RepairOutcome; condition?: AssetCondition }>,
  ): Promise<RepairDetailDto> {
    await this.db.withTransaction(async (client) => {
      const { asset, repair } = await this.lock(client, actor, id);
      const allowed = this.actions(actor, { status: repair.status, warehouse_id: repair.warehouse_id, reporter_id: repair.reporter_id, assigned_technician_id: repair.assigned_technician_id });
      const permitted = action === 'cancel' ? allowed.cancel || !canApply('cancel', repair.status) : this.permits(actor, action);
      if (!permitted) throw new AppException('FORBIDDEN');
      if (action !== 'cancel') this.requireWarehouseView(actor, repair);
      if (!canApply(action, repair.status)) throw this.invalid(repair, action);

      const change = await apply(client, repair);
      const outcome = change.outcome ?? repair.outcome;
      const to = targetStatus(action, change.outcome);
      const condition = change.condition ?? asset.condition;
      const nextAsset = assetStatusFor(to, serviceStatus(asset.current_holder_id, condition), outcome);

      const set = Object.entries(change.set).filter(([, v]) => v !== undefined);
      const values: unknown[] = [repair.id, to];
      const assignments = set.map(([column, v]) => {
        if (v === NOW) return `${column} = now()`;
        values.push(v);
        return `${column} = $${values.length}`;
      });
      await client.query(
        `UPDATE repair_requests SET ${['status = $2::repair_request_status', 'version = version + 1', ...assignments].join(', ')} WHERE id = $1`,
        values,
      );
      await this.statusHistory(client, repair.id, repair.status, to, remark ?? null, actor.id);
      if (nextAsset !== asset.status || condition !== asset.condition) await this.setAssetStatus(client, asset, nextAsset, condition, actor.id);
      await insertAssetHistory(client, {
        assetId: asset.id,
        eventType: action === 'complete' ? 'REPAIR_COMPLETED' : action === 'close' || action === 'cancel' ? 'REPAIR_CLOSED' : 'REPAIR_UPDATED',
        fromStatus: nextAsset !== asset.status ? asset.status : null,
        toStatus: nextAsset !== asset.status ? nextAsset : null,
        toWarehouseId: asset.warehouse_id,
        toLocationId: asset.location_id,
        condition,
        repairId: repair.id,
        details: { repairNo: repair.repair_no, repairStatus: to, remark: remark ?? null, ...(outcome && action === 'complete' ? { outcome } : {}) },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: `REPAIR.${action.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`,
          entityType: 'repair_requests',
          entityId: repair.id,
          warehouseId: repair.warehouse_id,
          oldValues: { status: repair.status, assetStatus: asset.status },
          newValues: { repairNo: repair.repair_no, status: to, assetStatus: nextAsset, remark: remark ?? null, ...Object.fromEntries(set.map(([k, v]) => [camel(k), v === NOW ? true : v])) },
          actorId: actor.id,
        },
        client,
      );
      const recipients = [repair.reporter_id, ...(change.technician && change.technician !== repair.assigned_technician_id ? [change.technician] : [])];
      if (action === 'complete') recipients.push(...(await this.recipients(client, ['repair.close'], repair.warehouse_id)));
      await this.notifications.notify(
        client,
        recipients,
        {
          type: 'REPAIR_STATUS',
          title: `ใบแจ้งซ่อม ${repair.repair_no}: ${STATUS_TH[to]}`,
          body: remark ? `${asset.asset_code}: ${remark}`.slice(0, 300) : asset.asset_code,
          link: `/repairs/${repair.id}`,
          entityType: 'repair_requests',
          entityId: repair.id,
        },
        actor.id,
      );
    });
    return this.findOne(actor, id);
  }

  private permits(actor: AuthUser, action: RepairAction): boolean {
    switch (action) {
      case 'receive':
        return hasAnyPermission(actor, ['repair.manage', 'repair.assign']);
      case 'close':
        return hasPermission(actor, 'repair.close');
      default:
        return hasPermission(actor, 'repair.manage');
    }
  }

  /**
   * Work on a request (receive, assign, repair, log, close) needs view access to its warehouse, the same rule
   * as `actions()`: being the reporter does not let staff act on a request outside their warehouses.
   */
  private requireWarehouseView(actor: AuthUser, repair: Pick<LockedRepair, 'warehouse_id'>): void {
    if (repair.warehouse_id === null || !canAccessWarehouse(actor, repair.warehouse_id, 'view')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
  }

  private invalid(repair: Pick<LockedRepair, 'repair_no' | 'status'>, action: string): AppException {
    return new AppException('REPAIR_INVALID_STATUS', { details: { repairNo: repair.repair_no, status: repair.status, action } });
  }

  /** Locks the asset of a request, then the request; 404 outside the actor's scope, 403 without warehouse access. */
  private async lock(client: TxClient, actor: AuthUser, id: string): Promise<{ asset: LockedAsset; repair: LockedRepair }> {
    const readable = await this.requireReadable(actor, id, client);
    const asset = await this.lockAsset(client, readable.asset_id);
    const { rows } = await client.query<LockedRepair>(
      `SELECT id, repair_no, status, asset_id, reporter_id, warehouse_id, assigned_technician_id, outcome, started_at
         FROM repair_requests WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const repair = rows[0];
    const staff = hasAnyPermission(actor, ['repair.manage', 'repair.assign', 'repair.close']);
    if (staff && repair.warehouse_id && !canAccessWarehouse(actor, repair.warehouse_id, 'view') && repair.reporter_id !== actor.id) {
      throw new AppException('WAREHOUSE_ACCESS_DENIED');
    }
    return { asset, repair };
  }

  private async lockAsset(client: TxClient, id: string): Promise<LockedAsset> {
    const { rows } = await client.query<LockedAsset>(
      `SELECT a.id, a.asset_code::text AS asset_code, a.status, a.condition, a.warehouse_id, a.location_id, a.current_holder_id,
              a.current_department_id, p.repair_enabled
         FROM assets a JOIN products p ON p.id = a.product_id
        WHERE a.id = $1 FOR UPDATE OF a`,
      [id],
    );
    if (!rows[0]) throw notFound('Asset', id);
    return rows[0];
  }

  private async setAssetStatus(client: TxClient, asset: LockedAsset, status: AssetStatus, condition: AssetCondition, actorId: string): Promise<void> {
    await client.query(`UPDATE assets SET status = $2, condition = $3, version = version + 1, updated_by = $4 WHERE id = $1`, [asset.id, status, condition, actorId]);
  }

  private async statusHistory(client: TxClient, repairId: string, from: RepairStatus | null, to: RepairStatus, remark: string | null, actorId: string): Promise<void> {
    await client.query(`INSERT INTO repair_status_history(repair_id, from_status, to_status, remark, changed_by) VALUES ($1, $2, $3, $4, $5)`, [
      repairId,
      from,
      to,
      remark,
      actorId,
    ]);
  }

  private async assertTechnician(client: Queryable, userId: string, warehouseId: string | null): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1 AND u.is_active AND ${roleHas("'repair.manage'")}
          AND ($2::uuid IS NULL OR r.warehouse_scope <> 'ASSIGNED' OR EXISTS (
                SELECT 1 FROM user_warehouse_access x WHERE x.user_id = u.id AND x.warehouse_id = $2 AND x.can_view))`,
      [userId, warehouseId],
    );
    if (!rows[0]) {
      throw new AppException('VALIDATION_ERROR', { details: [{ field: 'technicianId', messages: ['technicianId must be an active user who can repair in this warehouse'] }] });
    }
    return rows[0].id;
  }

  /** Active users holding any of the permissions who can view the warehouse. */
  private async recipients(client: Queryable, permissions: string[], warehouseId: string | null): Promise<string[]> {
    const { rows } = await client.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.is_active AND ${roleHas('ANY($1::text[])')}
          AND (r.warehouse_scope <> 'ASSIGNED' OR EXISTS (
                SELECT 1 FROM user_warehouse_access x WHERE x.user_id = u.id AND x.warehouse_id = $2 AND x.can_view))`,
      [permissions, warehouseId],
    );
    return rows.map((r) => r.id);
  }

  private async parts(repairId: string): Promise<{ parts: IssuedPartDto[]; documents: PartDocumentDto[] }> {
    const [{ rows: parts }, { rows: documents }] = await Promise.all([
      this.db.query<{
        item_id: string;
        transaction_id: string;
        transaction_no: string;
        status: string;
        posted_at: Date | null;
        warehouse_id: string;
        warehouse_code: string;
        location_code: string | null;
        product_id: string;
        sku: string;
        name: string;
        name_th: string | null;
        unit_code: string;
        lot_id: string | null;
        lot_no: string | null;
        quantity: string;
        returned: string;
        used: string;
        requester_id: string | null;
        asset_id: string | null;
        asset_code: string | null;
        serial_number: string | null;
      }>(
        `SELECT i.id AS item_id, t.id AS transaction_id, t.transaction_no, t.status, t.posted_at, t.warehouse_id, w.code::text AS warehouse_code,
                l.full_code::text AS location_code, p.id AS product_id, p.sku::text AS sku, p.name, p.name_th, u.code::text AS unit_code,
                lt.id AS lot_id, lt.lot_no::text AS lot_no, trim_scale(i.quantity)::text AS quantity, trim_scale(i.returned_quantity)::text AS returned,
                trim_scale(CASE WHEN t.status = 'POSTED' THEN i.quantity - i.returned_quantity ELSE 0 END)::text AS used,
                t.requester_id, i.asset_id, pa.asset_code::text AS asset_code, pa.serial_number::text AS serial_number
           FROM stock_transactions t
           JOIN stock_transaction_items i ON i.transaction_id = t.id
           LEFT JOIN assets pa ON pa.id = i.asset_id
           JOIN warehouses w ON w.id = t.warehouse_id
           JOIN products p ON p.id = i.product_id
           JOIN units u ON u.id = p.unit_id
           LEFT JOIN warehouse_locations l ON l.id = i.from_location_id
           LEFT JOIN LATERAL (SELECT lg.lot_id FROM stock_ledger lg WHERE lg.transaction_item_id = i.id AND lg.lot_id IS NOT NULL LIMIT 1) il ON true
           LEFT JOIN lots lt ON lt.id = il.lot_id
          WHERE t.repair_id = $1 AND t.transaction_type = 'STOCK_OUT'
          ORDER BY t.posted_at, t.transaction_no, i.line_no`,
        [repairId],
      ),
      this.db.query<{ id: string; transaction_no: string; transaction_type: string; status: string; posted_at: Date | null }>(
        `SELECT id, transaction_no, transaction_type, status, posted_at FROM stock_transactions WHERE repair_id = $1 ORDER BY posted_at, transaction_no`,
        [repairId],
      ),
    ]);
    return {
      parts: parts.map((r) => ({
        itemId: r.item_id,
        transactionId: r.transaction_id,
        transactionNo: r.transaction_no,
        documentStatus: r.status,
        postedAt: iso(r.posted_at),
        warehouseId: r.warehouse_id,
        warehouseCode: r.warehouse_code,
        locationCode: r.location_code,
        productId: r.product_id,
        sku: r.sku,
        productName: r.name,
        productNameTh: r.name_th,
        unitCode: r.unit_code,
        lotId: r.lot_id,
        lotNo: r.lot_no,
        quantity: r.quantity,
        returnedQuantity: r.returned,
        usedQuantity: r.used,
        issuedToId: r.requester_id,
        assetId: r.asset_id,
        assetCode: r.asset_code,
        serialNumber: r.serial_number,
      })),
      documents: documents.map((d) => ({ id: d.id, transactionNo: d.transaction_no, type: d.transaction_type, status: d.status, postedAt: iso(d.posted_at) })),
    };
  }

  private async logs(repairId: string): Promise<RepairLogDto[]> {
    const { rows } = await this.db.query<{
      id: string;
      inspected_at: Date;
      performed_by_name: string;
      findings: string | null;
      action_taken: string | null;
      result: string | null;
      remarks: string | null;
      parts: { id: string; part_name: string; quantity: string; unit: string | null; product_id: string | null; sku: string | null }[];
    }>(
      `SELECT l.id, l.inspected_at, u.full_name AS performed_by_name, l.findings, l.action_taken, l.result, l.remarks,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'part_name', x.part_name, 'quantity', trim_scale(x.quantity)::text,
                                                            'unit', x.unit, 'product_id', x.product_id, 'sku', pr.sku) ORDER BY x.id)
                          FROM repair_log_parts x LEFT JOIN products pr ON pr.id = x.product_id WHERE x.log_id = l.id), '[]'::jsonb) AS parts
         FROM repair_logs l JOIN users u ON u.id = l.performed_by
        WHERE l.repair_id = $1 ORDER BY l.inspected_at, l.id`,
      [repairId],
    );
    return rows.map((l) => ({
      id: l.id,
      inspectedAt: l.inspected_at.toISOString(),
      performedByName: l.performed_by_name,
      findings: l.findings,
      actionTaken: l.action_taken,
      result: l.result,
      remarks: l.remarks,
      parts: l.parts.map((p) => ({ id: p.id, partName: p.part_name, quantity: p.quantity, unit: p.unit, productId: p.product_id, productSku: p.sku })),
    }));
  }
}

const STATUS_TH: Record<RepairStatus, string> = {
  REPAIR_REQUESTED: 'แจ้งซ่อมแล้ว',
  RECEIVED: 'รับเรื่องแล้ว',
  DIAGNOSING: 'กำลังตรวจสอบ',
  UNDER_REPAIR: 'กำลังดำเนินการ',
  WAITING_PARTS: 'รออะไหล่',
  COMPLETED: 'ซ่อมเสร็จแล้ว',
  UNREPAIRABLE: 'ซ่อมไม่ได้',
  CLOSED: 'ปิดงานแล้ว',
  CANCELLED: 'ยกเลิก',
};

export async function loadSlaHours(client: Queryable): Promise<Record<RepairPriority, number>> {
  const { rows } = await client.query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'repair.sla_hours'`);
  return parseSlaHours(rows[0]?.value);
}

/** Repair requests of one asset, newest first (asset detail page). */
export async function loadAssetRepairs(client: Queryable, assetId: string): Promise<RepairSummaryDto[]> {
  const { rows } = await client.query<{
    id: string;
    repair_no: string;
    status: RepairStatus;
    problem_type: RepairProblemType;
    problem_detail: string;
    priority: RepairPriority;
    outcome: RepairOutcome | null;
    result: string | null;
    reporter_name: string;
    technician_name: string | null;
    reported_at: Date;
    completed_at: Date | null;
    closed_at: Date | null;
  }>(
    `SELECT r.id, r.repair_no, r.status, r.problem_type, r.problem_detail, r.priority, r.outcome, r.result, rp.full_name AS reporter_name,
            tc.full_name AS technician_name, r.reported_at, r.completed_at, r.closed_at
       FROM repair_requests r JOIN users rp ON rp.id = r.reporter_id LEFT JOIN users tc ON tc.id = r.assigned_technician_id
      WHERE r.asset_id = $1 ORDER BY r.reported_at DESC, r.repair_no DESC`,
    [assetId],
  );
  return rows.map((r) => ({
    id: r.id,
    repairNo: r.repair_no,
    status: r.status,
    problemType: r.problem_type,
    problemDetail: r.problem_detail,
    priority: r.priority,
    outcome: r.outcome,
    result: r.result,
    reporterName: r.reporter_name,
    technicianName: r.technician_name,
    reportedAt: r.reported_at.toISOString(),
    completedAt: iso(r.completed_at),
    closedAt: iso(r.closed_at),
  }));
}

function toRepairDto(r: RepairRow): RepairDto {
  return {
    id: r.id,
    repairNo: r.repair_no,
    legacyNo: r.legacy_no,
    status: r.status,
    problemType: r.problem_type,
    problemDetail: r.problem_detail,
    priority: r.priority,
    assetId: r.asset_id,
    assetCode: r.asset_code,
    serialNumber: r.serial_number,
    assetStatus: r.asset_status,
    assetCondition: r.asset_condition,
    holderId: r.holder_id,
    holderName: r.holder_name,
    sku: r.sku,
    productName: r.product_name,
    productNameTh: r.product_name_th,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    reporterId: r.reporter_id,
    reporterName: r.reporter_name,
    departmentId: r.department_id,
    departmentName: r.department_name,
    technicianId: r.assigned_technician_id,
    technicianName: r.technician_name,
    outcome: r.outcome,
    result: r.result,
    conditionAfter: r.condition_after,
    vendorName: r.vendor_name,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    isWarrantyClaim: r.is_warranty_claim,
    reportedAt: r.reported_at.toISOString(),
    dueAt: r.due_at.toISOString(),
    overdue: r.overdue,
    receivedAt: iso(r.received_at),
    diagnosedAt: iso(r.diagnosed_at),
    startedAt: iso(r.started_at),
    completedAt: iso(r.completed_at),
    closedAt: iso(r.closed_at),
    closedByName: r.closed_by_name,
    cancelledAt: iso(r.cancelled_at),
    cancelReason: r.cancel_reason,
    version: r.version,
  };
}

function camel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
