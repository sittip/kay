// No page may scroll sideways, on a phone or a desktop, and none may log an error while loading.
import { expect, test } from '@playwright/test';
import { E2E } from './config';
import { mockSupabaseAuth } from './supabase-mock';

const PAGES = ['/dashboard', '/products', '/inventory', '/lots', '/stock-in', '/stock-out', '/stock-counts', '/assets', '/repairs', '/reports', '/master-data', '/users', '/roles', '/audit-logs', '/settings', '/warehouses'];

for (const [name, width, height] of [
  ['desktop', 1360, 850],
  ['phone', 390, 844],
] as const) {
  test(`layout (${name}): every main page fits its width and loads without errors`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
    page.on('response', (r) => r.status() >= 400 && errors.push(`${page.url()}: HTTP ${r.status()} ${r.url()}`));
    await mockSupabaseAuth(page);
    await page.goto('/login');
    await page.getByLabel('อีเมล').fill('admin@example.com');
    await page.getByLabel('รหัสผ่าน').fill(E2E.password);
    await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
    await expect(page.getByTestId('current-user-name')).toBeAttached();
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible();
      await page.waitForLoadState('networkidle');
      const extra = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        return Math.max(main.scrollWidth - main.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth);
      });
      expect.soft(extra, `${path} scrolls sideways by ${extra}px`).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  });
}
