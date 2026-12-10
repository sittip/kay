// Phase 6: stock-in (quantity + serialized), stock-out with an over-issue refused by the API and shown
// on the line, the printable issue note, and employee self-service — against the real API and database.
import { expect, type Locator, type Page, test } from '@playwright/test';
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

test('stock in: quantity and serialized lines create a posted receipt', async ({ page }) => {
  await login(page, 'staff.bkk@example.com');
  await page.getByRole('link', { name: 'รับเข้า', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'รับสินค้าเข้าคลัง' })).toBeVisible();

  await choose(page.getByLabel('คลัง', { exact: true }), /^WH-BKK-HQ/);
  await page.getByLabel('เลขที่เอกสารอ้างอิง').fill('PO-E2E-001');

  const line1 = page.getByTestId('line-0');
  await pickProduct(page, line1, 1, 'ACC-KB-USB');
  await choose(line1.getByLabel('รับเข้าตำแหน่ง'), /^B-02-01-02/);
  await line1.getByLabel(/^จำนวน/).fill('1.5');
  await expect(line1.getByLabel('ต้นทุน/หน่วย (บาท)')).toHaveValue('390');

  await page.getByRole('button', { name: 'เพิ่มรายการ' }).click();
  const line2 = page.getByTestId('line-1');
  await pickProduct(page, line2, 2, 'NB-DELL-5440');
  await choose(line2.getByLabel('รับเข้าตำแหน่ง'), /^A-02-03-04/);
  await line2.getByLabel(/^จำนวน/).fill('1');
  await line2.getByLabel('ต้นทุน/หน่วย (บาท)').fill('31000');

  // Client-side checks first: whole units only, and one serial per unit.
  await page.getByRole('button', { name: 'บันทึกรับเข้า' }).click();
  await expect(line1.getByText('หน่วยนับนี้ไม่ใช้ทศนิยม')).toBeVisible();
  await expect(line2.getByText('จำนวน Serial ต้องเท่ากับจำนวนที่รับ')).toBeVisible();
  await line1.getByLabel(/^จำนวน/).fill('5');
  await line2.getByLabel('Serial Number (บรรทัดละ 1 เครื่อง)').fill('E2E-SN-0001');

  await page.getByRole('button', { name: 'บันทึกรับเข้า' }).click();
  await expect(page).toHaveURL(/\/stock-transactions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: /RCV-\d{6}-\d{5}/ })).toBeVisible();
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  const lines = page.getByRole('table');
  await expect(lines.getByText('ACC-KB-USB')).toBeVisible();
  await expect(lines.getByText('SN E2E-SN-0001')).toBeVisible();
  await expect(lines.getByText(/^AST-\d{6}$/)).toBeVisible();
  // 5 x 390 + 31,000
  await expect(lines.getByText('32,950.00')).toBeVisible();
});

test('stock out: an over-issue is refused on the line, then the issue note is printed', async ({ page, context }) => {
  await login(page, 'staff.bkk@example.com');

  const fillIssue = async (quantity: string) => {
    await page.getByRole('link', { name: 'เบิกจ่าย', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'เบิกจ่ายสินค้า' })).toBeVisible();
    await choose(page.getByLabel('คลัง', { exact: true }), /^WH-BKK-HQ/);
    await page.getByLabel('ค้นหาพนักงาน').fill('somchai');
    await choose(page.getByLabel('ผู้เบิก', { exact: true }), /EMP-/);
    await page.getByLabel('วัตถุประสงค์').fill('ทดสอบ E2E');
    const line = page.getByTestId('line-0');
    await pickProduct(page, line, 1, 'ACC-KB-USB');
    await choose(line.getByLabel('เบิกจากตำแหน่ง'), /^B-02-01-02/);
    await line.getByLabel('จำนวน').fill(quantity);
    await page.getByRole('button', { name: 'บันทึกเบิกจ่าย' }).click();
    return line;
  };

  // Over the shown balance: caught in the browser.
  let line = await fillIssue('9999');
  await expect(line.getByText('จำนวนเบิกเกินยอดคงเหลือในตำแหน่งนี้')).toBeVisible();

  // Someone else emptied the slot meanwhile (simulated with a stale availability): the API refuses with 409
  // and the line is highlighted.
  await page.route('**/api/v1/inventory/availability**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.slots = body.slots.map((s: { quantity: string }) => ({ ...s, quantity: '99999' }));
    await route.fulfill({ response, json: body });
  });
  await page.goto('/');
  line = await fillIssue('500');
  await expect(page.getByRole('alert').filter({ hasText: 'ยอดคงเหลือไม่พอ' })).toBeVisible();
  await expect(page.getByText('ตรวจสอบรายการที่ 1')).toBeVisible();
  await expect(line).toHaveClass(/border-destructive/);
  await page.unroute('**/api/v1/inventory/availability**');

  await line.getByLabel('จำนวน').fill('2');
  await page.getByRole('button', { name: 'บันทึกเบิกจ่าย' }).click();
  await expect(page.getByRole('heading', { name: /ISS-\d{6}-\d{5}/ })).toBeVisible();
  await expect(page.getByText('ทดสอบ E2E')).toBeVisible();

  const [print] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'พิมพ์เอกสาร' }).click()]);
  await expect(print.getByRole('heading', { name: 'ใบเบิกสินค้า' })).toBeVisible();
  await expect(print.getByText('ผู้อนุมัติ')).toBeVisible();
  await expect(print.getByRole('button', { name: 'พิมพ์' })).toBeVisible();
});

test('employee self-service: issue to myself and see only my documents', async ({ page }) => {
  await login(page, 'somchai@example.com');
  await expect(page.getByRole('link', { name: 'รับเข้า', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'เบิกจ่าย', exact: true }).click();
  await expect(page.getByText('เบิกสินค้าในนามของคุณเอง')).toBeVisible();
  await expect(page.getByLabel('ผู้เบิก')).toHaveValue('ตัวฉันเอง');

  await choose(page.getByLabel('คลัง', { exact: true }), /^WH-BKK-HQ/);
  await page.getByLabel('วัตถุประสงค์').fill('ใช้งานส่วนตัว E2E');
  const line = page.getByTestId('line-0');
  await pickProduct(page, line, 1, 'ACC-MOUSE-USB');
  await choose(line.getByLabel('เบิกจากตำแหน่ง'), /คงเหลือ/);
  await line.getByLabel('จำนวน').fill('1');
  await page.getByRole('button', { name: 'บันทึกเบิกจ่าย' }).click();
  await expect(page.getByRole('heading', { name: /ISS-\d{6}-\d{5}/ })).toBeVisible();
  await expect(page.getByText('ใช้งานส่วนตัว E2E')).toBeVisible();

  await page.getByRole('link', { name: 'เอกสารสต็อก' }).first().click();
  await expect(page.getByRole('heading', { name: 'เอกสารสต็อก' })).toBeVisible();
  const rows = page.getByRole('table', { name: 'เอกสารสต็อก' }).locator('tbody tr');
  await expect(rows.filter({ hasText: 'ใช้งานส่วนตัว E2E' })).toHaveCount(1);
  // Every document listed was requested by (or created by) the employee.
  await expect(rows.filter({ hasNotText: /สมชาย|Somchai/ })).toHaveCount(0);
});
