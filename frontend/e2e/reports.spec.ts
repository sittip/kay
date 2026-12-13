// Dashboard computed from the ledger (inventory, asset and repair KPIs, lots, asset / repair analytics), the
// 32 reports in four groups with preview / totals / filters (incl. lot) / column sort, direct
// Excel, CSV and PDF downloads, print, and role differences (viewer reads but cannot export; an employee sees only
// their own issue history) — against the real API and database.
import { readFileSync } from 'node:fs';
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

test('dashboard shows KPIs, the monthly chart with a table view, and links into reports', async ({ page }) => {
  await login(page, 'admin@example.com');
  const kpis = page.getByTestId('dashboard-kpis');
  await expect(kpis.getByText('จำนวนคงเหลือรวม')).toBeVisible();
  await expect(kpis.getByText('สินค้าใกล้หมด/หมด')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'จำนวนรับเข้าและเบิกออกรายเดือน' })).toBeVisible();

  // The chart has a table view with one row per month (12) for readers who cannot use the bars.
  await page.getByRole('button', { name: 'แสดงตาราง' }).click();
  await expect(page.getByTestId('monthly-table').locator('tbody tr')).toHaveCount(12);
  await expect(page.getByTestId('recent-activities')).toBeVisible();
  await expect(page.getByTestId('low-stock-table')).toBeVisible();

  // V3 dashboard sections: KPI panels per area, the repair dashboard and recent lists.
  await expect(page.getByTestId('kpi-inventory')).toBeVisible();
  await expect(page.getByTestId('kpi-assets')).toBeVisible();
  await expect(page.getByTestId('kpi-repairs')).toBeVisible();
  await expect(page.getByTestId('repair-dashboard')).toBeVisible();
  await expect(page.getByTestId('recent-asset-activities')).toBeVisible();
  await expect(page.getByTestId('recent-repairs')).toBeVisible();

  // Scope to one warehouse: the KPIs reload for it.
  const scope = page.getByLabel('ทุกคลังที่เข้าถึงได้');
  const hq = await scope.locator('option', { hasText: 'WH-BKK-HQ' }).first().getAttribute('value');
  await scope.selectOption(hq!);
  await expect(kpis.getByText(/ครอบคลุม 1 คลัง/)).toBeVisible();

  // A KPI tile opens its report.
  await kpis.getByRole('link', { name: /สินค้าใกล้หมด\/หมด/ }).click();
  await expect(page).toHaveURL(/\/reports\?r=low-stock/);
  await expect(page.getByRole('heading', { name: 'รายงานสินค้าใกล้หมด / หมดสต็อก' })).toBeVisible();
  await expect(page.getByTestId('report-table')).toBeVisible();
});

test('reports: preview with totals, filters, and Excel / PDF downloads', async ({ page }) => {
  await login(page, 'admin@example.com');
  await goTo(page, 'รายงาน');
  await expect(page.getByTestId('report-list').getByRole('button')).toHaveCount(32);
  await expect(page.getByTestId('report-group-INVENTORY').getByRole('button')).toHaveCount(13);
  await expect(page.getByTestId('report-group-ASSET').getByRole('button')).toHaveCount(9);
  await expect(page.getByTestId('report-group-REPAIR').getByRole('button')).toHaveCount(9);
  await expect(page.getByTestId('report-group-SYSTEM').getByRole('button')).toHaveCount(1);

  await page.getByTestId('report-list').getByRole('button', { name: 'รายงานสินค้าคงเหลือ' }).click();
  const table = page.getByTestId('report-table');
  await expect(table.locator('thead')).toContainText('รหัสสินค้า');
  await expect(page.getByTestId('report-totals')).toContainText('รวมทั้งหมด');
  await expect(table.getByText('ACC-MOUSE-USB').first()).toBeVisible();

  // Search narrows the preview (debounced).
  await page.getByLabel('ค้นหา').fill('ACC-MOUSE-USB');
  await expect(table.locator('tbody tr').filter({ hasNotText: 'ACC-MOUSE-USB' }).filter({ hasNotText: 'รวมทั้งหมด' })).toHaveCount(0);

  // Excel downloads directly (small result).
  const [xlsx] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()]);
  expect(xlsx.suggestedFilename()).toMatch(/^stock-balance-.*\.xlsx$/);
  const xlsxBytes = readFileSync(await xlsx.path());
  expect(xlsxBytes.subarray(0, 2).toString()).toBe('PK');

  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF' }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  expect(readFileSync(await pdf.path()).subarray(0, 5).toString()).toBe('%PDF-');

  // Date range is validated before asking the API.
  await page.getByTestId('report-list').getByRole('button', { name: 'รายงานการรับสินค้า' }).click();
  await page.getByLabel('ตั้งแต่วันที่').fill('2026-12-31');
  await page.getByLabel('ถึงวันที่').fill('2026-01-01');
  await expect(page.getByText('วันที่เริ่มต้องไม่หลังวันที่สิ้นสุด')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Excel' })).toBeDisabled();

  // Coded values are shown in Thai.
  await page.getByTestId('report-list').getByRole('button', { name: 'รายงานความเคลื่อนไหวสินค้า' }).click();
  await expect(page.getByTestId('report-table').getByText('รับเข้า').first()).toBeVisible();

  // Column headers sort the preview: ascending, then descending.
  await page.getByTestId('report-list').getByRole('button', { name: 'รายงานสินค้าคงเหลือ' }).click();
  const skuHeader = page.getByTestId('report-table').locator('thead th').filter({ hasText: 'รหัสสินค้า' }).first();
  await skuHeader.getByRole('button').click();
  await expect(skuHeader).toHaveAttribute('aria-sort', 'ascending');
  const firstAsc = await page.getByTestId('report-table').locator('tbody tr').first().locator('td').nth(2).innerText();
  await skuHeader.getByRole('button').click();
  await expect(skuHeader).toHaveAttribute('aria-sort', 'descending');
  await expect(page.getByTestId('report-table').locator('tbody tr').first().locator('td').nth(2)).not.toHaveText(firstAsc);

  // Repair reports translate repair codes and filter by status.
  await page.getByTestId('report-list').getByRole('button', { name: 'รายงานใบแจ้งซ่อม' }).click();
  await expect(page.getByLabel('สถานะงานซ่อม')).toBeVisible();
  await expect(page.getByTestId('report-table')).toBeVisible();
});

test('ASSET HUB Phase 6: lot / asset / repair analytics, stock by lot with lot filter, CSV, print and the audit log report', async ({ page }) => {
  await login(page, 'admin@example.com');
  // Dashboard analytics: lots in stock, balance by lot, assets per category / department, repairs per category, top parts.
  await expect(page.getByTestId('kpi-inventory').getByText('Lot ที่มีของ')).toBeVisible();
  const lots = page.getByTestId('dashboard-lots');
  await expect(lots.getByRole('heading', { name: 'ยอดคงเหลือตาม Lot' })).toBeVisible();
  const breakdown = page.getByTestId('dashboard-asset-breakdown');
  await expect(breakdown.getByRole('heading', { name: 'ทรัพย์สินตามหมวดหมู่' })).toBeVisible();
  await breakdown.getByRole('tab', { name: 'ตามแผนก' }).click();
  await expect(breakdown.getByRole('heading', { name: 'ทรัพย์สินตามแผนก' })).toBeVisible();
  await expect(page.getByTestId('repair-by-category').getByRole('heading', { name: 'งานซ่อมตามประเภทอุปกรณ์' })).toBeVisible();
  await expect(page.getByTestId('repair-top-parts').getByRole('heading', { name: 'อะไหล่ที่ใช้มากที่สุด' })).toBeVisible();

  // Stock by lot: pick a lot, the preview narrows to it.
  await page.goto('/reports?r=stock-by-lot');
  await expect(page.getByRole('heading', { name: 'รายงานสินค้าแยกตาม Lot' })).toBeVisible();
  const table = page.getByTestId('report-table');
  await expect(table.locator('thead')).toContainText('Lot');
  await expect(table.locator('tbody tr').first()).toBeVisible();
  const lotSelect = page.locator('#f-lot');
  const firstLot = lotSelect.locator('option').nth(1);
  await expect(firstLot).toBeAttached();
  const lotNo = ((await firstLot.textContent()) ?? '').split(' · ')[0].trim();
  await lotSelect.selectOption((await firstLot.getAttribute('value'))!);
  await expect(table.locator('tbody tr').filter({ hasNotText: lotNo }).filter({ hasNotText: 'รวมทั้งหมด' })).toHaveCount(0);

  // CSV: UTF-8 BOM, then the localised header.
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^stock-by-lot-.*\.csv$/);
  const bytes = readFileSync(await csv.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(bytes.subarray(3).toString('utf8').split('\r\n')[0]).toMatch(/^Lot,รหัสสินค้า,/);
  expect(bytes.subarray(3).toString('utf8')).toContain(lotNo);

  // Print: every row of the filtered report in a print-only view (hidden on screen), then the browser's print dialog.
  await page.evaluate(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed++;
    };
  });
  await page.getByRole('button', { name: 'พิมพ์' }).click();
  const printView = page.getByTestId('report-print');
  await expect(printView).toBeAttached();
  await expect(printView).toBeHidden(); // screen: hidden
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  await expect(printView.locator('h1')).toHaveText('รายงานสินค้าแยกตาม Lot');
  await expect(printView).toContainText(`Lot: ${lotNo}`);
  await expect(printView.locator('tbody tr').filter({ hasNotText: 'รวมทั้งหมด' }).first()).toContainText(lotNo);
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => document.body.classList.add('printing-report'));
  await expect(printView).toBeVisible(); // print: the only visible content
  await expect(page.getByTestId('report-table')).toBeHidden();
  await page.evaluate(() => document.body.classList.remove('printing-report'));
  await page.emulateMedia({ media: 'screen' });

  // System: the audit log report.
  await page.getByTestId('report-group-SYSTEM').getByRole('button', { name: 'รายงาน Audit Log' }).click();
  await expect(page.getByTestId('report-table').locator('thead')).toContainText('การกระทำ');
  await expect(page.getByTestId('report-table').locator('tbody tr').first()).toContainText('@');
});

test('report filters: pick a product (search) and an employee from the pickers; the preview narrows to them', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await page.goto('/reports?r=stock-out');
  const table = page.getByTestId('report-table');
  await expect(table.locator('tbody tr').first()).toBeVisible();
  const headers = (await table.locator('thead th').allTextContents()).map((h) => h.trim());
  const skuCol = headers.findIndex((h) => h.startsWith('รหัสสินค้า'));
  const requesterCol = headers.findIndex((h) => h.startsWith('ผู้เบิก'));
  expect(skuCol).toBeGreaterThanOrEqual(0);
  expect(requesterCol).toBeGreaterThanOrEqual(0);
  const first = table.locator('tbody tr').first().locator('td');
  const sku = (await first.nth(skuCol).textContent())!.trim();
  const requester = (await first.nth(requesterCol).textContent())!.trim();
  const dataRows = () => table.locator('tbody tr').filter({ hasNotText: 'รวมทั้งหมด' });

  // Product: search by SKU in the picker, choose it; every row is that product.
  await page.getByRole('textbox', { name: 'สินค้า' }).fill(sku);
  await page.getByRole('listbox').getByRole('button', { name: new RegExp(sku) }).first().click();
  const change = page.getByRole('button', { name: 'เปลี่ยนสินค้า' });
  await expect(change).toBeVisible();
  await expect(dataRows().first()).toContainText(sku);
  await expect(dataRows().filter({ hasNotText: sku })).toHaveCount(0);
  await change.click(); // clear the product filter
  await expect(page.getByRole('textbox', { name: 'สินค้า' })).toBeVisible();

  // Employee: search by name, choose; every row is that requester.
  await page.getByLabel('ค้นหาชื่อ / รหัส').fill(requester.split(' ')[0]);
  const option = page.locator('#f-employee option', { hasText: requester });
  await expect(option.first()).toBeAttached();
  await page.locator('#f-employee').selectOption((await option.first().getAttribute('value'))!);
  await expect(dataRows().first()).toContainText(requester);
  await expect(dataRows().filter({ hasNotText: requester })).toHaveCount(0);
});

test('viewer reads reports without exporting; an employee sees only their own issues', async ({ page, browser }) => {
  await login(page, 'viewer@example.com');
  await expect(page.getByTestId('dashboard-kpis')).toBeVisible();
  // (An earlier spec switches this account to English, so check structure rather than wording.)
  await page.goto('/reports?r=assets');
  await expect(page.getByTestId('report-list').getByRole('button')).toHaveCount(31); // no audit log without audit.read
  await expect(page.getByTestId('report-group-SYSTEM')).toHaveCount(0);
  await expect(page.getByTestId('report-list').locator('[aria-current="page"]')).toHaveCount(1);
  await expect(page.getByTestId('report-table').locator('tbody tr').first()).toContainText('AST-');
  await expect(page.getByRole('button', { name: 'Excel' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'PDF' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'CSV' })).toHaveCount(0);
  await expect(page.getByTestId('report-jobs')).toHaveCount(0);

  const context = await browser.newContext({ baseURL: E2E.webUrl, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  page = await context.newPage();
  await login(page, 'somchai@example.com');
  await expect(page.getByTestId('dashboard-kpis')).toHaveCount(0);
  await expect(page.getByTestId('my-warehouses')).toBeVisible();
  await goTo(page, 'รายงาน');
  await expect(page.getByTestId('report-list').getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'รายงานประวัติการเบิกรายพนักงาน' })).toBeVisible();
  await expect(page.getByTestId('report-table')).toBeVisible();
  await context.close();
});
