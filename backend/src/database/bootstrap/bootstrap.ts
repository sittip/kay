// File: backend/src/database/bootstrap/bootstrap.ts
// System data required in EVERY environment (production included). Idempotent.
//   * the 7 system roles (inserted once; existing roles keep administrator customisations,
//     except SUPER_ADMIN which always holds the full permission catalogue — lock-out protection)
//   * default system settings (inserted once; never overwritten)
//   * optionally the first Super Admin (only while no active Super Admin exists)
import type { TxClient } from '../database.service';
import { PERMISSIONS, ROLE_WAREHOUSE_SCOPE } from '../../common/authz/permissions';
import { permissionsOf, ROLES } from '../seeds/data/roles';
import { SETTINGS } from '../seeds/data/settings';

/**
 * Advisory-lock key serialising every change to the set of active Super Admins
 * (bootstrap, role changes, deactivation) so the last one can never be removed concurrently.
 */
export const SUPER_ADMIN_LOCK_KEY = 'iams.super-admin-set';

export interface BootstrapAdmin {
  email: string;
  fullName: string;
}

export interface BootstrapResult {
  rolesInserted: string[];
  settingsInserted: string[];
  admin: 'created' | 'promoted' | 'exists' | 'skipped';
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Upserts the permission catalogue (permissions table) from the API's PERMISSIONS list, so codes
 * introduced by a new API version exist before roles reference them. Codes are never deleted here.
 */
export async function ensurePermissionCatalogue(client: TxClient): Promise<string[]> {
  const { rows } = await client.query<{ code: string }>(
    `INSERT INTO permissions(code, module)
     SELECT c, split_part(c, '.', 1) FROM unnest($1::text[]) AS c
     ON CONFLICT (code) DO NOTHING
     RETURNING code`,
    [[...PERMISSIONS]],
  );
  return rows.map((r) => r.code);
}

export async function ensureSystemRoles(client: TxClient): Promise<string[]> {
  await ensurePermissionCatalogue(client);
  const inserted: string[] = [];
  for (const r of ROLES) {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO roles(code, name, name_th, description, warehouse_scope, is_system)
       VALUES ($1, $2, $3, $4, $5::warehouse_scope, true)
       ON CONFLICT (code) DO NOTHING
       RETURNING id`,
      [r.code, r.name, r.nameTh, r.description, ROLE_WAREHOUSE_SCOPE[r.code]],
    );
    if (rows[0]) {
      // Default grants only for a newly created role: existing roles keep administrator customisations.
      await client.query(
        `INSERT INTO role_permissions(role_id, permission_code) SELECT $1, unnest($2::text[])`,
        [rows[0].id, [...permissionsOf(r.code)]],
      );
      inserted.push(r.code);
    }
  }
  // Lock-out protection: SUPER_ADMIN always holds the full catalogue.
  await client.query(
    `INSERT INTO role_permissions(role_id, permission_code)
     SELECT r.id, p.code FROM roles r CROSS JOIN permissions p
      WHERE r.code = 'SUPER_ADMIN'
     ON CONFLICT DO NOTHING`,
  );
  await client.query(`UPDATE roles SET is_system = true, warehouse_scope = 'ALL' WHERE code = 'SUPER_ADMIN' AND (NOT is_system OR warehouse_scope <> 'ALL')`);
  return inserted;
}

export async function ensureDefaultSettings(client: TxClient): Promise<string[]> {
  const inserted: string[] = [];
  for (const s of SETTINGS) {
    const { rowCount } = await client.query(
      `INSERT INTO system_settings(key, value, value_type, description, is_public)
       VALUES ($1, $2::jsonb, $3, $4, $5)
       ON CONFLICT (key) DO NOTHING`,
      [s.key, JSON.stringify(s.value), s.valueType, s.description, s.isPublic],
    );
    if (rowCount) inserted.push(s.key);
  }
  return inserted;
}

/**
 * Creates (or promotes) the first Super Admin when none is active. The account is linked to
 * Supabase Auth on first login with the same e-mail address.
 */
export async function ensureBootstrapAdmin(client: TxClient, admin: BootstrapAdmin): Promise<BootstrapResult['admin']> {
  const email = admin.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new Error(`Invalid bootstrap admin e-mail: ${admin.email}`);
  if (!admin.fullName.trim()) throw new Error('Bootstrap admin full name is required');

  // Serialise concurrent bootstraps (e.g. several containers starting at once).
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [SUPER_ADMIN_LOCK_KEY]);
  const { rows: active } = await client.query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN' AND u.is_active LIMIT 1`,
  );
  if (active.length > 0) return 'exists';

  const { rows } = await client.query<{ inserted: boolean }>(
    `INSERT INTO users(email, full_name, role_id, is_active)
     VALUES ($1, $2, (SELECT id FROM roles WHERE code = 'SUPER_ADMIN'), true)
     ON CONFLICT (email) DO UPDATE
       SET role_id = EXCLUDED.role_id, is_active = true
     RETURNING (xmax = 0) AS inserted`,
    [email, admin.fullName.trim()],
  );
  const result = rows[0].inserted ? 'created' : 'promoted';
  await client.query(
    `INSERT INTO audit_logs(action, entity_type, entity_id, new_values, request_id)
     SELECT 'SYSTEM.BOOTSTRAP_ADMIN', 'users', id, jsonb_build_object('email', email, 'result', $2::text), 'bootstrap'
       FROM users WHERE email = $1`,
    [email, result],
  );
  return result;
}

export async function runBootstrap(client: TxClient, admin?: BootstrapAdmin): Promise<BootstrapResult> {
  const rolesInserted = await ensureSystemRoles(client);
  const settingsInserted = await ensureDefaultSettings(client);
  const adminResult = admin ? await ensureBootstrapAdmin(client, admin) : 'skipped';
  return { rolesInserted, settingsInserted, admin: adminResult };
}
