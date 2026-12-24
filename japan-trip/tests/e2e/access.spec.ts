import { expect, test } from '@playwright/test';
import { call, expense, pageOf, signIn, trip, user } from './helpers';

test('viewers read, strangers see nothing, personal expenses stay private', async ({ page, browser }) => {
  const [a, viewer, stranger] = await Promise.all(['Mali', 'Vera', 'Stranger'].map(user));
  const g = await trip(a!, [[viewer!, 'VIEWER']]);
  await call(a!, 'POST', `/trips/${g.id}/expenses`, expense(g));
  await call(a!, 'POST', `/trips/${g.id}/expenses`, expense(g, { name: 'Secret gift', type: 'PERSONAL', splitMethod: 'INDIVIDUAL', participants: [] }));
  await signIn(page, viewer!);
  await page.goto(`/trips/${g.id}/expenses`);
  await expect(page.getByRole('link', { name: 'Ramen' })).toBeVisible();
  await expect(page.getByText('Secret gift')).toHaveCount(0);
  await expect(page.locator('#main').getByRole('link', { name: 'Add expense' })).toHaveCount(0);
  await call(viewer!, 'POST', `/trips/${g.id}/expenses`, expense(g), 403);
  const other = await pageOf(browser, stranger!);
  await other.goto(`/trips/${g.id}/expenses`);
  await expect(other.getByRole('alert')).toContainText('could not be loaded');
});

test('two people editing the same expense: the second is told, nothing is overwritten', async ({ page, browser }) => {
  const [a, b] = await Promise.all(['Mali', 'Kenji'].map(user));
  const g = await trip(a!, [[b!, 'ADMIN']]);
  const e = await call(a!, 'POST', `/trips/${g.id}/expenses`, expense(g));
  await signIn(page, a!);
  const other = await pageOf(browser, b!);
  for (const p of [page, other]) await p.goto(`/trips/${g.id}/expenses/${e.id}/edit`);
  await other.getByLabel('Amount', { exact: true }).fill('4000');
  await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('3000');
  await other.getByRole('button', { name: 'Save changes' }).click();
  await expect(other.getByRole('heading', { name: 'Ramen' })).toBeVisible();
  await page.getByLabel('Amount', { exact: true }).fill('5000');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'Load the newer version' }).click();
  await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('4000');
  expect((await call(a!, 'GET', `/expenses/${e.id}`)).amount).toBe('4000.00');
});
