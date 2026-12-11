// File: backend/src/database/seeds/data/stock-documents.ts
// Opening stock (STOCK_IN) and a few issues (STOCK_OUT) so dashboards and reports have data.
// Intentional demo states (LOW_STOCK = total on hand <= min_stock):
//   ACC-KB-USB, OS-STAPLER, CS-INK-003 end below min_stock; NET-SW-24P and TL-LADDER-6 sit exactly at it;
//   CS-ALCOHOL is never received (OUT_OF_STOCK).

export interface StockInLineSeed {
  sku: string;
  slot: string; // SLOT full_code within the warehouse
  quantity: string;
  serials?: readonly string[]; // SERIALIZED products: one serial per unit
}

export interface StockInSeed {
  key: string; // idempotency key -> seed runs once per document
  warehouseCode: string;
  supplierCode: string;
  referenceDocNo: string;
  transactionDate: string; // YYYY-MM-DD
  remarks: string;
  lines: readonly StockInLineSeed[];
}

export interface StockOutLineSeed {
  sku: string;
  slot?: string; // QUANTITY lines
  quantity?: string; // QUANTITY lines
  serial?: string; // SERIALIZED lines
}

export interface StockOutSeed {
  key: string;
  warehouseCode: string;
  requesterEmail: string;
  issuedByEmail: string;
  purpose: string;
  transactionDate: string;
  lines: readonly StockOutLineSeed[];
}

const serials = (prefix: string, from: number, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}${String(from + i).padStart(4, '0')}`);

export const STOCK_IN_DOCUMENTS: readonly StockInSeed[] = [
  {
    key: 'seed:stock-in:hq-it-equipment',
    warehouseCode: 'WH-BKK-HQ',
    supplierCode: 'SUP-ITS',
    referenceDocNo: 'PO-2026-1001 / INV-ITS-88001',
    transactionDate: '2026-10-05',
    remarks: 'Opening stock — IT equipment',
    lines: [
      { sku: 'NB-DELL-5440', slot: 'A-01-01-01', quantity: '5', serials: serials('DL5440-', 1, 5) },
      { sku: 'NB-LEN-T14', slot: 'A-01-01-02', quantity: '2', serials: serials('LNT14-', 1, 2) },
      { sku: 'MON-DELL-P2425H', slot: 'A-01-02-01', quantity: '6', serials: serials('P2425H-', 1, 6) },
      { sku: 'ACC-MOUSE-USB', slot: 'B-02-01-01', quantity: '40' },
      { sku: 'ACC-KB-USB', slot: 'B-02-01-02', quantity: '12' },
      { sku: 'SP-RAM-16G', slot: 'B-01-02-02', quantity: '8' },
      { sku: 'SP-SSD-1TB', slot: 'B-01-03-01', quantity: '6' },
      { sku: 'SP-PSU-650', slot: 'B-01-03-02', quantity: '3' },
    ],
  },
  {
    key: 'seed:stock-in:hq-network',
    warehouseCode: 'WH-BKK-HQ',
    supplierCode: 'SUP-NET',
    referenceDocNo: 'PO-2026-1002 / INV-NET-5521',
    transactionDate: '2026-10-12',
    remarks: 'Opening stock — network',
    lines: [
      { sku: 'NET-SW-24P', slot: 'A-01-03-01', quantity: '1', serials: ['SW24P-0001'] },
      { sku: 'UPS-1000VA', slot: 'A-01-03-02', quantity: '3', serials: serials('UPS1K-', 1, 3) },
      { sku: 'SP-LAN-C6', slot: 'B-01-01-01', quantity: '610.5' },
      { sku: 'SP-RJ45-C6', slot: 'B-01-01-02', quantity: '500' },
      { sku: 'SP-HDMI-2M', slot: 'B-01-02-01', quantity: '20' },
      { sku: 'TL-LAN-TESTER', slot: 'B-02-03-01', quantity: '2', serials: serials('LTST-', 1, 2) },
      { sku: 'TL-CRIMP-RJ45', slot: 'B-02-03-02', quantity: '4' },
    ],
  },
  {
    key: 'seed:stock-in:hq-printing',
    warehouseCode: 'WH-BKK-HQ',
    supplierCode: 'SUP-PRT',
    referenceDocNo: 'PO-2026-1003',
    transactionDate: '2026-11-02',
    remarks: 'Printers and toner',
    lines: [
      { sku: 'PRN-HP-M404', slot: 'A-01-02-02', quantity: '2', serials: serials('HPM404-', 1, 2) },
      { sku: 'CS-TONER-26A', slot: 'C-02-01-01', quantity: '6' },
      { sku: 'CS-INK-003', slot: 'C-02-01-02', quantity: '3' },
    ],
  },
  {
    key: 'seed:stock-in:hq-office',
    warehouseCode: 'WH-BKK-HQ',
    supplierCode: 'SUP-OFF',
    referenceDocNo: 'PO-2026-1004 / INV-OM-2231',
    transactionDate: '2026-11-09',
    remarks: 'Office supplies and consumables',
    lines: [
      { sku: 'OS-PAPER-A4', slot: 'C-01-01-01', quantity: '200' },
      { sku: 'OS-PEN-BLUE', slot: 'C-01-01-02', quantity: '300' },
      { sku: 'OS-FOLDER-A4', slot: 'C-01-02-01', quantity: '60' },
      { sku: 'OS-STAPLER', slot: 'C-01-02-02', quantity: '8' },
      { sku: 'OS-NOTE-3X3', slot: 'C-01-03-01', quantity: '80' },
      { sku: 'CS-BATT-AA', slot: 'C-02-02-01', quantity: '30' },
      { sku: 'CS-TAPE-CLR', slot: 'C-02-03-01', quantity: '48' },
    ],
  },
  {
    key: 'seed:stock-in:hq-tools',
    warehouseCode: 'WH-BKK-HQ',
    supplierCode: 'SUP-TLS',
    referenceDocNo: 'PO-2026-1005',
    transactionDate: '2026-11-16',
    remarks: 'Tools',
    lines: [
      { sku: 'TL-DRILL-18V', slot: 'B-02-02-01', quantity: '2', serials: serials('DRL18-', 1, 2) },
      { sku: 'TL-MULTIMETER', slot: 'B-02-02-02', quantity: '1', serials: ['DMM-0001'] },
      { sku: 'TL-SCREW-SET', slot: 'B-02-03-03', quantity: '5' },
      { sku: 'TL-LADDER-6', slot: 'B-02-03-04', quantity: '1', serials: ['LAD6-0001'] },
    ],
  },
  {
    key: 'seed:stock-in:it-service',
    warehouseCode: 'WH-BKK-IT',
    supplierCode: 'SUP-ITS',
    referenceDocNo: 'PO-2026-1101',
    transactionDate: '2026-11-20',
    remarks: 'IT service spare units',
    lines: [
      { sku: 'NB-DELL-5440', slot: 'A-01-01-01', quantity: '2', serials: serials('DL5440-', 6, 2) },
      { sku: 'MON-DELL-P2425H', slot: 'A-01-01-02', quantity: '2', serials: serials('P2425H-', 7, 2) },
      { sku: 'SP-RAM-16G', slot: 'A-01-02-01', quantity: '4' },
    ],
  },
  {
    key: 'seed:stock-in:cnx-opening',
    warehouseCode: 'WH-CNX',
    supplierCode: 'SUP-TLS',
    referenceDocNo: 'PO-2026-2001',
    transactionDate: '2026-11-23',
    remarks: 'Chiang Mai branch opening stock',
    lines: [
      { sku: 'OS-PAPER-A4', slot: 'A-01-01-01', quantity: '40' },
      { sku: 'CS-TONER-26A', slot: 'A-01-01-02', quantity: '2' },
      { sku: 'SP-LAN-C6', slot: 'A-01-02-01', quantity: '100' },
      { sku: 'TL-DRILL-18V', slot: 'B-01-01-01', quantity: '1', serials: ['DRL18-0003'] },
      { sku: 'TL-MULTIMETER', slot: 'B-01-01-02', quantity: '1', serials: ['DMM-0002'] },
    ],
  },
];

export const STOCK_OUT_DOCUMENTS: readonly StockOutSeed[] = [
  {
    key: 'seed:stock-out:somchai-onboarding',
    warehouseCode: 'WH-BKK-HQ',
    requesterEmail: 'somchai@example.com',
    issuedByEmail: 'staff.bkk@example.com',
    purpose: 'ติดตั้งเครื่องและเดินสายแลนสำหรับพนักงานใหม่',
    transactionDate: '2026-12-01',
    lines: [
      { sku: 'NB-DELL-5440', serial: 'DL5440-0001' },
      { sku: 'MON-DELL-P2425H', serial: 'P2425H-0001' },
      { sku: 'SP-LAN-C6', slot: 'B-01-01-01', quantity: '25.5' },
      { sku: 'SP-RJ45-C6', slot: 'B-01-01-02', quantity: '4' },
    ],
  },
  {
    key: 'seed:stock-out:finance-office',
    warehouseCode: 'WH-BKK-HQ',
    requesterEmail: 'suda@example.com',
    issuedByEmail: 'staff.bkk@example.com',
    purpose: 'วัสดุสำนักงานฝ่ายบัญชี ประจำเดือนธันวาคม',
    transactionDate: '2026-12-03',
    lines: [
      { sku: 'OS-PAPER-A4', slot: 'C-01-01-01', quantity: '10' },
      { sku: 'OS-PEN-BLUE', slot: 'C-01-01-02', quantity: '24' },
      { sku: 'OS-STAPLER', slot: 'C-01-02-02', quantity: '2' },
      { sku: 'CS-INK-003', slot: 'C-02-01-02', quantity: '1' },
    ],
  },
  {
    key: 'seed:stock-out:cnx-maintenance',
    warehouseCode: 'WH-CNX',
    requesterEmail: 'anon@example.com',
    issuedByEmail: 'staff.cnx@example.com',
    purpose: 'งานซ่อมบำรุงอาคารสาขาเชียงใหม่',
    transactionDate: '2026-12-04',
    lines: [
      { sku: 'TL-DRILL-18V', serial: 'DRL18-0003' },
      { sku: 'SP-LAN-C6', slot: 'A-01-02-01', quantity: '15' },
    ],
  },
];
