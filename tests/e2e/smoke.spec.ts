import { expect, test, type Page } from '@playwright/test';

/**
 * M6 smoke tests: menu navigation, a drivable Single Race on Meadow Loop,
 * item pickup, and the full 3-race Grand Prix flow (standings between
 * races, podium at the end). Uses the dev-only window.__game handle.
 *
 * Menu key presses need a settle delay: the game consumes input once per
 * 16 ms simulation tick, so two presses inside one frame collapse into one
 * (and a press landing in the same frame as the key that triggered a state
 * transition is dropped). 60 ms is ~4 ticks - comfortably deterministic.
 */

/** Press a key and let the game's simulation tick consume it. */
async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(60);
}

/**
 * Title -> Main Menu -> Single Race setup -> START -> select screen
 * (defaults: Rookie in a Classic) -> race on Meadow Loop.
 */
async function startSingleRace(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.screen-title')).toBeVisible();
  await press(page, 'Enter'); // title -> main menu
  await expect(page.locator('.screen-menu')).toBeVisible();
  await press(page, 'Enter'); // Single Race (default selection)
  await expect(page.locator('.screen-setup')).toBeVisible();
  await expect(page.locator('.screen-setup .menu-title')).toHaveText('SINGLE RACE');
  // Cursor rows: Track, Difficulty, Colour, START.
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter'); // START -> character select (M14)
  await expect(page.locator('.screen-select')).toBeVisible();
  await press(page, 'Enter'); // default character (Rookie) -> kart stage
  await press(page, 'Enter'); // default kart (Classic) -> race
  await expect(page.locator('.hud-countdown')).toBeVisible();
}

test('menus lead into a drivable race on the selected track', async ({ page }) => {
  await page.goto('/');

  // Title screen shows the logo; Enter opens the main menu.
  await expect(page.locator('.title-logo')).toBeVisible();
  await press(page, 'Enter');
  await expect(page.locator('.screen-menu')).toBeVisible();
  await expect(page.locator('.menu-item').first()).toHaveText('Single Race');

  // Controls screen opens from the menu and goes back.
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter');
  await expect(page.locator('.screen-controls')).toBeVisible();
  await press(page, 'Escape');
  await expect(page.locator('.screen-menu')).toBeVisible();

  // Back out of the menu to the title.
  await press(page, 'Escape');
  await expect(page.locator('.screen-title')).toBeVisible();

  // Into Single Race setup; track cycling with <-->, then START.
  await press(page, 'Enter');
  await press(page, 'Enter');
  await expect(page.locator('.screen-setup')).toBeVisible();
  const trackRow = page.locator('.setup-row').filter({ hasText: 'Track' });
  await expect(trackRow).toContainText('Meadow Loop');
  await press(page, 'ArrowRight');
  await expect(trackRow).toContainText('Dune Canyon');
  await press(page, 'ArrowLeft');
  await expect(trackRow).toContainText('Meadow Loop');
  // The minimap preview must actually be drawn.
  const previewPixels = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.setup-preview');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return 0;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! > 0) painted++;
    }
    return painted;
  });
  expect(previewPixels).toBeGreaterThan(300);

  // START: the M14 select screen appears. Esc goes back to the setup
  // screen (cursor resets to the Track row there), START re-enters.
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter');
  await expect(page.locator('.screen-select')).toBeVisible();
  await expect(page.locator('.screen-select .menu-title')).toHaveText('CHOOSE YOUR RACER');
  await press(page, 'Escape');
  await expect(page.locator('.screen-setup')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('setup');
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter');
  await expect(page.locator('.screen-select')).toBeVisible();

  // The grid cursor starts on the persisted default (Rookie, bottom
  // right). Move left two tiles to Juniper, then into the kart stage
  // and right to the Dart; confirm and the race starts with the choice
  // persisted (M14).
  await press(page, 'ArrowLeft');
  await press(page, 'ArrowLeft');
  await press(page, 'Enter');
  await expect(page.locator('.screen-select .menu-title')).toHaveText('CHOOSE YOUR KART');
  await press(page, 'ArrowRight');
  await press(page, 'Enter');
  await expect(page.locator('.hud-countdown')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.selectionIds ?? null)).toEqual({
    character: 'Juniper',
    kart: 'dart',
  });
  expect(await page.evaluate(() => localStorage.getItem('wacky-karts:character-select'))).toBe(
    JSON.stringify({ characterId: 'Juniper', kartId: 'dart' }),
  );

  await expect(page.locator('.hud-position')).toHaveText('6th/8');
  await expect(page.locator('.hud-lap')).toHaveText('Lap 1/3');

  const hasGame = await page.evaluate(() => Boolean(window.__game));
  expect(hasGame).toBe(true);
  expect(await page.evaluate(() => window.__game?.kartCount ?? 0)).toBe(8);
  expect(await page.evaluate(() => window.__game?.currentTrackId ?? '')).toBe('meadow-loop');
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('countdown');

  // The HUD minimap must be drawn (regression: NaN coords drew nothing).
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

  // Wait for GO (countdown is 3 s), then the timer runs.
  await expect(page.locator('.hud-countdown')).toHaveText('GO');
  await expect(page.locator('.hud-countdown')).toBeHidden({ timeout: 5_000 });
  await expect(page.locator('.hud-timer')).toHaveText(/00:0[1-9]\./, { timeout: 10_000 });

  // Hold accelerate (Space); the kart must build up speed.
  await page.keyboard.down('Space');
  await page.waitForTimeout(2_500);
  const speed = await page.evaluate(() => window.__game?.playerSpeed ?? 0);
  await page.keyboard.up('Space');
  expect(speed).toBeGreaterThan(10);

  // The AI field is racing too (start delays are < 2.6 s after GO).
  expect(await page.evaluate(() => window.__game?.anyAiMoving ?? false)).toBe(true);

  // Steering changes heading: hold right, the heading must drop (positive
  // yaw = left in this frame, steer right = negative yaw rate). Poll while
  // holding instead of comparing before/after a fixed hold: under load the
  // sim covers more track per wall-clock second, and a long right hold
  // reaches the right barrier, whose slide realignment points the nose
  // along the wall - on a left-curving tangent that raises the heading
  // again. The turn itself is observable within the first few input
  // ticks, long before any wall contact.
  const headingBefore = await page.evaluate(() => window.__game?.playerHeading ?? 0);
  await page.keyboard.down('ArrowRight');
  let turnedRight = false;
  for (let i = 0; i < 40 && !turnedRight; i++) {
    await page.waitForTimeout(50);
    const heading = await page.evaluate(() => window.__game?.playerHeading ?? 0);
    if (heading < headingBefore - 0.05) turnedRight = true;
  }
  await page.keyboard.up('ArrowRight');
  expect(turnedRight, 'steering right must turn the kart right').toBe(true);

  // Pause: the overlay shows the action list and the controls reference;
  // the resume action returns to the race.
  await press(page, 'Escape');
  await expect(page.locator('.pause-overlay')).toBeVisible();
  await expect(page.locator('.pause-actions')).toBeVisible();
  await expect(page.locator('.pause-help')).toBeVisible();
  await press(page, 'Escape');
  await expect(page.locator('.pause-overlay')).toBeHidden();
});

/** Title -> Main Menu -> Single Race setup -> START -> select screen. */
async function openSelect(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.screen-title')).toBeVisible();
  await press(page, 'Enter'); // title -> main menu
  await expect(page.locator('.screen-menu')).toBeVisible();
  await press(page, 'Enter'); // Single Race (default selection)
  await expect(page.locator('.screen-setup')).toBeVisible();
  await press(page, 'ArrowDown'); // Track -> Difficulty
  await press(page, 'ArrowDown'); // Difficulty -> Colour
  await press(page, 'ArrowDown'); // Colour -> START
  await press(page, 'Enter'); // START -> character select (M14)
  await expect(page.locator('.screen-select')).toBeVisible();
}

/**
 * The select screen must fit completely in the plan's minimum window
 * (1280x720, PLAN.md) and larger: every element's bounding box sits
 * inside the viewport. Pure DOM measurement, no screenshots.
 *
 * 1280x600 models the reported failure: a 1280x720 OS window whose
 * browser chrome leaves ~600px of viewport.
 */
test('select screen fits the viewport at 1280x720 and 1920x1080', async ({ page }) => {
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1280, height: 600 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await openSelect(page);
    const report = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const root = document.querySelector('.screen-select');
      if (!root) return { vw, vh, offenders: ['select screen missing'] };
      const offenders: string[] = [];
      const elements = [root, ...Array.from(root.querySelectorAll('*'))];
      for (const el of elements) {
        const box = el.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) continue;
        const label =
          el.tagName.toLowerCase() +
          (typeof el.className === 'string' && el.className
            ? '.' + el.className.trim().replace(/\s+/g, '.')
            : '');
        const over = [
          box.left < -0.5 ? `left ${box.left.toFixed(0)}` : '',
          box.top < -0.5 ? `top ${box.top.toFixed(0)}` : '',
          box.right > vw + 0.5 ? `right ${box.right.toFixed(0)} > ${vw}` : '',
          box.bottom > vh + 0.5 ? `bottom ${box.bottom.toFixed(0)} > ${vh}` : '',
        ].filter(Boolean);
        if (over.length > 0) offenders.push(`${label} [${over.join(', ')}]`);
      }
      return { vw, vh, offenders };
    });
    expect(
      report.offenders,
      `${report.vw}x${report.vh}: every select-screen element must sit inside the viewport`,
    ).toEqual([]);
  }
});

test('single race results offer retry, track select and main menu', async ({ page }) => {
  await startSingleRace(page);

  // Dev-only hook: force the finish instead of driving 3 laps.
  await page.evaluate(() => window.__game?.debugFinishRace());
  const results = page.locator('.results');
  await expect(results).toBeVisible();
  await expect(page.locator('.results-title')).toHaveText(/^[0-9]+(st|nd|rd|th) Place$/);
  await expect(page.locator('.results-action').first()).toHaveText('Retry');
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('results');

  // Track Select reopens the setup screen.
  await press(page, 'ArrowDown');
  await press(page, 'Enter');
  await expect(page.locator('.screen-setup')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('setup');
});

test('player picks up an item box and uses it with E (§4.3)', async ({ page }) => {
  await startSingleRace(page);
  // Countdown + GO banner is 4s of sim time; on the software renderer
  // (headless CI) sim advances at the clamped 0.1s/frame, so 40 frames
  // at ~190ms real each ≈ 8s before the banner hides (M15 skinned
  // drivers pushed SwiftShader frame time up). Budget generously.
  await expect(page.locator('.hud-countdown')).toBeHidden({ timeout: 20_000 });

  // Drive into an item box. A straight-driving kart misses the rows (the
  // rows span only the middle 70% of the road) and the AI convoy ahead
  // eats the center boxes, so a simple centerline controller is not enough:
  // chase the nearest active box directly, and fall back to following the
  // track tangent biased towards the center.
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
  await press(page, 'KeyE');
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

test('a full 3-race Grand Prix runs from standings to podium (§4.7)', async ({ page }) => {
  await page.goto('/');
  await press(page, 'Enter'); // title -> menu
  await press(page, 'ArrowDown'); // Grand Prix
  await press(page, 'Enter');
  await expect(page.locator('.screen-setup')).toBeVisible();
  await expect(page.locator('.screen-setup .menu-title')).toHaveText('GRAND PRIX');
  await expect(page.locator('.setup-row').filter({ hasText: 'Races' })).toContainText(
    '3. Neon Skyway',
  );

  // GP cursor rows: Difficulty, Colour, START.
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter');

  // The M14 select screen: confirm the defaults (Rookie in a Classic).
  // No select screen reappears between the GP races - the choice holds
  // for the whole cup.
  await expect(page.locator('.screen-select')).toBeVisible();
  await press(page, 'Enter');
  await press(page, 'Enter');

  // Race 1 of 3: Meadow Loop.
  await expect(page.locator('.hud-countdown')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.currentTrackId ?? '')).toBe('meadow-loop');
  expect(await page.evaluate(() => window.__game?.currentMode ?? '')).toBe('gp');
  expect(await page.evaluate(() => window.__game?.gpRaceIndex ?? -1)).toBe(0);

  // Finish (dev hook) -> between-race standings for all 8 karts.
  await page.evaluate(() => window.__game?.debugFinishRace());
  await expect(page.locator('.screen-gp')).toBeVisible();
  await expect(page.locator('.gp-title')).toHaveText('STANDINGS');
  await expect(page.locator('.gp-sub')).toHaveText('After race 1 of 3');
  await expect(page.locator('.gp-row')).toHaveCount(8);
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('gpStandings');

  // Race 2: Dune Canyon.
  await press(page, 'Enter');
  await expect(page.locator('.hud-countdown')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.currentTrackId ?? '')).toBe('dune-canyon');
  expect(await page.evaluate(() => window.__game?.gpRaceIndex ?? -1)).toBe(1);

  // Race 3: Neon Skyway (night theme, no-wall edges).
  await page.evaluate(() => window.__game?.debugFinishRace());
  await expect(page.locator('.gp-sub')).toHaveText('After race 2 of 3');
  await press(page, 'Enter');
  await expect(page.locator('.hud-countdown')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.currentTrackId ?? '')).toBe('neon-skyway');
  expect(await page.evaluate(() => window.__game?.gpRaceIndex ?? -1)).toBe(2);

  // Final finish -> podium with the top 3, then back to the main menu.
  await page.evaluate(() => window.__game?.debugFinishRace());
  await expect(page.locator('.gp-title')).toHaveText('PODIUM');
  await expect(page.locator('.gp-row')).toHaveCount(3);
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('podium');
  await press(page, 'Enter');
  await expect(page.locator('.screen-menu')).toBeVisible();
  expect(await page.evaluate(() => window.__game?.phase ?? '')).toBe('menu');
});

test('no console errors during startup and menu navigation', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));

  await page.goto('/');
  await press(page, 'Enter');
  await press(page, 'Enter');
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter');
  await expect(page.locator('.screen-select')).toBeVisible();
  await press(page, 'Enter');
  await press(page, 'Enter');
  await expect(page.locator('.hud-countdown')).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(errors).toEqual([]);
});

/**
 * M16 race-only DOM cleanup: kart name labels, the rescue fade and the
 * F4 debug readout belong to a running race and must not linger over
 * menus or results screens when the race ends or is quit. Rendering
 * keeps running behind those screens, so the tests assert visibility
 * (not just removal) - a regression would re-show the labels while the
 * results screen animates.
 */
test('quitting a race leaves no race-only DOM over the menu (M16)', async ({ page }) => {
  await startSingleRace(page);

  // The label elements exist for every kart before quitting (karts are
  // added at race start); make the failure mode non-vacuous.
  const labels = page.locator('.kart-label');
  expect(await labels.count()).toBeGreaterThan(0);

  // Turn the F4 debug overlay on: its DOM readout is race-only too.
  await press(page, 'F4');
  await expect(page.locator('.debug-readout')).toBeVisible();

  // Pause -> Quit to Menu (3rd action).
  await press(page, 'Escape');
  await expect(page.locator('.pause-overlay')).toBeVisible();
  await press(page, 'ArrowDown');
  await press(page, 'ArrowDown');
  await press(page, 'Enter');

  await expect(page.locator('.screen-menu')).toBeVisible();
  // All labels hidden (multi-element locator: assert the visible count).
  await expect(page.locator('.kart-label:visible')).toHaveCount(0);
  await expect(page.locator('.race-fade')).toBeHidden();
  await expect(page.locator('.debug-readout')).toBeHidden();
  await expect(page.locator('.hud')).toHaveClass(/hidden/);
});

test('finishing a race hides race-only DOM behind the results (M16)', async ({ page }) => {
  await startSingleRace(page);

  const labels = page.locator('.kart-label');
  expect(await labels.count()).toBeGreaterThan(0);

  // Dev-only hook: force the finish instead of driving 3 laps.
  await page.evaluate(() => window.__game?.debugFinishRace());
  await expect(page.locator('.results')).toBeVisible();

  await expect(page.locator('.kart-label:visible')).toHaveCount(0);
  await expect(page.locator('.race-fade')).toBeHidden();
  await expect(page.locator('.hud')).toHaveClass(/hidden/);
});
