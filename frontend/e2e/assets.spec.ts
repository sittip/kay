// Phase 7: asset register, repair cycle (send -> completed as broken), disposal with an ADJUSTMENT
// document, asset QR labels, and the employee's view of their own assets — real API and database.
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

async function openAsset(page: Page, serial: string) {
  await page.getByRole('link', { name: 'ทรัพย์สิน', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ทรัพย์สิน', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'ค้นหา' }).fill(serial);
  const table = page.getByRole('table', { name: 'ทรัพย์สิน' });
  await expect(table.getByRole('row')).toHaveCount(2); // header + 1
  await table.getByRole('link', { name: /^AST-\d{6}$/ }).click();
  await expect(page).toHaveURL(/\/assets\/[0-9a-f-]{36}$/);
}

test('asset lifecycle: repair, broken, dispose with an adjustment document, QR label', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await openAsset(page, 'UPS1K-0002');
  const code = (await page.locator('h1 .font-mono').textContent())!.trim();
  await expect(page.getByText('พร้อมใช้ (ในคลัง)').first()).toBeVisible();
  await expect(page.getByTestId('timeline-entry').first()).toContainText('รับเข้าคลัง');

  // Send to repair: client validation first, then the API.
  await page.getByRole('button', { name: 'ส่งซ่อม' }).click();
  const repairDialog = page.getByRole('dialog', { name: 'ส่งซ่อม' });
  await repairDialog.getByRole('button', { name: 'ส่งซ่อม' }).click();
  await expect(repairDialog.getByText('ต้องมีอย่างน้อย 3 ตัวอักษร')).toBeVisible();
  await repairDialog.getByLabel(/อาการเสีย/).fill('แบตเตอรี่เสื่อม สำรองไฟไม่ได้');
  await repairDialog.getByLabel('ร้านซ่อม (ระบุเอง)').fill('ศูนย์ UPS พระราม 9');
  await repairDialog.getByRole('button', { name: 'ส่งซ่อม' }).click();
  await expect(repairDialog).toBeHidden();
  await expect(page.getByText(/อยู่ระหว่างซ่อม \(RPR-\d{6}-\d{5}\)/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'จำหน่ายออก' })).toBeHidden();
  await expect(page.getByTestId('timeline-entry').first()).toContainText('ส่งซ่อม');

  // Completed but broken -> DAMAGED.
  await page.getByRole('button', { name: 'ซ่อมเสร็จ' }).click();
  const complete = page.getByRole('dialog', { name: 'ซ่อมเสร็จ' });
  await complete.getByLabel(/สภาพหลังซ่อม/).selectOption('BROKEN');
  await expect(complete.getByText('สถานะหลังบันทึก: ชำรุด')).toBeVisible();
  await complete.getByLabel('ค่าซ่อม (บาท)').fill('abc');
  await complete.getByRole('button', { name: 'ซ่อมเสร็จ' }).click();
  await expect(complete.getByRole('alert')).toBeVisible();
  await complete.getByLabel('ค่าซ่อม (บาท)').fill('850');
  await complete.getByLabel('ผลการซ่อม').fill('บอร์ดชาร์จไหม้ ไม่คุ้มซ่อม');
  await complete.getByRole('button', { name: 'ซ่อมเสร็จ' }).click();
  await expect(complete).toBeHidden();
  await expect(page.locator('h1').getByText('ชำรุด').first()).toBeVisible();
  await page.getByRole('tab', { name: 'การซ่อม' }).click();
  await expect(page.getByRole('cell', { name: '850.00' })).toBeVisible();

  // Dispose: the code must be typed to confirm.
  await page.getByRole('button', { name: 'จำหน่ายออก' }).click();
  const dispose = page.getByRole('dialog', { name: 'จำหน่ายออก' });
  await dispose.getByLabel(/วิธีจำหน่าย/).selectOption('SOLD');
  await dispose.getByLabel('มูลค่าที่ได้รับ (บาท)').fill('300');
  await dispose.getByLabel(/เหตุผล/).fill('ขายซากให้ผู้รับซื้อ');
  await dispose.getByLabel(/พิมพ์รหัส/).fill('AST-WRONG');
  await dispose.getByRole('button', { name: 'ยืนยันจำหน่าย' }).click();
  await expect(dispose.getByText('รหัสไม่ตรงกับทรัพย์สินนี้')).toBeVisible();
  await dispose.getByLabel(/พิมพ์รหัส/).fill(code.toLowerCase());
  await dispose.getByRole('button', { name: 'ยืนยันจำหน่าย' }).click();
  await expect(dispose).toBeHidden();
  await expect(page.getByText('ทรัพย์สินนี้ถูกจำหน่ายแล้ว')).toBeVisible();
  await expect(page.getByRole('button', { name: 'ส่งซ่อม' })).toBeHidden();

  // The adjustment document is a normal stock document.
  await page.getByRole('link', { name: /^ADJ-\d{6}-\d{5}$/ }).first().click();
  await expect(page).toHaveURL(/\/stock-transactions\/[0-9a-f-]{36}$/);
  await expect(page.getByText('ปรับปรุงยอด').first()).toBeVisible();
  await expect(page.getByRole('link', { name: code })).toBeVisible();

  // Back to the asset: print its QR label.
  await page.getByRole('link', { name: code }).click();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'พิมพ์ป้าย QR' }).click();
  const popup = await popupPromise;
  await expect(popup.getByTestId('asset-label')).toHaveCount(1);
  await expect(popup.getByTestId('asset-label')).toContainText(code);
  await expect(popup.getByTestId('asset-label')).toContainText('SN UPS1K-0002');
});

test('employee sees only the assets they hold', async ({ page }) => {
  await login(page, 'somchai@example.com');
  await page.getByRole('link', { name: 'ทรัพย์สิน', exact: true }).click();
  await expect(page.getByText('ทรัพย์สินที่คุณถือครองอยู่')).toBeVisible();
  await expect(page.getByRole('link', { name: 'งานซ่อม' })).toHaveCount(0);
  const rows = page.getByRole('table', { name: 'ทรัพย์สิน' }).getByRole('row');
  await expect(rows.filter({ hasText: 'DL5440-0001' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'P2425H-0001' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'UPS1K-' })).toHaveCount(0);

  await rows.filter({ hasText: 'DL5440-0001' }).getByRole('link', { name: /^AST-/ }).click();
  await expect(page.getByText('เบิกใช้งาน').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'ส่งซ่อม' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'แก้ไข' })).toBeHidden();
});

test('scanning: an asset QR or serial number opens the asset', async ({ page }) => {
  await login(page, 'staff.bkk@example.com');
  await page.getByRole('link', { name: 'ทรัพย์สิน', exact: true }).click();
  await page.getByRole('button', { name: 'สแกน' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill('LNT14-0002');
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page).toHaveURL(/\/assets\/[0-9a-f-]{36}$/);
  const code = (await page.locator('h1 .font-mono').textContent())!.trim();
  await expect(page.getByText('SN LNT14-0002')).toBeVisible();

  await page.goto('/assets');
  await page.getByRole('button', { name: 'สแกน' }).click();
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill(`ast:${code.toLowerCase()}`);
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page.locator('h1 .font-mono')).toHaveText(code);
});
