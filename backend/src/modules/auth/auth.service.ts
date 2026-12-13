// File: backend/src/modules/auth/auth.service.ts
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, WarehouseAccessFlags } from '../../common/auth/auth-user';
import type { WarehouseScope } from '../../common/authz/permissions';
import { AppException } from '../../common/errors/app-exception';
import type { Locale } from '../../common/i18n/locale';
import type { EnvironmentVariables } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import { TokenVerifier } from './token-verifier';

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');

interface PrincipalRow {
  id: string;
  auth_user_id: string;
  email: string;
  full_name: string;
  full_name_th: string | null;
  locale: Locale;
  is_active: boolean;
  role_id: string;
  role_code: string;
  permissions: string[];
  warehouse_scope: WarehouseScope;
  department_id: string | null;
  warehouse_access: Array<{ warehouseId: string } & WarehouseAccessFlags>;
}

const PRINCIPAL_SQL = `
  SELECT u.id, u.auth_user_id, u.email, u.full_name, u.full_name_th, u.locale, u.is_active,
         u.role_id, r.code AS role_code, r.warehouse_scope, u.department_id,
         ARRAY(SELECT rp.permission_code FROM role_permissions rp WHERE rp.role_id = r.id) AS permissions,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'warehouseId', a.warehouse_id,
                    'canView', a.can_view,
                    'canOperate', a.can_operate AND w.is_active,
                    'canAdjust', a.can_adjust AND w.is_active,
                    'isCustodian', a.is_custodian))
             FROM user_warehouse_access a JOIN warehouses w ON w.id = a.warehouse_id
            WHERE a.user_id = u.id), '[]'::json) AS warehouse_access
    FROM users u JOIN roles r ON r.id = u.role_id
   WHERE u.auth_user_id = $1`;

export function toAuthUser(row: PrincipalRow): AuthUser {
  return {
    id: row.id,
    authUserId: row.auth_user_id,
    email: row.email,
    fullName: row.full_name,
    fullNameTh: row.full_name_th,
    locale: row.locale,
    roleId: row.role_id,
    roleCode: row.role_code,
    departmentId: row.department_id,
    permissions: new Set(row.permissions),
    warehouseScope: row.warehouse_scope,
    warehouseAccess: new Map(
      row.warehouse_access.map((a) => [
        a.warehouseId,
        { canView: a.canView, canOperate: a.canOperate, canAdjust: a.canAdjust, isCustodian: a.isCustodian },
      ]),
    ),
  };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {
    if (!verifier.isConfigured()) {
      this.logger.warn('Supabase JWT verification is not configured (SUPABASE_URL / SUPABASE_JWT_SECRET): every request will be rejected');
    }
  }

  /** Bearer token -> active, provisioned AuthUser. Loaded fresh on every request so role/access changes apply immediately. */
  async authenticate(token: string): Promise<AuthUser> {
    const verified = await this.verifier.verify(token);
    let row = await this.loadPrincipal(verified.sub);
    if (!row && verified.email && this.config.get('AUTH_LINK_BY_EMAIL', { infer: true })) {
      await this.linkByEmail(verified.sub, verified.email);
      row = await this.loadPrincipal(verified.sub);
    }
    if (!row) throw new AppException('USER_NOT_PROVISIONED');
    if (!row.is_active) throw new AppException('USER_INACTIVE');
    const user = toAuthUser(row);
    user.session = verified.sessionId
      ? { id: verified.sessionId, method: verified.authMethod, authenticatedAt: verified.authenticatedAt }
      : null;
    return user;
  }

  private async loadPrincipal(authUserId: string): Promise<PrincipalRow | undefined> {
    const { rows } = await this.db.query<PrincipalRow>(PRINCIPAL_SQL, [authUserId]);
    return rows[0];
  }

  /**
   * First sign-in: attach the Supabase account to the pre-provisioned users row with the same e-mail.
   * Only rows not linked yet are eligible, so an existing link can never be taken over.
   */
  private async linkByEmail(authUserId: string, email: string): Promise<void> {
    await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string; email: string }>(
        `UPDATE users SET auth_user_id = $1 WHERE email = $2 AND auth_user_id IS NULL RETURNING id, email`,
        [authUserId, email],
      );
      if (rows[0]) {
        await this.audit.record(
          {
            action: 'AUTH.LINK',
            entityType: 'users',
            entityId: rows[0].id,
            actorId: rows[0].id,
            actorEmail: rows[0].email,
            newValues: { authUserId, email },
          },
          client,
        );
        this.logger.log(`Linked Supabase account to user ${rows[0].id}`);
      }
    });
  }
}
