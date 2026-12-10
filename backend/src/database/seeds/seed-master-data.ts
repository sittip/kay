// File: backend/src/database/seeds/seed-master-data.ts
// Idempotent upserts for reference data. Natural keys (code/sku/email) identify rows,
// so the seed can run any number of times and also refreshes names/descriptions.
import type { TxClient } from '../database.service';
import { buildLocationTree } from './locations';
import { CATEGORIES, DEPARTMENTS, SUPPLIERS, UNITS } from './data/master-data';
import { PRODUCTS } from './data/products';
import { permissionsOf, ROLES } from './data/roles';
import { SETTINGS } from './data/settings';
import { SEED_ADMIN_EMAIL, USERS } from './data/users';
import { WAREHOUSES } from './data/warehouses';

export type IdMap = Map<string, string>;

export interface MasterDataIds {
  roles: IdMap;
  departments: IdMap;
  units: IdMap;
  categories: IdMap;
  suppliers: IdMap;
  users: IdMap; // by email
  products: IdMap; // by sku
  warehouses: IdMap; // by code
  /** key: `${warehouseCode}|${fullCode}` */
  locations: IdMap;
  adminId: string;
}

async function upsertReturningId(client: TxClient, sql: string, params: unknown[]): Promise<string> {
  const { rows } = await client.query<{ id: string }>(sql, params);
  if (!rows[0]) throw new Error(`Upsert returned no row: ${sql.slice(0, 60)}`);
  return rows[0].id;
}

function requireId(map: IdMap, key: string, what: string): string {
  const id = map.get(key);
  if (!id) throw new Error(`Seed reference not found: ${what} "${key}"`);
  return id;
}

export const locationKey = (warehouseCode: string, fullCode: string): string => `${warehouseCode}|${fullCode}`;

export async function seedMasterData(client: TxClient): Promise<MasterDataIds> {
  const roles: IdMap = new Map();
  for (const r of ROLES) {
    roles.set(
      r.code,
      await upsertReturningId(
        client,
        `INSERT INTO roles(code, name, name_th, description, permissions, is_system)
         VALUES ($1, $2, $3, $4, $5::jsonb, true)
         ON CONFLICT (code) DO UPDATE
           SET name = EXCLUDED.name, name_th = EXCLUDED.name_th, description = EXCLUDED.description,
               permissions = EXCLUDED.permissions, is_system = true
         RETURNING id`,
        [r.code, r.name, r.nameTh, r.description, JSON.stringify(permissionsOf(r.code))],
      ),
    );
  }

  const departments: IdMap = new Map();
  for (const d of DEPARTMENTS) {
    departments.set(
      d.code,
      await upsertReturningId(
        client,
        `INSERT INTO departments(code, name, name_th, cost_center)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, name_th = EXCLUDED.name_th, cost_center = EXCLUDED.cost_center
         RETURNING id`,
        [d.code, d.name, d.nameTh, d.costCenter],
      ),
    );
  }

  const units: IdMap = new Map();
  for (const u of UNITS) {
    units.set(
      u.code,
      await upsertReturningId(
        client,
        `INSERT INTO units(code, name, name_th, allow_decimal)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, name_th = EXCLUDED.name_th, allow_decimal = EXCLUDED.allow_decimal
         RETURNING id`,
        [u.code, u.name, u.nameTh, u.allowDecimal],
      ),
    );
  }

  const categories: IdMap = new Map();
  for (const c of CATEGORIES) {
    const parentId = c.parentCode ? requireId(categories, c.parentCode, 'category') : null;
    categories.set(
      c.code,
      await upsertReturningId(
        client,
        `INSERT INTO categories(code, name, name_th, item_type, parent_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (code) DO UPDATE
           SET name = EXCLUDED.name, name_th = EXCLUDED.name_th, item_type = EXCLUDED.item_type, parent_id = EXCLUDED.parent_id
         RETURNING id`,
        [c.code, c.name, c.nameTh, c.itemType, parentId],
      ),
    );
  }

  // Users before suppliers/products so created_by can reference the admin.
  const users: IdMap = new Map();
  for (const u of USERS) {
    users.set(
      u.email,
      await upsertReturningId(
        client,
        `INSERT INTO users(employee_code, email, full_name, full_name_th, position, role_id, department_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (email) DO UPDATE
           SET employee_code = EXCLUDED.employee_code, full_name = EXCLUDED.full_name, full_name_th = EXCLUDED.full_name_th,
               position = EXCLUDED.position, role_id = EXCLUDED.role_id, department_id = EXCLUDED.department_id
         RETURNING id`,
        [
          u.employeeCode,
          u.email,
          u.fullName,
          u.fullNameTh,
          u.position,
          requireId(roles, u.roleCode, 'role'),
          requireId(departments, u.departmentCode, 'department'),
        ],
      ),
    );
  }
  const adminId = requireId(users, SEED_ADMIN_EMAIL, 'user');

  const suppliers: IdMap = new Map();
  for (const s of SUPPLIERS) {
    suppliers.set(
      s.code,
      await upsertReturningId(
        client,
        `INSERT INTO suppliers(code, name, tax_id, contact_name, phone, email, payment_terms, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
         ON CONFLICT (code) DO UPDATE
           SET name = EXCLUDED.name, tax_id = EXCLUDED.tax_id, contact_name = EXCLUDED.contact_name, phone = EXCLUDED.phone,
               email = EXCLUDED.email, payment_terms = EXCLUDED.payment_terms, updated_by = EXCLUDED.updated_by
         RETURNING id`,
        [s.code, s.name, s.taxId, s.contactName, s.phone, s.email, s.paymentTerms, adminId],
      ),
    );
  }

  const products: IdMap = new Map();
  for (const p of PRODUCTS) {
    // tracking_type / is_asset are not updated on conflict: they must not change once stock exists.
    products.set(
      p.sku,
      await upsertReturningId(
        client,
        `INSERT INTO products(sku, barcode, name, name_th, category_id, item_type, unit_id, tracking_type, is_asset,
                              brand, model, specifications, unit_price, min_stock, max_stock, warranty_months,
                              default_supplier_id, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, $18, $18)
         ON CONFLICT (sku) DO UPDATE
           SET barcode = EXCLUDED.barcode, name = EXCLUDED.name, name_th = EXCLUDED.name_th,
               category_id = EXCLUDED.category_id, item_type = EXCLUDED.item_type, unit_id = EXCLUDED.unit_id,
               brand = EXCLUDED.brand, model = EXCLUDED.model, specifications = EXCLUDED.specifications,
               unit_price = EXCLUDED.unit_price, min_stock = EXCLUDED.min_stock, max_stock = EXCLUDED.max_stock,
               warranty_months = EXCLUDED.warranty_months, default_supplier_id = EXCLUDED.default_supplier_id,
               updated_by = EXCLUDED.updated_by
         RETURNING id`,
        [
          p.sku,
          p.barcode ?? null,
          p.name,
          p.nameTh,
          requireId(categories, p.categoryCode, 'category'),
          p.itemType,
          requireId(units, p.unitCode, 'unit'),
          p.trackingType,
          p.isAsset,
          p.brand ?? null,
          p.model ?? null,
          JSON.stringify(p.specifications ?? {}),
          p.unitPrice,
          p.minStock,
          p.maxStock ?? null,
          p.warrantyMonths ?? null,
          p.defaultSupplierCode ? requireId(suppliers, p.defaultSupplierCode, 'supplier') : null,
          adminId,
        ],
      ),
    );
  }

  const warehouses: IdMap = new Map();
  const locations: IdMap = new Map();
  for (const w of WAREHOUSES) {
    const warehouseId = await upsertReturningId(
      client,
      `INSERT INTO warehouses(code, name, name_th, branch_code, branch_name, address, manager_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name, name_th = EXCLUDED.name_th, branch_code = EXCLUDED.branch_code,
             branch_name = EXCLUDED.branch_name, address = EXCLUDED.address, manager_id = EXCLUDED.manager_id,
             updated_by = EXCLUDED.updated_by
       RETURNING id`,
      [w.code, w.name, w.nameTh, w.branchCode, w.branchName, w.address, requireId(users, w.managerEmail, 'user'), adminId],
    );
    warehouses.set(w.code, warehouseId);

    for (const node of buildLocationTree(w.code, w.zones)) {
      const parentId = node.parentFullCode ? requireId(locations, locationKey(w.code, node.parentFullCode), 'location') : null;
      await client.query(
        `INSERT INTO warehouse_locations(warehouse_id, parent_id, level, code, full_code, name, qr_code,
                                         capacity, capacity_unit_id, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
         ON CONFLICT (warehouse_id, full_code) DO NOTHING`,
        [
          warehouseId,
          parentId,
          node.level,
          node.code,
          node.fullCode,
          node.name,
          node.qrCode,
          node.capacity,
          node.capacityUnitCode ? requireId(units, node.capacityUnitCode, 'unit') : null,
          node.sortOrder,
          adminId,
        ],
      );
      const { rows } = await client.query<{ id: string }>(
        'SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = $2',
        [warehouseId, node.fullCode],
      );
      locations.set(locationKey(w.code, node.fullCode), rows[0].id);
    }
  }

  for (const u of USERS) {
    for (const a of u.warehouseAccess) {
      await client.query(
        `INSERT INTO user_warehouse_access(user_id, warehouse_id, can_view, can_operate, can_adjust, is_custodian, created_by)
         VALUES ($1, $2, true, $3, $4, $5, $6)
         ON CONFLICT (user_id, warehouse_id) DO UPDATE
           SET can_view = true, can_operate = EXCLUDED.can_operate, can_adjust = EXCLUDED.can_adjust,
               is_custodian = EXCLUDED.is_custodian`,
        [
          requireId(users, u.email, 'user'),
          requireId(warehouses, a.warehouseCode, 'warehouse'),
          a.canOperate,
          a.canAdjust,
          a.isCustodian,
          adminId,
        ],
      );
    }
  }

  // Settings: insert only — never overwrite values an administrator has changed.
  for (const s of SETTINGS) {
    await client.query(
      `INSERT INTO system_settings(key, value, value_type, description, is_public, updated_by)
       VALUES ($1, $2::jsonb, $3, $4, $5, $6)
       ON CONFLICT (key) DO NOTHING`,
      [s.key, JSON.stringify(s.value), s.valueType, s.description, s.isPublic, adminId],
    );
  }

  return { roles, departments, units, categories, suppliers, users, products, warehouses, locations, adminId };
}

export { requireId };
