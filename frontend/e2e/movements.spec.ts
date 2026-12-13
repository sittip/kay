// Phase 8: transfer between warehouses and its reversal (once only), return of issued goods with an
// over-return caught on the line, adjustment with before / after, and a blind stock count from scan to
// posted count adjustment — against the real API and database.
import { expect, type Locator, type Page, test } from '@playwright/test';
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

/** Selects the first option whose text matches (option values are ids). */
async function choose(select: Locator, pattern: RegExp) {
  await expect(select.locator('option', { hasText: pattern }).first()).toBeAttached();
  const value = await select
    .locator('option')
    .evaluateAll((options, source) => options.find((o) => new RegExp(source).test(o.textContent ?? ''))?.getAttribute('value') ?? '', pattern.source);
  await select.selectOption(value);
}

async function pickProduct(page: Page, line: Locator, lineNo: number, sku: string) {
  await line.getByLabel(`สินค้ารายการที่ ${lineNo}`).fill(sku);
  await page.getByRole('option').filter({ hasText: sku }).first().getByRole('button').click();
  await expect(line.getByText(sku)).toBeVisible();
}

test('transfer between warehouses, then reversed once by an administrator', async ({ page, browser }) => {
  await login(page, 'staff.bkk@example.com');
  await goTo(page, 'โอนย้าย');
  await expect(page.getByRole('heading', { name: 'โอนย้ายสินค้า' })).toBeVisible();

  await choose(page.getByLabel('คลังต้นทาง'), /^WH-BKK-HQ/);
  await choose(page.getByLabel('คลังปลายทาง'), /^WH-BKK-IT/);
  const line = page.getByTestId('line-0');
  await pickProduct(page, line, 1, 'ACC-MOUSE-USB');
  await choose(line.getByLabel('ตำแหน่งต้นทาง'), /^B-02-01-01/);
  await line.getByLabel(/^จำนวน/).fill('5');
  await choose(line.getByLabel('ตำแหน่งปลายทาง'), /^A-02-02-03/);
  await page.getByRole('button', { name: 'บันทึกโอนย้าย' }).click();

  await expect(page.getByRole('heading', { name: /TRF-\d{4}-\d{6}/ })).toBeVisible();
  const transferUrl = page.url();
  await expect(page.getByText('WH-BKK-IT · ')).toBeVisible();
  await expect(page.getByRole('table').getByText('B-02-01-01 → A-02-02-03')).toBeVisible();
  // Quantities only: no cost or value on the document.
  await expect(page.getByRole('table')).not.toContainText(/มูลค่า|ต้นทุน|ราคา/);
  // Warehouse staff may not reverse.
  await expect(page.getByRole('button', { name: 'กลับรายการ' })).toHaveCount(0);

  // An administrator (own browser context) reverses it.
  const adminContext = await browser.newContext({ baseURL: E2E.webUrl, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  page = await adminContext.newPage();
  await login(page, 'admin@example.com');
  await page.goto(transferUrl);
  await page.getByRole('button', { name: 'กลับรายการ' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'ยืนยันกลับรายการ' }).click();
  await expect(dialog.getByText('ต้องมีอย่างน้อย 3 ตัวอักษร')).toBeVisible();
  await dialog.getByLabel('เหตุผลการกลับรายการ').fill('โอนผิดคลัง');
  await dialog.getByRole('button', { name: 'ยืนยันกลับรายการ' }).click();

  await expect(page.getByRole('heading', { name: /REV-\d{4}-\d{6}/ })).toBeVisible();
  await expect(page.getByText('โอนผิดคลัง')).toBeVisible();
  await expect(page.getByRole('table').getByText('A-02-02-03 → B-02-01-01')).toBeVisible();
  await page.getByRole('link', { name: /TRF-\d{4}-\d{6}/ }).click();
  await expect(page.getByText('กลับรายการแล้ว')).toBeVisible();
  await expect(page.getByRole('link', { name: /REV-\d{4}-\d{6}/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'กลับรายการ' })).toHaveCount(0);
  await adminContext.close();
});

test('return of issued goods: more than is out is refused on the line', async ({ page }) => {
  await login(page, 'staff.bkk@example.com');
  await goTo(page, 'รับคืน');
  await expect(page.getByRole('heading', { name: 'รับคืนสินค้า' })).toBeVisible();

  await page.getByLabel(/^ค้นหาเลขที่ใบเบิก/).fill('SP-RJ45-C6');
  const row = page.locator('[data-testid^="returnable-"]').filter({ hasText: 'SP-RJ45-C6' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/Somchai|สมชาย/);
  await row.getByRole('button', { name: /^เลือก/ }).click();

  await choose(page.getByLabel('คืนเข้าคลัง', { exact: true }), /^WH-BKK-HQ/);
  const line = page.getByTestId('line-0');
  await expect(line.getByLabel('จำนวน')).toHaveValue('4');
  await line.getByLabel('จำนวน').fill('5');
  await choose(line.getByLabel('รับเข้าตำแหน่ง'), /^B-01-01-02/);
  await page.getByRole('button', { name: 'บันทึกรับคืน' }).click();
  await expect(line.getByText('เกินจำนวนที่ยังไม่คืน')).toBeVisible();

  await line.getByLabel('จำนวน').fill('3');
  await page.getByRole('button', { name: 'บันทึกรับคืน' }).click();
  await expect(page.getByRole('heading', { name: /RTN-\d{4}-\d{6}/ })).toBeVisible();
  await expect(page.getByRole('table').getByText('+ B-01-01-02')).toBeVisible();
  await expect(page.getByText('สภาพ: ดี')).toBeVisible();

  // Only one unit is still out now.
  await goTo(page, 'รับคืน');
  await page.getByLabel(/^ค้นหาเลขที่ใบเบิก/).fill('SP-RJ45-C6');
  await expect(page.locator('[data-testid^="returnable-"]').filter({ hasText: 'SP-RJ45-C6' }).getByRole('cell').nth(4)).toHaveText(/^1\s/);
});

test('branch staff adjust a slot, then count it blind and post the variance', async ({ page }) => {
  await login(page, 'staff.cnx@example.com');

  // Adjustment: 40 -> 38 reams of paper.
  await goTo(page, 'ปรับปรุงยอด');
  await expect(page.getByRole('heading', { name: 'ปรับปรุงยอดสินค้า' })).toBeVisible();
  const line = page.getByTestId('line-0');
  await pickProduct(page, line, 1, 'OS-PAPER-A4');
  await choose(line.getByLabel('ตำแหน่ง', { exact: true }), /^A-01-01-01/);
  await expect(page.getByTestId('delta-0')).toContainText('40');
  await line.getByLabel(/^ยอดที่ถูกต้อง/).fill('38');
  await expect(page.getByTestId('delta-0')).toContainText('-2');
  await line.getByLabel('ประเภทเหตุผล').selectOption('LOST');
  await line.getByLabel('เหตุผล', { exact: true }).fill('กระดาษหาย 2 รีม');
  await page.getByRole('button', { name: 'บันทึกปรับปรุงยอด' }).click();
  await expect(page.getByRole('heading', { name: /ADJ-\d{4}-\d{6}/ })).toBeVisible();
  await expect(page.getByRole('table').getByText('สูญหาย · 40 → 38')).toBeVisible();

  // Blind count of shelf A-01-01.
  await goTo(page, 'ตรวจนับ');
  await page.getByRole('button', { name: 'สร้างใบตรวจนับ' }).click();
  const dialog = page.getByRole('dialog');
  await choose(dialog.getByLabel('ขอบเขต'), /^\s*A-01-01(?!-)/);
  await dialog.getByRole('button', { name: 'สร้าง', exact: true }).click();
  await expect(page.getByRole('heading', { name: /CNT-/ })).toBeVisible();
  await page.getByRole('button', { name: 'เริ่มนับ' }).click();
  await expect(page.getByText('กำลังนับ', { exact: true })).toBeVisible();
  // Blind: no book quantities while counting.
  await expect(page.getByRole('columnheader', { name: 'ยอดตอนนับ' })).toHaveCount(0);

  // Scan: the slot label, then the product, setting 37.
  await page.getByLabel('รหัสที่สแกน').fill('LOC:WH-CNX:A-01-01-01');
  await page.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(page.getByLabel('ตำแหน่ง', { exact: true })).not.toHaveValue('');
  await page.getByLabel('รูปแบบ').selectOption('SET');
  await page.getByLabel('จำนวน', { exact: true }).fill('37');
  await page.getByLabel('รหัสที่สแกน').fill('OS-PAPER-A4');
  await page.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(page.getByTestId('last-scan')).toContainText('37');

  // Type the toner count.
  await page.getByLabel('จำนวนที่นับได้ CS-TONER-26A ที่ A-01-01-02').fill('2');
  await page.getByRole('button', { name: 'บันทึก (1)' }).click();
  await expect(page.getByText('บันทึกผลนับ 1 รายการแล้ว')).toBeVisible();

  await page.getByRole('button', { name: 'ปิดการนับ' }).click();
  await expect(page.getByRole('columnheader', { name: 'ยอดตอนนับ' })).toBeVisible();
  await expect(page.getByTestId('count-line-OS-PAPER-A4-A-01-01-01')).toContainText('-1');

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'อนุมัติและปรับยอด' }).click();
  await expect(page.getByText('ปรับยอดจากการตรวจนับเรียบร้อย')).toBeVisible();
  await expect(page.getByText('ปรับยอดแล้ว', { exact: true }).first()).toBeVisible();
  await page.getByRole('link', { name: /CNA-\d{4}-\d{6}/ }).first().click();
  await expect(page.getByRole('heading', { name: /CNA-\d{4}-\d{6}/ })).toBeVisible();
  await expect(page.getByRole('table').getByText('ผลต่างจากการตรวจนับ · 38 → 37')).toBeVisible();
});

test('a stock count records the condition of an asset; posting turns it DAMAGED without a stock document', async ({ page }) => {
  await login(page, 'admin@example.com');
  await goTo(page, 'ตรวจนับ');
  await page.getByRole('button', { name: 'สร้างใบตรวจนับ' }).click();
  const dialog = page.getByRole('dialog');
  await choose(dialog.getByLabel('คลัง'), /^WH-BKK-HQ/);
  await choose(dialog.getByLabel('ขอบเขต'), /^\s*B-02-02-02/);
  await dialog.getByRole('button', { name: 'สร้าง', exact: true }).click();
  await expect(page.getByRole('heading', { name: /CNT-/ })).toBeVisible();
  await page.getByRole('button', { name: 'เริ่มนับ' }).click();
  await expect(page.getByText('กำลังนับ', { exact: true })).toBeVisible();

  // The condition can be recorded only once the asset is counted as found.
  const condition = page.getByLabel(/^สภาพที่พบของ AST-/);
  await expect(condition).toBeDisabled();
  await page.getByLabel('จำนวนที่นับได้ TL-MULTIMETER ที่ B-02-02-02').fill('1');
  await expect(condition).toBeEnabled();
  await expect(condition.locator('option').first()).toHaveText(/^ตามทะเบียน/);
  await condition.selectOption('DAMAGED');
  await page.getByRole('button', { name: 'บันทึก (1)' }).click();
  await expect(page.getByText('บันทึกผลนับ 1 รายการแล้ว')).toBeVisible();
  await expect(condition).toHaveValue('DAMAGED');

  await page.getByRole('button', { name: 'ปิดการนับ' }).click();
  await expect(page.getByTestId('count-line-TL-MULTIMETER-B-02-02-02')).toContainText('ชำรุด');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'อนุมัติและปรับยอด' }).click();
  await expect(page.getByText('ไม่มีผลต่าง ไม่ต้องออกเอกสารปรับยอด')).toBeVisible();
  await expect(page.getByTestId('count-condition-changes')).toHaveText('ปรับสภาพครุภัณฑ์ตามที่พบ 1 รายการ');

  // The asset is now damaged on its shelf: not issuable.
  await goTo(page, 'จัดการครุภัณฑ์');
  await expect(page.getByRole('heading', { name: 'ทรัพย์สิน', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'ค้นหา' }).fill('DMM-0001');
  const table = page.getByRole('table', { name: 'ทรัพย์สิน' });
  await expect(table.getByRole('row')).toHaveCount(2);
  await table.getByRole('link', { name: /^AST-\d{6}$/ }).click();
  await expect(page.locator('h1')).toContainText('ชำรุด');
  await expect(page.getByText('ทรัพย์สินชำรุด — เบิกจ่ายไม่ได้')).toBeVisible();
});
