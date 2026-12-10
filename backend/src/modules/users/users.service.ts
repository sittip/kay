// File: backend/src/modules/users/users.service.ts
import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { toPage, Page } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { SUPER_ADMIN_LOCK_KEY } from '../../database/bootstrap/bootstrap';
import { DatabaseService, TxClient } from '../../database/database.service';
import { SupabaseAdminClient } from '../auth/supabase-admin.client';
import {
  CreateUserDto,
  CreateUserResultDto,
  InviteResultDto,
  ListUsersQueryDto,
  ReplaceWarehouseAccessDto,
  UpdateUserDto,
  UserDetailDto,
  UserDto,
  WarehouseAccessDto,
} from './dto/user.dto';

interface UserRow {
  id: string;
  auth_user_id: string | null;
  employee_code: string | null;
  email: string | null;
  full_name: string;
  full_name_th: string | null;
  phone: string | null;
  position: string | null;
  locale: 'th' | 'en';
  is_active: boolean;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: string;
  role_id: string;
  role_code: string;
  role_name: string;
  role_name_th: string | null;
  department_id: string | null;
  department_code: string | null;
  department_name: string | null;
  department_name_th: string | null;
}

const USER_SELECT = `
  SELECT u.id, u.auth_user_id, u.employee_code, u.email, u.full_name, u.full_name_th, u.phone, u.position,
         u.locale, u.is_active, u.last_login_at, u.created_at, u.updated_at, ${versionSql('u.updated_at')} AS version,
         r.id AS role_id, r.code AS role_code, r.name AS role_name, r.name_th AS role_name_th,
         d.id AS department_id, d.code AS department_code, d.name AS department_name, d.name_th AS department_name_th
    FROM users u
    JOIN roles r ON r.id = u.role_id
    LEFT JOIN departments d ON d.id = u.department_id`;

const SORTABLE: Readonly<Record<string, string>> = {
  fullName: 'u.full_name',
  fullNameTh: 'COALESCE(u.full_name_th, u.full_name)',
  email: 'u.email',
  employeeCode: 'u.employee_code',
  role: 'r.code',
  department: 'd.code',
  lastLoginAt: 'u.last_login_at',
  createdAt: 'u.created_at',
};

/** API field -> users column, for the fields PATCH /users/:id may change. */
const UPDATABLE: ReadonlyArray<[keyof UpdateUserDto, keyof UserRow & string]> = [
  ['employeeCode', 'employee_code'],
  ['email', 'email'],
  ['fullName', 'full_name'],
  ['fullNameTh', 'full_name_th'],
  ['phone', 'phone'],
  ['position', 'position'],
  ['roleId', 'role_id'],
  ['departmentId', 'department_id'],
  ['locale', 'locale'],
  ['isActive', 'is_active'],
];

const SUPER_ADMIN = 'SUPER_ADMIN';

export function toUserDto(row: UserRow): UserDto {
  return {
    id: row.id,
    employeeCode: row.employee_code,
    email: row.email,
    fullName: row.full_name,
    fullNameTh: row.full_name_th,
    phone: row.phone,
    position: row.position,
    locale: row.locale,
    isActive: row.is_active,
    isLinked: row.auth_user_id !== null,
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    role: { id: row.role_id, code: row.role_code, name: row.role_name, nameTh: row.role_name_th },
    department: row.department_id
      ? { id: row.department_id, code: row.department_code!, name: row.department_name!, nameTh: row.department_name_th }
      : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  };
}

function fieldError(field: string, message: string): AppException {
  return new AppException('VALIDATION_ERROR', { details: [{ field, messages: [message] }] });
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly supabase: SupabaseAdminClient,
  ) {}

  async list(query: ListUsersQueryDto): Promise<Page<UserDto>> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (query.search?.trim()) {
      add((p) => `(u.full_name ILIKE ${p} OR u.full_name_th ILIKE ${p} OR u.email ILIKE ${p} OR u.employee_code ILIKE ${p})`, likePattern(query.search));
    }
    if (query.roleId) add((p) => `u.role_id = ${p}`, query.roleId);
    if (query.departmentId) add((p) => `u.department_id = ${p}`, query.departmentId);
    if (query.isActive !== undefined) add((p) => `u.is_active = ${p}`, query.isActive);
    if (query.isLinked !== undefined) add((p) => `(u.auth_user_id IS NOT NULL) = ${p}`, query.isLinked);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy = buildOrderBy(query.sort, SORTABLE, 'fullName:asc', 'u.id ASC');
    const fromSql = `FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN departments d ON d.id = u.department_id ${whereSql}`;

    const [{ rows: countRows }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${fromSql}`, params),
      this.db.query<UserRow>(
        `${USER_SELECT} ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
    ]);
    return toPage(rows.map(toUserDto), countRows[0].total, query);
  }

  async findOne(id: string): Promise<UserDetailDto> {
    const { rows } = await this.db.query<UserRow>(`${USER_SELECT} WHERE u.id = $1`, [id]);
    if (!rows[0]) throw new AppException('NOT_FOUND', { details: { entity: 'user', id } });
    return { ...toUserDto(rows[0]), warehouseAccess: await this.getWarehouseAccess(id) };
  }

  async getWarehouseAccess(userId: string, client?: TxClient): Promise<WarehouseAccessDto[]> {
    const sql = `SELECT a.warehouse_id AS "warehouseId", w.code AS "warehouseCode", w.name AS "warehouseName",
              a.can_view AS "canView", a.can_operate AS "canOperate", a.can_adjust AS "canAdjust", a.is_custodian AS "isCustodian"
         FROM user_warehouse_access a JOIN warehouses w ON w.id = a.warehouse_id
        WHERE a.user_id = $1
        ORDER BY w.code`;
    const result = client ? await client.query<WarehouseAccessDto>(sql, [userId]) : await this.db.query<WarehouseAccessDto>(sql, [userId]);
    return result.rows;
  }

  async create(actor: AuthUser, dto: CreateUserDto): Promise<CreateUserResultDto> {
    if (dto.sendInvite && !dto.email) throw new AppException('EMAIL_REQUIRED');
    const id = await this.db.withTransaction(async (client) => {
      const role = await this.loadRole(client, dto.roleId, 'roleId');
      this.assertCanGrantRole(actor, role.code);
      if (dto.departmentId) await this.assertDepartment(client, dto.departmentId);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO users (employee_code, email, full_name, full_name_th, phone, position, role_id, department_id, locale, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
         RETURNING id`,
        [
          dto.employeeCode ?? null,
          dto.email ?? null,
          dto.fullName,
          dto.fullNameTh ?? null,
          dto.phone ?? null,
          dto.position ?? null,
          dto.roleId,
          dto.departmentId ?? null,
          dto.locale ?? 'th',
          actor.id,
        ],
      );
      const { sendInvite: _ignored, ...values } = dto;
      await this.audit.record(
        { action: 'USER.CREATE', entityType: 'users', entityId: rows[0].id, newValues: { ...values, roleCode: role.code } },
        client,
      );
      return rows[0].id;
    });

    let invite: InviteResultDto = { status: 'NOT_REQUESTED' };
    if (dto.sendInvite) {
      // The user exists either way; a failed invitation can be retried with POST /users/:id/invite.
      try {
        await this.invite(actor, id);
        invite = { status: 'SENT' };
      } catch (err) {
        const code = err instanceof AppException ? err.code : 'INTERNAL_ERROR';
        this.logger.warn(`Invitation for new user ${id} failed: ${code}`);
        invite = { status: 'FAILED', errorCode: code };
      }
    }
    return { user: await this.findOne(id), invite };
  }

  async update(actor: AuthUser, id: string, dto: UpdateUserDto, ifMatch?: string): Promise<UserDetailDto> {
    await this.db.withTransaction(async (client) => {
      const current = await this.lockUser(client, id);
      assertVersion(ifMatch, current.version);
      this.assertCanManageTarget(actor, current);

      const changes: Array<[keyof UpdateUserDto, string, unknown, unknown]> = [];
      for (const [field, column] of UPDATABLE) {
        const next = dto[field];
        if (next === undefined) continue;
        const before = current[column];
        if (next === before) continue;
        changes.push([field, column, before, next]);
      }
      if (changes.length === 0) return;
      const changed = new Set(changes.map(([f]) => f));

      if (actor.id === id && (changed.has('roleId') || changed.has('isActive'))) {
        throw new AppException('CANNOT_MODIFY_SELF');
      }
      if (changed.has('email') && current.auth_user_id !== null) {
        throw new AppException('EMAIL_LINKED');
      }
      if (changed.has('fullName') && dto.fullName === null) throw fieldError('fullName', 'fullName must not be empty');

      let newRoleCode = current.role_code;
      if (changed.has('roleId')) {
        const role = await this.loadRole(client, dto.roleId!, 'roleId');
        this.assertCanGrantRole(actor, role.code);
        newRoleCode = role.code;
      }
      if (changed.has('departmentId') && dto.departmentId) await this.assertDepartment(client, dto.departmentId);

      const losesSuperAdmin =
        current.role_code === SUPER_ADMIN && current.is_active && (newRoleCode !== SUPER_ADMIN || dto.isActive === false);
      if (losesSuperAdmin) await this.assertNotLastSuperAdmin(client, id);

      const sets = changes.map(([, column], i) => `${column} = $${i + 2}`);
      await client.query(
        `UPDATE users SET ${sets.join(', ')}, updated_by = $${changes.length + 2} WHERE id = $1`,
        [id, ...changes.map(([, , , next]) => next), actor.id],
      );

      const oldValues: Record<string, unknown> = {};
      const newValues: Record<string, unknown> = {};
      for (const [field, , before, next] of changes) {
        oldValues[field] = before;
        newValues[field] = next;
      }
      if (changed.has('roleId')) {
        oldValues.roleCode = current.role_code;
        newValues.roleCode = newRoleCode;
      }
      const action = changed.has('isActive') ? (dto.isActive ? 'USER.ACTIVATE' : 'USER.DEACTIVATE') : 'USER.UPDATE';
      await this.audit.record({ action, entityType: 'users', entityId: id, oldValues, newValues }, client);
    });
    return this.findOne(id);
  }

  async replaceWarehouseAccess(actor: AuthUser, id: string, dto: ReplaceWarehouseAccessDto, ifMatch?: string): Promise<WarehouseAccessDto[]> {
    dto.items.forEach((item, i) => {
      if (item.canAdjust && !item.canOperate) {
        throw fieldError(`items.${i}.canAdjust`, 'canAdjust requires canOperate');
      }
    });
    return this.db.withTransaction(async (client) => {
      const current = await this.lockUser(client, id);
      assertVersion(ifMatch, current.version);
      this.assertCanManageTarget(actor, current);

      const ids = dto.items.map((i) => i.warehouseId);
      if (ids.length > 0) {
        const { rows } = await client.query<{ id: string }>(`SELECT id FROM warehouses WHERE id = ANY($1::uuid[])`, [ids]);
        const found = new Set(rows.map((r) => r.id));
        const missing = ids.filter((w) => !found.has(w));
        if (missing.length > 0) {
          throw new AppException('VALIDATION_ERROR', {
            details: [{ field: 'items', messages: [`unknown warehouse: ${missing.join(', ')}`] }],
          });
        }
      }

      const before = await this.getWarehouseAccess(id, client);
      await client.query(`DELETE FROM user_warehouse_access WHERE user_id = $1`, [id]);
      if (dto.items.length > 0) {
        await client.query(
          `INSERT INTO user_warehouse_access (user_id, warehouse_id, can_view, can_operate, can_adjust, is_custodian, created_by)
           SELECT $1, t.warehouse_id, true, t.can_operate, t.can_adjust, t.is_custodian, $2
             FROM unnest($3::uuid[], $4::boolean[], $5::boolean[], $6::boolean[])
                  AS t(warehouse_id, can_operate, can_adjust, is_custodian)`,
          [
            id,
            actor.id,
            ids,
            dto.items.map((i) => i.canOperate ?? false),
            dto.items.map((i) => i.canAdjust ?? false),
            dto.items.map((i) => i.isCustodian ?? false),
          ],
        );
      }
      // Bump the user's version so a stale editor of this user gets 412.
      await client.query(`UPDATE users SET updated_by = $2 WHERE id = $1`, [id, actor.id]);
      const after = await this.getWarehouseAccess(id, client);
      await this.audit.record(
        { action: 'USER.WAREHOUSE_ACCESS', entityType: 'users', entityId: id, oldValues: before, newValues: after },
        client,
      );
      return after;
    });
  }

  /** Sends (or re-sends) the Supabase invitation and links the returned auth account. */
  async invite(actor: AuthUser, id: string): Promise<UserDetailDto> {
    const { rows } = await this.db.query<UserRow>(`${USER_SELECT} WHERE u.id = $1`, [id]);
    const user = rows[0];
    if (!user) throw new AppException('NOT_FOUND', { details: { entity: 'user', id } });
    this.assertCanManageTarget(actor, user);
    if (!user.email) throw new AppException('EMAIL_REQUIRED');
    if (user.auth_user_id) throw new AppException('ALREADY_LINKED');
    if (!user.is_active) throw new AppException('INVALID_STATE', { details: { reason: 'USER_INACTIVE' } });

    const { authUserId } = await this.supabase.inviteUserByEmail(user.email, { full_name: user.full_name });
    await this.db.withTransaction(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE users SET auth_user_id = $2, updated_by = $3 WHERE id = $1 AND auth_user_id IS NULL`,
        [id, authUserId, actor.id],
      );
      await this.audit.record(
        { action: 'USER.INVITE', entityType: 'users', entityId: id, newValues: { email: user.email, authUserId, linked: rowCount === 1 } },
        client,
      );
    });
    return this.findOne(id);
  }

  private async lockUser(client: TxClient, id: string): Promise<UserRow> {
    const { rows } = await client.query<UserRow>(`${USER_SELECT} WHERE u.id = $1 FOR UPDATE OF u`, [id]);
    if (!rows[0]) throw new AppException('NOT_FOUND', { details: { entity: 'user', id } });
    return rows[0];
  }

  private async loadRole(client: TxClient, roleId: string, field: string): Promise<{ id: string; code: string }> {
    const { rows } = await client.query<{ id: string; code: string }>(`SELECT id, code FROM roles WHERE id = $1`, [roleId]);
    if (!rows[0]) throw fieldError(field, 'role does not exist');
    return rows[0];
  }

  private async assertDepartment(client: TxClient, departmentId: string): Promise<void> {
    const { rows } = await client.query<{ is_active: boolean }>(`SELECT is_active FROM departments WHERE id = $1`, [departmentId]);
    if (!rows[0]) throw fieldError('departmentId', 'department does not exist');
    if (!rows[0].is_active) throw fieldError('departmentId', 'department is inactive');
  }

  /** Only a Super Admin may grant the Super Admin role. */
  private assertCanGrantRole(actor: AuthUser, roleCode: string): void {
    if (roleCode === SUPER_ADMIN && actor.roleCode !== SUPER_ADMIN) {
      throw new AppException('FORBIDDEN', { details: { reason: 'SUPER_ADMIN_REQUIRED' } });
    }
  }

  /** Only a Super Admin may change a Super Admin account. */
  private assertCanManageTarget(actor: AuthUser, target: Pick<UserRow, 'role_code'>): void {
    if (target.role_code === SUPER_ADMIN && actor.roleCode !== SUPER_ADMIN) {
      throw new AppException('FORBIDDEN', { details: { reason: 'SUPER_ADMIN_REQUIRED' } });
    }
  }

  /** Serialised with every other change to the Super Admin set, so two admins cannot demote each other at once. */
  private async assertNotLastSuperAdmin(client: TxClient, excludingUserId: string): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [SUPER_ADMIN_LOCK_KEY]);
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.code = $1 AND u.is_active AND u.id <> $2`,
      [SUPER_ADMIN, excludingUserId],
    );
    if (rows[0].n === 0) throw new AppException('LAST_SUPER_ADMIN');
  }
}
