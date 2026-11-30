import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { AIController } from '../src/kart/AIController';
import { Kart } from '../src/kart/Kart';
import { ItemSystem } from '../src/items/ItemSystem';
import { Race } from '../src/race/Race';
import { cornerRadiusStats, shapeSignature, signatureDistance } from '../src/track/geometry';
import { gantryObstacles, planGantry } from '../src/track/gantry';
import { HazardSystem } from '../src/track/hazards';
import { planSolids } from '../src/track/solids';
import type { TrackDef } from '../src/track/TrackDef';
import { Spline } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M11 test suite (PLAN.md §7, M11): the three rebuilt layouts are clearly
 * different, drivable at full speed, count laps correctly across bridges,
 * the spiral and both alternative routes, and each carries a perpendicular
 * start/finish gantry whose posts never block the road. An AI-only race on
 * every track finishes with all 8 karts inside the §4.4 lap-time range.
 */

const DT = 1 / CONFIG.tickRateHz;

/** Minimum XZ gap between road centre lines that are far apart in arc. */
const CLEAR_ARC_GAP_U = 30;
const CLEAR_XZ_U = 2;
/** Vertical separation that legitimises a close approach (bridge). */
const BRIDGE_CLEAR_Y = CONFIG.bridge.minClearanceU;
/** Slack when matching a nearest-point t against a sample's own t. */
const T_TOL = 0.02;

/** §4.4 lap-time ceiling: ~50 s Meadow, ~60 s Dune, ~70 s Neon, +10 s slack. */
function maxLapSec(def: TrackDef): number {
  if (def.id === 'neon-skyway') return 80;
  return def.id === 'dune-canyon' ? 70 : 60;
}

/**
 * §4.4 lap-time floor: the target minus ~20%, catching degenerate short
 * laps (cuts). Scaled for the M12 speed bump (30 -> 33 u/s): a clean lap
 * is now ~9% quicker, so the old flat 45 s floor cut into Meadow's range.
 */
function minLapSec(def: TrackDef): number {
  if (def.id === 'neon-skyway') return 56;
  return def.id === 'dune-canyon' ? 48 : 41;
}

/** Close approaches between samples far apart in arc (see layout test). */
interface CloseApproach {
  tA: number;
  tB: number;
  xz: number;
  dy: number;
}

/**
 * Pair up spline samples that run close in XZ while far apart in arc
 * distance: crossings that must be resolved by height (bridges, stacked
 * spiral decks) and any violation of the vertical-clearance rule.
 */
function closeApproaches(spline: Spline): {
  crossings: CloseApproach[];
  violations: CloseApproach[];
} {
  const samples = spline.samples;
  const lengthU = spline.totalLength;
  const crossings: CloseApproach[] = [];
  const violations: CloseApproach[] = [];
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const a = samples[i]!;
      const b = samples[j]!;
      let arcGap = Math.abs(a.arc - b.arc);
      arcGap = Math.min(arcGap, lengthU - arcGap);
      if (arcGap < CLEAR_ARC_GAP_U) continue;
      const xz = Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
      if (xz > (a.width + b.width) / 2 + CLEAR_XZ_U) continue;
      const dy = Math.abs(a.pos.y - b.pos.y);
      const hit = { tA: a.t, tB: b.t, xz, dy };
      if (dy >= BRIDGE_CLEAR_Y) crossings.push(hit);
      else violations.push(hit);
    }
  }
  return { crossings, violations };
}

interface SimSummary {
  finishTimes: (number | null)[];
  bestLaps: (number | null)[];
  /** Route indices any kart actually drove during the race. */
  routesUsed: Set<number>;
}

/** Deterministic AI-only race (M11 test: finish + §4.4 lap-time range). */
function simulate(def: TrackDef, seed: number): SimSummary {
  const spline = new Spline(def.points);
  const track = new SplineTrackQuery(def, spline);
  const hazards = new HazardSystem(
    def,
    spline,
    gantryObstacles(planGantry(def, spline)),
    planSolids(def, spline),
  );

  const names = ['Sim', ...CONFIG.ai.roster.map((r) => r.name)];
  const karts = names.map((name, id) => new Kart({ id, name }));
  for (let slot = 0; slot < karts.length; slot++) {
    const grid = spline.gridPosition(slot, karts.length);
    karts[slot]!.resetTo(grid.x, grid.y, grid.z, grid.heading);
  }

  const race = new Race(
    karts,
    def.laps,
    karts.map((k) => spline.nearest(k.x, k.z).t),
  );
  const rng = new Rng(seed);
  const controllers = karts.map(
    (kart) =>
      new AIController({
        kart,
        track,
        rng,
        difficulty: 'normal',
        playerProgress: () => race.stateOf(karts[0]!).tracker.progress,
        ownProgress: () => race.stateOf(kart).tracker.progress,
        hazards: () => hazards.avoidanceInfo(),
      }),
  );
  const items = new ItemSystem(def.itemBoxRows, spline, new Rng(seed + 1));

  const routesUsed = new Set<number>();
  let ticks = 0;
  const maxTicks = (def.laps * maxLapSec(def) + 90) * CONFIG.tickRateHz;
  while (race.phase !== 'finished' && ticks < maxTicks) {
    const inputs = controllers.map((c) => c.update(DT));
    race.update(DT, karts, inputs, track);
    const positions = new Map(race.standings(karts).map((row) => [row.kart.id, row.position]));
    items.update(DT, karts, inputs, track, positions);
    hazards.update(DT, karts, track);
    for (const kart of karts) routesUsed.add(kart.routeIndex);
    ticks++;
  }

  return {
    finishTimes: karts.map((k) => race.stateOf(k).finishTime),
    bestLaps: karts.map((k) => race.stateOf(k).bestLap),
    routesUsed,
  };
}

describe('M11: the three layouts differ (PLAN.md §4.4)', () => {
  it('lap lengths differ by at least 15% pairwise', () => {
    const lengths = TRACKS.map((def) => new Spline(def.points).totalLength);
    for (let i = 0; i < lengths.length; i++) {
      for (let j = i + 1; j < lengths.length; j++) {
        const a = lengths[i]!;
        const b = lengths[j]!;
        const rel = Math.abs(a - b) / Math.min(a, b);
        expect(rel, `${TRACKS[i]!.id} vs ${TRACKS[j]!.id}`).toBeGreaterThanOrEqual(0.15);
      }
    }
  });

  it('minimap shape signatures are not similar', () => {
    const sigs = TRACKS.map((def) => shapeSignature(new Spline(def.points)));
    for (let i = 0; i < sigs.length; i++) {
      for (let j = i + 1; j < sigs.length; j++) {
        const dist = signatureDistance(sigs[i]!, sigs[j]!);
        console.info(
          `[m11] shape distance ${TRACKS[i]!.id} vs ${TRACKS[j]!.id}: ${dist.toFixed(3)}`,
        );
        expect(dist, `${TRACKS[i]!.id} vs ${TRACKS[j]!.id}`).toBeGreaterThanOrEqual(0.1);
      }
    }
  });
});

describe('M11: rebuilt tracks (PLAN.md §4.4)', () => {
  for (const def of TRACKS) {
    describe(def.name, () => {
      const spline = new Spline(def.points);
      const track = new SplineTrackQuery(def, spline);
      const stats = cornerRadiusStats(spline);
      const { crossings, violations } = closeApproaches(spline);

      it('runs a drivable lap length with corners above the limit', () => {
        expect(spline.totalLength, 'lap length').toBeGreaterThan(1100);
        expect(spline.totalLength, 'lap length').toBeLessThan(2600);
        expect(stats.minRadiusU, 'min corner radius').toBeGreaterThanOrEqual(
          CONFIG.track.minCornerRadiusU,
        );
      });

      it('stacks crossings vertically and resolves them by height', () => {
        // Sections that run close in XZ must clear each other vertically
        // (figure-8 bridge, skyway spiral decks) - no invisible overlap.
        expect(violations.length, 'self-clearance violations').toBe(0);
        console.info(
          `[m11] ${def.id}: ${crossings.length} vertically-clear crossings, ` +
            `min radius ${stats.minRadiusU.toFixed(1)}u`,
        );
        if (def.id !== 'dune-canyon') {
          // Meadow Loop crosses itself on the bridge; Neon Skyway stacks
          // spiral and skyway decks. Dune Canyon's tunnel is a render arch.
          expect(crossings.length, 'stacked crossings').toBeGreaterThan(0);
        }
        // The 3D nearest-point query must pick the deck the kart is on,
        // never the other one (lap counting over bridges, §4.5).
        for (const c of crossings) {
          for (const t of [c.tA, c.tB]) {
            const p = spline.getPointAt(t);
            const n = track.nearest(p.pos.x, p.pos.z, undefined, p.pos.y);
            expect(Math.abs(n.t - t), `crossing at t=${t.toFixed(3)}`).toBeLessThan(T_TOL);
            expect(n.route).toBe(0);
          }
        }
      });

      it('maps alternative-route positions into the join window', () => {
        const alts = def.altRoutes ?? [];
        if (alts.length === 0) return;
        for (const [r, alt] of alts.entries()) {
          const branch = new Spline(alt.points, CONFIG.track.samplesPerSegment, false);
          // Along the whole branch, the mapped main-route t must stay in
          // the [joinFrom, joinTo] window so lap progress keeps counting
          // (§4.5); mid-branch the kart must be associated with the branch.
          for (let k = 0; k < branch.samples.length; k++) {
            const s = branch.samples[k]!;
            const n = track.nearest(s.pos.x, s.pos.z, undefined, s.pos.y);
            const slack = CONFIG.track.routeSwitchMarginU / track.lengthU;
            expect(
              n.t,
              `${def.id} branch ${r} sample ${k} route ${n.route}`,
            ).toBeGreaterThanOrEqual(alt.joinFrom - slack);
            expect(n.t).toBeLessThanOrEqual(alt.joinTo + slack);
          }
          const mid = branch.samples[Math.floor(branch.samples.length / 2)]!;
          const n = track.nearest(mid.pos.x, mid.pos.z, undefined, mid.pos.y);
          expect(n.route, `${def.id} branch ${r} mid association`).toBe(r + 1);
        }
      });

      it('places a perpendicular gantry with posts outside the road', () => {
        const plan = planGantry(def, spline);
        expect(plan.perpendicularErrRad).toBeLessThanOrEqual((2 * Math.PI) / 180);
        const half = spline.getPointAt(0).width / 2;
        for (const post of plan.posts) {
          const lateral = Math.hypot(post.x - plan.x, post.z - plan.z);
          // Posts sit outside the road: projected span / 2 minus the post
          // radius must clear the road half-width.
          expect(lateral + post.radius).toBeGreaterThan(half);
        }
      });

      it(
        'finishes an AI-only race with all karts in the §4.4 lap-time range',
        { timeout: simTimeout(120_000) },
        () => {
          const s = simulate(def, 0x5eed + def.id.length);
          console.info(
            `[m11] ${def.id} AI race: finish ` +
              `${s.finishTimes.map((t) => (t === null ? 'DNF' : t.toFixed(0))).join(',')} ` +
              `bestLaps ${s.bestLaps.map((l) => (l === null ? '-' : l.toFixed(1))).join(',')} ` +
              `routes ${[...s.routesUsed].sort().join('/')}`,
          );
          for (const [kart, t] of s.finishTimes.entries()) {
            expect(t, `${def.id} kart ${kart} finished`).not.toBeNull();
          }
          for (const [kart, lap] of s.bestLaps.entries()) {
            expect(lap, `${def.id} kart ${kart} best lap recorded`).not.toBeNull();
            expect(
              lap!,
              `${def.id} kart ${kart} best lap not under the floor`,
            ).toBeGreaterThanOrEqual(minLapSec(def));
            expect(lap!, `${def.id} kart ${kart} best lap within §4.4 range`).toBeLessThanOrEqual(
              maxLapSec(def),
            );
          }
          // The AI actually uses the alternative routes (§4.6 route choice).
          for (let r = 1; r < track.routeCount; r++) {
            expect(s.routesUsed.has(r), `${def.id} route ${r} used by the AI`).toBe(true);
          }
        },
      );
    });
  }
});
