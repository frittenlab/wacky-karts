import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { Kart } from '../src/kart/Kart';
import { RaceSim } from '../src/race/RaceSim';
import { buildTrack } from '../src/render/TrackBuilder';
import { BANNER_HALF_DEPTH, planBannersForTrack } from '../src/track/banners';
import { barrierKindFor, planBarriers } from '../src/track/barriers';
import {
  CROSSING_MIN_DY_U,
  KART_CORRIDOR_BOTTOM_U,
  KART_CORRIDOR_TOP_U,
  SELF_CROSSING_MIN_DY_U,
} from '../src/track/crossings';
import type { HazardSystem } from '../src/track/hazards';
import { planGantry } from '../src/track/gantry';
import { landmarkSolids, planLandmarksForTrack } from '../src/track/landmarks';
import {
  FLORA_FOOTPRINT,
  PROP_FOOTPRINT,
  planFloraForTrack,
  planScenery,
  propGroundY,
  seedFromId,
} from '../src/track/scenery';
import { Spline } from '../src/track/spline';
import { planPillars, type SolidShape } from '../src/track/solids';
import { DECK_SURFACE, surfaceHeightAt, type OffroadSurface } from '../src/track/surface';
import type { SplineTrackQuery } from '../src/track/TrackQuery';
import type { TrackDef } from '../src/track/TrackDef';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M14 play-test fixes (docs/DECISIONS.md):
 *
 * 1. Elevated road sections wall or fall. Wherever a road edge runs
 *    clearly above the terrain (CONFIG.track.elevatedDeckU), there is no
 *    drivable off-road strip beside it: the runoff holds deck level out
 *    to the wall (surfaceHeightAt's elevated-deck rule), so a kart beside
 *    an elevated section is either on the shoulder held by the wall or
 *    falling past the lip of a no-wall range. It can never cruise down an
 *    embankment to the canyon floor and rejoin further on (the reported
 *    "drive off the bridge and back on").
 *
 * 2. No decoration sits on any route's roadway. Every render-object
 *    planner (barriers, scenery, flora, landmarks, banners, gantry) must
 *    keep its placements off every route's road surface - the report was
 *    brown barrier rocks lying on the Dune Canyon branch roads, because
 *    planBarriers (M9) predated alt routes and never learned about them.
 *
 * Intentionally on-road things are not enumerated here: item boxes, boost
 * pads, jump ramps, hazards and the start line are gameplay, not
 * decoration; tunnel arches are render-only with feet offset beyond the
 * road width by CONFIG.tunnel.wallOffsetU. All drives mirror the Game
 * wiring (kart.update then hazards.update, §4.9).
 */

const DT = 1 / CONFIG.tickRateHz;
/** Observer-side wall overshoot tolerance (see containment.test.ts). */
const WALL_TOL = CONFIG.track.wallToleranceU;
/** How far above the road a kart body can reach (the M11 graze probe's ceiling). */
const REACH_CEILING = 2.5;

function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}
function boundaryOf(width: number): number {
  return width / 2 + CONFIG.track.wallMargin;
}

interface Sim {
  track: SplineTrackQuery;
  hazards: HazardSystem;
  solids: readonly SolidShape[];
}

/**
 * The shared simulation stack (M17 I-2): the same RaceSim construction
 * the Game and every simulation test use, with no karts registered -
 * the drives below are input-driven probes that call kart.update and
 * hazards.update themselves.
 */
function simFor(def: TrackDef): Sim {
  const sim = new RaceSim(def, [], { items: false });
  return { track: sim.track, hazards: sim.hazards, solids: sim.layout.solids };
}

type Sample = Spline['samples'][number];

/** Banked height of one road edge (+1 left / -1 right of travel). */
function edgeYOf(s: Sample, side: 1 | -1): number {
  return s.pos.y + side * (s.width / 2) * Math.tan(s.bank);
}

/** The track's off-road surface, defaulting like the game does. */
function surfaceOf(def: TrackDef): OffroadSurface {
  return def.offroadSurface ?? DECK_SURFACE;
}

/**
 * Contiguous elevated arcs of one route as [from, to] t ranges (branch t
 * is branch-local, main t is loop t). A sample counts as elevated when
 * either road edge sits elevatedDeckU or more above the terrain - the
 * same per-side predicate surfaceHeightAt applies.
 */
function elevatedArcs(def: TrackDef, route: Spline): { from: number; to: number }[] {
  const surface = surfaceOf(def);
  const terrainY = surface.kind === 'ground' ? surface.y : 0;
  const arcs: { from: number; to: number }[] = [];
  let start = -1;
  const flush = (end: number): void => {
    if (start >= 0 && end - start >= 0.01) arcs.push({ from: start, to: end });
    start = -1;
  };
  for (const s of route.samples) {
    const elevated =
      surface.kind === 'deck' ||
      Math.max(edgeYOf(s, 1), edgeYOf(s, -1)) - terrainY >= CONFIG.track.elevatedDeckU;
    if (elevated) {
      if (start < 0) start = s.t;
    } else {
      flush(s.t);
    }
  }
  if (start >= 0) flush(route.samples[route.samples.length - 1]!.t);
  return arcs;
}

// ---------------------------------------------------------------------------
// Fix 1: elevated sections wall or fall.
// ---------------------------------------------------------------------------

describe('M14 play-test: elevated sections wall or fall', () => {
  for (const def of TRACKS) {
    describe(def.name, () => {
      const surface = surfaceOf(def);
      const terrainY = surface.kind === 'ground' ? surface.y : 0;

      it('holds deck level through the runoff beside every elevated edge', () => {
        // The single-source-of-truth check: on any sample whose road edge
        // sits elevatedDeckU or more above the terrain, the drivable
        // surface on that side must be the banked road plane extended -
        // never a blend down to the terrain. Before the fix this was the
        // drivable embankment that let karts cruise the canyon floor
        // inside the wall line and drive back onto the deck.
        for (const route of simFor(def).track.routeInfos) {
          for (const s of route.spline.samples) {
            for (const side of [1, -1] as const) {
              if (edgeYOf(s, side) - terrainY < CONFIG.track.elevatedDeckU) continue;
              const boundary = boundaryOf(s.width);
              for (let lat = s.width / 2 + 0.25; lat <= boundary; lat += 0.75) {
                const plane = s.pos.y + side * lat * Math.tan(s.bank);
                const surf = surfaceHeightAt(surface, {
                  pos: s.pos,
                  width: s.width,
                  lateral: side * lat,
                  bank: s.bank,
                });
                expect(
                  Math.abs(surf - plane),
                  `t=${s.t.toFixed(3)} side=${side} lateral=${lat.toFixed(2)}: ` +
                    `surface ${surf.toFixed(2)} vs deck plane ${plane.toFixed(2)}`,
                ).toBeLessThanOrEqual(0.01);
              }
            }
          }
        }
      });

      const { track, hazards } = simFor(def);
      for (const [ri, route] of track.routeInfos.entries()) {
        for (const [ai, arc] of elevatedArcs(def, route.spline).entries()) {
          for (const frac of [0.2, 0.5, 0.8]) {
            for (const steerSign of [1, -1] as const) {
              it(`steer off elevated arc ${ai} [${arc.from.toFixed(3)},${arc.to.toFixed(3)}] route ${ri} frac=${frac} steer=${steerSign}`, () => {
                const pt = route.spline.getPointAt(mod1(arc.from + frac * (arc.to - arc.from)));
                const kart = new Kart({ id: 0, name: 'probe' });
                kart.resetTo(pt.pos.x, pt.pos.y, pt.pos.z, Math.atan2(pt.tangent.x, pt.tangent.z));
                kart.speed = CONFIG.kart.maxSpeed * 0.5;
                const input = { throttle: 1, steer: 0.5 * steerSign, drift: false, useItem: false };

                let fell = false;
                let respawned = false;
                let hitWall = false;
                let leftRoad = false;
                for (let tick = 0; tick < 12 * CONFIG.tickRateHz; tick++) {
                  kart.update(DT, input, track);
                  hazards.update(DT, [kart], track);
                  if (kart.justFell) fell = true;
                  if (kart.justRespawned) {
                    respawned = true;
                    break;
                  }
                  if (kart.falling || kart.respawning || kart.airborne) continue;
                  const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
                  leftRoad = leftRoad || Math.abs(n.lateral) >= n.width / 2;
                  if (track.wallAt(n.t, n.route)) {
                    // Walled stretch: the kart may slide along the wall,
                    // but never through it (the visible rock barrier and
                    // the re-based wall ribbon stand exactly here).
                    const boundary = boundaryOf(n.width);
                    hitWall = hitWall || Math.abs(n.lateral) >= boundary - 0.5;
                    expect(
                      Math.abs(n.lateral),
                      `kart broke through the wall at t=${n.t.toFixed(3)} (lateral ` +
                        `${n.lateral.toFixed(2)} > ${boundary.toFixed(2)})`,
                    ).toBeLessThanOrEqual(boundary + WALL_TOL);
                  } else {
                    // Open stretch: the same promise as the M11 probe -
                    // never held beyond the fall lip without falling.
                    const lip = n.width / 2 + CONFIG.fall.edgeMargin;
                    expect(
                      Math.abs(n.lateral),
                      `kart held beyond the fall lip at t=${n.t.toFixed(3)} (lateral ` +
                        `${n.lateral.toFixed(2)} > ${lip.toFixed(2)})`,
                    ).toBeLessThanOrEqual(lip + 0.25);
                  }
                }
                // Wall or fall: the kart left the tarmac and was either
                // stopped by the wall or rescued after a fall. Cruising
                // safely on an embankment beside the deck - the bug this
                // audit exists for - satisfies neither.
                expect(leftRoad, 'kart never even left the tarmac').toBe(true);
                expect(
                  fell || hitWall,
                  'kart left the road but neither fell nor reached the wall',
                ).toBe(true);
                if (fell) expect(respawned, 'kart fell but was never rescued').toBe(true);
              });
            }
          }
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Fix 2: no decoration sits on any roadway.
// ---------------------------------------------------------------------------

describe('M14 play-test: no decoration sits on any roadway', () => {
  for (const def of TRACKS) {
    it(`${def.name}: every placed object clears every route's road surface`, () => {
      const { track } = simFor(def);
      const main = track.routeInfos[0]!.spline;
      const branches = track.routeInfos.slice(1).map((r) => r.spline);
      const surface = surfaceOf(def);
      const style = def.scenery ?? 'forest';
      const groundY = propGroundY(surface);

      interface Obj {
        system: string;
        x: number;
        z: number;
        y: number;
        h: number;
        r: number;
      }
      const objects: Obj[] = [];

      // Barriers (M9) - the planner that stood rocks on the Dune branch
      // roads before it learned about alt routes.
      const kind = barrierKindFor(def.scenery);
      for (const b of planBarriers(def, main, branches)) {
        if (kind === 'rocks') {
          objects.push({
            system: 'barrier rock',
            x: b.x,
            z: b.z,
            y: b.y,
            h: 0.9 * b.scale,
            r: 0.7 * b.scale,
          });
        } else {
          objects.push({ system: 'barrier tyre', x: b.x, z: b.z, y: b.y, h: 0.6, r: 0.45 });
        }
      }

      // Roadside scenery props (solid since M11).
      for (const p of planScenery(main, style, new Rng(seedFromId(def.id)), branches)) {
        const f = PROP_FOOTPRINT[p.kind]!;
        objects.push({
          system: `scenery ${p.kind}`,
          x: p.x,
          z: p.z,
          y: groundY,
          h: f.height * p.scale,
          r: f.radius * p.scale,
        });
      }

      // Flora (M13, physics-free but still visual clutter on the road).
      for (const p of planFloraForTrack(def, main, branches)) {
        objects.push({
          system: `flora ${p.kind}`,
          x: p.x,
          z: p.z,
          y: groundY,
          h: 2 * p.scale,
          r: FLORA_FOOTPRINT[p.kind]! * p.scale,
        });
      }

      // Landmarks (M13): collision solids, fence posts, neon platforms.
      const plan = planLandmarksForTrack(def, main, branches);
      for (const s of landmarkSolids(plan)) {
        objects.push({
          system: 'landmark solid',
          x: s.x,
          z: s.z,
          y: s.y,
          h: s.height,
          r: s.radius,
        });
      }
      for (const post of plan.fences) {
        objects.push({ system: 'fence post', x: post.x, z: post.z, y: post.y, h: 0.9, r: 0.12 });
      }
      for (const p of plan.platforms) {
        objects.push({ system: 'neon platform', x: p.x, z: p.z, y: p.y, h: p.size, r: p.size / 2 });
      }

      // Start gantry posts (M11; the crossbar is far above the ceiling).
      const gantry = planGantry(def, main);
      for (const post of gantry.posts) {
        objects.push({
          system: 'gantry post',
          x: post.x,
          z: post.z,
          y: post.y,
          h: gantry.crossbarHeight,
          r: post.radius,
        });
      }

      // Banners (M13; boards sit above the reach ceiling by design).
      for (const b of planBannersForTrack(def, main, branches)) {
        objects.push({
          system: `banner ${b.mount}`,
          x: b.x,
          z: b.z,
          y: b.y,
          h: b.heightU,
          r: BANNER_HALF_DEPTH,
        });
      }

      // Bridge pillars (M11): checked separately from the decoration
      // list - a pillar stands directly under the deck it supports
      // (planPillars places it at the sample centre line, top just
      // below the tarmac), so its own route's nearby arc is excluded.
      // planPillars promises the rest: no pillar ever reaches into any
      // other roadway, own arcs included.
      const allSplines = track.routeInfos.map((r) => r.spline);
      for (const route of allSplines) {
        for (const spot of planPillars(route, groundY, allSplines)) {
          const support = route.nearest(spot.x, spot.z);
          for (const [ri, other] of allSplines.entries()) {
            const n = other.nearest(spot.x, spot.z, undefined, (spot.baseY + spot.topY) / 2);
            const dist2D = Math.hypot(spot.x - n.pos.x, spot.z - n.pos.z);
            if (dist2D >= n.width / 2 - 1e-6) continue;
            if (other === route) {
              let dt = Math.abs(n.t - support.t);
              if (route.closed) dt = Math.min(dt, 1 - dt);
              // The deck this pillar holds up.
              if (dt * route.totalLength < 60) continue;
            }
            const clamped = Math.max(-n.width / 2, Math.min(n.width / 2, n.lateral));
            const roadY = n.pos.y + clamped * Math.tan(n.bank);
            const overlaps =
              spot.baseY <= roadY + REACH_CEILING &&
              spot.topY >= roadY - CONFIG.solids.verticalToleranceU;
            expect(
              overlaps,
              `${def.id}: bridge pillar at (${spot.x.toFixed(1)}, ${spot.z.toFixed(1)}) spans y ` +
                `${spot.baseY.toFixed(1)}..${spot.topY.toFixed(1)} over route ${ri}'s roadway at ` +
                `y ${roadY.toFixed(1)} (lateral ${n.lateral.toFixed(1)}, half-width ` +
                `${(n.width / 2).toFixed(1)})`,
            ).toBe(false);
          }
        }
      }

      expect(objects.length).toBeGreaterThan(0);
      for (const o of objects) {
        for (const route of track.routeInfos) {
          // Height-aware nearest: stacked levels (bridges, the skyway's
          // crossovers) resolve to the roadway at the object's own level.
          const n = route.spline.nearest(o.x, o.z, undefined, o.y + o.h / 2);
          // Object centre clear of this roadway's tarmac? Nothing to
          // check. The distance is measured to the returned sample's
          // position (like every planner's clearance check), never the
          // bare normal projection: `lateral` reads small for a point far
          // along-track from its sample - across a hairpin or past an open
          // branch's clamped end - which is not "on the road". Wall-line
          // decor (tyres, rocks) may kiss a neighbouring sample's road
          // edge on corner insides by design - it stands on the physics
          // wall line - so the footprint radius is deliberately not
          // added; every other planner keeps whole footprints far beyond
          // the wall line anyway.
          const dist2D = Math.hypot(o.x - n.pos.x, o.z - n.pos.z);
          if (dist2D >= n.width / 2 - 1e-6) continue;
          // The footprint overlaps this roadway, so the object must sit
          // wholly outside the kart-reach band around the road surface -
          // above it (banners, deck-side rocks on a higher level) or well
          // below it (props under a bridge).
          const clamped = Math.max(-n.width / 2, Math.min(n.width / 2, n.lateral));
          const roadY = n.pos.y + clamped * Math.tan(n.bank);
          const overlaps =
            o.y <= roadY + REACH_CEILING && o.y + o.h >= roadY - CONFIG.solids.verticalToleranceU;
          expect(
            overlaps,
            `${def.id}: ${o.system} at (${o.x.toFixed(1)}, ${o.z.toFixed(1)}) spans y ` +
              `${o.y.toFixed(1)}..${(o.y + o.h).toFixed(1)} over a roadway at y ` +
              `${roadY.toFixed(1)} (lateral ${n.lateral.toFixed(1)}, half-width ` +
              `${(n.width / 2).toFixed(1)})`,
          ).toBe(false);
        }
      }

      // Barriers must not reach into any roadway's kart corridor within
      // the fork reach, either - the M14 self-cut regression. Before it,
      // re-basing the elevated deck stood the Meadow figure-8's tyre
      // chain on the lower leg's tarmac, and floated it over the runoff
      // where the M13 crossing cut had already opened wall and skirt.
      // The geometry is re-derived here rather than borrowed from
      // makeSelfCuts: near-level fork joins keep their walls
      // (CROSSING_MIN_DY_U), and a route's own nearby arcs are excluded
      // by arc distance - a wall line always runs beside its own tarmac
      // (the measured along-arc drift is 0.00 u on every shipped track).
      for (const b of planBarriers(def, main, branches)) {
        const topY =
          b.y +
          (kind === 'rocks'
            ? 1.2 * CONFIG.barriers.rockMaxScale
            : CONFIG.barriers.tyreStacks * 0.3 + 0.3);
        const p = main.getPointAt(b.t);
        const roadY = p.pos.y + b.side * (p.width / 2) * Math.tan(p.bank);
        for (const [ri, route] of allSplines.entries()) {
          const isOwn = route === main;
          for (const smp of route.samples) {
            if (isOwn) {
              let dt = Math.abs(smp.t - b.t);
              if (main.closed) dt = Math.min(dt, 1 - dt);
              if (dt * main.totalLength < 60) continue;
            }
            const dx = b.x - smp.pos.x;
            const dz = b.z - smp.pos.z;
            const reach = smp.width / 2 + CONFIG.track.wallMargin * 0.5;
            if (dx * dx + dz * dz > reach * reach) continue;
            const half = smp.width / 2;
            const lat = Math.max(-half, Math.min(half, dx * smp.normal.x + dz * smp.normal.z));
            const surf = smp.pos.y + lat * Math.tan(smp.bank);
            const minDy = isOwn ? SELF_CROSSING_MIN_DY_U : CROSSING_MIN_DY_U;
            if (surf > roadY - minDy) continue;
            const inCorridor =
              topY >= surf - KART_CORRIDOR_BOTTOM_U && b.y <= surf + KART_CORRIDOR_TOP_U;
            expect(
              inCorridor,
              `${def.id}: barrier at (${b.x.toFixed(1)}, ${b.z.toFixed(1)}) spans y ` +
                `${b.y.toFixed(1)}..${topY.toFixed(1)} inside route ${ri}'s corridor at y ` +
                `${surf.toFixed(1)} (roadY ${roadY.toFixed(1)})`,
            ).toBe(false);
          }
        }
      }
    });
  }
});

describe('M14 fix: wall meshes are well-formed', () => {
  // Regression for the buildWall index-buffer bug (introduced with the
  // M6 wall renderer): the quad loop pushed 4 vertices (12 floats) per
  // quad but the index builder advanced by positions.length / 6, so
  // every wall mesh past the first quad had indices referencing
  // nonexistent vertices. Headless tests never noticed - the NaN-silent
  // grid lookups swallowed it - but in-browser WebGL rejects the draw,
  // so walls silently vanished. Every indexed mesh here must have all
  // indices within the position buffer and finite vertex data.
  beforeAll(() => {
    // Headless DOM stand-in (see crossings-m13.test.ts): canvases
    // report no 2D context, so texture painting is skipped and
    // buildTrack produces geometry only.
    (globalThis as { document?: unknown }).document = {
      createElement: (): unknown => ({ width: 0, height: 0, style: {}, getContext: () => null }),
    };
  });

  it('builds wall meshes whose indices stay inside the vertex buffer', () => {
    for (const def of TRACKS) {
      const spline = new Spline(def.points, CONFIG.track.samplesPerSegment, true);
      const group = buildTrack(def, spline);
      const walls: THREE.Mesh[] = [];
      group.traverse((o) => {
        if (o instanceof THREE.Mesh && o.name === 'wall') walls.push(o);
      });
      expect(walls.length, `${def.id}: wall meshes exist`).toBeGreaterThan(0);

      for (const mesh of walls) {
        const geo = mesh.geometry as THREE.BufferGeometry;
        const pos = geo.getAttribute('position') as THREE.BufferAttribute;
        const idx = geo.getIndex();
        expect(idx, `${def.id}: wall mesh is indexed`).not.toBeNull();
        const problems: string[] = [];
        for (let v = 0; v < pos.count; v++) {
          if (
            !Number.isFinite(pos.getX(v)) ||
            !Number.isFinite(pos.getY(v)) ||
            !Number.isFinite(pos.getZ(v))
          ) {
            problems.push(`${def.id}: wall vertex ${v} is not finite`);
          }
        }
        const index = idx!;
        for (let i = 0; i < index.count; i++) {
          if (index.getX(i) >= pos.count) {
            problems.push(
              `${def.id}: wall index ${i} -> ${index.getX(i)} >= ${pos.count} vertices`,
            );
          }
        }
        expect(problems.slice(0, 5), problems.slice(0, 5).join('\n')).toEqual([]);
      }
    }
  });
});
