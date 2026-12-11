// File: frontend/src/i18n/permissions.ts
// Human-readable labels for the permission codes served by GET /roles/permissions.
import type { Locale } from './messages';

const LABELS: Record<string, { th: string; en: string }> = {
  'user.read': { th: 'ดูรายชื่อผู้ใช้', en: 'View users' },
  'user.manage': { th: 'จัดการผู้ใช้', en: 'Manage users' },
  'role.manage': { th: 'จัดการบทบาทและสิทธิ์', en: 'Manage roles' },
  'settings.manage': { th: 'ตั้งค่าระบบ', en: 'System settings' },
  'audit.read': { th: 'ดูประวัติการใช้งาน (Audit log)', en: 'View audit log' },
  'master.read': { th: 'ดูข้อมูลหลัก', en: 'View master data' },
  'master.manage': { th: 'จัดการข้อมูลหลัก', en: 'Manage master data' },
  'product.read': { th: 'ดูสินค้า', en: 'View products' },
  'product.manage': { th: 'จัดการสินค้า', en: 'Manage products' },
  'product.import': { th: 'นำเข้าสินค้าจาก Excel', en: 'Import products from Excel' },
  'warehouse.read': { th: 'ดูคลังและตำแหน่ง', en: 'View warehouses' },
  'warehouse.manage': { th: 'จัดการคลัง', en: 'Manage warehouses' },
  'location.manage': { th: 'จัดการตำแหน่งจัดเก็บ', en: 'Manage locations' },
  'inventory.read': { th: 'ดูสต็อกคงเหลือ', en: 'View stock' },
  'stock.in.create': { th: 'รับสินค้าเข้า', en: 'Stock in' },
  'stock.out.create': { th: 'เบิกจ่ายสินค้า', en: 'Stock out' },
  'stock.out.self': { th: 'เบิกสินค้าให้ตนเอง', en: 'Self-service issue' },
  'stock.transfer.create': { th: 'โอนย้ายสินค้า', en: 'Transfer stock' },
  'stock.return.create': { th: 'รับคืนสินค้า', en: 'Return stock' },
  'stock.adjust.create': { th: 'ปรับปรุงยอดสต็อก', en: 'Adjust stock' },
  'stock.reverse': { th: 'ยกเลิกเอกสาร (กลับรายการ)', en: 'Reverse documents' },
  'stock.count.manage': { th: 'จัดการการตรวจนับ', en: 'Manage stock counts' },
  'stock.count.post': { th: 'ยืนยันผลตรวจนับ', en: 'Post stock counts' },
  'asset.read': { th: 'ดูทรัพย์สินทั้งหมด', en: 'View all assets' },
  'asset.read.own': { th: 'ดูทรัพย์สินที่ตนถือครอง', en: 'View own assets' },
  'asset.manage': { th: 'จัดการทรัพย์สิน', en: 'Manage assets' },
  'asset.issue': { th: 'เบิก คืน และย้ายครุภัณฑ์รายชิ้น', en: 'Issue, return and move assets' },
  'asset.dispose': { th: 'ปลดระวางและจำหน่ายทรัพย์สิน', en: 'Retire and dispose assets' },
  'asset.override': { th: 'ย้ายทรัพย์สินที่อยู่ระหว่างซ่อม (ระบุเหตุผล)', en: 'Move assets in repair (with a reason)' },
  'repair.request': { th: 'แจ้งซ่อม', en: 'Report repairs' },
  'repair.read': { th: 'ดูงานแจ้งซ่อมทั้งหมด', en: 'View all repair requests' },
  'repair.manage': { th: 'ดำเนินการซ่อม (ช่าง)', en: 'Work on repairs (technician)' },
  'repair.assign': { th: 'รับเรื่องและมอบหมายช่าง', en: 'Receive and assign repairs' },
  'repair.close': { th: 'ปิดงานซ่อม', en: 'Close repairs' },
  'dashboard.read': { th: 'ดูแดชบอร์ด', en: 'View dashboard' },
  'report.read': { th: 'ดูรายงาน', en: 'View reports' },
  'report.export': { th: 'ส่งออกรายงาน', en: 'Export reports' },
};

const GROUPS: Record<string, { th: string; en: string }> = {
  user: { th: 'ผู้ใช้งาน', en: 'Users' },
  role: { th: 'บทบาท', en: 'Roles' },
  settings: { th: 'ตั้งค่า', en: 'Settings' },
  audit: { th: 'Audit', en: 'Audit' },
  master: { th: 'ข้อมูลหลัก', en: 'Master data' },
  product: { th: 'สินค้า', en: 'Products' },
  warehouse: { th: 'คลังสินค้า', en: 'Warehouses' },
  location: { th: 'ตำแหน่งจัดเก็บ', en: 'Locations' },
  inventory: { th: 'สต็อก', en: 'Inventory' },
  stock: { th: 'เอกสารสต็อก', en: 'Stock documents' },
  asset: { th: 'ทรัพย์สิน', en: 'Assets' },
  repair: { th: 'งานแจ้งซ่อม', en: 'Repairs' },
  dashboard: { th: 'แดชบอร์ด', en: 'Dashboard' },
  report: { th: 'รายงาน', en: 'Reports' },
};

export function permissionLabel(code: string, locale: Locale): string {
  return LABELS[code]?.[locale] ?? code;
}

export function permissionGroupLabel(group: string, locale: Locale): string {
  return GROUPS[group]?.[locale] ?? group;
}
