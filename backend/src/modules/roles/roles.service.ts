// File: backend/src/modules/roles/roles.service.ts
// Roles and their grants (role_permissions). The 7 system roles come from the bootstrap; Super Admins can
// add custom roles (permanent code, editable name / scope / permissions) and delete unused custom roles.
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { PERMISSIONS, WarehouseScope } from '../../common/authz/permissions';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { DatabaseService } from '../../database/database.service';
import { CreateRoleDto, PermissionInfoDto, RoleDto, UpdateRoleDto } from './dto/role.dto';

interface RoleRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  description: string | null;
  permissions: string[];
  warehouse_scope: WarehouseScope;
  is_system: boolean;
  user_count: number;
  updated_at: Date;
  version: string;
}

const ROLE_SELECT = `
  SELECT r.id, r.code, r.name, r.name_th, r.description, r.warehouse_scope, r.is_system, r.updated_at,
         ${versionSql('r.updated_at')} AS version,
         ARRAY(SELECT rp.permission_code FROM role_permissions rp WHERE rp.role_id = r.id) AS permissions,
         (SELECT count(*)::int FROM users u WHERE u.role_id = r.id) AS user_count
    FROM roles r`;

/** Order the permissions the way they are declared, so diffs and UIs are stable. */
function canonicalOrder(perms: Iterable<string>): string[] {
  const set = new Set(perms);
  return PERMISSIONS.filter((p) => set.has(p));
}

export function toRoleDto(row: RoleRow): RoleDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    nameTh: row.name_th,
    description: row.description,
    permissions: canonicalOrder(row.permissions),
    isSystem: row.is_system,
    userCount: row.user_count,
    warehouseScope: row.warehouse_scope,
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  };
}

@Injectable()
export class RolesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleDto[]> {
    const { rows } = await this.db.query<RoleRow>(
      `${ROLE_SELECT}
       ORDER BY array_position(ARRAY['SUPER_ADMIN','INVENTORY_ADMIN','WAREHOUSE_STAFF','ASSET_OFFICER','TECHNICIAN','EMPLOYEE','VIEWER']::text[], r.code::text) NULLS LAST, r.code`,
    );
    return rows.map(toRoleDto);
  }

  async findOne(id: string): Promise<RoleDto> {
    const { rows } = await this.db.query<RoleRow>(`${ROLE_SELECT} WHERE r.id = $1`, [id]);
    if (!rows[0]) throw new AppException('NOT_FOUND', { details: { entity: 'role', id } });
    return toRoleDto(rows[0]);
  }

  /** The permission catalogue as stored in the permissions table, in the API's declaration order. */
  async permissionCatalog(): Promise<PermissionInfoDto[]> {
    const { rows } = await this.db.query<{ code: string; module: string }>('SELECT code, module FROM permissions');
    const known = new Map(rows.map((r) => [r.code, r.module]));
    return PERMISSIONS.filter((code) => known.has(code)).map((code) => ({ code, group: known.get(code)! }));
  }

  /** Creates a custom (non-system) role. Its code is permanent; name, scope and permissions stay editable. */
  async create(dto: CreateRoleDto, actorId: string): Promise<RoleDto> {
    const permissions = canonicalOrder(dto.permissions);
    const id = await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO roles(code, name, name_th, description, warehouse_scope, is_system, created_by)
         VALUES ($1, $2, $3, $4, $5::warehouse_scope, false, $6)
         ON CONFLICT (code) DO NOTHING
         RETURNING id`,
        [dto.code, dto.name, dto.nameTh ?? null, dto.description ?? null, dto.warehouseScope, actorId],
      );
      if (!rows[0]) throw new AppException('ROLE_CODE_TAKEN', { details: { code: dto.code } });
      await client.query(
        'INSERT INTO role_permissions(role_id, permission_code, granted_by) SELECT $1, unnest($2::text[]), $3',
        [rows[0].id, permissions, actorId],
      );
      await this.audit.record(
        {
          action: 'ROLE.CREATE',
          entityType: 'roles',
          entityId: rows[0].id,
          newValues: { code: dto.code, name: dto.name, nameTh: dto.nameTh ?? null, warehouseScope: dto.warehouseScope, permissions },
        },
        client,
      );
      return rows[0].id;
    });
    return this.findOne(id);
  }

  /** Deletes a custom role no user (active or inactive) holds. System roles cannot be deleted. */
  async remove(id: string, ifMatch?: string): Promise<void> {
    await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<RoleRow>(`${ROLE_SELECT} WHERE r.id = $1 FOR UPDATE OF r`, [id]);
      const current = rows[0];
      if (!current) throw new AppException('NOT_FOUND', { details: { entity: 'role', id } });
      assertVersion(ifMatch, current.version);
      if (current.is_system) throw new AppException('SYSTEM_ROLE_LOCKED');
      if (current.user_count > 0) throw new AppException('ROLE_IN_USE', { details: { userCount: current.user_count } });
      await client.query('DELETE FROM roles WHERE id = $1', [id]);
      await this.audit.record(
        {
          action: 'ROLE.DELETE',
          entityType: 'roles',
          entityId: id,
          oldValues: { code: current.code, name: current.name, warehouseScope: current.warehouse_scope, permissions: canonicalOrder(current.permissions) },
        },
        client,
      );
    });
  }

  async update(id: string, dto: UpdateRoleDto, ifMatch?: string, actorId?: string): Promise<RoleDto> {
    await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<RoleRow>(`${ROLE_SELECT} WHERE r.id = $1 FOR UPDATE OF r`, [id]);
      const current = rows[0];
      if (!current) throw new AppException('NOT_FOUND', { details: { entity: 'role', id } });
      assertVersion(ifMatch, current.version);

      const oldValues: Record<string, unknown> = {};
      const newValues: Record<string, unknown> = {};
      const sets: string[] = [];
      const params: unknown[] = [id];
      const set = (column: string, field: string, before: unknown, next: unknown, cast = '') => {
        params.push(next);
        sets.push(`${column} = $${params.length}${cast}`);
        oldValues[field] = before;
        newValues[field] = next;
      };

      if (dto.name !== undefined && dto.name !== current.name) {
        if (current.is_system) throw new AppException('SYSTEM_ROLE_NAME_LOCKED');
        set('name', 'name', current.name, dto.name);
      }
      if (dto.nameTh !== undefined && dto.nameTh !== current.name_th) set('name_th', 'nameTh', current.name_th, dto.nameTh);
      if (dto.description !== undefined && dto.description !== current.description) {
        set('description', 'description', current.description, dto.description);
      }
      if (dto.warehouseScope !== undefined && dto.warehouseScope !== current.warehouse_scope) {
        // The scope of a system role is part of its definition (and of the warehouse-access rules).
        if (current.is_system) throw new AppException('SYSTEM_ROLE_LOCKED');
        set('warehouse_scope', 'warehouseScope', current.warehouse_scope, dto.warehouseScope, '::warehouse_scope');
      }

      let added: string[] = [];
      let removed: string[] = [];
      if (dto.permissions !== undefined) {
        const next = canonicalOrder(dto.permissions);
        const before = canonicalOrder(current.permissions);
        if (next.join(',') !== before.join(',')) {
          if (current.code === 'SUPER_ADMIN') throw new AppException('SUPER_ADMIN_PERMISSIONS_LOCKED');
          added = next.filter((p) => !before.includes(p));
          removed = before.filter((p) => !next.includes(p));
          oldValues.permissions = before;
          newValues.permissions = next;
          newValues.added = added;
          newValues.removed = removed;
        }
      }
      if (sets.length === 0 && added.length === 0 && removed.length === 0) return;

      if (removed.length > 0) {
        await client.query('DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = ANY($2::text[])', [id, removed]);
      }
      if (added.length > 0) {
        await client.query(
          'INSERT INTO role_permissions(role_id, permission_code, granted_by) SELECT $1, unnest($2::text[]), $3',
          [id, added, actorId ?? null],
        );
      }
      // updated_at is the ETag: it moves on every change, also when only the grants changed.
      sets.push('updated_at = now()');
      await client.query(`UPDATE roles SET ${sets.join(', ')} WHERE id = $1`, params);
      await this.audit.record(
        { action: 'ROLE.UPDATE', entityType: 'roles', entityId: id, oldValues: { code: current.code, ...oldValues }, newValues },
        client,
      );
    });
    return this.findOne(id);
  }
}
