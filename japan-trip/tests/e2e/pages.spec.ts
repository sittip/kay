import { test } from '@playwright/test';
import { checkPages } from './check';

test('every page is clean and accessible', async ({ page }) => {
  test.slow();
  await checkPages(page);
});
