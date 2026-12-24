import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { full, PAGES, signIn, user } from './helpers';

/** Every page: no script errors, no sideways scrolling, no WCAG A/AA violations axe can find. */
export async function checkPages(page: Page): Promise<void> {
  const [a, b] = await Promise.all(['Mali', 'Kenji'].map(user));
  const g = await full(a!, [[b!, 'ADMIN']]);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`${page.url()}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`${page.url()}: ${m.text()}`));
  await signIn(page, a!);
  for (const p of ['/trips', ...[...PAGES, 'expenses/new', 'transport/new'].map((x) => `/trips/${g.id}/${x}`)]) {
    await page.goto(p);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('#main [role=status][aria-label=Loading]')).toHaveCount(0);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) problems.push(`${p}: ${wide}px too wide`);
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    problems.push(...violations.map((v) => `${p}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`));
  }
  expect(problems).toEqual([]);
}
