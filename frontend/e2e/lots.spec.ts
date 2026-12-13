// Phase 3 lots: a receipt line with lot details creates a lot; the lot is shown on the document, has its own
// page (details, where it is, history) and can be edited (audited); an issue can take a chosen lot —
// against the real API and database.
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

const SKU = 'SP-LAN-C6';
const SLOT = /^B-01-03-03/;
const LOT = 'LOT-E2E-001';

test('lots: receive with lot details, view and edit the lot, issue from the chosen lot', async ({ page }) => {
  await login(page, 'staff.bkk@example.com');

  // 1. Receipt with lot details
  await goTo(page, 'รับเข้า');
  await choose(page.getByLabel('คลัง', { exact: true }), /^WH-BKK-HQ/);
  const line = page.getByTestId('line-0');
  await pickProduct(page, line, 1, SKU);
  await choose(line.getByLabel('รับเข้าตำแหน่ง'), SLOT);
  await line.getByLabel(/^จำนวน/).fill('6');
  await line.getByText('ข้อมูล Lot (ไม่บังคับ)').click();
  await line.getByLabel('เลข Lot').fill(LOT);
  await line.getByLabel('ยี่ห้อ').fill('E2E Cable Co');
  await line.getByLabel('วันเริ่มประกัน').fill('2026-06-01');
  await line.getByLabel('วันหมดประกัน').fill('2026-01-01');
  await page.getByRole('button', { name: 'บันทึกรับเข้า' }).click();
  await expect(line.getByText('วันหมดประกันต้องไม่ก่อนวันเริ่มประกัน')).toBeVisible();
  await line.getByLabel('วันหมดประกัน').fill('2027-06-01');
  await page.getByRole('button', { name: 'บันทึกรับเข้า' }).click();
  await expect(page).toHaveURL(/\/stock-transactions\/[0-9a-f-]{36}$/);
  const receiptNo = (await page.getByRole('heading', { name: /IN-\d{4}-\d{6}/ }).textContent())!.match(/IN-\d{4}-\d{6}/)![0];
  await expect(page.getByTestId('line-lot-1')).toHaveText(LOT);

  // 2. Lot page: details, where it is, history
  await page.getByTestId('line-lot-1').getByRole('link').click();
  await expect(page).toHaveURL(/\/lots\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: LOT })).toBeVisible();
  await expect(page.getByTestId('lot-on-hand')).toHaveText(/^6/);
  await expect(page.locator('dl').getByRole('link', { name: receiptNo })).toBeVisible();
  await expect(page.getByText('E2E Cable Co')).toBeVisible();
  await expect(page.getByTestId('lot-balances')).toContainText('B-01-03-03');

  // 3. Edit (audited) — saved for real
  await page.getByRole('button', { name: 'แก้ไข' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('หมายเหตุ').fill('ตรวจรับครบ');
  await dialog.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.getByText('บันทึกเรียบร้อย')).toBeVisible();
  await page.reload();
  await expect(page.getByText('ตรวจรับครบ')).toBeVisible();

  // 4. Issue 2 from the chosen lot
  await goTo(page, 'เบิกจ่าย');
  await choose(page.getByLabel('คลัง', { exact: true }), /^WH-BKK-HQ/);
  const out = page.getByTestId('line-0');
  await pickProduct(page, out, 1, SKU);
  await choose(out.getByLabel('เบิกจากตำแหน่ง'), SLOT);
  await choose(out.getByLabel('Lot', { exact: true }), new RegExp(`^${LOT}`));
  await out.getByLabel(/^จำนวน/).fill('2');
  await page.getByLabel('วัตถุประสงค์').fill('E2E lot issue');
  await page.getByRole('button', { name: /บันทึกเบิก/ }).click();
  await expect(page).toHaveURL(/\/stock-transactions\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('line-lot-1')).toHaveText(LOT);

  // 5. The lot list finds it, with what is left; its history has both movements
  await goTo(page, 'Lot สินค้า');
  await expect(page.getByRole('heading', { name: 'Lot สินค้า' })).toBeVisible();
  await page.getByLabel('ค้นหา').fill(LOT);
  const row = page.getByRole('row').filter({ hasText: LOT });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(SKU);
  await expect(row).toContainText(receiptNo);
  await row.getByRole('link', { name: LOT }).click();
  await expect(page.getByTestId('lot-on-hand')).toHaveText(/^4/);
  const history = page.getByRole('table', { name: 'ประวัติรับ/จ่ายของ Lot' });
  await expect(history.getByRole('row')).toHaveCount(3);
});
