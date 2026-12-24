import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

const preinstalled = '/opt/pw-browsers/chromium';
const chromium = existsSync(preinstalled) ? { launchOptions: { executablePath: preinstalled } } : {};

// Needs the containers: docker compose -f docker/docker-compose.yml up -d db mail auth
export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results',
  fullyParallel: true,
  workers: 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: { baseURL: 'http://localhost:4173', screenshot: 'only-on-failure', locale: 'en-GB', timezoneId: 'Asia/Tokyo' },
  projects: [
    { name: 'desktop', testIgnore: /mobile/, use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 860 }, ...chromium } },
    { name: 'mobile', testMatch: /mobile/, use: { ...devices['Pixel 7'], deviceScaleFactor: 1, ...chromium } },
  ],
  webServer: [
    { command: 'node tests/e2e/server.mjs', cwd: '../..', url: 'http://localhost:3000/api/health', reuseExistingServer: !process.env.CI, stdout: 'ignore', timeout: 60_000 },
    { command: 'npm run preview -w @jtrip/web -- --strictPort', cwd: '../..', url: 'http://localhost:4173', reuseExistingServer: !process.env.CI, timeout: 30_000 },
  ],
});
