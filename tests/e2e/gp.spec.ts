import { expect, test, type Page } from '@playwright/test';

/**
 * M8 soak test (PLAN.md §7 "Polish"): a complete 3-race Grand Prix driven
 * end-to-end by the AI (the dev-only autopilot takes the player kart), from
 * the title screen to the podium. The hard assertions are that the GP
 * actually completes and that not a single console error or page error
 * occurs along the way - the M8 done-when criterion.
 *
 * This is slow by design (~4 minutes); it lives in the separate "gp"
 * Playwright project (`npm run smoke:gp`), not in the per-milestone smoke
 * suite.
 */

/** Press a key and let the game's 16 ms simulation tick consume it. */
async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(60);
}

const GP_TRACKS = ['meadow-loop', 'dune-canyon', 'neon-skyway'] as const;

test('a full Grand Prix completes with no console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));

  // Title -> main menu -> Grand Prix setup -> START.
  await page.goto('/');
  await expect(page.locator('.title-logo')).toBeVisible();
  await press(page, 'Enter');
  await press(page, 'ArrowDown'); // Grand Prix
  await press(page, 'Enter');
  await expect(page.locator('.screen-setup .menu-title')).toHaveText('GRAND PRIX');
  await press(page, 'ArrowDown'); // Difficulty
  await press(page, 'ArrowDown'); // Colour
  await press(page, 'Enter'); // START

  // The M14 select screen: confirm the defaults (Rookie in a Classic);
  // the choice then holds for all three races.
  await expect(page.locator('.screen-select')).toBeVisible();
  await press(page, 'Enter'); // character stage -> kart stage
  await press(page, 'Enter'); // kart stage -> race 1

  // Hand the player kart to the AI for the whole cup.
  await page.evaluate(() => window.__game?.setAutopilot(true));

  for (let race = 0; race < GP_TRACKS.length; race++) {
    await expect(page.locator('.hud-countdown'), `race ${race} countdown`).toBeVisible({
      timeout: 20_000,
    });
    expect(await page.evaluate(() => window.__game?.currentTrackId ?? '')).toBe(GP_TRACKS[race]);

    // An all-AI race takes ~60-75 s of simulation (up to ~4.5 min on
    // neon-skyway), which no real-time wait budget covers headless - so
    // the race is fast-forwarded in chunks through the dev-only Game
    // hook (no rendering, same fixed-timestep simulation). After races
    // 1 and 2 the standings screen appears, after race 3 the podium.
    const ffChunkSec = 30;
    const ffDeadline = Date.now() + 240_000;
    for (;;) {
      const phase = await page.evaluate((sec) => window.__game?.fastForward(sec) ?? '', ffChunkSec);
      if (phase !== 'countdown' && phase !== 'racing') break;
      if (Date.now() > ffDeadline) break;
    }

    const timeout = 30_000;
    if (race < GP_TRACKS.length - 1) {
      await expect(page.locator('.screen-gp'), `standings after race ${race}`).toBeVisible({
        timeout,
      });
      await expect(page.locator('.gp-title')).toHaveText('STANDINGS');
      await press(page, 'Enter');
    } else {
      await expect(page.locator('.gp-title'), 'podium after the final race').toHaveText('PODIUM', {
        timeout,
      });
      await expect(page.locator('.gp-row')).toHaveCount(3);
    }

    const fps = await page.evaluate(() => window.__game?.fps ?? 0);
    console.info(`[gp] race ${race + 1}/3 (${GP_TRACKS[race]}) done, fps ~${fps.toFixed(0)}`);

    // M9 containment self-check: the Race counts boundary escapes and
    // wheels-off-surface ticks every tick of every kart (falling and
    // respawning karts are exempt by design). A full AI race on this
    // track must have zero of both (PLAN.md §7 M9 tests).
    const containment = await page.evaluate(() => window.__game?.containment ?? null);
    expect(containment, `race ${race} containment self-check`).toEqual({
      escapes: 0,
      worstOvershoot: 0,
      surfaceErrors: 0,
      worstSurfaceGap: 0,
    });
  }

  // Podium -> main menu, and the whole cup ran without a single error.
  await press(page, 'Enter');
  await expect(page.locator('.screen-menu')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('menu');
  expect(errors, errors.join('\n')).toEqual([]);
});
