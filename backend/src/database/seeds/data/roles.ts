// File: backend/src/database/seeds/data/roles.ts
import { RoleCode, ROLE_PERMISSIONS } from '../../../common/authz/permissions';

export interface RoleSeed {
  code: RoleCode;
  name: string;
  nameTh: string;
  description: string;
}

export const ROLES: readonly RoleSeed[] = [
  { code: 'SUPER_ADMIN', name: 'Super Admin', nameTh: 'ผู้ดูแลระบบสูงสุด', description: 'Full access including users, roles and settings' },
  { code: 'INVENTORY_ADMIN', name: 'Inventory Admin', nameTh: 'ผู้ดูแลคลังสินค้า', description: 'All inventory operations in every warehouse, adjustments and reversals' },
  { code: 'WAREHOUSE_STAFF', name: 'Warehouse Staff', nameTh: 'เจ้าหน้าที่คลัง', description: 'Stock operations in assigned warehouses' },
  { code: 'ASSET_OFFICER', name: 'Asset Officer', nameTh: 'เจ้าหน้าที่ครุภัณฑ์', description: 'Asset register, issue / return / move of assets, disposal' },
  { code: 'TECHNICIAN', name: 'Technician', nameTh: 'ช่างซ่อม', description: 'Repairs: receive, inspect, update status and record results' },
  { code: 'EMPLOYEE', name: 'Employee', nameTh: 'พนักงาน', description: 'Self-service issue and own asset view' },
  { code: 'VIEWER', name: 'Viewer', nameTh: 'ผู้ดูข้อมูล', description: 'Read-only access to inventory, dashboard and reports' },
];

export function permissionsOf(code: RoleCode): string[] {
  return [...ROLE_PERMISSIONS[code]];
}
