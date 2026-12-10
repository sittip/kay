// Phase 4: master data, products and Excel import against the real API and database.
import { expect, type Page, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { E2E } from './config';
import { mockSupabaseAuth } from './supabase-mock';

async function login(page: Page, email: string) {
  await mockSupabaseAuth(page);
  await page.goto('/login');
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(E2E.password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByTestId('current-user-name')).toBeVisible();
}

// The API's own xlsx writer builds the upload files, so the test uses exactly the supported format.
// It is loaded from the compiled backend (built by the E2E web server command) at run time, so the
// frontend typecheck does not depend on the backend's packages.
type WriteXlsx = (sheets: { name: string; rows: (string | number | null)[][] }[]) => Buffer;
// Required lazily: Playwright loads spec files before the web servers (and the build) start.
const writeXlsx: WriteXlsx = (sheets) =>
  (createRequire(import.meta.url)('../../backend/dist/common/xlsx/xlsx.js') as { writeXlsx: WriteXlsx }).writeXlsx(sheets);

const HEADER = ['sku*', 'barcode', 'name*', 'nameTh', 'categoryCode*', 'unitCode*', 'trackingType', 'isAsset', 'unitPrice', 'minStock', 'maxStock'];

function xlsxFile(rows: (string | number | null)[][]) {
  return { name: 'products.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: writeXlsx([{ name: 'Products', rows: [HEADER, ...rows] }]) };
}

test('master data: units, category tree and duplicate codes', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await page.getByRole('link', { name: 'ข้อมูลหลัก' }).click();
  await expect(page.getByRole('heading', { name: 'ข้อมูลหลัก' })).toBeVisible();

  // Category tree: roots expanded, children indented under them.
  const tree = page.getByRole('table', { name: 'หมวดหมู่สินค้า' });
  await expect(tree.getByRole('row', { name: /IT-NB.*โน้ตบุ๊ก/ })).toBeVisible();
  await tree.getByRole('button', { name: 'อุปกรณ์ไอที', exact: true }).click();
  await expect(tree.getByRole('row', { name: /IT-NB/ })).toBeHidden();

  // Add a sub-category under Spare Parts: the item type is inherited and locked.
  await tree.getByRole('button', { name: 'เพิ่มหมวดหมู่ย่อย อะไหล่' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('กลุ่มสินค้า')).toBeDisabled();
  await expect(dialog.getByLabel('กลุ่มสินค้า')).toHaveValue('SPARE_PART');
  await dialog.getByLabel('รหัส').fill('sp-e2e');
  await dialog.getByLabel('ชื่อ (อังกฤษ)').fill('E2E Parts');
  await dialog.getByLabel('ชื่อ (ไทย)').fill('อะไหล่ทดสอบ');
  await dialog.getByRole('button', { name: 'สร้าง' }).click();
  await expect(dialog).toBeHidden();
  await expect(tree.getByRole('row', { name: /SP-E2E.*อะไหล่ทดสอบ/ })).toBeVisible();

  // Units tab: create, then a duplicate code is reported on the field.
  await page.getByRole('tab', { name: 'หน่วยนับ' }).click();
  await expect(page).toHaveURL(/tab=units/);
  await page.getByRole('button', { name: 'เพิ่มหน่วยนับ' }).click();
  await dialog.getByLabel('รหัส').fill('drum');
  await dialog.getByLabel('ชื่อ (อังกฤษ)').fill('Drum');
  await dialog.getByLabel('ชื่อ (ไทย)').fill('ถัง');
  await dialog.getByRole('button', { name: 'สร้าง' }).click();
  await expect(dialog).toBeHidden();
  await page.getByLabel('ค้นหา').fill('drum');
  await expect(page.getByRole('row', { name: /DRUM.*ถัง/ })).toBeVisible();

  await page.getByRole('button', { name: 'เพิ่มหน่วยนับ' }).click();
  await dialog.getByLabel('รหัส').fill('DRUM');
  await dialog.getByLabel('ชื่อ (อังกฤษ)').fill('Another drum');
  await dialog.getByRole('button', { name: 'สร้าง' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('button', { name: 'ยกเลิก' }).click();

  // A unit in use cannot be deactivated; the API explains why.
  await page.getByLabel('ค้นหา').fill('UNIT');
  await page.getByRole('button', { name: 'ปิดใช้งาน UNIT' }).click();
  await expect(page.getByText(/ใช้งานอยู่|in use/i).first()).toBeVisible();

  // Deactivate the new (unused) unit; it disappears unless inactive rows are shown.
  await page.getByLabel('ค้นหา').fill('DRUM');
  await page.getByRole('button', { name: 'ปิดใช้งาน DRUM' }).click();
  await expect(page.getByText('เปลี่ยนสถานะเรียบร้อย')).toBeVisible();
  await expect(page.getByRole('row', { name: /DRUM/ })).toBeHidden();
  await page.getByLabel('แสดงรายการที่ปิดใช้งาน').check();
  await expect(page.getByRole('row', { name: /DRUM.*ปิดใช้งาน/ })).toBeVisible();

  // Suppliers are paged by the API and searchable.
  await page.getByRole('tab', { name: 'ผู้จำหน่าย' }).click();
  await page.getByLabel('ค้นหา').fill('netlink');
  await expect(page.getByRole('row', { name: /SUP-NET/ })).toBeVisible();
  await expect(page.getByText('1 รายการ', { exact: true })).toBeVisible();
});

test('products: create, validate, view, edit and deactivate', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await page.getByRole('link', { name: 'สินค้า', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'สินค้า', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'เพิ่มสินค้า' }).click();

  // Client-side rules mirror the API.
  await page.getByLabel('รหัสสินค้า (SKU)').fill('nb-e2e-001');
  await page.getByLabel('ชื่อสินค้า (อังกฤษ)').fill('E2E Notebook');
  await page.getByLabel('ชื่อสินค้า (ไทย)').fill('โน้ตบุ๊กทดสอบ');
  await page.getByLabel('หมวดหมู่').selectOption({ label: 'อุปกรณ์ไอที › โน้ตบุ๊ก' });
  await page.getByLabel('หน่วยนับ').selectOption({ label: 'UNIT · เครื่อง' });
  await page.getByLabel('จุดต่ำสุด').fill('5');
  await page.getByLabel('จุดสูงสุด').fill('2');
  await page.getByLabel('จุดสั่งซื้อ').fill('1.5');
  await page.getByRole('button', { name: 'สร้าง' }).click();
  await expect(page.getByText('ต้องมากกว่าหรือเท่ากับจุดต่ำสุด')).toBeVisible();
  await expect(page.getByText('หน่วยนับนี้ไม่ใช้ทศนิยม')).toBeVisible();

  await page.getByLabel('จุดสูงสุด').fill('20');
  await page.getByLabel('จุดสั่งซื้อ').fill('8');
  await page.getByLabel('เป็นทรัพย์สิน (ออกรหัสทรัพย์สินเมื่อรับเข้า)').check();
  await expect(page.getByLabel('วิธีติดตาม')).toHaveValue('SERIALIZED');
  await page.getByLabel('ราคาอ้างอิงต่อหน่วย').fill('32500.50');
  await page.getByLabel('ผู้จำหน่ายหลัก').selectOption({ label: 'SUP-ITS · IT Supply Demo Co., Ltd.' });
  await page.getByRole('button', { name: 'เพิ่มคุณสมบัติ' }).click();
  await page.getByLabel('ชื่อคุณสมบัติ 1').fill('RAM');
  await page.getByLabel('ค่า 1').fill('16 GB');
  await page.getByRole('button', { name: 'สร้าง' }).click();

  // Detail page
  await expect(page.getByText('เพิ่มสินค้าเรียบร้อย')).toBeVisible();
  await expect(page.getByRole('heading', { name: /โน้ตบุ๊กทดสอบ/ })).toBeVisible();
  await expect(page.getByText('NB-E2E-001')).toBeVisible();
  await expect(page.getByText('32,500.50')).toBeVisible();
  await expect(page.getByText('16 GB')).toBeVisible();
  await expect(page.getByText('ยังไม่มีความเคลื่อนไหว')).toBeVisible();

  // Duplicate SKU is reported on the field.
  await page.goto('/products/new');
  await page.getByLabel('รหัสสินค้า (SKU)').fill('NB-E2E-001');
  await page.getByLabel('ชื่อสินค้า (อังกฤษ)').fill('Dup');
  await page.getByLabel('หมวดหมู่').selectOption({ label: 'อุปกรณ์ไอที › โน้ตบุ๊ก' });
  await page.getByLabel('หน่วยนับ').selectOption({ label: 'UNIT · เครื่อง' });
  await page.getByRole('button', { name: 'สร้าง' }).click();
  await expect(page.locator('#p-sku-error')).toBeVisible();

  // Search the list (URL keeps the filter), open, edit and deactivate.
  await page.goto('/products');
  await page.getByLabel('ค้นหา').fill('โน้ตบุ๊กทดสอบ');
  await expect(page).toHaveURL(/search=/);
  await expect(page.getByText('1 รายการ', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'NB-E2E-001' }).click();
  await page.getByRole('link', { name: 'แก้ไข' }).click();
  await page.getByLabel('ยี่ห้อ').fill('Lenovo');
  await page.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(page.getByText('บันทึกเรียบร้อย')).toBeVisible();
  await expect(page.getByText('Lenovo')).toBeVisible();
  await page.getByRole('button', { name: 'ปิดใช้งาน' }).click();
  await expect(page.getByText('เปลี่ยนสถานะเรียบร้อย')).toBeVisible();
  await expect(page.getByRole('heading').getByText('ปิดใช้งาน')).toBeVisible();
});

test('products: a product with stock shows its ledger and cannot be deactivated', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await page.goto('/products?stockStatus=NORMAL');
  await page.getByRole('table', { name: 'สินค้า' }).getByRole('row').nth(1).getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'คงเหลือตามคลัง' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'ความเคลื่อนไหว' }).getByRole('row')).not.toHaveCount(1);
  await expect(page.getByRole('button', { name: 'ปิดใช้งาน' })).toBeDisabled();
});

test('products: Excel import validates the whole file, then commits it', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await page.goto('/products');
  await page.getByRole('button', { name: 'นำเข้า Excel' }).click();
  const dialog = page.getByRole('dialog');

  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'ดาวน์โหลดแม่แบบ' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);

  // One bad row: nothing is saved and the row is reported.
  await dialog.getByLabel(/ไฟล์ .xlsx/).setInputFiles(
    xlsxFile([
      ['IMP-E2E-001', null, 'Imported pen', 'ปากกานำเข้า', 'OS-STA', 'PCS', null, null, 12, 10, 100],
      ['IMP-E2E-002', null, 'Bad unit', null, 'OS-STA', 'NOPE', null, null, 1, 0, null],
    ]),
  );
  await dialog.getByRole('button', { name: 'ตรวจสอบไฟล์' }).click();
  await expect(dialog.getByText(/พบข้อผิดพลาด 1 รายการ/)).toBeVisible();
  await expect(dialog.getByRole('table', { name: 'ปัญหา' })).toContainText('unitCode');

  // Fixed file: dry run, then confirm.
  await dialog.getByLabel(/ไฟล์ .xlsx/).setInputFiles(
    xlsxFile([
      ['IMP-E2E-001', null, 'Imported pen', 'ปากกานำเข้า', 'OS-STA', 'PCS', null, null, 12, 10, 100],
      ['IMP-E2E-002', null, 'Imported cable', 'สายนำเข้า', 'SP-CBL', 'M', null, null, 25.5, 0.5, null],
    ]),
  );
  await dialog.getByRole('button', { name: 'ตรวจสอบไฟล์' }).click();
  await expect(dialog.getByText('ไฟล์ถูกต้อง พร้อมนำเข้า')).toBeVisible();
  await expect(dialog.getByText('ทั้งหมด 2 แถว · เพิ่มใหม่ 2 · แก้ไข 0 · ไม่เปลี่ยนแปลง 0')).toBeVisible();
  await dialog.getByRole('button', { name: 'ยืนยันนำเข้า' }).click();
  await expect(page.getByText('นำเข้าสำเร็จ: เพิ่ม 2 · แก้ไข 0')).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.getByLabel('ค้นหา').fill('IMP-E2E');
  await expect(page.getByText('2 รายการ', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'สายนำเข้า' })).toBeVisible();

  // Export uses the same filters.
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'ส่งออก Excel' }).click();
  expect((await exported).suggestedFilename()).toMatch(/\.xlsx$/);
  await expect(page.getByText('ส่งออก 2 รายการ')).toBeVisible();
});

test('an employee can browse products but not manage them or see master data', async ({ page }) => {
  await login(page, 'somchai@example.com');
  await expect(page.getByRole('link', { name: 'ข้อมูลหลัก' })).toHaveCount(0);
  await page.getByRole('link', { name: 'สินค้า', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'สินค้า', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'เพิ่มสินค้า' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'นำเข้า Excel' })).toHaveCount(0);
  await page.goto('/products/new');
  await expect(page.getByRole('heading', { name: 'เพิ่มสินค้า' })).toHaveCount(0);
});
