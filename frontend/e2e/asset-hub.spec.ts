// ASSET HUB Phase 2: custom roles, audit log viewer, system settings and repair-enabled products,
// against the real API and database.
import { expect, type Page, test } from '@playwright/test';
import { E2E } from './config';
import { goTo } from './nav';
import { mockSupabaseAuth } from './supabase-mock';

async function login(page: Page, email: string) {
  await mockSupabaseAuth(page);
  await page.goto('/login');
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(E2E.password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByTestId('current-user-name')).toBeVisible();
}

test('custom role: create, grant a permission, delete; each step is in the audit log', async ({ page }) => {
  await login(page, 'admin@example.com');
  await goTo(page, 'บทบาทและสิทธิ์');
  await expect(page.getByRole('heading', { name: 'บทบาทและสิทธิ์' })).toBeVisible();

  // The code format is checked before the request.
  await page.getByRole('button', { name: 'สร้างบทบาทใหม่' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('รหัสบทบาท').fill('bad code!');
  await dialog.getByLabel('ชื่อบทบาท (อังกฤษ)').fill('Store Supervisor');
  await dialog.getByRole('button', { name: 'บันทึก' }).click();
  await expect(dialog.getByText('ตัวพิมพ์ใหญ่ A-Z ตัวเลข และ _ เช่น STORE_SUPERVISOR').last()).toBeVisible();

  await dialog.getByLabel('รหัสบทบาท').fill('store_supervisor');
  await dialog.getByLabel('ชื่อบทบาท (ไทย)').fill('หัวหน้าคลังทดสอบ');
  await dialog.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.getByText('สร้างบทบาทเรียบร้อย')).toBeVisible();

  // The new role is selected: custom badge, nothing granted yet, scope editable.
  await expect(page.getByText('สร้างเอง', { exact: true })).toBeVisible();
  const reportRead = page.getByRole('checkbox', { name: /ดูรายงาน\s*report\.read/ });
  await expect(reportRead).not.toBeChecked();
  await reportRead.check();
  await page.getByLabel('ขอบเขตคลัง').selectOption('VIEW_ALL');
  await page.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(page.getByText('บันทึกเรียบร้อย')).toBeVisible();

  // Saved for real: a reload shows the grant.
  await page.reload();
  await page.getByRole('button', { name: /หัวหน้าคลังทดสอบ/ }).click();
  await expect(page.getByRole('checkbox', { name: /ดูรายงาน\s*report\.read/ })).toBeChecked();
  await expect(page.getByLabel('ขอบเขตคลัง')).toHaveValue('VIEW_ALL');

  // System roles cannot be deleted (no button); the custom one can.
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'ลบบทบาท' }).click();
  await expect(page.getByText('ลบบทบาทเรียบร้อย')).toBeVisible();
  await expect(page.getByRole('button', { name: /หัวหน้าคลังทดสอบ/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^ผู้ดูแลระบบสูงสุด/ }).click();
  await expect(page.getByRole('button', { name: 'ลบบทบาท' })).toHaveCount(0);

  // Audit log: the three role changes, with the data before and after.
  await goTo(page, 'บันทึกการใช้งาน (Audit Log)');
  await expect(page.getByRole('heading', { name: 'บันทึกการใช้งาน (Audit Log)' })).toBeVisible();
  await page.getByLabel('ข้อมูล', { exact: true }).selectOption('roles');
  await expect(page).toHaveURL(/entityType=roles/);
  await expect(page.getByRole('cell', { name: 'ROLE.CREATE' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ROLE.UPDATE' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ROLE.DELETE' })).toBeVisible();
  await page.getByLabel('การกระทำ').selectOption('ROLE.UPDATE');
  await expect(page.getByText('1 รายการ', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'รายละเอียด' }).first().click();
  await expect(page.getByText('ก่อนเปลี่ยน')).toBeVisible();
  await expect(page.getByText('หลังเปลี่ยน')).toBeVisible();
  await expect(page.getByText(/"report\.read"/)).toBeVisible();

  // A reversed date range is explained, not sent.
  await page.getByLabel('ตั้งแต่วันที่').fill('2026-12-31');
  await page.getByLabel('ถึงวันที่').fill('2026-01-01');
  await expect(page.getByText('วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่มต้น')).toBeVisible();
});

test('system settings: invalid values are refused, a valid change is saved and audited', async ({ page }) => {
  await login(page, 'admin@example.com');
  await goTo(page, 'ตั้งค่าระบบ');
  await expect(page.getByRole('heading', { name: 'ตั้งค่าระบบ' })).toBeVisible();

  const row = page.getByTestId('setting-asset.warranty_alert_days');
  const input = row.getByLabel('asset.warranty_alert_days');
  await input.fill('abc');
  await row.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row.getByRole('alert')).toBeVisible();

  await input.fill('45');
  await expect(row.getByRole('alert')).toHaveCount(0);
  await row.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.getByText('บันทึกเรียบร้อย')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('setting-asset.warranty_alert_days').getByLabel('asset.warranty_alert_days')).toHaveValue('45');

  await page.goto('/audit-logs?action=SETTING.UPDATE');
  await expect(page.getByRole('cell', { name: 'SETTING.UPDATE' })).toBeVisible();
  await page.getByRole('button', { name: 'รายละเอียด' }).first().click();
  await expect(page.getByText(/"key": "asset\.warranty_alert_days"/).first()).toBeVisible();
  await expect(page.getByText(/"value": 45/)).toBeVisible();
});

test('repair-enabled products: only serialized IT / electronic equipment', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await page.goto('/products/new');
  await page.getByLabel('รหัสสินค้า (SKU)').fill('INK-RPR-E2E');
  await page.getByLabel('ชื่อสินค้า (อังกฤษ)').fill('E2E Toner');
  await page.getByLabel('หมวดหมู่').selectOption({ label: 'วัสดุสิ้นเปลือง › หมึกพิมพ์' });
  await page.getByLabel('หน่วยนับ').selectOption({ label: 'CART · ตลับ' });
  await page.getByLabel('เปิดใช้งานแจ้งซ่อม (เฉพาะอุปกรณ์ IT / อิเล็กทรอนิกส์แบบ Serial)').check();
  await page.getByRole('button', { name: 'สร้าง' }).click();
  await expect(page.getByText('เปิดแจ้งซ่อมได้เฉพาะสินค้าแบบ Serial ในหมวดอุปกรณ์ IT หรือครุภัณฑ์อิเล็กทรอนิกส์')).toBeVisible();

  await page.goto('/products/new');
  await page.getByLabel('รหัสสินค้า (SKU)').fill('MON-RPR-E2E');
  await page.getByLabel('ชื่อสินค้า (อังกฤษ)').fill('E2E Monitor');
  await page.getByLabel('ชื่อสินค้า (ไทย)').fill('จอภาพแจ้งซ่อมทดสอบ');
  await page.getByLabel('หมวดหมู่').selectOption({ label: 'อุปกรณ์ไอที › จอภาพ' });
  await page.getByLabel('หน่วยนับ').selectOption({ label: 'UNIT · เครื่อง' });
  await page.getByLabel('เป็นทรัพย์สิน (ออกรหัสทรัพย์สินเมื่อรับเข้า)').check();
  await expect(page.getByLabel('วิธีติดตาม')).toHaveValue('SERIALIZED');
  await page.getByLabel('เปิดใช้งานแจ้งซ่อม (เฉพาะอุปกรณ์ IT / อิเล็กทรอนิกส์แบบ Serial)').check();
  await page.getByRole('button', { name: 'สร้าง' }).click();
  await expect(page.getByText('เพิ่มสินค้าเรียบร้อย')).toBeVisible();
  await expect(page.getByRole('heading', { name: /จอภาพแจ้งซ่อมทดสอบ/ })).toBeVisible();
  await expect(page.getByText('แจ้งซ่อมได้', { exact: true })).toBeVisible();
});

test('sign-in history: every sign-in is listed with method, IP and device; per user from the user page', async ({ page }) => {
  await login(page, 'admin@example.com');
  await page.goto('/audit-logs');
  await page.getByRole('tab', { name: 'ประวัติการเข้าสู่ระบบ' }).click();
  await expect(page).toHaveURL(/view=signins/);
  const rows = page.getByTestId('sign-in-row');
  await expect(rows.first()).toContainText('admin@example.com'); // newest first: this sign-in
  await expect(rows.first()).toContainText('รหัสผ่าน');
  await expect(rows.first()).toContainText(/Chrome \d+/);

  // A user's own history, from the user page.
  await page.goto('/users');
  await page.getByRole('link', { name: /admin@example\.com|ผู้ดูแลระบบ/ }).first().click();
  await page.getByRole('link', { name: 'ประวัติการเข้าสู่ระบบ' }).click();
  await expect(page).toHaveURL(/view=signins&actorId=/);
  await expect(page.getByText('แสดงเฉพาะผู้ใช้ที่เลือก')).toBeVisible();
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasNotText: 'admin@example.com' })).toHaveCount(0);
});

test('an employee cannot open the audit log or the system settings', async ({ page }) => {
  await login(page, 'somchai@example.com');
  await page.goto('/audit-logs');
  await expect(page.getByText('ไม่มีสิทธิ์เข้าถึง')).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByText('ไม่มีสิทธิ์เข้าถึง')).toBeVisible();
});

test('the assigned technician issues and returns spare parts of their repair (repair.parts.issue)', async ({ page, browser }) => {
  // An inventory admin reports a repair of an IT-store notebook and hands it to the technician.
  await login(page, 'inventory.admin@example.com');
  await goTo(page, 'จัดการครุภัณฑ์');
  await page.getByRole('textbox', { name: 'ค้นหา' }).fill('DL5440-0007');
  const assets = page.getByRole('table', { name: 'ทรัพย์สิน' });
  await expect(assets.getByRole('row')).toHaveCount(2);
  await assets.getByRole('link', { name: /^AST-\d{6}$/ }).click();
  await page.getByRole('link', { name: 'แจ้งซ่อม', exact: true }).click();
  await page.getByLabel(/ประเภทปัญหา/).selectOption('HARDWARE_FAILURE');
  await page.getByLabel(/อาการเสีย/).fill('เครื่องค้าง แรมเสีย');
  await page.getByRole('button', { name: 'ส่งใบแจ้งซ่อม' }).click();
  await expect(page).toHaveURL(/\/repairs\/[0-9a-f-]{36}$/);
  const repairUrl = page.url();
  await page.getByRole('button', { name: 'รับเรื่อง', exact: true }).click();
  const receive = page.getByRole('dialog', { name: /^รับเรื่อง · REP-/ });
  const technician = receive.getByLabel('ช่างผู้รับผิดชอบ');
  await technician.selectOption((await technician.locator('option', { hasText: 'Chatchai Fix' }).getAttribute('value'))!);
  await receive.getByRole('button', { name: 'รับเรื่อง' }).click();
  await expect(receive).toBeHidden();

  // The technician issues one RAM module from the IT store to themselves, then returns it.
  const techContext = await browser.newContext();
  const tech = await techContext.newPage();
  await login(tech, 'technician@example.com');
  await tech.goto(repairUrl);
  await expect(tech.locator('h1')).toContainText('รับเรื่องแล้ว');
  await tech.getByRole('button', { name: 'เบิกอะไหล่', exact: true }).click();
  const issue = tech.getByRole('dialog', { name: /^เบิกอะไหล่ · REP-/ });
  const warehouse = issue.getByLabel('คลัง');
  // Only the warehouse the technician may operate is offered.
  await expect(warehouse.locator('option', { hasText: 'WH-BKK-IT' })).toHaveCount(1);
  await expect(warehouse.locator('option', { hasText: 'WH-BKK-HQ' })).toHaveCount(0);
  await warehouse.selectOption((await warehouse.locator('option', { hasText: 'WH-BKK-IT' }).getAttribute('value'))!);
  const line = issue.getByTestId('part-line-0');
  await line.getByLabel('สินค้ารายการที่ 1').fill('SP-RAM-16G');
  await tech.getByRole('option').filter({ hasText: 'SP-RAM-16G' }).first().getByRole('button').click();
  const slot = line.getByLabel('เบิกจากตำแหน่ง');
  await expect(slot.locator('option', { hasText: /^A-01-02-01/ }).first()).toBeAttached();
  await slot.selectOption((await slot.locator('option', { hasText: /^A-01-02-01/ }).first().getAttribute('value'))!);
  await line.getByLabel(/^จำนวน/).fill('1');
  // A serialized part: the other IT-store notebook, chosen by asset (decision A: it leaves the books).
  await issue.getByRole('button', { name: 'เพิ่มอะไหล่' }).click();
  const unit = issue.getByTestId('part-line-1');
  await unit.getByLabel('สินค้ารายการที่ 2').fill('NB-DELL-5440');
  await tech.getByRole('option').filter({ hasText: 'NB-DELL-5440' }).first().getByRole('button').click();
  const asset = unit.getByLabel('ทรัพย์สินที่ใช้เป็นอะไหล่');
  await expect(asset.locator('option', { hasText: 'DL5440-0006' })).toHaveCount(1);
  await expect(asset.locator('option', { hasText: 'DL5440-0007' })).toHaveCount(0);
  await asset.selectOption((await asset.locator('option', { hasText: 'DL5440-0006' }).getAttribute('value'))!);
  await issue.getByRole('button', { name: 'เบิกอะไหล่' }).click();
  await expect(issue).toBeHidden();
  const parts = tech.getByTestId('repair-part');
  await expect(parts).toHaveCount(2);
  await expect(parts.first()).toContainText(/OUT-\d{4}-\d{6}/);
  const usedUnit = parts.filter({ hasText: 'NB-DELL-5440' });
  await expect(usedUnit.getByTestId('repair-part-asset')).toContainText('DL5440-0006');

  await tech.getByRole('button', { name: 'คืนอะไหล่ที่ไม่ได้ใช้', exact: true }).click();
  const back = tech.getByRole('dialog', { name: /^คืนอะไหล่ที่ไม่ได้ใช้ · REP-/ });
  await back.getByTestId('return-part').filter({ hasText: 'SP-RAM-16G' }).getByLabel('จำนวนที่คืน').fill('1');
  await back.getByTestId('return-part').filter({ hasText: 'DL5440-0006' }).getByLabel('คืนทรัพย์สินนี้').check();
  await back.getByRole('button', { name: 'คืนอะไหล่ที่ไม่ได้ใช้' }).click();
  await expect(back).toBeHidden();
  await expect(parts.first().locator('td').last()).toHaveText('0');
  await expect(usedUnit.locator('td').last()).toHaveText('0');
  await expect(tech.getByRole('button', { name: 'คืนอะไหล่ที่ไม่ได้ใช้', exact: true })).toBeHidden();
  // The returned notebook is back on the shelf.
  await usedUnit.getByTestId('repair-part-asset').click();
  await expect(tech.locator('h1')).toContainText('พร้อมใช้งาน');
  await techContext.close();

  // Clean up: the request is cancelled, the notebook goes back on the shelf.
  await page.reload();
  await page.getByRole('button', { name: 'ยกเลิกใบแจ้งซ่อม' }).click();
  const cancel = page.getByRole('dialog', { name: /^ยกเลิกใบแจ้งซ่อม · REP-/ });
  await cancel.getByLabel(/เหตุผลที่ยกเลิก/).fill('ทดสอบเบิกอะไหล่เสร็จ');
  await cancel.getByRole('button', { name: 'ยกเลิกใบแจ้งซ่อม' }).click();
  await expect(page.locator('h1')).toContainText('ยกเลิก');
});
