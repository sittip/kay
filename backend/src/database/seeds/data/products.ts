// File: backend/src/database/seeds/data/products.ts
import type { ItemType } from './master-data';

export interface ProductSeed {
  sku: string;
  barcode?: string;
  name: string;
  nameTh: string;
  categoryCode: string;
  itemType: ItemType;
  unitCode: string;
  trackingType: 'QUANTITY' | 'SERIALIZED';
  isAsset: boolean;
  brand?: string;
  model?: string;
  specifications?: Record<string, string>;
  unitPrice: string;
  minStock: string;
  maxStock?: string;
  warrantyMonths?: number;
  defaultSupplierCode?: string;
}

const it = (p: Omit<ProductSeed, 'itemType'>): ProductSeed => ({ ...p, itemType: 'IT_EQUIPMENT' });
const sp = (p: Omit<ProductSeed, 'itemType'>): ProductSeed => ({ ...p, itemType: 'SPARE_PART' });
const os = (p: Omit<ProductSeed, 'itemType'>): ProductSeed => ({ ...p, itemType: 'OFFICE_SUPPLY' });
const cs = (p: Omit<ProductSeed, 'itemType'>): ProductSeed => ({ ...p, itemType: 'CONSUMABLE' });
const tl = (p: Omit<ProductSeed, 'itemType'>): ProductSeed => ({ ...p, itemType: 'TOOL_EQUIPMENT' });

export const PRODUCTS: readonly ProductSeed[] = [
  // IT Equipment
  it({ sku: 'NB-DELL-5440', barcode: '8850000000011', name: 'Dell Latitude 5440 Notebook', nameTh: 'โน้ตบุ๊ก Dell Latitude 5440', categoryCode: 'IT-NB', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Dell', model: 'Latitude 5440', specifications: { cpu: 'Core i5-1345U', ram: '16GB', storage: '512GB SSD' }, unitPrice: '32500.00', minStock: '2', warrantyMonths: 36, defaultSupplierCode: 'SUP-ITS' }),
  it({ sku: 'NB-LEN-T14', barcode: '8850000000028', name: 'Lenovo ThinkPad T14 Gen 5', nameTh: 'โน้ตบุ๊ก Lenovo ThinkPad T14', categoryCode: 'IT-NB', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Lenovo', model: 'T14 Gen 5', specifications: { cpu: 'Ryzen 7 PRO', ram: '32GB', storage: '1TB SSD' }, unitPrice: '45900.00', minStock: '1', warrantyMonths: 36, defaultSupplierCode: 'SUP-ITS' }),
  it({ sku: 'MON-DELL-P2425H', barcode: '8850000000035', name: 'Dell P2425H 24" Monitor', nameTh: 'จอภาพ Dell P2425H 24 นิ้ว', categoryCode: 'IT-MON', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Dell', model: 'P2425H', unitPrice: '5900.00', minStock: '3', warrantyMonths: 36, defaultSupplierCode: 'SUP-ITS' }),
  it({ sku: 'PRN-HP-M404', barcode: '8850000000042', name: 'HP LaserJet Pro M404dn', nameTh: 'เครื่องพิมพ์เลเซอร์ HP M404dn', categoryCode: 'IT-PRN', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'HP', model: 'M404dn', unitPrice: '9800.00', minStock: '1', warrantyMonths: 12, defaultSupplierCode: 'SUP-PRT' }),
  it({ sku: 'NET-SW-24P', barcode: '8850000000059', name: '24-Port Gigabit PoE Switch', nameTh: 'สวิตช์ 24 พอร์ต PoE', categoryCode: 'IT-NET', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Generic', model: 'GS-24P', unitPrice: '12500.00', minStock: '1', warrantyMonths: 24, defaultSupplierCode: 'SUP-NET' }),
  it({ sku: 'UPS-1000VA', barcode: '8850000000066', name: 'UPS 1000VA Line Interactive', nameTh: 'เครื่องสำรองไฟ 1000VA', categoryCode: 'IT-NET', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Generic', model: 'UPS-1000', unitPrice: '3900.00', minStock: '2', warrantyMonths: 24, defaultSupplierCode: 'SUP-NET' }),
  it({ sku: 'ACC-MOUSE-USB', barcode: '8850000000073', name: 'USB Optical Mouse', nameTh: 'เมาส์ USB', categoryCode: 'IT-ACC', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '290.00', minStock: '20', defaultSupplierCode: 'SUP-ITS' }),
  it({ sku: 'ACC-KB-USB', barcode: '8850000000080', name: 'USB Keyboard (TH/EN)', nameTh: 'คีย์บอร์ด USB ไทย/อังกฤษ', categoryCode: 'IT-ACC', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '390.00', minStock: '15', defaultSupplierCode: 'SUP-ITS' }),
  // Spare Parts
  sp({ sku: 'SP-LAN-C6', barcode: '8850000000097', name: 'LAN Cable Cat6 UTP', nameTh: 'สาย LAN Cat6 UTP', categoryCode: 'SP-CBL', unitCode: 'M', trackingType: 'QUANTITY', isAsset: false, unitPrice: '12.50', minStock: '300', defaultSupplierCode: 'SUP-NET' }),
  sp({ sku: 'SP-RJ45-C6', barcode: '8850000000103', name: 'RJ45 Connector Cat6', nameTh: 'หัว RJ45 Cat6', categoryCode: 'SP-CBL', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '8.00', minStock: '200', defaultSupplierCode: 'SUP-NET' }),
  sp({ sku: 'SP-HDMI-2M', barcode: '8850000000110', name: 'HDMI Cable 2 m', nameTh: 'สาย HDMI 2 เมตร', categoryCode: 'SP-CBL', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '150.00', minStock: '10', defaultSupplierCode: 'SUP-NET' }),
  sp({ sku: 'SP-RAM-16G', barcode: '8850000000127', name: 'RAM DDR4 16GB SODIMM', nameTh: 'แรม DDR4 16GB โน้ตบุ๊ก', categoryCode: 'SP-PC', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '1450.00', minStock: '4', defaultSupplierCode: 'SUP-ITS' }),
  sp({ sku: 'SP-SSD-1TB', barcode: '8850000000134', name: 'SSD NVMe 1TB', nameTh: 'เอสเอสดี NVMe 1TB', categoryCode: 'SP-PC', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '2390.00', minStock: '4', defaultSupplierCode: 'SUP-ITS' }),
  sp({ sku: 'SP-PSU-650', barcode: '8850000000141', name: 'ATX Power Supply 650W', nameTh: 'พาวเวอร์ซัพพลาย 650W', categoryCode: 'SP-PC', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '1890.00', minStock: '2', defaultSupplierCode: 'SUP-ITS' }),
  // Office Supplies
  os({ sku: 'OS-PAPER-A4', barcode: '8850000000158', name: 'A4 Copy Paper 80gsm', nameTh: 'กระดาษ A4 80 แกรม', categoryCode: 'OS-PAP', unitCode: 'REAM', trackingType: 'QUANTITY', isAsset: false, unitPrice: '115.00', minStock: '50', maxStock: '500', defaultSupplierCode: 'SUP-OFF' }),
  os({ sku: 'OS-PEN-BLUE', barcode: '8850000000165', name: 'Ballpoint Pen Blue', nameTh: 'ปากกาลูกลื่น สีน้ำเงิน', categoryCode: 'OS-STA', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '6.00', minStock: '100', defaultSupplierCode: 'SUP-OFF' }),
  os({ sku: 'OS-FOLDER-A4', barcode: '8850000000172', name: 'A4 Lever Arch File', nameTh: 'แฟ้มสันกว้าง A4', categoryCode: 'OS-STA', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '75.00', minStock: '30', defaultSupplierCode: 'SUP-OFF' }),
  os({ sku: 'OS-STAPLER', barcode: '8850000000189', name: 'Stapler No.10', nameTh: 'เครื่องเย็บกระดาษ เบอร์ 10', categoryCode: 'OS-STA', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '95.00', minStock: '10', defaultSupplierCode: 'SUP-OFF' }),
  os({ sku: 'OS-NOTE-3X3', barcode: '8850000000196', name: 'Sticky Notes 3x3', nameTh: 'กระดาษโน้ตกาว 3x3', categoryCode: 'OS-STA', unitCode: 'PACK', trackingType: 'QUANTITY', isAsset: false, unitPrice: '45.00', minStock: '40', defaultSupplierCode: 'SUP-OFF' }),
  // Consumables
  cs({ sku: 'CS-TONER-26A', barcode: '8850000000202', name: 'HP 26A Black Toner', nameTh: 'หมึกโทนเนอร์ HP 26A ดำ', categoryCode: 'CS-INK', unitCode: 'CART', trackingType: 'QUANTITY', isAsset: false, unitPrice: '2950.00', minStock: '5', defaultSupplierCode: 'SUP-PRT' }),
  cs({ sku: 'CS-INK-003', barcode: '8850000000219', name: 'Epson 003 Ink Set', nameTh: 'หมึกเติม Epson 003 ชุด 4 สี', categoryCode: 'CS-INK', unitCode: 'SET', trackingType: 'QUANTITY', isAsset: false, unitPrice: '680.00', minStock: '4', defaultSupplierCode: 'SUP-PRT' }),
  cs({ sku: 'CS-BATT-AA', barcode: '8850000000226', name: 'Alkaline Battery AA (4 pcs)', nameTh: 'ถ่านอัลคาไลน์ AA แพ็ค 4', categoryCode: 'CS-GEN', unitCode: 'PACK', trackingType: 'QUANTITY', isAsset: false, unitPrice: '89.00', minStock: '20', defaultSupplierCode: 'SUP-OFF' }),
  cs({ sku: 'CS-ALCOHOL', barcode: '8850000000233', name: 'Isopropyl Alcohol 70% 450 ml', nameTh: 'แอลกอฮอล์ 70% 450 มล.', categoryCode: 'CS-GEN', unitCode: 'BOTTLE', trackingType: 'QUANTITY', isAsset: false, unitPrice: '65.00', minStock: '10', defaultSupplierCode: 'SUP-OFF' }),
  cs({ sku: 'CS-TAPE-CLR', barcode: '8850000000240', name: 'Clear Tape 2"', nameTh: 'เทปใส 2 นิ้ว', categoryCode: 'CS-GEN', unitCode: 'ROLL', trackingType: 'QUANTITY', isAsset: false, unitPrice: '35.00', minStock: '24', defaultSupplierCode: 'SUP-OFF' }),
  // Tools & Equipment
  tl({ sku: 'TL-DRILL-18V', barcode: '8850000000257', name: 'Cordless Drill 18V', nameTh: 'สว่านไร้สาย 18V', categoryCode: 'TL-PWR', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Generic', model: 'CD-18', unitPrice: '4590.00', minStock: '1', warrantyMonths: 12, defaultSupplierCode: 'SUP-TLS' }),
  tl({ sku: 'TL-MULTIMETER', barcode: '8850000000264', name: 'Digital Multimeter', nameTh: 'มัลติมิเตอร์ดิจิทัล', categoryCode: 'TL-MEA', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Generic', model: 'DM-200', unitPrice: '3200.00', minStock: '1', warrantyMonths: 24, defaultSupplierCode: 'SUP-TLS' }),
  tl({ sku: 'TL-LAN-TESTER', barcode: '8850000000271', name: 'LAN Cable Tester', nameTh: 'เครื่องทดสอบสาย LAN', categoryCode: 'TL-MEA', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Generic', model: 'LT-01', unitPrice: '1250.00', minStock: '1', warrantyMonths: 12, defaultSupplierCode: 'SUP-NET' }),
  tl({ sku: 'TL-CRIMP-RJ45', barcode: '8850000000288', name: 'RJ45 Crimping Tool', nameTh: 'คีมเข้าหัว RJ45', categoryCode: 'TL-HND', unitCode: 'PCS', trackingType: 'QUANTITY', isAsset: false, unitPrice: '450.00', minStock: '3', defaultSupplierCode: 'SUP-NET' }),
  tl({ sku: 'TL-SCREW-SET', barcode: '8850000000295', name: 'Precision Screwdriver Set', nameTh: 'ชุดไขควงช่างอิเล็กทรอนิกส์', categoryCode: 'TL-HND', unitCode: 'SET', trackingType: 'QUANTITY', isAsset: false, unitPrice: '690.00', minStock: '3', defaultSupplierCode: 'SUP-TLS' }),
  tl({ sku: 'TL-LADDER-6', barcode: '8850000000301', name: 'Aluminium Ladder 6 ft', nameTh: 'บันไดอะลูมิเนียม 6 ฟุต', categoryCode: 'TL-HND', unitCode: 'UNIT', trackingType: 'SERIALIZED', isAsset: true, brand: 'Generic', model: 'AL-6', unitPrice: '2100.00', minStock: '1', defaultSupplierCode: 'SUP-TLS' }),
];
