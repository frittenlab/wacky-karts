import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { farShapeReach, planFarScenery, type FarShape } from '../src/track/farScenery';
import { farScenerySolids, planSolids } from '../src/track/solids';
import { PROP_FOOTPRINT, planScenery, seedFromId } from '../src/track/scenery';
import { Spline } from '../src/track/spline';
import { TRACKS } from '../src/track/tracks/index';
import type { TrackDef } from '../src/track/TrackDef';

/**
 * M16 drive-through fix: the sky's far shapes (skyline towers, mesas,
 * hills) used to be placed on a bare radius ring that the Neon road and
 * the Dune back straight simply drive past - buildings with no collision
 * standing in the corridor. The farScenery plan pushes every shape out
 * until its REAL bounding box clears every route's corridor and
 * boundary; anything still within kart reach must carry a physics solid.
 */

/** Every route of a track, exactly like Game/raceView build them. */
function routesOf(def: TrackDef): Spline[] {
  return [
    new Spline(def.points),
    ...(def.altRoutes ?? []).map(
      (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
    ),
  ];
}

describe('M16 far-scenery placement', () => {
  for (const def of TRACKS) {
    it(`${def.id}: every far shape's real bounding box clears every route corridor`, () => {
      const routes = routesOf(def);
      const plan = planFarScenery(def.scenery ?? 'forest', routes);
      expect(plan.length).toBeGreaterThan(0);
      for (const shape of plan) {
        for (const route of routes) {
          const n = route.nearest(shape.x, shape.z);
          const gap = Math.hypot(shape.x - n.pos.x, shape.z - n.pos.z) - farShapeReach(shape);
          expect(gap).toBeGreaterThan(n.width / 2 + CONFIG.track.wallMargin);
        }
      }
      // Nothing within kart reach, so the solids safety net stays empty.
      expect(farScenerySolids(plan, routes)).toHaveLength(0);
    });
  }

  it('a far shape within kart reach gets a box solid (safety net)', () => {
    const def = TRACKS[0]!;
    const routes = routesOf(def);
    const main = routes[0]!;
    // A tower planted right on the road edge of the start sample: well
    // within the reach definition (corridor + wall margin + kart body).
    const s = main.samples[0]!;
    const shape: FarShape = {
      x: s.pos.x + s.normal.x * (s.width / 2),
      z: s.pos.z + s.normal.z * (s.width / 2),
      y: s.pos.y + 20,
      width: 20,
      depth: 14,
      height: 40,
      yaw: 0.3,
    };
    const solids = farScenerySolids([shape], routes);
    expect(solids).toHaveLength(1);
    const solid = solids[0]!;
    expect(solid.kind).toBe('box');
    expect(solid.x).toBe(shape.x);
    expect(solid.z).toBe(shape.z);
    expect(solid.height).toBe(shape.height);
    expect(solid.y).toBe(shape.y - shape.height / 2);
  });
});

describe('M16 scenery props keep the corridor contract', () => {
  for (const def of TRACKS) {
    it(`${def.id}: every placed prop clears the corridors and has a solid`, () => {
      const routes = routesOf(def);
      const main = routes[0]!;
      const placements = planScenery(
        main,
        def.scenery ?? 'forest',
        new Rng(seedFromId(def.id)),
        routes.slice(1),
      );
      expect(placements.length).toBeGreaterThan(0);
      const solids = planSolids(def, main);
      for (const p of placements) {
        const radius = PROP_FOOTPRINT[p.kind]!.radius * p.scale;
        for (const route of routes) {
          const n = route.nearest(p.x, p.z);
          const gap = Math.hypot(p.x - n.pos.x, p.z - n.pos.z) - radius;
          expect(gap).toBeGreaterThan(n.width / 2 + CONFIG.track.wallMargin);
        }
        // Within reach or not, every prop joins the solid world.
        const solid = solids.find((s) => s.kind === 'circle' && s.x === p.x && s.z === p.z);
        expect(solid).toBeDefined();
      }
    });
  }
});
