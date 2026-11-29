import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { buildTrack } from '../src/render/TrackBuilder';
import { CROSSING_MIN_DY_U, KART_CORRIDOR_TOP_U, makeCrossingCuts } from '../src/track/crossings';
import { Spline, type SplineSample } from '../src/track/spline';
import { DECK_SURFACE, surfaceHeightAt } from '../src/track/surface';
import { trackById, TRACKS } from '../src/track/tracks/index';
import type { TrackDef } from '../src/track/TrackDef';

/**
 * M13 play-test fix: where a route runs over another (the Meadow
 * figure-8 bridges), the upper route's runoff skirt, walls and girders
 * used to slice through the lower road's kart corridor - the road below
 * looked missing and karts drove through a wall of embankment. These
 * tests build every track's meshes headlessly (three.js geometry only;
 * canvas textures are skipped via a document stand-in) and assert the
 * named structure meshes stay out of every roadway's corridor. The
 * Dune tunnel roof is checked against the physics wall-box span
 * [road level, road level + heightU] (track/solids.ts).
 */

/** The structure meshes the crossing cuts may open. */
const CUT_MESHES = new Set(['skirt', 'wall', 'girder']);

function routesFor(def: TrackDef): Spline[] {
  return [
    new Spline(def.points, CONFIG.track.samplesPerSegment, true),
    ...(def.altRoutes ?? []).map(
      (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
    ),
  ];
}

/** XZ grid over every route sample (cell 16, 3x3 query), like crossings.ts. */
function makeSampleIndex(routes: readonly Spline[]): (x: number, z: number) => SplineSample[] {
  const CELL = 16;
  const grid = new Map<string, SplineSample[]>();
  const key = (cx: number, cz: number): string => `${cx},${cz}`;
  for (const route of routes) {
    for (const s of route.samples) {
      const k = key(Math.floor(s.pos.x / CELL), Math.floor(s.pos.z / CELL));
      const cell = grid.get(k);
      if (cell) cell.push(s);
      else grid.set(k, [s]);
    }
  }
  return (x, z) => {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    const out: SplineSample[] = [];
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        const cell = grid.get(key(i, j));
        if (cell) out.push(...cell);
      }
    }
    return out;
  };
}

/** Every vertex, edge midpoint and triangle centroid of a mesh (x, y, z). */
function trianglePoints(mesh: THREE.Mesh): [number, number, number][] {
  const geo = mesh.geometry as THREE.BufferGeometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const idx = geo.getIndex();
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  const pts: [number, number, number][] = [];
  const at = (i: number): [number, number, number] => [pos.getX(i), pos.getY(i), pos.getZ(i)];
  const mid = (
    a: [number, number, number],
    b: [number, number, number],
  ): [number, number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const a = at(i0);
    const b = at(i1);
    const c = at(i2);
    pts.push(a, b, c, mid(a, b), mid(b, c), mid(c, a), [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3,
    ]);
  }
  return pts;
}

function meshesNamed(root: THREE.Object3D, names: Set<string>): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh && names.has(o.name)) out.push(o);
  });
  return out;
}

describe('M13 fix: over/under crossings stay open', () => {
  beforeAll(() => {
    // Headless DOM stand-in: canvases report no 2D context, so the
    // gantry/logo/banner texture painting is skipped and buildTrack
    // produces geometry only - exactly what these tests traverse.
    (globalThis as { document?: unknown }).document = {
      createElement: (): unknown => ({ width: 0, height: 0, style: {}, getContext: () => null }),
    };
  });

  it("keeps skirts, walls and girders out of every lower roadway's kart corridor", () => {
    for (const def of TRACKS) {
      const spline = new Spline(def.points, CONFIG.track.samplesPerSegment, true);
      const group = buildTrack(def, spline);
      const surface = def.offroadSurface ?? DECK_SURFACE;
      const near = makeSampleIndex(routesFor(def));
      const meshes = meshesNamed(group, CUT_MESHES);
      expect(meshes.length, `${def.id}: named structure meshes exist`).toBeGreaterThan(0);

      const violations: string[] = [];
      for (const mesh of meshes) {
        for (const [x, y, z] of trianglePoints(mesh)) {
          for (const b of near(x, z)) {
            // On the tarmac of a roadway clearly below the structure.
            const reach = b.width / 2 + 0.05;
            const dx = x - b.pos.x;
            const dz = z - b.pos.z;
            if (dx * dx + dz * dz > reach * reach) continue;
            // The corridor starts at the banked surface physics drives
            // on at this lateral position (surfaceHeightAt, M9/M11) -
            // not the centre-line y, which banked curls lift by over a
            // unit at the road edge.
            const lateral = dx * b.normal.x + dz * b.normal.z;
            const surf = surfaceHeightAt(surface, {
              pos: b.pos,
              width: b.width,
              lateral,
              bank: b.bank,
            });
            if (y < surf + CROSSING_MIN_DY_U || y > surf + KART_CORRIDOR_TOP_U) continue;
            violations.push(
              `${def.id}: ${mesh.name} at (${x.toFixed(1)}, ${z.toFixed(1)}) y=${y.toFixed(1)} ` +
                `blocks the roadway at y=${surf.toFixed(1)}`,
            );
          }
        }
      }
      expect(violations, violations.slice(0, 5).join('\n')).toEqual([]);
    }
  });

  it('roots the tunnel roof at road level + heightU, clearing the camera corridor', () => {
    for (const def of TRACKS) {
      if (!def.tunnels || def.tunnels.length === 0) continue;
      const spline = new Spline(def.points, CONFIG.track.samplesPerSegment, true);
      const group = buildTrack(def, spline);
      const tunnels = meshesNamed(group, new Set(['tunnel']));
      expect(tunnels.length, `${def.id}: tunnel mesh exists`).toBeGreaterThan(0);

      // buildTunnels extrudes along the main loop; the arch must clear
      // that loop's kart + camera corridor and match the physics
      // wall-box span [road, road + heightU]. Each point is compared
      // against the sample directly below it (min XZ distance) with a
      // small grade tolerance: the road climbs through the range and
      // the physics boxes are planned per arc step.
      const near = makeSampleIndex([spline]);
      const h = CONFIG.tunnel.heightU;
      const GRADE_TOL = 0.3;
      const violations: string[] = [];
      for (const mesh of tunnels) {
        for (const [x, y, z] of trianglePoints(mesh)) {
          let best: SplineSample | null = null;
          let bestD = Infinity;
          for (const b of near(x, z)) {
            const d = (x - b.pos.x) ** 2 + (z - b.pos.z) ** 2;
            if (d < bestD) {
              bestD = d;
              best = b;
            }
          }
          if (!best) continue;
          const reach = best.width / 2 + 0.05;
          if (bestD > reach * reach) continue;
          if (y < best.pos.y + KART_CORRIDOR_TOP_U - GRADE_TOL) {
            violations.push(
              `${def.id}: tunnel at (${x.toFixed(1)}, ${z.toFixed(1)}) y=${y.toFixed(1)} ` +
                `hangs below road+${KART_CORRIDOR_TOP_U} (road y=${best.pos.y.toFixed(1)})`,
            );
          }
          if (y > best.pos.y + h + GRADE_TOL) {
            violations.push(
              `${def.id}: tunnel at (${x.toFixed(1)}, ${z.toFixed(1)}) y=${y.toFixed(1)} ` +
                `rises above road+${h} (physics wall-box top)`,
            );
          }
        }
      }
      expect(violations, violations.slice(0, 5).join('\n')).toEqual([]);
    }
  });

  it('fires the crossing cut over the Meadow figure-8 self-crossings', () => {
    const def = trackById('meadow-loop');
    const routes = routesFor(def);
    const cuts = makeCrossingCuts(routes);
    const main = routes[0]!;

    // Every upper-leg sample whose tarmac passes over a clearly lower
    // leg of the same loop: a skirt quad there must be cut open.
    let fired = 0;
    for (const upper of main.samples) {
      for (const lower of main.samples) {
        if (upper === lower) continue;
        if (upper.pos.y - lower.pos.y < CROSSING_MIN_DY_U) continue;
        const dx = upper.pos.x - lower.pos.x;
        const dz = upper.pos.z - lower.pos.z;
        const reach = lower.width / 2;
        if (dx * dx + dz * dz > reach * reach) continue;
        if (cuts(lower.pos.x, lower.pos.z, lower.pos.y + 0.5, lower.pos.y + 2, upper.pos.y)) {
          fired++;
        }
      }
    }
    expect(fired, 'meadow-loop: crossing cuts fire at the figure-8 bridges').toBeGreaterThan(0);
  });
});
