import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { address, call, expense, full, mailLink, pageOf, PASSWORD, signIn, trip, user } from './helpers';

const toast = (page: Page, text: string) => expect(page.getByText(text).first()).toBeVisible();

test('a new traveler registers, confirms the address, plans a trip and records the first expense', async ({ page }) => {
  const email = address('Nina');
  await page.goto('/register');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Your name').fill('Nina');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  await page.goto(await mailLink(email, /confirm/i));
  await expect(page.getByText('Your email address is confirmed')).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await page.getByRole('button', { name: 'New trip' }).first().click();
  await page.getByLabel('Trip name').fill('Osaka food trip');
  await page.getByLabel('Destination').fill('Osaka');
  await page.getByLabel('First day').fill('2026-04-10');
  await page.getByLabel('Last day').fill('2026-04-09');
  await page.getByLabel('Total budget, THB').fill('45000');
  await page.getByRole('button', { name: 'Create trip' }).click();
  await expect(page.getByText('The trip ends before it starts')).toBeVisible();
  await page.getByLabel('Last day').fill('2026-04-14');
  await page.getByRole('button', { name: 'Create trip' }).click();
  await expect(page.getByRole('heading', { name: 'Osaka food trip' })).toBeVisible();

  await page.getByRole('link', { name: 'Currency Converter' }).click();
  await page.getByLabel('THB for 1 JPY').first().fill('0.22');
  await page.getByLabel(/Lock the rate/).check();
  await page.getByRole('button', { name: 'Save rate' }).click();
  await toast(page, 'Trip rate saved');

  await page.getByRole('link', { name: 'Expenses', exact: true }).click();
  await page.getByRole('link', { name: 'Add expense' }).first().click();
  await page.getByLabel('Amount', { exact: true }).fill('1555');
  await expect(page.getByText('฿342.10')).toBeVisible(); // 1555 × 0.22
  await page.getByLabel('What was it for?').fill('Takoyaki');
  await page.getByLabel('Category').selectOption({ label: 'Food & Beverage' });
  await page.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.getByRole('heading', { name: 'Takoyaki' })).toBeVisible();
  await expect(page.getByText('฿342.10').first()).toBeVisible();

  // A reload restores the session from the cookie alone.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Takoyaki' })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))).not.toMatch(/token|eyJ/i);
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/trips');
  await expect(page).toHaveURL(/\/login/);
});

test('a forgotten password is reset by email', async ({ page }) => {
  const u = await user('Reset');
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(u.email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('If an account exists')).toBeVisible();
  await page.goto(await mailLink(u.email, /reset/i));
  await page.getByLabel('New password').fill('another horse 43');
  await page.getByLabel('Repeat the password').fill('another horse 43');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('heading', { name: 'Password changed' })).toBeVisible();
  await call(null, 'POST', '/auth/login', { email: u.email, password: PASSWORD }, 401);
  await call(null, 'POST', '/auth/login', { email: u.email, password: 'another horse 43' });
});

test('two travelers share a trip, split an expense and settle it', async ({ page, browser }) => {
  const [a, b] = await Promise.all(['Mali', 'Kenji'].map(user)) as [Awaited<ReturnType<typeof user>>, Awaited<ReturnType<typeof user>>];
  const g = await trip(a);
  await signIn(page, a);
  await page.goto(`/trips/${g.id}/members`);
  await page.getByRole('button', { name: 'Invite' }).click();
  await page.getByText('With a link').click();
  await page.getByRole('button', { name: 'Create link' }).click();
  const url = await page.getByLabel('Invitation link').inputValue();
  await page.keyboard.press('Escape');

  const other = await pageOf(browser, b);
  await other.goto(url);
  await other.getByRole('button', { name: 'Join trip' }).click();
  await expect(other.getByRole('heading', { name: 'Tokyo in spring' })).toBeVisible();

  await page.goto(`/trips/${g.id}/expenses/new`);
  await page.getByLabel('Amount', { exact: true }).fill('10001');
  await page.getByLabel('What was it for?').fill('Kaiseki');
  await page.getByLabel('Category').selectOption({ label: 'Food & Beverage' });
  await page.getByText('By percent').click();
  await page.getByLabel('Percent for Mali').fill('30');
  await page.getByLabel('Percent for Kenji').fill('60');
  await page.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.getByRole('alert')).toBeVisible(); // 90% is refused
  await page.getByLabel('Percent for Kenji').fill('70');
  await page.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.getByRole('heading', { name: 'Kaiseki' })).toBeVisible();

  // The payer says it is paid, the receiver confirms.
  await other.goto(`/trips/${g.id}/settlements`);
  await expect(other.getByText('฿1,400.20')).toBeVisible();
  await other.getByRole('button', { name: 'Mark as paid' }).click();
  await other.getByRole('dialog').getByRole('button', { name: 'Record repayment' }).click();
  await expect(other.getByText('Waiting for confirmation').first()).toBeVisible();
  await page.goto(`/trips/${g.id}/settlements`);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Everyone is settled')).toBeVisible();
  await page.getByRole('button', { name: /Notifications/ }).click();
  await expect(page.getByText('Kenji joined Tokyo in spring')).toBeVisible();
});

test('cash, exchange, shopping, transport and refunds keep the totals right', async ({ page }) => {
  const a = await user('Mali');
  const g = await trip(a);
  await signIn(page, a);
  await page.goto(`/trips/${g.id}/wallet`);
  await page.getByRole('button', { name: 'New wallet' }).first().click();
  await page.getByLabel('Name').fill('Yen');
  await page.getByLabel('Starting balance').fill('5000');
  await page.getByRole('button', { name: 'Create wallet' }).click();
  await page.getByRole('button', { name: 'Exchange' }).click();
  await page.getByLabel('You paid, THB').fill('2100');
  await page.getByLabel('You received, JPY').fill('10000');
  await expect(page.getByText('0.21 THB')).toBeVisible();
  await page.getByRole('button', { name: 'Record exchange' }).click();
  await expect(page.getByRole('button', { name: /Yen Private/ })).toContainText('¥15,000');
  await page.getByRole('button', { name: 'Withdraw' }).click();
  await page.getByLabel('Amount, JPY').fill('15001');
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto(`/trips/${g.id}/shopping`);
  await page.getByRole('button', { name: 'Add item' }).first().click();
  await page.getByLabel('Product').fill('Matcha');
  await page.getByLabel('Price for one').fill('1100');
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel(/Tax-free purchase/).check();
  await expect(page.getByRole('dialog').getByText('¥2,000')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('button', { name: 'Bought it' }).click();
  await page.getByLabel('Paid with').selectOption({ label: 'Cash' });
  await page.getByLabel('Take from wallet').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('link', { name: 'See the expense' }).click();

  await page.getByRole('button', { name: 'Refund' }).click();
  await page.getByLabel('Amount refunded, JPY').fill('500');
  await page.getByRole('button', { name: 'Record refund' }).click();
  await toast(page, 'Refund recorded');
  await page.goto(`/trips/${g.id}/wallet`);
  await expect(page.getByRole('button', { name: /Yen Private/ })).toContainText('¥13,500');

  await page.goto(`/trips/${g.id}/transport/new`);
  await page.getByLabel('Transport', { exact: true }).selectOption({ label: 'Shinkansen' });
  await page.getByLabel('From', { exact: true }).fill('Tokyo');
  await page.getByLabel('To', { exact: true }).fill('Kyoto');
  await page.getByLabel('Amount', { exact: true }).fill('14000');
  await page.getByRole('button', { name: 'Add transport' }).click();
  await expect(page.getByText('Tokyo to Kyoto')).toBeVisible();

  await page.goto(`/trips/${g.id}/dashboard`);
  await expect(page.getByText('฿3,100.00').first()).toBeVisible(); // (2000 − 500 + 14000) × 0.2
  await expect(page.getByText('฿56,900.00')).toBeVisible();
});

test('reports download as PDF, Excel and CSV', async ({ page }) => {
  const a = await user('Mali');
  const g = await full(a, []);
  await signIn(page, a);
  await page.goto(`/trips/${g.id}/reports?report=daily`);
  await expect(page.getByRole('heading', { name: 'Daily', exact: false })).toBeVisible();
  for (const [name, magic, ext] of [['PDF', '%PDF', 'pdf'], ['Excel', 'PK', 'xlsx'], ['CSV', '\uFEFF', 'csv']] as const) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${ext}$`));
    expect(readFileSync(await file.path()).subarray(0, 8).toString('utf8').startsWith(magic)).toBe(true);
  }
});

test('a receipt is stored and only opens for members of the trip', async ({ page }) => {
  const [a, stranger] = await Promise.all(['Mali', 'Stranger'].map(user));
  const g = await trip(a!);
  const e = await call(a!, 'POST', `/trips/${g.id}/expenses`, expense(g));
  await signIn(page, a!);
  await page.goto(`/trips/${g.id}/expenses/${e.id}`);
  await page.getByLabel('Receipt files').setInputFiles('apps/web/public/icons/icon-192.png');
  await page.getByRole('button', { name: 'icon-192.png', exact: true }).click();
  await expect(page.getByAltText('Receipt icon-192.png')).toBeVisible();
  const { attachments } = await call(a!, 'GET', `/expenses/${e.id}`);
  await call(stranger!, 'GET', `/attachments/${attachments[0].id}`, undefined, 404);
});
