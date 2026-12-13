// File: backend/src/modules/auth/me.service.ts
// The signed-in user's own profile (GET/PATCH /auth/me).
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, effectiveWarehouseFlags } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import { DatabaseService } from '../../database/database.service';
import { MeDto, MyWarehouseDto, UpdateMeDto } from './dto/me.dto';

/** last_login_at is refreshed at most this often, so GET /auth/me stays a cheap read. */
export const LAST_LOGIN_TOUCH_INTERVAL = '5 minutes';
/** Sessions this instance already recorded (skips the insert on every later profile load). */
const SEEN_SESSIONS_MAX = 10_000;

interface ProfileRow {
  id: string;
  email: string;
  employee_code: string | null;
  full_name: string;
  full_name_th: string | null;
  phone: string | null;
  position: string | null;
  locale: 'th' | 'en';
  last_login_at: Date | null;
  role_id: string;
  role_code: string;
  role_name: string;
  role_name_th: string | null;
  department_id: string | null;
  department_code: string | null;
  department_name: string | null;
  department_name_th: string | null;
}

interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  branch_code: string;
  is_active: boolean;
}

const PROFILE_SQL = `
  SELECT u.id, u.email, u.employee_code, u.full_name, u.full_name_th, u.phone, u.position, u.locale, u.last_login_at,
         r.id AS role_id, r.code AS role_code, r.name AS role_name, r.name_th AS role_name_th,
         d.id AS department_id, d.code AS department_code, d.name AS department_name, d.name_th AS department_name_th
    FROM users u
    JOIN roles r ON r.id = u.role_id
    LEFT JOIN departments d ON d.id = u.department_id
   WHERE u.id = $1`;

@Injectable()
export class MeService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private readonly seenSessions = new Set<string>();

  /**
   * Sign-in history: the first profile load of a Supabase session stores it (auth_sessions) and writes
   * an AUTH.SIGN_IN audit entry with the request's IP and user agent, in one transaction. Token
   * refreshes keep the session id, so they are not counted again.
   */
  async recordSignIn(user: AuthUser): Promise<boolean> {
    const session = user.session;
    if (!session || this.seenSessions.has(session.id)) return false;
    const recorded = await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{ signed_in_at: Date }>(
        `INSERT INTO auth_sessions(session_id, user_id, auth_method, signed_in_at)
         VALUES ($1, $2, $3, LEAST(COALESCE(to_timestamp($4::double precision), now()), now()))
         ON CONFLICT (session_id) DO NOTHING
         RETURNING signed_in_at`,
        [session.id, user.id, session.method, session.authenticatedAt],
      );
      if (!rows[0]) return false;
      await client.query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id]);
      await this.audit.record(
        {
          action: 'AUTH.SIGN_IN',
          entityType: 'users',
          entityId: user.id,
          newValues: { sessionId: session.id, method: session.method, signedInAt: rows[0].signed_in_at },
        },
        client,
      );
      return true;
    });
    if (this.seenSessions.size >= SEEN_SESSIONS_MAX) this.seenSessions.delete(this.seenSessions.values().next().value!);
    this.seenSessions.add(session.id);
    return recorded;
  }

  async getProfile(user: AuthUser): Promise<MeDto> {
    await this.recordSignIn(user);
    // Cheap conditional write: only when the last stamp is older than the interval.
    await this.db.query(
      `UPDATE users SET last_login_at = now()
        WHERE id = $1 AND (last_login_at IS NULL OR last_login_at < now() - $2::interval)`,
      [user.id, LAST_LOGIN_TOUCH_INTERVAL],
    );
    const { rows } = await this.db.query<ProfileRow>(PROFILE_SQL, [user.id]);
    const row = rows[0];
    if (!row) throw new AppException('USER_NOT_PROVISIONED');
    return {
      id: row.id,
      email: row.email,
      employeeCode: row.employee_code,
      fullName: row.full_name,
      fullNameTh: row.full_name_th,
      phone: row.phone,
      position: row.position,
      locale: row.locale,
      role: { id: row.role_id, code: row.role_code, name: row.role_name, nameTh: row.role_name_th },
      department: row.department_id
        ? { id: row.department_id, code: row.department_code!, name: row.department_name!, nameTh: row.department_name_th }
        : null,
      permissions: [...user.permissions].sort(),
      warehouseScope: user.warehouseScope,
      warehouses: await this.myWarehouses(user),
      lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    };
  }

  /** Active warehouses the user can see, with the effective flags after the role's warehouse scope. */
  async myWarehouses(user: AuthUser): Promise<MyWarehouseDto[]> {
    const unrestricted = user.warehouseScope === 'ALL' || user.warehouseScope === 'VIEW_ALL';
    const ids = [...user.warehouseAccess.keys()];
    if (!unrestricted && ids.length === 0) return [];
    const { rows } = await this.db.query<WarehouseRow>(
      `SELECT id, code, name, name_th, branch_code, is_active
         FROM warehouses
        WHERE is_active AND ($1::boolean OR id = ANY($2::uuid[]))
        ORDER BY code`,
      [unrestricted, ids],
    );
    return rows
      .map((w) => ({ w, flags: effectiveWarehouseFlags(user, w.id) }))
      .filter(({ flags }) => flags.canView)
      .map(({ w, flags }) => ({
        id: w.id,
        code: w.code,
        name: w.name,
        nameTh: w.name_th,
        branchCode: w.branch_code,
        isActive: w.is_active,
        canView: flags.canView,
        canOperate: flags.canView && flags.canOperate,
        canAdjust: flags.canView && flags.canAdjust,
        isCustodian: flags.isCustodian,
      }));
  }

  /** Users may change only their own locale and phone; everything else is managed by administrators. */
  async updateProfile(user: AuthUser, dto: UpdateMeDto): Promise<MeDto> {
    const changes: Record<string, unknown> = {};
    if (dto.locale !== undefined) changes.locale = dto.locale;
    if (dto.phone !== undefined) changes.phone = dto.phone === null || dto.phone.trim() === '' ? null : dto.phone.trim();
    if (Object.keys(changes).length > 0) {
      await this.db.withTransaction(async (client) => {
        const { rows } = await client.query<{ locale: string; phone: string | null }>(
          `SELECT locale, phone FROM users WHERE id = $1 FOR UPDATE`,
          [user.id],
        );
        const before = rows[0];
        if (!before) throw new AppException('USER_NOT_PROVISIONED');
        await client.query(
          `UPDATE users
              SET locale = COALESCE($2, locale),
                  phone = CASE WHEN $3::boolean THEN $4 ELSE phone END,
                  updated_by = $1
            WHERE id = $1`,
          [user.id, changes.locale ?? null, 'phone' in changes, changes.phone ?? null],
        );
        const oldValues: Record<string, unknown> = {};
        for (const key of Object.keys(changes)) oldValues[key] = before[key as keyof typeof before];
        await this.audit.record(
          { action: 'USER.SELF_UPDATE', entityType: 'users', entityId: user.id, oldValues, newValues: changes },
          client,
        );
      });
    }
    return this.getProfile(user);
  }
}
