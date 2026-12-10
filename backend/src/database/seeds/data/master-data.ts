// File: backend/src/database/seeds/data/master-data.ts
export type ItemType = 'IT_EQUIPMENT' | 'SPARE_PART' | 'OFFICE_SUPPLY' | 'CONSUMABLE' | 'TOOL_EQUIPMENT';

export interface DepartmentSeed {
  code: string;
  name: string;
  nameTh: string;
  costCenter: string;
}

export const DEPARTMENTS: readonly DepartmentSeed[] = [
  { code: 'IT', name: 'Information Technology', nameTh: 'เทคโนโลยีสารสนเทศ', costCenter: 'CC-100' },
  { code: 'FIN', name: 'Finance & Accounting', nameTh: 'การเงินและบัญชี', costCenter: 'CC-200' },
  { code: 'HR', name: 'Human Resources', nameTh: 'ทรัพยากรบุคคล', costCenter: 'CC-300' },
  { code: 'OPS', name: 'Operations', nameTh: 'ปฏิบัติการ', costCenter: 'CC-400' },
  { code: 'MNT', name: 'Maintenance', nameTh: 'ซ่อมบำรุง', costCenter: 'CC-500' },
  { code: 'ADM', name: 'Administration', nameTh: 'ธุรการ', costCenter: 'CC-600' },
];

export interface UnitSeed {
  code: string;
  name: string;
  nameTh: string;
  allowDecimal: boolean;
}

export const UNITS: readonly UnitSeed[] = [
  { code: 'PCS', name: 'Piece', nameTh: 'ชิ้น', allowDecimal: false },
  { code: 'UNIT', name: 'Unit', nameTh: 'เครื่อง', allowDecimal: false },
  { code: 'BOX', name: 'Box', nameTh: 'กล่อง', allowDecimal: false },
  { code: 'REAM', name: 'Ream', nameTh: 'รีม', allowDecimal: false },
  { code: 'ROLL', name: 'Roll', nameTh: 'ม้วน', allowDecimal: false },
  { code: 'M', name: 'Metre', nameTh: 'เมตร', allowDecimal: true },
  { code: 'PACK', name: 'Pack', nameTh: 'แพ็ค', allowDecimal: false },
  { code: 'BOTTLE', name: 'Bottle', nameTh: 'ขวด', allowDecimal: false },
  { code: 'SET', name: 'Set', nameTh: 'ชุด', allowDecimal: false },
  { code: 'CART', name: 'Cartridge', nameTh: 'ตลับ', allowDecimal: false },
];

export interface CategorySeed {
  code: string;
  name: string;
  nameTh: string;
  itemType: ItemType;
  parentCode?: string;
}

/** 5 root categories = the 5 product groups; children inherit item_type. Parents listed first. */
export const CATEGORIES: readonly CategorySeed[] = [
  { code: 'IT', name: 'IT Equipment', nameTh: 'อุปกรณ์ไอที', itemType: 'IT_EQUIPMENT' },
  { code: 'SP', name: 'Spare Parts', nameTh: 'อะไหล่', itemType: 'SPARE_PART' },
  { code: 'OS', name: 'Office Supplies', nameTh: 'วัสดุสำนักงาน', itemType: 'OFFICE_SUPPLY' },
  { code: 'CS', name: 'Consumables', nameTh: 'วัสดุสิ้นเปลือง', itemType: 'CONSUMABLE' },
  { code: 'TL', name: 'Tools & Equipment', nameTh: 'เครื่องมือและอุปกรณ์', itemType: 'TOOL_EQUIPMENT' },
  { code: 'IT-NB', name: 'Notebooks', nameTh: 'โน้ตบุ๊ก', itemType: 'IT_EQUIPMENT', parentCode: 'IT' },
  { code: 'IT-MON', name: 'Monitors', nameTh: 'จอภาพ', itemType: 'IT_EQUIPMENT', parentCode: 'IT' },
  { code: 'IT-PRN', name: 'Printers', nameTh: 'เครื่องพิมพ์', itemType: 'IT_EQUIPMENT', parentCode: 'IT' },
  { code: 'IT-NET', name: 'Network & Power', nameTh: 'อุปกรณ์เครือข่ายและไฟฟ้า', itemType: 'IT_EQUIPMENT', parentCode: 'IT' },
  { code: 'IT-ACC', name: 'Accessories', nameTh: 'อุปกรณ์เสริม', itemType: 'IT_EQUIPMENT', parentCode: 'IT' },
  { code: 'SP-CBL', name: 'Cables & Connectors', nameTh: 'สายและหัวต่อ', itemType: 'SPARE_PART', parentCode: 'SP' },
  { code: 'SP-PC', name: 'Computer Parts', nameTh: 'ชิ้นส่วนคอมพิวเตอร์', itemType: 'SPARE_PART', parentCode: 'SP' },
  { code: 'OS-PAP', name: 'Paper', nameTh: 'กระดาษ', itemType: 'OFFICE_SUPPLY', parentCode: 'OS' },
  { code: 'OS-STA', name: 'Stationery', nameTh: 'เครื่องเขียน', itemType: 'OFFICE_SUPPLY', parentCode: 'OS' },
  { code: 'CS-INK', name: 'Toner & Ink', nameTh: 'หมึกพิมพ์', itemType: 'CONSUMABLE', parentCode: 'CS' },
  { code: 'CS-GEN', name: 'General Consumables', nameTh: 'วัสดุสิ้นเปลืองทั่วไป', itemType: 'CONSUMABLE', parentCode: 'CS' },
  { code: 'TL-PWR', name: 'Power Tools', nameTh: 'เครื่องมือไฟฟ้า', itemType: 'TOOL_EQUIPMENT', parentCode: 'TL' },
  { code: 'TL-HND', name: 'Hand Tools', nameTh: 'เครื่องมือช่าง', itemType: 'TOOL_EQUIPMENT', parentCode: 'TL' },
  { code: 'TL-MEA', name: 'Measuring Instruments', nameTh: 'เครื่องมือวัด', itemType: 'TOOL_EQUIPMENT', parentCode: 'TL' },
];

export interface SupplierSeed {
  code: string;
  name: string;
  taxId: string;
  contactName: string;
  phone: string;
  email: string;
  paymentTerms: string;
}

// Fictitious suppliers for development / demo data.
export const SUPPLIERS: readonly SupplierSeed[] = [
  { code: 'SUP-ITS', name: 'IT Supply Demo Co., Ltd.', taxId: '0105500000011', contactName: 'Somchai P.', phone: '02-000-0001', email: 'sales@it-supply.example.com', paymentTerms: 'Net 30' },
  { code: 'SUP-NET', name: 'Netlink Demo Co., Ltd.', taxId: '0105500000022', contactName: 'Malee K.', phone: '02-000-0002', email: 'order@netlink.example.com', paymentTerms: 'Net 30' },
  { code: 'SUP-OFF', name: 'Office Mart Demo Co., Ltd.', taxId: '0105500000033', contactName: 'Anan S.', phone: '02-000-0003', email: 'contact@officemart.example.com', paymentTerms: 'Net 15' },
  { code: 'SUP-TLS', name: 'Pro Tools Demo Co., Ltd.', taxId: '0105500000044', contactName: 'Wichai T.', phone: '053-000-004', email: 'sales@protools.example.com', paymentTerms: 'Net 45' },
  { code: 'SUP-PRT', name: 'Print Solution Demo Co., Ltd.', taxId: '0105500000055', contactName: 'Napa R.', phone: '02-000-0005', email: 'support@printsolution.example.com', paymentTerms: 'Net 30' },
];
