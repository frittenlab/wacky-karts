import { defineConfig } from '@playwright/test';

/**
 * Headless browser tests (dev-only dependency, PLAN.md §6 gate 6).
 *
 * Two projects:
 * - smoke: fast menu/race/HUD checks, run every milestone (`npm run smoke`).
 * - gp: the M8 full-Grand-Prix soak - three complete races driven by the
 *   AI autopilot, several minutes long (`npm run smoke:gp`).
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
  projects: [
    { name: 'smoke', testMatch: 'smoke.spec.ts' },
    { name: 'gp', testMatch: 'gp.spec.ts', timeout: 480_000 },
  ],
});
