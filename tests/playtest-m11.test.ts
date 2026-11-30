import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { Kart } from '../src/kart/Kart';
import { RaceSim } from '../src/race/RaceSim';
import type { HazardSystem } from '../src/track/hazards';
import { Spline } from '../src/track/spline';
import { type SolidShape } from '../src/track/solids';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import type { TrackDef } from '../src/track/TrackDef';
import { duneCanyon } from '../src/track/tracks/duneCanyon';
import { meadowLoop } from '../src/track/tracks/meadowLoop';
import { neonSkyway } from '../src/track/tracks/neonSkyway';
import { testOval } from './fixtures/testOval';

/**
 * M11 play-test fixes (PLAN.md §7, M11):
 *  - open edges: every no-wall section lets a steered-off kart fall and
 *    respawn (M9) - no invisible wall may hold it (bug 1);
 *  - wall hits deflect (§4.2): an angled hit slides along the wall with a
 *    speed loss scaled by the impact angle, only a near head-on hit
 *    nearly stops the kart (bug 3);
 *  - solid structures (bridge pillars, tunnel walls, ramp flanks,
 *    scenery) have physics collision: a kart never ends up inside a
 *    shape, and reachable shapes are actually touched (bug 2).
 *
 * All drives are input-driven (steering / throttle only), mirroring the
 * Game wiring: kart.update then hazards.update with the full solid plan.
 */

const DT = 1 / CONFIG.tickRateHz;
const THROTTLE = { throttle: 1, steer: 0, drift: false, useItem: false };
const COAST = { throttle: 0, steer: 0, drift: false, useItem: false };
/** Observer-side wall overshoot tolerance (see containment.test.ts). */
const WALL_TOL = CONFIG.track.wallToleranceU;
const KART_R = CONFIG.collision.radius;
/** All three M11 layouts. */
const TRACKS = [meadowLoop, duneCanyon, neonSkyway];

function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}
function boundaryOf(width: number): number {
  return width / 2 + CONFIG.track.wallMargin;
}

interface Sim {
  track: SplineTrackQuery;
  spline: Spline;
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
  return {
    track: sim.track,
    spline: sim.layout.spline,
    hazards: sim.hazards,
    solids: sim.layout.solids,
  };
}

type Box = Extract<SolidShape, { kind: 'box' }>;

/** Distance from a point to a box's surface (0 inside), box-local frame. */
function boxDist(x: number, z: number, b: Box): number {
  const sin = Math.sin(b.heading);
  const cos = Math.cos(b.heading);
  const dx = x - b.x;
  const dz = z - b.z;
  const u = dx * sin + dz * cos;
  const v = -dx * cos + dz * sin;
  const cu = Math.max(-b.halfU, Math.min(b.halfU, u));
  const cv = Math.max(-b.halfV, Math.min(b.halfV, v));
  return Math.hypot(u - cu, v - cv);
}

/**
 * Distance from a kart-shaped probe to a solid's surface (negative when
 * the centre is inside), or null when the kart is vertically clear of
 * the shape. Mirrors the vertical-span check in HazardSystem.applySolids.
 */
function solidDist(x: number, z: number, y: number, s: SolidShape): number | null {
  const tol = CONFIG.solids.verticalToleranceU;
  if (y < s.y - tol || y > s.y + s.height + tol) return null;
  if (s.kind === 'circle') {
    return Math.hypot(x - s.x, z - s.z) - s.radius;
  }
  return boxDist(x, z, s);
}

/** True when the point sits inside any solid's vertical and 2D span. */
function insideAnySolid(solids: readonly SolidShape[], x: number, z: number, y: number): boolean {
  for (const s of solids) {
    const d = solidDist(x, z, y, s);
    if (d !== null && d < 0.02) return true;
  }
  return false;
}

interface RangeSpec {
  def: TrackDef;
  route: number;
  from: number;
  to: number;
}

/** Every no-wall range: main loop plus alternative routes. */
function rangeSpecs(def: TrackDef): RangeSpec[] {
  const out: RangeSpec[] = (def.noWallRanges ?? []).map((r) => ({
    def,
    route: 0,
    from: r.from,
    to: r.to,
  }));
  (def.altRoutes ?? []).forEach((alt, i) => {
    (alt.noWallRanges ?? []).forEach((r) => {
      out.push({ def, route: i + 1, from: r.from, to: r.to });
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Bug 1: open edges must let karts fall (M9), never hold them (bug 1).
// ---------------------------------------------------------------------------

describe('M11 play-test: open edges fall, never an invisible wall', () => {
  const specs = [...rangeSpecs(neonSkyway), ...rangeSpecs(duneCanyon)];

  for (const spec of specs) {
    for (const frac of [0.1, 0.5, 0.9]) {
      for (const steerSign of [-1, 1]) {
        it(`steer-off ${spec.def.id} r${spec.route} [${spec.from.toFixed(3)},${spec.to.toFixed(3)}] frac=${frac} steer=${steerSign}`, () => {
          const { track, hazards } = simFor(spec.def);
          const route = track.routeInfos[spec.route]!.spline;
          const startT = mod1(spec.from + frac * (spec.to - spec.from));
          const pt = route.getPointAt(startT);
          const kart = new Kart({ id: 0, name: 'probe' });
          kart.resetTo(pt.pos.x, pt.pos.y, pt.pos.z, Math.atan2(pt.tangent.x, pt.tangent.z));
          kart.speed = CONFIG.kart.maxSpeed * 0.5;
          const input = { throttle: 1, steer: 0.5 * steerSign, drift: false, useItem: false };

          let fell = false;
          let crossed = false;
          let sawOpen = false;
          for (let tick = 0; tick < 8 * CONFIG.tickRateHz; tick++) {
            kart.update(DT, input, track);
            hazards.update(DT, [kart], track);
            if (kart.justFell) {
              fell = true;
              break;
            }
            if (kart.falling || kart.respawning || kart.airborne) continue;
            // The bug-1 signature: an invisible wall pins the kart beyond
            // the fall lip of a wall-less section without falling.
            const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
            if (track.wallAt(n.t, n.route)) {
              if (sawOpen) crossed = true;
            } else {
              sawOpen = true;
              const lip = n.width / 2 + CONFIG.fall.edgeMargin;
              expect(
                Math.abs(n.lateral),
                `held beyond the fall lip at t=${n.t.toFixed(3)} (lateral ${n.lateral.toFixed(2)} > ${lip.toFixed(2)})`,
              ).toBeLessThanOrEqual(lip + 0.25);
            }
          }
          expect(
            fell || crossed,
            'kart was held on or after the open section without falling',
          ).toBe(true);
        });
      }
    }
  }

  for (const spec of specs) {
    for (const steerSign of [-1, 1]) {
      it(`full-speed approach ${spec.def.id} r${spec.route} steer=${steerSign} falls and respawns`, () => {
        const { track, hazards } = simFor(spec.def);
        const route = track.routeInfos[spec.route]!.spline;
        const startT = mod1(spec.from - 0.03);
        const pt = route.getPointAt(startT);
        const kart = new Kart({ id: 0, name: 'probe' });
        kart.resetTo(pt.pos.x, pt.pos.y, pt.pos.z, Math.atan2(pt.tangent.x, pt.tangent.z));
        kart.speed = CONFIG.kart.maxSpeed;
        const input = { throttle: 1, steer: 0.5 * steerSign, drift: false, useItem: false };

        let fallTick = -1;
        let respawnTick = -1;
        for (let tick = 0; tick < 12 * CONFIG.tickRateHz; tick++) {
          kart.update(DT, input, track);
          hazards.update(DT, [kart], track);
          if (kart.justFell && fallTick < 0) fallTick = tick;
          if (kart.justRespawned && respawnTick < 0) {
            respawnTick = tick;
            break;
          }
          if (kart.falling || kart.respawning || kart.airborne) continue;
          const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
          if (!track.wallAt(n.t, n.route)) {
            const lip = n.width / 2 + CONFIG.fall.edgeMargin;
            expect(
              Math.abs(n.lateral),
              `held beyond the fall lip at t=${n.t.toFixed(3)}`,
            ).toBeLessThanOrEqual(lip + 0.25);
          }
        }
        expect(fallTick, 'kart never fell off the open edge').toBeGreaterThanOrEqual(0);
        expect(respawnTick, 'kart never respawned after the fall').toBeGreaterThanOrEqual(0);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Bug 3: wall hits deflect and slide (§4.2), scaled by impact angle.
// ---------------------------------------------------------------------------

/**
 * Flat stadium with two long straights: the wall does not curve under a
 * ballistic path, so the approach angle IS the impact angle (on the M11
 * layouts the road curvature rotates the wall into the kart, which made
 * angle-truthful assertions impossible).
 */
function stadiumPoints(): TrackDef['points'] {
  const R = 90;
  const H = 150;
  const pts: { x: number; y: number; z: number; width: number }[] = [];
  for (let z = H; z >= -H; z -= 50) pts.push({ x: R, y: 0, z, width: 15 });
  for (let a = 30; a < 180; a += 30) {
    const rad = (a * Math.PI) / 180;
    pts.push({ x: R * Math.cos(rad), y: 0, z: -H - R * Math.sin(rad), width: 15 });
  }
  for (let z = -H; z <= H; z += 50) pts.push({ x: -R, y: 0, z, width: 15 });
  for (let a = 210; a < 360; a += 30) {
    const rad = (a * Math.PI) / 180;
    pts.push({ x: R * Math.cos(rad), y: 0, z: H - R * Math.sin(rad), width: 15 });
  }
  return pts;
}

const stadium: TrackDef = {
  ...testOval,
  id: 'wall-stadium',
  name: 'Wall Stadium',
  points: stadiumPoints(),
};

describe('M11 play-test: wall hits deflect and slide (§4.2)', () => {
  const spline = new Spline(stadium.points);
  const track = new SplineTrackQuery(stadium, spline);
  // Right straight centre; travel direction is -z, walls at x = 90 ± 13.5.
  const R = 90;

  for (const deg of [20, 45, 80]) {
    for (const side of [-1, 1]) {
      it(`aimed hit at ${deg}° (wall side ${side}) loses speed by impact angle and keeps racing`, () => {
        const kart = new Kart({ id: 0, name: 'probe' });
        kart.resetTo(R, 0, 0, Math.PI + (side * deg * Math.PI) / 180);
        kart.speed = CONFIG.kart.maxSpeed;

        // Phase 1: coast straight at the wall (steer 0 keeps the heading,
        // so the impact angle equals the spawn angle) and measure the hit.
        let contact = -1;
        let pre = 0;
        let post = 0;
        let worstOver = 0;
        for (let tick = 0; tick < 6 * CONFIG.tickRateHz; tick++) {
          const prevSpeed = kart.speed;
          kart.update(DT, COAST, track);
          const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
          if (track.wallAt(n.t, n.route)) {
            worstOver = Math.max(worstOver, Math.abs(n.lateral) - boundaryOf(n.width));
            if (Math.abs(n.lateral) >= boundaryOf(n.width) - 0.05) {
              contact = tick;
              pre = prevSpeed;
              kart.update(DT, COAST, track);
              kart.update(DT, COAST, track);
              post = kart.speed;
              break;
            }
          }
        }
        expect(contact, 'kart never reached the wall').toBeGreaterThanOrEqual(0);
        expect(worstOver, 'kart escaped through the wall').toBeLessThanOrEqual(WALL_TOL);

        // §4.2 speed loss scales with the impact angle: a 20° graze keeps
        // most of its speed, 45° loses about half, and only a near
        // head-on 80° hit (above wallHeadOnAngle 70°) nearly stops.
        const ratio = post / pre;
        if (deg === 20) expect(ratio, 'grazing hit lost too much speed').toBeGreaterThan(0.7);
        if (deg === 45) expect(ratio, '45° hit speed loss out of band').toBeGreaterThan(0.45);
        if (deg === 80)
          expect(ratio, 'head-on hit did not nearly stop the kart').toBeLessThan(0.45);

        // Phase 2: throttle along the wall - the deflected kart must keep
        // racing (slide), not grind to a standstill against the barrier.
        const z0 = kart.z;
        for (let tick = 0; tick < 2 * CONFIG.tickRateHz; tick++) {
          kart.update(DT, THROTTLE, track);
          const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
          if (track.wallAt(n.t, n.route)) {
            const over = Math.abs(n.lateral) - boundaryOf(n.width);
            expect(over, 'kart escaped through the wall while sliding').toBeLessThanOrEqual(
              WALL_TOL,
            );
          }
        }
        const slide = Math.abs(kart.z - z0);
        const minSlide = deg === 80 ? 8 : 15;
        expect(slide, 'kart did not slide along the wall after the hit').toBeGreaterThanOrEqual(
          minSlide,
        );
      });
    }
  }

  it('held steer into the wall grinds forward instead of pinning', () => {
    for (const side of [-1, 1]) {
      const kart = new Kart({ id: 0, name: 'probe' });
      kart.resetTo(R, -100, 0, Math.PI);
      kart.speed = 15;
      const input = { throttle: 1, steer: 0.5 * -side, drift: false, useItem: false };
      const z0 = kart.z;
      for (let tick = 0; tick < 3 * CONFIG.tickRateHz; tick++) {
        kart.update(DT, input, track);
        const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
        if (track.wallAt(n.t, n.route)) {
          const over = Math.abs(n.lateral) - boundaryOf(n.width);
          expect(over, `side ${side}: kart escaped through the wall`).toBeLessThanOrEqual(WALL_TOL);
        }
      }
      expect(Math.abs(kart.z - z0), `side ${side}: kart pinned at the wall`).toBeGreaterThanOrEqual(
        12,
      );
      expect(kart.speed, `side ${side}: kart ground to a standstill`).toBeGreaterThanOrEqual(3);
    }
  });
});

// ---------------------------------------------------------------------------
// Bug 2: solid structures have physics collision (§4.9).
// ---------------------------------------------------------------------------

describe('M11 play-test: solid structures collide', () => {
  for (const def of TRACKS) {
    it(
      `grinding the wall line on ${def.id} never enters any solid`,
      { timeout: simTimeout(60_000) },
      () => {
        const { track, hazards, solids } = simFor(def);
        for (let ri = 0; ri < track.routeInfos.length; ri++) {
          const route = track.routeInfos[ri]!.spline;
          for (let i = 0; i < route.samples.length; i += 15) {
            const s = route.samples[i]!;
            for (const side of [-1, 1]) {
              // Spawn just inside the wall line, pulled further in when a
              // solid stands inside it (tunnel walls), and press outward.
              let lat = side * (boundaryOf(s.width) - 0.5);
              let guard = 0;
              while (
                guard++ < 24 &&
                insideAnySolid(
                  solids,
                  s.pos.x + s.normal.x * lat,
                  s.pos.z + s.normal.z * lat,
                  s.pos.y,
                )
              ) {
                lat -= side * 0.5;
              }
              if (
                insideAnySolid(
                  solids,
                  s.pos.x + s.normal.x * lat,
                  s.pos.z + s.normal.z * lat,
                  s.pos.y,
                )
              ) {
                continue;
              }
              const kart = new Kart({ id: 0, name: 'probe' });
              kart.resetTo(
                s.pos.x + s.normal.x * lat,
                s.pos.y,
                s.pos.z + s.normal.z * lat,
                Math.atan2(s.tangent.x, s.tangent.z),
              );
              kart.speed = CONFIG.kart.maxSpeed * 0.5;
              const input = { throttle: 1, steer: 0.5 * -side, drift: false, useItem: false };
              for (let tick = 0; tick < 2.5 * CONFIG.tickRateHz; tick++) {
                kart.update(DT, input, track);
                hazards.update(DT, [kart], track);
                if (kart.falling || kart.respawning) continue;
                for (const solid of solids) {
                  const d = solidDist(kart.x, kart.z, kart.y, solid);
                  if (d === null) continue;
                  expect(
                    d,
                    `sample ${i} side ${side} tick ${tick}: inside ${solid.kind} at (${solid.x.toFixed(1)},${solid.z.toFixed(1)})`,
                  ).toBeGreaterThanOrEqual(-0.05);
                }
              }
            }
          }
        }
      },
    );
  }

  it('ramp flanks block a slow grounded kart exactly at their surface', () => {
    for (const def of TRACKS) {
      const { track, hazards, solids } = simFor(def);
      const rampTs: { route: number; t: number }[] = (def.jumpRamps ?? []).map((r) => ({
        route: 0,
        t: r.t,
      }));
      (def.altRoutes ?? []).forEach((alt, i) => {
        (alt.jumpRamps ?? []).forEach((r) => rampTs.push({ route: i + 1, t: r.t }));
      });
      for (const { route: ri, t } of rampTs) {
        for (const side of [-1, 1]) {
          const route = track.routeInfos[ri]!.spline;
          const zoneHalf = CONFIG.ramps.zoneLength / 2 / route.totalLength;
          const fromT = mod1(t - zoneHalf);
          const f = route.getPointAt(fromT);
          // Flank line: the ramp narrows the road, the flank wall sits
          // just outside the narrowed surface.
          const flankLat =
            (f.width / 2) * CONFIG.ramps.widthFrac + CONFIG.solids.wallThicknessU / 2;
          const kart = new Kart({ id: 0, name: 'probe' });
          kart.resetTo(
            f.pos.x + f.normal.x * side * (flankLat - 3.5),
            f.pos.y,
            f.pos.z + f.normal.z * side * (flankLat - 3.5),
            Math.atan2(f.tangent.x, f.tangent.z) + side * 1.1,
          );
          // Below minLaunchSpeed the kart stays grounded in the zone (no
          // ballistic launch over the low flanks).
          kart.speed = 6;
          const input = { throttle: 0, steer: 0.5 * -side, drift: false, useItem: false };
          let minDist = Infinity;
          for (let tick = 0; tick < 3 * CONFIG.tickRateHz; tick++) {
            kart.update(DT, input, track);
            hazards.update(DT, [kart], track);
            expect(kart.falling, `${def.id} r${ri} t=${t}: fell off inside the ramp zone`).toBe(
              false,
            );
            for (const solid of solids) {
              const d = solidDist(kart.x, kart.z, kart.y, solid);
              if (d === null) continue;
              expect(
                d,
                `${def.id} r${ri} t=${t}: inside ${solid.kind} at (${solid.x.toFixed(1)},${solid.z.toFixed(1)})`,
              ).toBeGreaterThanOrEqual(-0.05);
              if (solid.kind === 'box') minDist = Math.min(minDist, d);
            }
          }
          expect(
            minDist,
            `${def.id} r${ri} t=${t} side ${side}: never touched the ramp flank`,
          ).toBeLessThanOrEqual(KART_R + 0.15);
        }
      }
    }
  });

  it('tunnel walls stop a kart driven into them at full speed', () => {
    for (const def of TRACKS) {
      for (const range of def.tunnels ?? []) {
        const { track, hazards, solids, spline } = simFor(def);
        const mid = mod1((range.from + range.to) / 2);
        const s = spline.getPointAt(mid);
        for (const side of [-1, 1]) {
          const wallLat =
            s.width / 2 + CONFIG.tunnel.wallOffsetU + CONFIG.solids.wallThicknessU / 2;
          const kart = new Kart({ id: 0, name: 'probe' });
          kart.resetTo(
            s.pos.x + s.normal.x * side * (wallLat - 5),
            s.pos.y,
            s.pos.z + s.normal.z * side * (wallLat - 5),
            Math.atan2(s.tangent.x, s.tangent.z) + side * 0.9,
          );
          kart.speed = CONFIG.kart.maxSpeed;
          const input = { throttle: 1, steer: 0.5 * -side, drift: false, useItem: false };
          let minDist = Infinity;
          for (let tick = 0; tick < 3 * CONFIG.tickRateHz; tick++) {
            kart.update(DT, input, track);
            hazards.update(DT, [kart], track);
            expect(
              kart.falling,
              `${def.id} tunnel ${mid.toFixed(3)}: fell off inside the tunnel`,
            ).toBe(false);
            for (const solid of solids) {
              const d = solidDist(kart.x, kart.z, kart.y, solid);
              if (d === null) continue;
              expect(
                d,
                `${def.id} tunnel ${mid.toFixed(3)}: inside ${solid.kind} at (${solid.x.toFixed(1)},${solid.z.toFixed(1)})`,
              ).toBeGreaterThanOrEqual(-0.05);
              if (solid.kind === 'box') minDist = Math.min(minDist, d);
            }
          }
          expect(
            minDist,
            `${def.id} tunnel ${mid.toFixed(3)} side ${side}: never touched the tunnel wall`,
          ).toBeLessThanOrEqual(KART_R + 0.15);
        }
      }
    }
  });

  it('scenery props grazeable from the wall line are solid', () => {
    let contacted = 0;
    for (const def of TRACKS) {
      const { track, hazards, solids } = simFor(def);
      const pillarR = CONFIG.bridge.pillarRadiusU;
      const props = solids.filter((s) => s.kind === 'circle' && s.radius !== pillarR);
      for (const p of props) {
        if (p.kind !== 'circle') continue;
        const q = track.nearest(p.x, p.z);
        const boundary = boundaryOf(q.width);
        // Prop surface within kart-body reach of the wall line?
        if (Math.abs(q.lateral) - p.radius > boundary + KART_R) continue;
        // Vertical overlap with a road-level kart?
        if (!(p.y <= q.pos.y + 2.5 && p.y + p.height >= q.pos.y - CONFIG.solids.verticalToleranceU))
          continue;
        // Walled approach window (no fall risk on the way in).
        let walled = true;
        for (let k = 0; k <= 12; k++) {
          const mt = mod1(q.t - 0.012 + 0.016 * (k / 12));
          if (!track.wallAt(mt, q.route)) {
            walled = false;
            break;
          }
        }
        if (!walled) continue;

        const route = track.routeInfos[q.route]!;
        const span = route.joinTo - route.joinFrom || 1;
        const lt = q.route === 0 ? q.t : mod1((q.t - route.joinFrom) / span);
        const spawnLt = mod1(lt - 12 / route.spline.totalLength);
        const start = route.spline.getPointAt(spawnLt);
        const side = Math.sign(q.lateral) || 1;
        const lat = side * (boundary - 0.4);
        const kart = new Kart({ id: 0, name: 'probe' });
        kart.resetTo(
          start.pos.x + start.normal.x * lat,
          start.pos.y,
          start.pos.z + start.normal.z * lat,
          Math.atan2(start.tangent.x, start.tangent.z),
        );
        kart.speed = CONFIG.kart.maxSpeed;
        const input = { throttle: 1, steer: 0.5 * -side, drift: false, useItem: false };
        let minDist = Infinity;
        for (let tick = 0; tick < 2 * CONFIG.tickRateHz; tick++) {
          kart.update(DT, input, track);
          hazards.update(DT, [kart], track);
          expect(
            kart.falling,
            `${def.id} prop at (${p.x.toFixed(0)},${p.z.toFixed(0)}): fell off`,
          ).toBe(false);
          minDist = Math.min(minDist, Math.hypot(kart.x - p.x, kart.z - p.z));
          for (const solid of solids) {
            const d = solidDist(kart.x, kart.z, kart.y, solid);
            if (d === null) continue;
            expect(
              d,
              `${def.id}: inside ${solid.kind} at (${solid.x.toFixed(1)},${solid.z.toFixed(1)})`,
            ).toBeGreaterThanOrEqual(-0.05);
          }
        }
        expect(
          Math.abs(minDist - (p.radius + KART_R)),
          `${def.id} prop at (${p.x.toFixed(0)},${p.z.toFixed(0)}): never grazed the solid`,
        ).toBeLessThanOrEqual(0.15);
        contacted++;
      }
    }
    expect(contacted, 'no grazeable props were driven into on any track').toBeGreaterThanOrEqual(1);
  });
});
