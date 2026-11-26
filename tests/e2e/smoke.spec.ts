import { expect, test } from '@playwright/test';

/**
 * M3 smoke test: a solo race on the test oval runs from countdown to a
 * drivable state. Uses the dev-only window.__game handle (see main.ts).
 */
test('race starts with countdown and the kart drives after GO', async ({ page }) => {
  await page.goto('/');

  const canvas = page.locator('#app canvas').first();
  await expect(canvas).toBeVisible();

  // Countdown is showing (3/2/1) and the HUD is populated. The player starts
  // 5th of 8 (grid slot 4).
  const countdown = page.locator('.hud-countdown');
  await expect(countdown).toBeVisible();
  await expect(page.locator('.hud-position')).toHaveText('5th/8');
  await expect(page.locator('.hud-lap')).toHaveText('Lap 1/3');

  // The game handle exists in dev mode; the field has 8 karts.
  const hasGame = await page.evaluate(() => Boolean(window.__game));
  expect(hasGame).toBe(true);
  expect(await page.evaluate(() => window.__game?.kartCount ?? 0)).toBe(8);

  // The minimap must actually be drawn (regression: NaN coords drew nothing).
  const minimapPixels = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.hud-minimap');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return 0;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! > 0) painted++;
    }
    return painted;
  });
  expect(minimapPixels).toBeGreaterThan(500);

  // Wait for GO (countdown is 3 s).
  await expect(countdown).toHaveText('GO');
  await expect(countdown).toBeHidden({ timeout: 5_000 });

  // Timer runs.
  await expect(page.locator('.hud-timer')).toHaveText(/00:0[1-9]\./, { timeout: 10_000 });

  // Hold accelerate (Space); the kart must build up speed.
  await page.keyboard.down('Space');
  await page.waitForTimeout(2_500);
  const speed = await page.evaluate(() => window.__game?.playerSpeed ?? 0);
  await page.keyboard.up('Space');
  expect(speed).toBeGreaterThan(10);

  // The AI field is racing too (start delays are < 2.6 s after GO).
  expect(await page.evaluate(() => window.__game?.anyAiMoving ?? false)).toBe(true);

  // Steering changes heading: hold right for a second, heading must drop
  // (positive yaw = left in this frame, steer right = negative yaw rate).
  const headingBefore = await page.evaluate(() => window.__game?.playerHeading ?? 0);
  await page.keyboard.down('ArrowRight');
  await page.waitForTimeout(800);
  await page.keyboard.up('ArrowRight');
  const headingAfter = await page.evaluate(() => window.__game?.playerHeading ?? 0);
  expect(headingAfter).toBeLessThan(headingBefore);

  // Pause and resume via Escape; the overlay shows the controls reference.
  await page.keyboard.press('Escape');
  await expect(page.locator('.pause-overlay')).toBeVisible();
  await expect(page.locator('.pause-help')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pause-overlay')).toBeHidden();
});

test('player picks up an item box and uses it with E (§4.3)', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hud-countdown')).toBeVisible();
  await expect(page.locator('.hud-countdown')).toBeHidden({ timeout: 8_000 });

  // Drive into an item box. A straight-driving kart misses the rows (the
  // oval turns right and the rows span only the middle 70% of the road),
  // and the AI convoy ahead eats the center boxes, so a simple centerline
  // controller is not enough: chase the nearest active box directly, and
  // fall back to following the track tangent biased towards the center.
  const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
  await page.keyboard.down('Space');
  let steerKey: 'ArrowLeft' | 'ArrowRight' | null = null;
  let slotVisible = false;
  for (let i = 0; i < 150 && !slotVisible; i++) {
    const s = await page.evaluate(() => {
      const g = window.__game;
      const boxes = g?.itemBoxes ?? [];
      const p = g?.playerPosition ?? { x: 0, z: 0 };
      let nearest = Infinity;
      let nearestBox = null as { x: number; z: number } | null;
      for (const b of boxes) {
        if (!b.active) continue;
        const d = Math.hypot(b.x - p.x, b.z - p.z);
        if (d < nearest) {
          nearest = d;
          nearestBox = { x: b.x, z: b.z };
        }
      }
      return {
        lateral: g?.playerLateral ?? 0,
        heading: g?.playerHeading ?? 0,
        tangent: g?.playerTrackTangentHeading ?? 0,
        pos: { x: p.x, z: p.z },
        nearest,
        nearestBox,
      };
    });
    const target =
      s.nearest < 40 && s.nearestBox
        ? Math.atan2(s.nearestBox.x - s.pos.x, s.nearestBox.z - s.pos.z)
        : s.tangent - Math.max(-0.35, Math.min(0.35, s.lateral * 0.06));
    const err = wrap(target - s.heading);
    const want = err > 0.08 ? 'ArrowLeft' : err < -0.08 ? 'ArrowRight' : null;
    if (want !== steerKey) {
      if (steerKey) await page.keyboard.up(steerKey);
      if (want) await page.keyboard.down(want);
      steerKey = want;
    }
    await page.waitForTimeout(80);
    slotVisible = await page.locator('.hud-item').isVisible();
  }
  if (steerKey) await page.keyboard.up(steerKey);
  expect(slotVisible).toBe(true);

  // The 1 s roll completes into a concrete item.
  await expect
    .poll(async () => page.evaluate(() => window.__game?.playerItem ?? null), {
      timeout: 5_000,
    })
    .not.toBe(null);

  // E uses it: the slot empties, except Triple Nitro which keeps uses.
  await page.keyboard.press('KeyE');
  await expect
    .poll(
      async () => {
        const item = await page.evaluate(() => window.__game?.playerItem ?? null);
        const uses = await page.evaluate(() => window.__game?.playerItemUses ?? 0);
        return item === null ? 'spent' : `uses:${uses}`;
      },
      { timeout: 5_000 },
    )
    .toMatch(/spent|uses:[12]/);
  await page.keyboard.up('Space');
});

test('no console errors during startup', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));

  await page.goto('/');
  await expect(page.locator('.hud-countdown')).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(errors).toEqual([]);
});
