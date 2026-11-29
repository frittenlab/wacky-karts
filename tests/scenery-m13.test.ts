import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONFIG, GAME_TITLE } from '../src/config';
import { migrateStorageKey } from '../src/core/storageMigrate';
import { sunDiscDirection } from '../src/render/sky';
import { bannerClearsRoutes, planBannersForTrack } from '../src/track/banners';
import { landmarkSolids, planLandmarksForTrack } from '../src/track/landmarks';
import { FLORA_FOOTPRINT, planFloraForTrack } from '../src/track/scenery';
import { Spline } from '../src/track/spline';
import type { TrackDef } from '../src/track/TrackDef';
import { TRACKS } from '../src/track/tracks/index';
import { testOval } from '../src/track/tracks/testOval';

/**
 * M13 scenery planning (PLAN.md §7 M13): flora, landmarks and banners
 * stay outside every route's kart-reach band (the plan's "no decoration
 * inside the boundary without collision" rule, checked exactly via
 * spline.nearest rather than sampled), planners are deterministic per
 * seed, banner texts are only the game and its fictional sponsors, the
 * visible sun disc matches the shadow light, and no trace of the
 * pre-rename name remains in the repo.
 */

const ALL_TRACKS: readonly TrackDef[] = [...TRACKS, testOval];

/** Every route spline of a track, exactly as TrackBuilder builds them. */
function routesFor(def: TrackDef, spline: Spline): Spline[] {
  return [
    spline,
    ...(def.altRoutes ?? []).map(
      (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
    ),
  ];
}

/** Distance from (x, z) to a route's centre line. */
function centreDist(
  route: Spline,
  x: number,
  z: number,
): { dist: number; width: number; y: number } {
  const n = route.nearest(x, z);
  return { dist: Math.hypot(x - n.pos.x, z - n.pos.z), width: n.width, y: n.pos.y };
}

/** Beyond a grinding kart's reach: wall line + kart body radius. */
function beyondReach(route: Spline, x: number, z: number, extra = 0): boolean {
  const { dist, width } = centreDist(route, x, z);
  return dist >= width / 2 + CONFIG.track.wallMargin + CONFIG.collision.radius + extra;
}

describe('M13 flora planning', () => {
  it('places only the style mix, deterministically per seed', () => {
    for (const def of ALL_TRACKS) {
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      const a = planFloraForTrack(def, spline, routes.slice(1));
      const b = planFloraForTrack(def, spline, routes.slice(1));
      expect(a, def.id).toEqual(b);

      const style = def.scenery ?? 'forest';
      if (style === 'neon') {
        // Nothing grows in the void: the skyway carries no flora.
        expect(a.length, `${def.id}: neon should have no flora`).toBe(0);
      } else {
        expect(a.length, `${def.id}: flora should appear`).toBeGreaterThan(0);
      }

      const counts = CONFIG.flora.counts[style];
      const allowed = new Set(Object.keys(counts));
      for (const p of a) expect(allowed.has(p.kind), `${def.id}: kind ${p.kind}`).toBe(true);
    }
  });

  it('keeps every instance beyond kart reach of every route, inside the band', () => {
    for (const def of ALL_TRACKS) {
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      for (const p of planFloraForTrack(def, spline, routes.slice(1))) {
        const radius = FLORA_FOOTPRINT[p.kind]! * p.scale;
        for (const route of routes) {
          const { dist, width } = centreDist(route, p.x, p.z);
          expect(
            dist,
            `${def.id}: ${p.kind} at (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) too close to a route`,
          ).toBeGreaterThanOrEqual(
            width / 2 + CONFIG.track.wallMargin + CONFIG.flora.surfaceGap + radius - 1e-6,
          );
        }
        // The thin-out band: flora never spreads past maxLateral.
        const main = centreDist(spline, p.x, p.z);
        expect(main.dist, `${def.id}: ${p.kind} beyond maxLateral`).toBeLessThanOrEqual(
          CONFIG.flora.maxLateral + 1e-6,
        );
      }
    }
  });
});

describe('M13 landmark planning', () => {
  it('is deterministic per seed and gives each track its set pieces', () => {
    for (const def of ALL_TRACKS) {
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      const a = planLandmarksForTrack(def, spline, routes.slice(1));
      const b = planLandmarksForTrack(def, spline, routes.slice(1));
      expect(a, def.id).toEqual(b);

      const style = def.scenery ?? 'forest';
      if (style === 'forest') {
        expect(a.farm, `${def.id}: meadow should have a farm`).not.toBeNull();
        expect(a.grandstand, `${def.id}: meadow should have a grandstand`).not.toBeNull();
        expect(a.fences.length, `${def.id}: meadow should have fences`).toBeGreaterThan(0);
      } else if (style === 'desert') {
        expect(a.waterTower, `${def.id}: desert should have a water tower`).not.toBeNull();
        expect(a.mine, `${def.id}: desert should have a mine`).not.toBeNull();
        expect(a.arches.length, `${def.id}: desert should have arches`).toBeGreaterThan(0);
      } else {
        expect(a.platforms.length, `${def.id}: neon should have platforms`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every solid and fence post beyond kart reach of every route', () => {
    for (const def of ALL_TRACKS) {
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      const plan = planLandmarksForTrack(def, spline, routes.slice(1));
      for (const s of landmarkSolids(plan)) {
        for (const route of routes) {
          const { dist, width } = centreDist(route, s.x, s.z);
          expect(
            dist,
            `${def.id}: solid at (${s.x.toFixed(1)}, ${s.z.toFixed(1)}) inside kart reach`,
          ).toBeGreaterThanOrEqual(
            width / 2 + CONFIG.track.wallMargin + CONFIG.collision.radius + s.radius,
          );
        }
      }
      for (const post of plan.fences) {
        for (const route of routes) {
          expect(
            beyondReach(route, post.x, post.z, 0.1),
            `${def.id}: fence post at (${post.x.toFixed(1)}, ${post.z.toFixed(1)}) inside kart reach`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps neon platforms well below every nearby road surface', () => {
    for (const def of ALL_TRACKS) {
      if ((def.scenery ?? 'forest') !== 'neon') continue;
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      for (const p of planLandmarksForTrack(def, spline, routes.slice(1)).platforms) {
        for (const route of routes) {
          const { y } = centreDist(route, p.x, p.z);
          expect(p.y, `${def.id}: platform at road level`).toBeLessThan(y - 2);
        }
      }
    }
  });
});

describe('M13 banner planning', () => {
  it('uses only the game title and the fictional sponsors', () => {
    // The logo board must track GAME_TITLE, the single source of truth.
    const logo = CONFIG.banners.texts.find((t) => t.kind === 'logo');
    expect(logo?.text).toBe(GAME_TITLE.toUpperCase());
    expect(CONFIG.banners.texts.map((t) => t.text)).toEqual([
      GAME_TITLE.toUpperCase(),
      'Drift it like you mean it!',
      'Grab the Nitro!',
      'Nitro Can Energy',
      "Pepper's Pit Stop",
      "Rusty's Repairs",
      "Zed's Galactic Tyres",
      'Volt Batteries',
      "Mika's Ice Cream",
    ]);
  });

  it('is deterministic per seed and gives every track banners', () => {
    for (const def of ALL_TRACKS) {
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      const a = planBannersForTrack(def, spline, routes.slice(1));
      const b = planBannersForTrack(def, spline, routes.slice(1));
      expect(a, def.id).toEqual(b);
      expect(a.length, `${def.id}: banners should appear`).toBeGreaterThan(0);
      for (const banner of a) {
        expect(banner.textIndex).toBeLessThan(CONFIG.banners.texts.length);
      }
    }
  });

  it('keeps every board clear of every route (the exact containment criterion)', () => {
    for (const def of ALL_TRACKS) {
      const spline = new Spline(def.points);
      const routes = routesFor(def, spline);
      for (const banner of planBannersForTrack(def, spline, routes.slice(1))) {
        expect(
          bannerClearsRoutes(routes, banner),
          `${def.id}: board at (${banner.x.toFixed(1)}, ${banner.z.toFixed(1)}) reachable`,
        ).toBe(true);
      }
    }
  });
});

describe('M13 sun disc matches the shadow light', () => {
  it('sits within 2 degrees of the directional light direction', () => {
    const disc = sunDiscDirection();
    const o = CONFIG.renderer.sunOffset;
    const len = Math.hypot(o.x, o.y, o.z);
    expect(len).toBeGreaterThan(0);
    // Above the horizon: shadows fall downwards.
    expect(o.y).toBeGreaterThan(0);
    const dot = (disc.x * o.x + disc.y * o.y + disc.z * o.z) / len;
    const angleDeg = (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
    expect(angleDeg).toBeLessThanOrEqual(2);
  });
});

describe('M13 storage key migration', () => {
  /** Map-backed localStorage stand-in (same shape as audioSettings tests). */
  function makeStore(initial: Record<string, string>): Storage {
    const map = new Map(Object.entries(initial));
    return {
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
    };
  }

  it('moves a legacy value to the new key once and removes the old key', () => {
    // The legacy prefix is built from parts: the repo must not contain
    // the old name as a literal anywhere (see the rename test below).
    const legacy = `pre-${':best-laps'}`;
    const store = makeStore({ [legacy]: '{"meadow-loop":41.2}' });
    migrateStorageKey('wacky-karts:best-laps', ':best-laps', store);
    expect(store.getItem('wacky-karts:best-laps')).toBe('{"meadow-loop":41.2}');
    expect(store.getItem(legacy)).toBeNull();
  });

  it('never overwrites a value already under the new key', () => {
    const store = makeStore({
      'old-game:best-laps': '{"x":1}',
      'wacky-karts:best-laps': '{"x":2}',
    });
    migrateStorageKey('wacky-karts:best-laps', ':best-laps', store);
    expect(store.getItem('wacky-karts:best-laps')).toBe('{"x":2}');
  });

  it('leaves unrelated keys alone', () => {
    const store = makeStore({ 'other-app:settings': 'keep' });
    migrateStorageKey('wacky-karts:best-laps', ':best-laps', store);
    expect(store.getItem('other-app:settings')).toBe('keep');
    expect(store.getItem('wacky-karts:best-laps')).toBeNull();
  });
});

describe('M13 rename: no pre-rename name remains', () => {
  it('finds no old-name string outside docs/ and PLAN.md', () => {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    // Built from parts so this test file itself stays literal-free.
    const oldName = new RegExp(['turbo', 'karts'].join('[\\s_-]*'), 'i');
    const skipDirs = new Set(['.git', 'node_modules', 'dist', 'coverage', 'docs', 'test-results']);
    const skipFiles = new Set(['PLAN.md']); // the spec sentence names the old title
    const binaryExt = new Set([
      '.png',
      '.jpg',
      '.jpeg',
      '.gif',
      '.webp',
      '.ico',
      '.woff',
      '.woff2',
      '.ttf',
      '.mp3',
      '.wav',
    ]);

    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name)) walk(join(dir, entry.name));
          continue;
        }
        if (skipFiles.has(entry.name)) continue;
        if (binaryExt.has(entry.name.slice(entry.name.lastIndexOf('.')))) continue;
        const path = join(dir, entry.name);
        if (statSync(path).size > 2_000_000) continue;
        if (oldName.test(readFileSync(path, 'utf8'))) hits.push(path);
      }
    };
    walk(repoRoot);

    expect(hits, `old-name strings in: ${hits.join(', ')}`).toEqual([]);
  });
});
