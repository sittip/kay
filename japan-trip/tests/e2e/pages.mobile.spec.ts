import { expect, test } from '@playwright/test';
import { checkPages } from './check';
import { signIn, trip, user } from './helpers';

test('every page fits a phone and is accessible', async ({ page }) => {
  test.slow();
  await checkPages(page);
});

test('an expense is added with the thumb bar, and every page is in the menu', async ({ page }) => {
  const a = await user('Mali');
  const g = await trip(a);
  await signIn(page, a);
  await page.goto(`/trips/${g.id}/dashboard`);
  await page.getByRole('link', { name: 'Add expense' }).tap();
  await page.getByLabel('Amount', { exact: true }).fill('250');
  await page.getByLabel('What was it for?').fill('Metro snack');
  await page.getByLabel('Category').selectOption({ label: 'Food & Beverage' });
  await page.locator('form').getByRole('button', { name: 'Add expense' }).tap();
  await expect(page.getByRole('heading', { name: 'Metro snack' })).toBeVisible();
  await page.getByRole('button', { name: 'More' }).tap();
  await expect(page.getByRole('dialog').getByRole('link')).toHaveCount(13);
  await page.getByRole('dialog').getByRole('link', { name: 'Reports' }).tap();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
});
