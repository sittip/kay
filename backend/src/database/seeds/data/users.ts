// File: backend/src/database/seeds/data/users.ts
// Development users. auth_user_id stays NULL until linked to Supabase Auth (Phase 3:
// the first login with a matching email links the account).
import type { RoleCode } from '../../../common/authz/permissions';

export interface WarehouseAccessSeed {
  warehouseCode: string;
  canOperate: boolean;
  canAdjust: boolean;
  isCustodian: boolean;
}

export interface UserSeed {
  employeeCode: string;
  email: string;
  fullName: string;
  fullNameTh: string;
  position: string;
  roleCode: RoleCode;
  departmentCode: string;
  warehouseAccess: readonly WarehouseAccessSeed[];
}

const view = (warehouseCode: string): WarehouseAccessSeed => ({ warehouseCode, canOperate: false, canAdjust: false, isCustodian: false });
const selfService = (warehouseCode: string): WarehouseAccessSeed => ({ warehouseCode, canOperate: true, canAdjust: false, isCustodian: false });

export const SEED_ADMIN_EMAIL = 'admin@example.com';

export const USERS: readonly UserSeed[] = [
  { employeeCode: 'EMP-0001', email: SEED_ADMIN_EMAIL, fullName: 'System Administrator', fullNameTh: 'ผู้ดูแลระบบ', position: 'IT Manager', roleCode: 'SUPER_ADMIN', departmentCode: 'IT', warehouseAccess: [] },
  { employeeCode: 'EMP-0002', email: 'inventory.admin@example.com', fullName: 'Pranee Inventory', fullNameTh: 'ปราณี คลังดี', position: 'Inventory Manager', roleCode: 'INVENTORY_ADMIN', departmentCode: 'OPS', warehouseAccess: [] },
  {
    employeeCode: 'EMP-0003', email: 'staff.bkk@example.com', fullName: 'Somsak Store', fullNameTh: 'สมศักดิ์ รักงาน', position: 'Warehouse Officer', roleCode: 'WAREHOUSE_STAFF', departmentCode: 'OPS',
    warehouseAccess: [
      { warehouseCode: 'WH-BKK-HQ', canOperate: true, canAdjust: false, isCustodian: true },
      { warehouseCode: 'WH-BKK-IT', canOperate: true, canAdjust: false, isCustodian: true },
      view('WH-CNX'),
    ],
  },
  {
    employeeCode: 'EMP-0004', email: 'staff.cnx@example.com', fullName: 'Kanya North', fullNameTh: 'กัญญา เหนือดี', position: 'Branch Store Officer', roleCode: 'WAREHOUSE_STAFF', departmentCode: 'OPS',
    warehouseAccess: [{ warehouseCode: 'WH-CNX', canOperate: true, canAdjust: true, isCustodian: true }],
  },
  { employeeCode: 'EMP-0005', email: 'viewer@example.com', fullName: 'Vichai Audit', fullNameTh: 'วิชัย ตรวจสอบ', position: 'Internal Auditor', roleCode: 'VIEWER', departmentCode: 'FIN', warehouseAccess: [] },
  {
    employeeCode: 'EMP-0006', email: 'asset.officer@example.com', fullName: 'Malee Asset', fullNameTh: 'มาลี ทะเบียนดี', position: 'Asset Officer', roleCode: 'ASSET_OFFICER', departmentCode: 'IT',
    warehouseAccess: [
      { warehouseCode: 'WH-BKK-HQ', canOperate: true, canAdjust: true, isCustodian: false },
      { warehouseCode: 'WH-BKK-IT', canOperate: true, canAdjust: false, isCustodian: false },
    ],
  },
  { employeeCode: 'EMP-0007', email: 'technician@example.com', fullName: 'Chatchai Fix', fullNameTh: 'ชาติชาย ซ่อมเก่ง', position: 'Technician', roleCode: 'TECHNICIAN', departmentCode: 'IT',
    // operate on the IT parts store: issue / return spare parts of the repairs assigned to them (repair.parts.issue)
    warehouseAccess: [{ warehouseCode: 'WH-BKK-IT', canOperate: true, canAdjust: false, isCustodian: false }],
  },
  { employeeCode: 'EMP-0101', email: 'somchai@example.com', fullName: 'Somchai Jaidee', fullNameTh: 'สมชาย ใจดี', position: 'IT Support', roleCode: 'EMPLOYEE', departmentCode: 'IT', warehouseAccess: [selfService('WH-BKK-HQ'), selfService('WH-BKK-IT')] },
  { employeeCode: 'EMP-0102', email: 'suda@example.com', fullName: 'Suda Saengdee', fullNameTh: 'สุดา แสงดี', position: 'Accountant', roleCode: 'EMPLOYEE', departmentCode: 'FIN', warehouseAccess: [selfService('WH-BKK-HQ')] },
  { employeeCode: 'EMP-0103', email: 'anon@example.com', fullName: 'Anon Chiangmai', fullNameTh: 'อานนท์ เชียงใหม่', position: 'Technician', roleCode: 'EMPLOYEE', departmentCode: 'MNT', warehouseAccess: [selfService('WH-CNX')] },
  { employeeCode: 'EMP-0104', email: 'nida@example.com', fullName: 'Nida Hr', fullNameTh: 'นิดา บุคคล', position: 'HR Officer', roleCode: 'EMPLOYEE', departmentCode: 'HR', warehouseAccess: [selfService('WH-BKK-HQ')] },
  { employeeCode: 'EMP-0105', email: 'preecha@example.com', fullName: 'Preecha Admin', fullNameTh: 'ปรีชา ธุรการ', position: 'Admin Officer', roleCode: 'EMPLOYEE', departmentCode: 'ADM', warehouseAccess: [selfService('WH-BKK-HQ')] },
];
