// Phase 5: warehouses, the location tree, bulk grid, rename / deactivation, QR labels and scanning,
// against the real API and database.
import { expect, type Page, test } from '@playwright/test';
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

async function openWarehouse(page: Page, code: string) {
  await page.getByRole('link', { name: 'คลังและตำแหน่งจัดเก็บ' }).click();
  await expect(page.getByRole('heading', { name: 'คลังสินค้า', exact: true })).toBeVisible();
  await page.getByTestId(`warehouse-${code}`).getByRole('link', { name: 'ตำแหน่งจัดเก็บ' }).click();
  await expect(page.getByRole('tree', { name: 'โครงสร้างตำแหน่ง' })).toBeVisible();
}

async function selectInTree(page: Page, fullCode: string) {
  await page.getByLabel('ค้นหารหัสหรือชื่อตำแหน่ง').fill(fullCode);
  // The select button's name starts with the level badge (the expand button's with ขยาย / ย่อ).
  await page.getByRole('tree').getByRole('button', { name: new RegExp(`^(โซน|Rack|Shelf|Slot) ${fullCode}(\\s|$)`) }).click();
  await expect(page.getByTestId('location-title')).toHaveText(fullCode);
}

test('location tree: browse, contents and QR of a stocked slot', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await openWarehouse(page, 'WH-BKK-HQ');
  await expect(page.getByText('3 โซน · 6 ชั้นวาง · 18 ชั้น · 72 ช่อง')).toBeVisible();

  // Expand A > A-01 by hand.
  await page.getByRole('button', { name: 'ขยาย A', exact: true }).click();
  await page.getByRole('button', { name: 'ขยาย A-01', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: /A-01-01\b/ }).first()).toBeVisible();

  await selectInTree(page, 'A-01-01-01');
  await expect(page.locator('svg[data-qr="LOC:WH-BKK-HQ:A-01-01-01"]')).toBeVisible();
  await expect(page.getByText('ความจุ')).toBeVisible();
  await expect(page.getByRole('table', { name: 'สินค้าในตำแหน่งนี้' })).toBeVisible();

  // The breadcrumb leads back up the tree.
  await page.getByRole('navigation', { name: 'เส้นทางตำแหน่ง' }).getByRole('button', { name: 'A', exact: true }).click();
  await expect(page.getByTestId('location-title')).toHaveText('A');
  await expect(page).toHaveURL(/location=/);
});

test('layout changes: bulk grid, rename with relabel, deactivation and label sheet', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await openWarehouse(page, 'WH-BKK-IT');

  // Zone E2E with racks 01-02, one shelf each and slots 01-03: 1 + 2 + 2 + 6 = 11 locations.
  await page.getByRole('button', { name: 'สร้างแบบกริด' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('รูปแบบรหัส').selectOption('list');
  await dialog.getByLabel('รหัส (คั่นด้วย , หรือเว้นวรรค)').fill('e2e');
  await dialog.getByRole('button', { name: 'เพิ่มระดับ' }).click();
  await dialog.getByLabel('ถึง').nth(0).fill('2');
  await dialog.getByRole('button', { name: 'เพิ่มระดับ' }).click();
  await dialog.getByLabel('ถึง').nth(1).fill('1');
  await dialog.getByRole('button', { name: 'เพิ่มระดับ' }).click();
  await dialog.getByLabel('ถึง').nth(2).fill('3');
  await dialog.getByLabel('ความจุต่อช่อง').fill('15');
  await expect(dialog.getByText('รวม 11 ตำแหน่ง')).toBeVisible();
  await expect(dialog.getByTestId('bulk-sample')).toContainText('E2E-01-01-01');
  await dialog.getByRole('button', { name: 'สร้าง 11 ตำแหน่ง' }).click();
  await expect(page.getByText('สร้างใหม่ 11 ตำแหน่ง (มีอยู่แล้ว 0)')).toBeVisible();
  await expect(dialog).toBeHidden();

  // Add one slot by hand below E2E-01-01; a duplicate code is reported on the field.
  await selectInTree(page, 'E2E-01-01');
  await page.getByRole('button', { name: 'เพิ่มช่องเก็บ (Slot)' }).click();
  await dialog.getByLabel('รหัส').fill('03');
  await dialog.getByRole('button', { name: 'สร้าง' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('รหัส').fill('04');
  await dialog.getByRole('button', { name: 'สร้าง' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('location-title')).toHaveText('E2E-01-01-04');

  // Renaming rack 02 relabels everything below it.
  await selectInTree(page, 'E2E-02');
  await page.getByRole('button', { name: 'แก้ไข', exact: true }).click();
  await dialog.getByLabel('รหัส').fill('09');
  await expect(dialog.getByText('รหัสตำแหน่งจะเปลี่ยน')).toBeVisible();
  await dialog.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.getByText('เปลี่ยนรหัสแล้ว กรุณาพิมพ์ป้าย QR ใหม่')).toBeVisible();
  await expect(page.getByTestId('location-title')).toHaveText('E2E-09');
  await selectInTree(page, 'E2E-09-01-03');

  // Deactivating rack 01 takes its shelf and slots with it; they leave the tree.
  await selectInTree(page, 'E2E-01');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'ปิดใช้งาน' }).click();
  await expect(page.getByText('เปลี่ยนสถานะเรียบร้อย')).toBeVisible();
  await page.getByLabel('ค้นหารหัสหรือชื่อตำแหน่ง').fill('E2E-01');
  await expect(page.getByText('ไม่พบตำแหน่งที่ค้นหา')).toBeVisible();

  // Label sheet of the zone: the active locations only (zone + rack 09 + shelf + 3 slots).
  await selectInTree(page, 'E2E');
  await page.getByRole('link', { name: 'พิมพ์ป้ายทั้งกลุ่ม' }).click();
  await expect(page.getByRole('heading', { name: 'ป้าย QR ตำแหน่งจัดเก็บ' })).toBeVisible();
  await expect(page.getByTestId('qr-label')).toHaveCount(6);
  await page.getByLabel('ระดับ').selectOption('SLOT');
  await expect(page.getByTestId('qr-label')).toHaveCount(3);
  await expect(page.locator('svg[data-qr="LOC:WH-BKK-IT:E2E-09-01-01"]')).toBeVisible();
});

test('scanning: a location label opens the location, a SKU opens the product', async ({ page }) => {
  await login(page, 'staff.bkk@example.com');
  await page.getByRole('link', { name: 'คลังและตำแหน่งจัดเก็บ' }).click();
  await page.getByRole('button', { name: 'สแกน' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill('loc:wh-bkk-hq:b-02-03-04');
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page.getByTestId('location-title')).toHaveText('B-02-03-04');
  await expect(page.getByRole('treeitem', { selected: true })).toBeVisible();

  await page.getByRole('button', { name: 'สแกน' }).click();
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill('LOC:WH-BKK-HQ:Z-99');
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page.getByText('ไม่พบ "LOC:WH-BKK-HQ:Z-99"')).toBeVisible();
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill('SP-RJ45-C6');
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/);
});

test('access: branch staff see only their warehouse and cannot change the layout', async ({ page }) => {
  await login(page, 'staff.cnx@example.com');
  await page.getByRole('link', { name: 'คลังและตำแหน่งจัดเก็บ' }).click();
  await expect(page.getByTestId('warehouse-WH-CNX')).toBeVisible();
  await expect(page.getByTestId('warehouse-WH-BKK-HQ')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'เพิ่มคลังสินค้า' })).toHaveCount(0);

  await page.getByTestId('warehouse-WH-CNX').getByRole('link', { name: 'ตำแหน่งจัดเก็บ' }).click();
  await expect(page.getByRole('tree')).toBeVisible();
  await expect(page.getByRole('button', { name: 'เพิ่มโซน' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'สร้างแบบกริด' })).toHaveCount(0);
});
