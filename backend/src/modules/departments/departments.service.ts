// File: backend/src/modules/departments/departments.service.ts
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { applyChanges, auditValues, collectChanges, hasChange } from '../../common/crud/changes';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, fieldError, notFound } from '../master-data/shared';
import { CreateDepartmentDto, DepartmentDto, ListDepartmentsQueryDto, UpdateDepartmentDto } from './dto/department.dto';

interface DepartmentRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  parent_id: string | null;
  parent_code: string | null;
  cost_center: string | null;
  is_active: boolean;
  user_count: number;
  created_at: Date;
  updated_at: Date;
  version: string;
}

const SELECT = `
  SELECT d.id, d.code::text AS code, d.name, d.name_th, d.parent_id, p.code::text AS parent_code, d.cost_center, d.is_active,
         (SELECT count(*)::int FROM users u WHERE u.department_id = d.id AND u.is_active) AS user_count,
         d.created_at, d.updated_at, ${versionSql('d.updated_at')} AS version
    FROM departments d
    LEFT JOIN departments p ON p.id = d.parent_id`;

const UPDATABLE = [
  ['code', 'code'],
  ['name', 'name'],
  ['nameTh', 'name_th'],
  ['parentId', 'parent_id'],
  ['costCenter', 'cost_center'],
] as const;

function toDto(r: DepartmentRow): DepartmentDto {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    nameTh: r.name_th,
    parentId: r.parent_id,
    parentCode: r.parent_code,
    costCenter: r.cost_center,
    isActive: r.is_active,
    userCount: r.user_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

@Injectable()
export class DepartmentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListDepartmentsQueryDto): Promise<DepartmentDto[]> {
    const search = query.search?.trim() ? likePattern(query.search) : null;
    const { rows } = await this.db.query<DepartmentRow>(
      `${SELECT}
        WHERE ($1::boolean OR d.is_active)
          AND ($2::text IS NULL OR d.code ILIKE $2 OR d.name ILIKE $2 OR d.name_th ILIKE $2)
        ORDER BY d.code`,
      [query.includeInactive ?? false, search],
    );
    return rows.map(toDto);
  }

  async findOne(id: string, client?: TxClient): Promise<DepartmentDto> {
    const sql = `${SELECT} WHERE d.id = $1`;
    const { rows } = client ? await client.query<DepartmentRow>(sql, [id]) : await this.db.query<DepartmentRow>(sql, [id]);
    if (!rows[0]) throw notFound('department', id);
    return toDto(rows[0]);
  }

  async create(actor: AuthUser, dto: CreateDepartmentDto): Promise<DepartmentDto> {
    return this.db.withTransaction(async (client) => {
      if (dto.parentId) await assertActiveRef(client, 'departments', dto.parentId, 'parentId');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO departments (code, name, name_th, parent_id, cost_center) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [dto.code, dto.name, dto.nameTh ?? null, dto.parentId ?? null, dto.costCenter ?? null],
      );
      const id = rows[0].id;
      await this.audit.record({ action: 'DEPARTMENT.CREATE', entityType: 'departments', entityId: id, newValues: dto, actorId: actor.id }, client);
      return this.findOne(id, client);
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateDepartmentDto, ifMatch?: string): Promise<DepartmentDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (dto.name === null) throw fieldError('name', 'name must not be empty');
      if (dto.code === null) throw fieldError('code', 'code must not be empty');
      const changes = collectChanges(dto, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length === 0) return toDto(current);
      if (hasChange(changes, 'parentId') && dto.parentId) {
        if (dto.parentId === id) throw new AppException('DEPARTMENT_CYCLE');
        await assertActiveRef(client, 'departments', dto.parentId, 'parentId');
      }
      await applyChanges(client, 'departments', id, changes);
      await this.audit.record(
        { action: 'DEPARTMENT.UPDATE', entityType: 'departments', entityId: id, ...auditValues(changes), actorId: actor.id },
        client,
      );
      return this.findOne(id, client);
    });
  }

  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<DepartmentDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return toDto(current);
      if (isActive) {
        if (current.parent_id) await assertActiveRef(client, 'departments', current.parent_id, 'parentId');
      } else {
        const { rows } = await client.query<{ children: number; users: number }>(
          `SELECT (SELECT count(*)::int FROM departments WHERE parent_id = $1 AND is_active) AS children,
                  (SELECT count(*)::int FROM users WHERE department_id = $1 AND is_active) AS users`,
          [id],
        );
        if (rows[0].children > 0) throw new AppException('IN_USE', { details: { reason: 'ACTIVE_CHILDREN', count: rows[0].children } });
        if (rows[0].users > 0) throw new AppException('IN_USE', { details: { reason: 'ACTIVE_USERS', count: rows[0].users } });
      }
      await client.query(`UPDATE departments SET is_active = $2 WHERE id = $1`, [id, isActive]);
      await this.audit.record(
        {
          action: isActive ? 'DEPARTMENT.ACTIVATE' : 'DEPARTMENT.DEACTIVATE',
          entityType: 'departments',
          entityId: id,
          oldValues: { isActive: current.is_active },
          newValues: { isActive },
          actorId: actor.id,
        },
        client,
      );
      return this.findOne(id, client);
    });
  }

  private async lock(client: TxClient, id: string): Promise<DepartmentRow> {
    const { rows } = await client.query<DepartmentRow>(`${SELECT} WHERE d.id = $1 FOR UPDATE OF d`, [id]);
    if (!rows[0]) throw notFound('department', id);
    return rows[0];
  }
}
