// File: backend/src/database/seeds/data/warehouses.ts
import type { ZoneLayout } from '../locations';

export interface WarehouseSeed {
  code: string;
  name: string;
  nameTh: string;
  branchCode: string;
  branchName: string;
  address: string;
  managerEmail: string;
  zones: readonly ZoneLayout[];
}

export const WAREHOUSES: readonly WarehouseSeed[] = [
  {
    code: 'WH-BKK-HQ',
    name: 'Bangkok HQ Main Store',
    nameTh: 'คลังหลัก สำนักงานใหญ่ กรุงเทพฯ',
    branchCode: 'BKK',
    branchName: 'สำนักงานใหญ่ กรุงเทพฯ',
    address: 'Bangkok, Thailand',
    managerEmail: 'staff.bkk@example.com',
    zones: [
      { code: 'A', name: 'IT Equipment', racks: 2, shelvesPerRack: 3, slotsPerShelf: 4, slotCapacity: '20', slotCapacityUnitCode: 'UNIT' },
      { code: 'B', name: 'Spare Parts & Tools', racks: 2, shelvesPerRack: 3, slotsPerShelf: 4 },
      { code: 'C', name: 'Office Supplies & Consumables', racks: 2, shelvesPerRack: 3, slotsPerShelf: 4 },
    ],
  },
  {
    code: 'WH-BKK-IT',
    name: 'Bangkok IT Service Store',
    nameTh: 'คลังไอทีเซอร์วิส กรุงเทพฯ',
    branchCode: 'BKK',
    branchName: 'สำนักงานใหญ่ กรุงเทพฯ',
    address: 'Bangkok, Thailand (IT floor)',
    managerEmail: 'staff.bkk@example.com',
    zones: [{ code: 'A', name: 'IT Service', racks: 2, shelvesPerRack: 2, slotsPerShelf: 3, slotCapacity: '10', slotCapacityUnitCode: 'UNIT' }],
  },
  {
    code: 'WH-CNX',
    name: 'Chiang Mai Branch Store',
    nameTh: 'คลังสาขาเชียงใหม่',
    branchCode: 'CNX',
    branchName: 'สาขาเชียงใหม่',
    address: 'Chiang Mai, Thailand',
    managerEmail: 'staff.cnx@example.com',
    zones: [
      { code: 'A', name: 'General', racks: 1, shelvesPerRack: 2, slotsPerShelf: 3 },
      { code: 'B', name: 'Tools', racks: 1, shelvesPerRack: 2, slotsPerShelf: 3 },
    ],
  },
];
