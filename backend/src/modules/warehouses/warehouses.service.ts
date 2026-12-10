// File: backend/src/modules/warehouses/warehouses.service.ts
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, effectiveWarehouseFlags, hasPermission } from '../../common/auth/auth-user';
import { applyChanges, auditValues, collectChanges } from '../../common/crud/changes';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError, notFound } from '../master-data/shared';
import { CreateWarehouseDto, ListWarehousesQueryDto, UpdateWarehouseDto, WarehouseDto } from './dto/warehouse.dto';

export interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  branch_code: string;
  branch_name: string | null;
  address: string | null;
  phone: string | null;
  manager_id: string | null;
  manager_name: string | null;
  manager_name_th: string | null;
  is_active: boolean;
  location_count: number;
  slot_count: number;
  product_count: number;
  total_value: string;
  created_at: Date;
  updated_at: Date;
  version: string;
}

const SELECT = `
  SELECT w.id, w.code::text AS code, w.name, w.name_th, w.branch_code::text AS branch_code, w.branch_name,
         w.address, w.phone, w.manager_id, m.full_name AS manager_name, m.full_name_th AS manager_name_th,
         w.is_active,
         (SELECT count(*)::int FROM warehouse_locations l WHERE l.warehouse_id = w.id AND l.is_active) AS location_count,
         (SELECT count(*)::int FROM warehouse_locations l WHERE l.warehouse_id = w.id AND l.is_active AND l.level = 'SLOT') AS slot_count,
         (SELECT count(DISTINCT b.product_id)::int FROM stock_balances b WHERE b.warehouse_id = w.id AND b.quantity > 0) AS product_count,
         (SELECT trim_scale(COALESCE(sum(b.total_value), 0))::text FROM stock_balances b WHERE b.warehouse_id = w.id) AS total_value,
         w.created_at, w.updated_at, ${versionSql('w.updated_at')} AS version
    FROM warehouses w
    LEFT JOIN users m ON m.id = w.manager_id`;

const UPDATABLE = [
  ['name', 'name'],
  ['nameTh', 'name_th'],
  ['branchCode', 'branch_code'],
  ['branchName', 'branch_name'],
  ['address', 'address'],
  ['phone', 'phone'],
  ['managerId', 'manager_id'],
] as const;

@Injectable()
export class WarehousesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private toDto(user: AuthUser, r: WarehouseRow): WarehouseDto {
    const flags = effectiveWarehouseFlags(user, r.id);
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      nameTh: r.name_th,
      branchCode: r.branch_code,
      branchName: r.branch_name,
      address: r.address,
      phone: r.phone,
      manager: r.manager_id ? { id: r.manager_id, fullName: r.manager_name!, fullNameTh: r.manager_name_th } : null,
      isActive: r.is_active,
      canOperate: r.is_active && flags.canView && flags.canOperate,
      canAdjust: r.is_active && flags.canView && flags.canAdjust,
      locationCount: r.location_count,
      slotCount: r.slot_count,
      productCount: r.product_count,
      totalValue: r.total_value,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      version: r.version,
    };
  }

  /** Warehouses visible to the caller. User administrators see all of them, to grant access. */
  async list(user: AuthUser, query: ListWarehousesQueryDto): Promise<WarehouseDto[]> {
    const ids = hasPermission(user, 'user.manage') || hasPermission(user, 'warehouse.manage') ? 'ALL' : accessibleWarehouseIds(user, 'view');
    if (ids !== 'ALL' && ids.length === 0) return [];
    const { rows } = await this.db.query<WarehouseRow>(
      `${SELECT}
        WHERE ($1::boolean OR w.is_active)
          AND ($2::boolean OR w.id = ANY($3::uuid[]))
        ORDER BY w.code`,
      [query.includeInactive ?? false, ids === 'ALL', ids === 'ALL' ? [] : ids],
    );
    return rows.map((r) => this.toDto(user, r));
  }

  /** Readable by anyone who can view the warehouse, and by warehouse administrators. */
  assertCanView(user: AuthUser, id: string): void {
    if (hasPermission(user, 'warehouse.manage') || canAccessWarehouse(user, id, 'view')) return;
    throw new AppException('WAREHOUSE_ACCESS_DENIED', { details: { warehouseId: id, level: 'view' } });
  }

  async findOne(user: AuthUser, id: string, client?: TxClient): Promise<WarehouseDto> {
    this.assertCanView(user, id);
    const sql = `${SELECT} WHERE w.id = $1`;
    const { rows } = client ? await client.query<WarehouseRow>(sql, [id]) : await this.db.query<WarehouseRow>(sql, [id]);
    if (!rows[0]) throw notFound('warehouse', id);
    return this.toDto(user, rows[0]);
  }

  async create(actor: AuthUser, dto: CreateWarehouseDto): Promise<WarehouseDto> {
    return this.db.withTransaction(async (client) => {
      if (dto.managerId) await this.assertActiveUser(client, dto.managerId);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO warehouses (code, name, name_th, branch_code, branch_name, address, phone, manager_id, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
        [dto.code, dto.name, dto.nameTh ?? null, dto.branchCode, dto.branchName ?? null, dto.address ?? null, dto.phone ?? null, dto.managerId ?? null, actor.id],
      );
      const id = rows[0].id;
      await this.audit.record({ action: 'WAREHOUSE.CREATE', entityType: 'warehouses', entityId: id, warehouseId: id, newValues: dto, actorId: actor.id }, client);
      return this.findOne(actor, id, client);
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateWarehouseDto, ifMatch?: string): Promise<WarehouseDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      for (const field of ['name', 'branchCode'] as const) {
        if (dto[field] === null) throw fieldError(field, `${field} must not be empty`);
      }
      const changes = collectChanges(dto, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length === 0) return this.toDto(actor, current);
      if (dto.managerId) await this.assertActiveUser(client, dto.managerId);
      await applyChanges(client, 'warehouses', id, changes, actor.id);
      await this.audit.record({ action: 'WAREHOUSE.UPDATE', entityType: 'warehouses', entityId: id, warehouseId: id, ...auditValues(changes), actorId: actor.id }, client);
      return this.findOne(actor, id, client);
    });
  }

  /**
   * Deactivation is refused while the warehouse holds stock or in-stock assets. The row lock
   * (FOR UPDATE) waits for receipts in flight, which hold it FOR SHARE (fn_ledger_apply), and the
   * check below then sees their result; trg_warehouse_guard repeats it in the database.
   */
  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<WarehouseDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return this.toDto(actor, current);
      if (!isActive) {
        const { rows } = await client.query<{ lines: number; assets: number }>(
          `SELECT (SELECT count(*)::int FROM stock_balances WHERE warehouse_id = $1 AND quantity > 0) AS lines,
                  (SELECT count(*)::int FROM assets WHERE warehouse_id = $1 AND status IN ('IN_STOCK', 'IN_REPAIR', 'DAMAGED')) AS assets`,
          [id],
        );
        if (rows[0].lines > 0 || rows[0].assets > 0) {
          throw new AppException('WAREHOUSE_HAS_STOCK', { details: { stockLines: rows[0].lines, assets: rows[0].assets } });
        }
      }
      await client.query(`UPDATE warehouses SET is_active = $2, updated_by = $3 WHERE id = $1`, [id, isActive, actor.id]);
      await this.audit.record(
        {
          action: isActive ? 'WAREHOUSE.ACTIVATE' : 'WAREHOUSE.DEACTIVATE',
          entityType: 'warehouses',
          entityId: id,
          warehouseId: id,
          oldValues: { isActive: current.is_active },
          newValues: { isActive },
          actorId: actor.id,
        },
        client,
      );
      return this.findOne(actor, id, client);
    });
  }

  private async assertActiveUser(client: TxClient, userId: string): Promise<void> {
    const { rows } = await client.query<{ is_active: boolean }>(`SELECT is_active FROM users WHERE id = $1 FOR SHARE`, [userId]);
    if (!rows[0]) throw fieldError('managerId', 'managerId does not exist');
    if (!rows[0].is_active) {
      throw new AppException('INACTIVE_REFERENCE', { params: { field: 'managerId' }, details: [{ field: 'managerId', messages: ['managerId is inactive'] }] });
    }
  }

  private async lock(client: TxClient, id: string): Promise<WarehouseRow> {
    const { rows } = await client.query<WarehouseRow>(`${SELECT} WHERE w.id = $1 FOR UPDATE OF w`, [id]);
    if (!rows[0]) throw notFound('warehouse', id);
    return rows[0];
  }
}
