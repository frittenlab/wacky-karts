import { expect, test, type Page } from '@playwright/test';
import { CONFIG } from '../../src/config';

/**
 * M20 glare regression test: Neon Skyway blinded during the post-M16
 * play-test (specular hotspot from the follow light, env-map sheen,
 * normal-map ripple, bloom halo). This test renders real WebGL frames -
 * the same pipeline the player sees, including bloom - and checks them
 * numerically. No screenshots are taken or saved; the pixels are read
 * with gl.readPixels inside the page and reduced to a few numbers.
 *
 * Method (per track): start a race, pause it so the simulation freezes,
 * then park the player kart at 10 fixed spline positions via the dev-only
 * window.__game.debugGlareFrame(t) hook, which teleports the kart, snaps
 * the chase camera behind it, renders one frame and returns its pixels.
 * Three regions of each frame are measured:
 *
 * - the road area (the lower half - what the driver looks down at),
 * - the full frame (M16 whole-frame fix: sky, sun, scenery included),
 * - the off-road strips (the outer quarter of columns each side, up to
 *   60% of the frame height - the sand/grass/walls beside the road,
 *   where the Dune Canyon sand glare lived, invisible to the road-only
 *   probe).
 *
 * For each region: the mean (road area only) must sit inside the
 * per-track band (day tracks must not go dull, night tracks must not
 * wash out), the 99th-percentile luminance must stay under the
 * per-region cap, and the near-white fraction (a specular hotspot or
 * bloom halo big enough to blind) under its cap.
 *
 * The bounds live in CONFIG.glare (src/config/render.ts) next to the
 * look values they calibrate, and were measured with this test.
 *
 * Headless Chromium rasterizes with SwiftShader, which normally defaults
 * the game to the Low preset (no post-processing, no normal maps). The
 * init script pins Medium in localStorage so bloom and full textures are
 * live - the effects this test exists to catch.
 */

/** Press a key and let the game's simulation tick consume it. */
async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(60);
}

/**
 * Title -> menu -> Single Race setup -> select `trackIndex` on the Track
 * row -> START -> select screen defaults -> race -> pause. Pausing freezes
 * the simulation so the sampled frames are deterministic.
 */
async function startPausedRace(page: Page, trackIndex: number): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.screen-title')).toBeVisible();
  await press(page, 'Enter'); // title -> main menu
  await expect(page.locator('.screen-menu')).toBeVisible();
  await press(page, 'Enter'); // Single Race (default selection)
  await expect(page.locator('.screen-setup')).toBeVisible();
  for (let i = 0; i < trackIndex; i++) {
    await press(page, 'ArrowRight'); // cycle the Track row
  }
  await press(page, 'ArrowDown'); // Track -> Difficulty
  await press(page, 'ArrowDown'); // Difficulty -> Colour
  await press(page, 'ArrowDown'); // Colour -> START
  await press(page, 'Enter'); // START -> character select
  await expect(page.locator('.screen-select')).toBeVisible();
  await press(page, 'Enter'); // default character -> kart stage
  await press(page, 'Enter'); // default kart -> race
  await expect(page.locator('.hud-countdown')).toBeVisible();
  await press(page, 'Escape'); // pause: freeze the simulation
  await expect(page.locator('.pause-overlay')).toBeVisible();
}

interface RegionStats {
  mean: number;
  p99: number;
  nearWhiteFrac: number;
}

interface FrameStats {
  t: number;
  road: RegionStats;
  full: RegionStats;
  offroad: RegionStats;
}

/**
 * Render the frame at spline position t and reduce its regions to
 * stats, all inside the page (the raw RGBA never crosses the wire).
 *
 * WebGL rows are bottom-up, so the road area (what the driver looks
 * down at) is the first half of the buffer's rows; the off-road strips
 * are the outer quarter of the columns on each side within the bottom
 * 60% of the frame (see CONFIG.glare.offroad*).
 */
async function sampleFrame(
  page: Page,
  t: number,
  nearWhiteLuma: number,
  offroadSideFrac: number,
  offroadBottomFrac: number,
): Promise<FrameStats> {
  const stats = await page.evaluate(
    ({ t, nearWhite, sideFrac, bottomFrac }) => {
      const frame = window.__game?.debugGlareFrame(t);
      if (!frame) return null;
      const { width, height, rgba } = frame;
      // Histogram accumulator: add rectangles, then reduce once.
      const acc = () => {
        const hist = new Array<number>(256).fill(0);
        return { hist, sum: 0, white: 0, n: 0 };
      };
      const addRect = (
        a: { hist: number[]; sum: number; white: number; n: number },
        x0: number,
        x1: number,
        y0: number,
        y1: number,
      ) => {
        for (let y = y0; y < y1; y++) {
          const rowBytes = y * width * 4;
          for (let x = x0; x < x1; x++) {
            const o = rowBytes + x * 4;
            const lum = (0.2126 * rgba[o]! + 0.7152 * rgba[o + 1]! + 0.0722 * rgba[o + 2]!) / 255;
            a.sum += lum;
            const bin = Math.min(255, Math.round(lum * 255));
            a.hist[bin] = (a.hist[bin] ?? 0) + 1;
            if (lum >= nearWhite) a.white++;
            a.n++;
          }
        }
      };
      const reduce = (a: { hist: number[]; sum: number; white: number; n: number }) => {
        let cum = 0;
        let p99 = 1;
        for (let v = 0; v < 256; v++) {
          cum += a.hist[v]!;
          if (cum >= a.n * 0.99) {
            p99 = v / 255;
            break;
          }
        }
        return { mean: a.sum / a.n, p99, nearWhiteFrac: a.white / a.n };
      };
      const road = acc();
      addRect(road, 0, width, 0, Math.floor(height / 2));
      const full = acc();
      addRect(full, 0, width, 0, height);
      // Off-road strips: outer columns each side, bottom part of frame.
      const side = Math.max(1, Math.floor(width * sideFrac));
      const bottom = Math.max(1, Math.floor(height * bottomFrac));
      const offroad = acc();
      addRect(offroad, 0, side, 0, bottom);
      addRect(offroad, width - side, width, 0, bottom);
      return { t, road: reduce(road), full: reduce(full), offroad: reduce(offroad) };
    },
    { t, nearWhite: nearWhiteLuma, sideFrac: offroadSideFrac, bottomFrac: offroadBottomFrac },
  );
  expect(stats, 'debugGlareFrame must run inside a loaded, paused race').not.toBeNull();
  return stats!;
}

/** The three tracks in setup-screen order (TRACKS index). */
const CASES = [
  { id: 'meadow-loop', trackIndex: 0 },
  { id: 'dune-canyon', trackIndex: 1 },
  { id: 'neon-skyway', trackIndex: 2 },
] as const;

for (const { id, trackIndex } of CASES) {
  test(`${id}: chase-camera frames stay inside the glare calibration`, async ({ page }) => {
    test.setTimeout(240_000);
    // SwiftShader must not default the game to Low: bloom and normal
    // maps are exactly what this test measures.
    await page.addInitScript(() => {
      localStorage.setItem('wacky-karts:graphics-settings', JSON.stringify({ quality: 'medium' }));
    });

    await startPausedRace(page, trackIndex);
    expect(await page.evaluate(() => window.__game?.currentTrackId ?? '')).toBe(id);

    const cfg = CONFIG.glare;
    const bounds = cfg.tracks[id]!;
    const stats: FrameStats[] = [];
    for (let i = 0; i < cfg.sampleCount; i++) {
      const t = (i + 0.5) / cfg.sampleCount;
      stats.push(
        await sampleFrame(page, t, cfg.nearWhiteLuma, cfg.offroadSideFrac, cfg.offroadBottomFrac),
      );
    }

    // Visible in the list reporter when recalibrating after a retune.
    console.table(
      stats.map(({ t, road, full, offroad }) => ({
        t: t.toFixed(2),
        roadMean: road.mean.toFixed(3),
        roadP99: road.p99.toFixed(3),
        roadWhite: road.nearWhiteFrac.toFixed(4),
        fullP99: full.p99.toFixed(3),
        fullWhite: full.nearWhiteFrac.toFixed(4),
        offP99: offroad.p99.toFixed(3),
        offWhite: offroad.nearWhiteFrac.toFixed(4),
      })),
    );

    for (const s of stats) {
      const where = `${id} t=${s.t.toFixed(2)}`;
      expect(
        s.road.mean,
        `${where}: road-area mean luminance in [${bounds.meanMin}, ${bounds.meanMax}]`,
      ).toBeGreaterThanOrEqual(bounds.meanMin);
      expect(
        s.road.mean,
        `${where}: road-area mean luminance in [${bounds.meanMin}, ${bounds.meanMax}]`,
      ).toBeLessThanOrEqual(bounds.meanMax);
      expect(s.road.p99, `${where}: road-area p99 luminance below ${bounds.p99Max}`).toBeLessThan(
        bounds.p99Max,
      );
      expect(
        s.road.nearWhiteFrac,
        `${where}: road-area near-white fraction below ${cfg.maxNearWhiteFrac}`,
      ).toBeLessThan(cfg.maxNearWhiteFrac);
      // M16 whole-frame glare fix: the sun, sky and off-road scenery
      // must not blind either.
      expect(
        s.full.p99,
        `${where}: full-frame p99 luminance below ${bounds.fullP99Max}`,
      ).toBeLessThan(bounds.fullP99Max);
      expect(
        s.full.nearWhiteFrac,
        `${where}: full-frame near-white fraction below ${bounds.fullNearWhiteMaxFrac}`,
      ).toBeLessThan(bounds.fullNearWhiteMaxFrac);
      expect(
        s.offroad.p99,
        `${where}: off-road p99 luminance below ${bounds.offroadP99Max}`,
      ).toBeLessThan(bounds.offroadP99Max);
      expect(
        s.offroad.nearWhiteFrac,
        `${where}: off-road near-white fraction below ${bounds.offroadNearWhiteMaxFrac}`,
      ).toBeLessThan(bounds.offroadNearWhiteMaxFrac);
    }
  });
}
