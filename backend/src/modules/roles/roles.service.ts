// File: backend/src/modules/roles/roles.service.ts
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { isRoleCode, PERMISSIONS, ROLE_WAREHOUSE_SCOPE } from '../../common/authz/permissions';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { DatabaseService } from '../../database/database.service';
import { PermissionInfoDto, RoleDto, UpdateRoleDto } from './dto/role.dto';

interface RoleRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  description: string | null;
  permissions: string[];
  is_system: boolean;
  user_count: number;
  updated_at: Date;
  version: string;
}

const ROLE_SELECT = `
  SELECT r.id, r.code, r.name, r.name_th, r.description, r.permissions, r.is_system, r.updated_at,
         ${versionSql('r.updated_at')} AS version,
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
    permissions: row.permissions,
    isSystem: row.is_system,
    userCount: row.user_count,
    warehouseScope: isRoleCode(row.code) ? ROLE_WAREHOUSE_SCOPE[row.code] : null,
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

  permissionCatalog(): PermissionInfoDto[] {
    return PERMISSIONS.map((code) => ({ code, group: code.split('.')[0] }));
  }

  async update(id: string, dto: UpdateRoleDto, ifMatch?: string): Promise<RoleDto> {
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
      if (dto.permissions !== undefined) {
        const next = canonicalOrder(dto.permissions);
        const before = canonicalOrder(current.permissions);
        if (next.join(',') !== before.join(',')) {
          if (current.code === 'SUPER_ADMIN') throw new AppException('SUPER_ADMIN_PERMISSIONS_LOCKED');
          params.push(JSON.stringify(next));
          sets.push(`permissions = $${params.length}::jsonb`);
          oldValues.permissions = before;
          newValues.permissions = next;
          newValues.added = next.filter((p) => !before.includes(p));
          newValues.removed = before.filter((p) => !next.includes(p));
        }
      }
      if (sets.length === 0) return;
      await client.query(`UPDATE roles SET ${sets.join(', ')} WHERE id = $1`, params);
      await this.audit.record(
        { action: 'ROLE.UPDATE', entityType: 'roles', entityId: id, oldValues: { code: current.code, ...oldValues }, newValues },
        client,
      );
    });
    return this.findOne(id);
  }
}
