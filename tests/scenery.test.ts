import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { planScenery, seedFromId, type SceneryKind } from '../src/render/scenery';
import { Spline } from '../src/track/spline';
import type { SceneryStyle } from '../src/track/TrackDef';
import { TRACKS } from '../src/track/tracks/index';
import { testOval } from '../src/track/tracks/testOval';

/**
 * Scenery placement planner (PLAN.md §7 M8). The builder half is rendering
 * and covered by the smoke tests; this covers the pure planner: props clear
 * the road, counts are met, and placement is deterministic per seed.
 */

/** Minimum distance a prop must keep from the road centre-line. */
function requiredClearance(width: number): number {
  return width / 2 + CONFIG.track.wallMargin + CONFIG.scenery.minClearance;
}

describe('planScenery (M8)', () => {
  it('places the configured number of props, all clear of the road', () => {
    const spline = new Spline(testOval.points);
    const placements = planScenery(spline, 'forest', new Rng(42));

    expect(placements.length).toBe(CONFIG.scenery.count);
    for (const p of placements) {
      const n = spline.nearest(p.x, p.z);
      const dist = Math.hypot(p.x - n.pos.x, p.z - n.pos.z);
      expect(dist, `prop at (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`).toBeGreaterThanOrEqual(
        requiredClearance(n.width) - 1e-6,
      );
    }
  });

  it('keeps every prop within the configured lateral band', () => {
    const spline = new Spline(testOval.points);
    for (const p of planScenery(spline, 'desert', new Rng(7))) {
      const n = spline.nearest(p.x, p.z);
      const dist = Math.hypot(p.x - n.pos.x, p.z - n.pos.z);
      expect(dist).toBeLessThanOrEqual(CONFIG.scenery.maxLateral + 1e-6);
    }
  });

  it('is deterministic for a given seed', () => {
    const spline = new Spline(testOval.points);
    const a = planScenery(spline, 'forest', new Rng(seedFromId(testOval.id)));
    const b = planScenery(spline, 'forest', new Rng(seedFromId(testOval.id)));
    expect(a).toEqual(b);
  });

  it('only produces props from the requested style mix', () => {
    const allowed: Record<SceneryStyle, readonly SceneryKind[]> = {
      forest: ['tree', 'rock'],
      desert: ['cactus', 'rock'],
      neon: ['pylon', 'antenna'],
    };
    const spline = new Spline(testOval.points);
    for (const style of Object.keys(allowed) as SceneryStyle[]) {
      for (const p of planScenery(spline, style, new Rng(1))) {
        expect(allowed[style]).toContain(p.kind);
      }
    }
  });

  it('plans valid scenery for every shipped track', () => {
    for (const def of TRACKS) {
      const spline = new Spline(def.points);
      const placements = planScenery(spline, def.scenery ?? 'forest', new Rng(seedFromId(def.id)));
      expect(placements.length, def.id).toBe(CONFIG.scenery.count);
      for (const p of placements) {
        const n = spline.nearest(p.x, p.z);
        const dist = Math.hypot(p.x - n.pos.x, p.z - n.pos.z);
        expect(
          dist,
          `${def.id}: prop at (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) too close to the road`,
        ).toBeGreaterThanOrEqual(requiredClearance(n.width) - 1e-6);
      }
    }
  });
});
