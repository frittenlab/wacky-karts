import { defineConfig } from '@playwright/test';

/**
 * Headless browser tests (dev-only dependency, PLAN.md §6 gate 6).
 *
 * Three projects:
 * - smoke: fast menu/race/HUD checks, run every milestone (`npm run smoke`).
 * - gp: the M8 full-Grand-Prix soak - three complete races driven by the
 *   AI autopilot, several minutes long (`npm run smoke:gp`).
 * - glare: the M20 numeric luminance test - real WebGL frames from the
 *   chase camera on every track, checked against CONFIG.glare
 *   (`npm run smoke:glare`).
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
    { name: 'glare', testMatch: 'glare.spec.ts', timeout: 240_000 },
  ],
});
