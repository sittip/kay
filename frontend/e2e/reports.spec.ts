// Dashboard computed from the ledger (inventory, asset and repair KPIs), the 27 reports in three groups
// with preview / totals / filters / column sort, direct
// Excel and PDF downloads, and role differences (viewer reads but cannot export; an employee sees only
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
  await expect(page.getByTestId('report-list').getByRole('button')).toHaveCount(27);
  await expect(page.getByTestId('report-group-INVENTORY').getByRole('button')).toHaveCount(12);
  await expect(page.getByTestId('report-group-ASSET').getByRole('button')).toHaveCount(7);
  await expect(page.getByTestId('report-group-REPAIR').getByRole('button')).toHaveCount(8);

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

test('viewer reads reports without exporting; an employee sees only their own issues', async ({ page, browser }) => {
  await login(page, 'viewer@example.com');
  await expect(page.getByTestId('dashboard-kpis')).toBeVisible();
  // (An earlier spec switches this account to English, so check structure rather than wording.)
  await page.goto('/reports?r=assets');
  await expect(page.getByTestId('report-list').getByRole('button')).toHaveCount(27);
  await expect(page.getByTestId('report-list').locator('[aria-current="page"]')).toHaveCount(1);
  await expect(page.getByTestId('report-table').locator('tbody tr').first()).toContainText('AST-');
  await expect(page.getByRole('button', { name: 'Excel' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'PDF' })).toHaveCount(0);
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
