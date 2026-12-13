// File: frontend/playwright.config.ts
// End-to-end: real NestJS API + PostgreSQL (migrated + seeded by e2e/prepare-db.mjs), real web app.
// Only Supabase Auth is simulated in the browser (e2e/supabase-mock.ts), issuing HS256 tokens
// signed with the same secret the API is configured with — so the API's JWT checks run for real.
//   E2E_DATABASE_URL=postgres://... npm run e2e      (database is DROPPED and re-seeded)
import { defineConfig, devices } from '@playwright/test';
import { E2E } from './e2e/config';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: E2E.webUrl,
    trace: 'off',
    screenshot: 'only-on-failure',
    locale: 'th-TH',
    timezoneId: 'Asia/Bangkok',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Optional: a pre-installed Chromium when its revision differs from this Playwright's.
        ...(process.env.PW_CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } } : {}),
      },
    },
  ],
  webServer: [
    {
      command: 'node e2e/prepare-db.mjs && npm --prefix ../backend run build && node ../backend/dist/main.js',
      url: `${E2E.apiUrl}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'test',
        PORT: String(E2E.apiPort),
        DATABASE_URL: E2E.databaseUrl,
        CORS_ORIGINS: E2E.webUrl,
        SUPABASE_URL: E2E.supabaseUrl,
        SUPABASE_JWT_SECRET: E2E.jwtSecret,
        SUPABASE_SERVICE_ROLE_KEY: '',
        THROTTLE_LIMIT: '100000',
        LOG_LEVEL: 'warn',
      },
    },
    {
      command: `npx vite --port ${E2E.webPort} --strictPort`,
      url: E2E.webUrl,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        VITE_SUPABASE_URL: E2E.supabaseUrl,
        VITE_SUPABASE_ANON_KEY: 'e2e-anon-key',
        VITE_DEV_API_TARGET: E2E.apiUrl,
        VITE_API_URL: '',
      },
    },
  ],
});
