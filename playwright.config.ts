import { defineConfig } from '@playwright/test';

/**
 * Headless smoke tests (dev-only dependency, PLAN.md §6 gate 6).
 * Run with: npm run smoke
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  retries: 1,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5173',
    headless: true,
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
