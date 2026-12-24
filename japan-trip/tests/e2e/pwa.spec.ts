import { expect, test } from '@playwright/test';
import { call, signIn, trip, user } from './helpers';

test('the browser offers to install the app', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  const cdp = await page.context().newCDPSession(page);
  const { errors, data } = await cdp.send('Page.getAppManifest');
  expect(errors).toEqual([]);
  expect(JSON.parse(data!)).toMatchObject({ display: 'standalone', start_url: '/' });
  // Test browsers run in incognito mode, where installing is never offered.
  expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.filter((e) => e.errorId !== 'in-incognito')).toEqual([]);
});

test('offline: writes are refused and never sent later; data returns with the connection', async ({ page, context }) => {
  const a = await user('Mali');
  const g = await trip(a);
  await signIn(page, a);
  await page.goto(`/trips/${g.id}/expenses/new`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.getByLabel('Amount', { exact: true }).fill('900');
  await page.getByLabel('What was it for?').fill('Offline coffee');
  await page.getByLabel('Category').selectOption({ label: 'Food & Beverage' });

  await context.setOffline(true);
  await expect(page.getByText('You are offline.').first()).toBeVisible();
  const save = page.locator('form').getByRole('button', { name: 'Add expense' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Amount', { exact: true }).press('Enter');

  const writes: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && !r.url().includes('/auth/') && writes.push(r.url()));
  await context.setOffline(false);
  await expect(save).toBeEnabled({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  expect(writes).toEqual([]);
  expect((await call(a, 'GET', `/trips/${g.id}/expenses`)).total).toBe(0);

  // Opened without a connection: the shell explains itself, then loads by itself.
  await context.setOffline(true);
  await page.goto(`/trips/${g.id}/dashboard`);
  await expect(page.getByText('You are offline').first()).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('Total expenses')).toBeVisible({ timeout: 20_000 });
  // Nothing from the API is kept on the device.
  expect(await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat().filter((u) => u.includes('/api/')))).toEqual([]);
});
