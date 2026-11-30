import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { AIController } from '../src/kart/AIController';
import { Kart } from '../src/kart/Kart';
import { ItemSystem } from '../src/items/ItemSystem';
import { Race } from '../src/race/Race';
import { RaceSim } from '../src/race/RaceSim';
import { barrierKindFor, planBarriers } from '../src/track/barriers';
import { makeSelfCuts } from '../src/track/crossings';
import { buildTrackLayout } from '../src/track/layout';
import { Spline } from '../src/track/spline';
import { DECK_SURFACE, surfaceHeightAt } from '../src/track/surface';
import { SplineTrackQuery, tInRange, type RoutedNearest } from '../src/track/TrackQuery';
import type { TrackDef } from '../src/track/TrackDef';
import { duneCanyon } from '../src/track/tracks/duneCanyon';
import { TRACKS } from '../src/track/tracks/index';
import { testOval } from './fixtures/testOval';

/**
 * Track containment (PLAN.md §7 M9): walls hold at every speed and angle,
 * landings from ramps stay inside, the nearest-point search keeps karts
 * associated with the section they are driving on, kart y follows the same
 * surface the road mesh is built from, and falling off a wall-less edge
 * respawns without ever advancing race progress.
 */

const DT = 1 / CONFIG.tickRateHz;
const THROTTLE = { throttle: 1, steer: 0, drift: false, useItem: false };
const COAST = { throttle: 0, steer: 0, drift: false, useItem: false };

/**
 * Wall-overshoot tolerance for observer-side (fresh, no-hint) nearest
 * queries: the clamp pins the kart exactly on the wall line of the sample
 * that clamped it, but a fresh query can resolve a neighbouring sample
 * whose normal is tilted on curves, reading up to ~0.5 u beyond. One kart
 * half-width of slack; anything past that is a real escape. Shared with
 * the runtime self-check since M17 (I-3): CONFIG.track.wallToleranceU.
 */
const WALL_TOL = CONFIG.track.wallToleranceU;

function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}
function circDelta(a: number, b: number): number {
  const d = mod1(b - a);
  return d > 0.5 ? d - 1 : d;
}
function boundaryOf(width: number): number {
  return width / 2 + CONFIG.track.wallMargin;
}

/**
 * Drive one kart on a fresh Race until it respawns after a fall (or until
 * `maxSec`). The kart starts on the centre line at `startT`, aimed ~80
 * degrees off the tangent (straight at the near edge), so it leaves the
 * road through the open side regardless of where inside the gap it starts.
 * Returns the tick indices of the fall and the respawn.
 */
function driveUntilRespawned(
  def: TrackDef,
  startT: number,
  outwardSign: number,
  extraKarts: Kart[] = [],
): {
  kart: Kart;
  race: Race;
  track: SplineTrackQuery;
  spline: Spline;
  fallTick: number;
  respawnTick: number;
  progressAtFall: number;
  checkpointAtFall: number;
  lapAtFall: number;
} {
  const spline = new Spline(def.points);
  const track = new SplineTrackQuery(def, spline);
  const kart = new Kart({ id: 0, name: 'faller' });
  const pt = spline.getPointAt(startT);
  const trackHeading = Math.atan2(pt.tangent.x, pt.tangent.z);
  kart.resetTo(pt.pos.x, pt.pos.y, pt.pos.z, trackHeading + outwardSign * 1.4);
  kart.speed = CONFIG.kart.maxSpeed * 0.6;
  // A held item must survive the fall + respawn cycle (§4.4).
  kart.item = 'nitro';

  const karts = [kart, ...extraKarts];
  const race = new Race(
    karts,
    def.laps,
    karts.map((k) => spline.nearest(k.x, k.z).t),
  );
  const input = THROTTLE;

  let fallTick = -1;
  let respawnTick = -1;
  let progressAtFall = 0;
  let checkpointAtFall = 0;
  let lapAtFall = 0;
  let tick = 0;
  while (race.phase === 'countdown')
    race.update(DT, karts, [input, ...extraKarts.map(() => COAST)], track);
  const maxTicks = 8 * CONFIG.tickRateHz;
  while (tick < maxTicks) {
    race.update(DT, karts, [input, ...extraKarts.map(() => COAST)], track);
    const state = race.stateOf(kart);
    if (kart.justFell && fallTick < 0) {
      fallTick = tick;
      progressAtFall = state.tracker.progress;
      checkpointAtFall = state.tracker.nextCheckpoint;
      lapAtFall = state.tracker.currentLap;
    }
    if (kart.justRespawned && respawnTick < 0) {
      respawnTick = tick;
      break;
    }
    tick++;
  }
  return {
    kart,
    race,
    track,
    spline,
    fallTick,
    respawnTick,
    progressAtFall,
    checkpointAtFall,
    lapAtFall,
  };
}

describe('M9 containment (PLAN.md §7)', () => {
  // --- Walls ----------------------------------------------------------------

  for (const def of TRACKS) {
    describe(def.name, () => {
      const spline = new Spline(def.points);
      const track = new SplineTrackQuery(def, spline);

      it('holds the wall at max boost + level-3 mini-turbo from 10-90 degrees', () => {
        const angles = [10, 30, 50, 70, 90];
        const probes = 50;
        for (let p = 0; p < probes; p++) {
          const t = p / probes;
          const pt = spline.getPointAt(t);
          const trackHeading = Math.atan2(pt.tangent.x, pt.tangent.z);
          for (const deg of angles) {
            const kart = new Kart({ id: 0, name: 'probe' });
            kart.resetTo(pt.pos.x, pt.pos.y, pt.pos.z, trackHeading + (deg * Math.PI) / 180);
            kart.speed = CONFIG.kart.maxSpeed * CONFIG.race.boostSpeedMultiplier;
            kart.boost(CONFIG.drift.levelBoostSec[2]!);
            for (let tick = 0; tick < 90; tick++) {
              kart.update(DT, THROTTLE, track);
              if (kart.falling || kart.respawning) continue;
              // Measure in the kart's own (associated) frame: on stacked
              // decks (M11 figure-8) a hint-less global scan resolves to
              // the other road for a kart in the runoff at ground level.
              const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
              if (!track.wallAt(n.t, n.route)) continue;
              const over = Math.abs(n.lateral) - boundaryOf(n.width);
              expect(over, `t=${t.toFixed(2)} deg=${deg} tick=${tick}`).toBeLessThanOrEqual(
                WALL_TOL,
              );
            }
          }
        }
      });

      it('lands from every jump ramp inside the walls', () => {
        for (const ramp of def.jumpRamps) {
          for (const deg of [0, 20, 40]) {
            const pt = spline.getPointAt(mod1(ramp.t - 0.02));
            const trackHeading = Math.atan2(pt.tangent.x, pt.tangent.z);
            const kart = new Kart({ id: 0, name: 'probe' });
            kart.resetTo(pt.pos.x, pt.pos.y, pt.pos.z, trackHeading + (deg * Math.PI) / 180);
            kart.speed = CONFIG.kart.maxSpeed * CONFIG.race.boostSpeedMultiplier;
            let wentAirborne = false;
            let wasAirborne = false;
            for (let tick = 0; tick < 240; tick++) {
              kart.update(DT, THROTTLE, track);
              if (kart.airborne) {
                wentAirborne = true;
                wasAirborne = true;
                continue;
              }
              // First grounded tick after a jump: the landing position.
              if (wasAirborne && !kart.falling && !kart.respawning) {
                wasAirborne = false;
                const n = track.nearest(kart.x, kart.z, kart.nearestHint, kart.y);
                if (track.wallAt(n.t, n.route)) {
                  const over = Math.abs(n.lateral) - boundaryOf(n.width);
                  expect(over, `ramp t=${ramp.t} deg=${deg} tick=${tick}`).toBeLessThanOrEqual(
                    WALL_TOL,
                  );
                }
              }
            }
            if (deg === 0) expect(wentAirborne, `ramp t=${ramp.t} did not launch`).toBe(true);
          }
        }
      });

      it('keeps two karts pushed together against a wall inside', () => {
        const probes = 20;
        for (let p = 0; p < probes; p++) {
          const t = p / probes;
          const pt = spline.getPointAt(t);
          const trackHeading = Math.atan2(pt.tangent.x, pt.tangent.z);
          const boundary = boundaryOf(pt.width);
          const victim = new Kart({ id: 0, name: 'victim' });
          victim.resetTo(
            pt.pos.x + pt.normal.x * (boundary - 0.5),
            pt.pos.y,
            pt.pos.z + pt.normal.z * (boundary - 0.5),
            trackHeading,
          );
          victim.speed = 5;
          const rammer = new Kart({ id: 1, name: 'rammer' });
          rammer.resetTo(
            pt.pos.x + pt.normal.x * (boundary - 2.6),
            pt.pos.y,
            pt.pos.z + pt.normal.z * (boundary - 2.6),
            trackHeading,
          );
          rammer.speed = CONFIG.kart.maxSpeed;
          const race = new Race([victim, rammer], 99, [t, t]);
          for (let tick = 0; tick < 120; tick++) {
            race.update(DT, [victim, rammer], [THROTTLE, THROTTLE], track);
          }
          for (const kart of [victim, rammer]) {
            if (kart.falling || kart.respawning) continue;
            const n = track.nearest(kart.x, kart.z, undefined, kart.y);
            if (!track.wallAt(n.t)) continue;
            const over = Math.abs(n.lateral) - boundaryOf(n.width);
            expect(over, `push t=${t} kart=${kart.name}`).toBeLessThanOrEqual(WALL_TOL);
          }
        }
      });

      it('matches kart y to the drivable surface at every sample (on and off road)', () => {
        const surface = def.offroadSurface ?? DECK_SURFACE;
        for (let i = 0; i < spline.samples.length; i++) {
          const s = spline.samples[i]!;
          // Ramp-lip samples are covered too: below minLaunchSpeed the
          // kart stays grounded on the lip (M9); landing behaviour is
          // covered by the ramp test in kartZones.test.ts.
          const heading = Math.atan2(s.tangent.x, s.tangent.z);
          // On the centre line, and in the runoff: as deep as the wall
          // allows on walled sections, but inside the fall lip (road edge +
          // edgeMargin) on open ones - beyond it the kart correctly falls.
          const runoff =
            s.width / 2 +
            (track.wallAt(s.t) ? CONFIG.track.wallMargin - 0.6 : CONFIG.fall.edgeMargin - 0.4);
          for (const lateral of [0, runoff]) {
            const kart = new Kart({ id: 0, name: 'probe' });
            kart.resetTo(
              s.pos.x + s.normal.x * lateral,
              s.pos.y,
              s.pos.z + s.normal.z * lateral,
              heading,
              i,
            );
            kart.update(DT, COAST, track);
            expect(kart.airborne, `sample ${i} lateral ${lateral}`).toBe(false);
            expect(kart.falling, `sample ${i} lateral ${lateral}`).toBe(false);
            const n = track.nearest(kart.x, kart.z, i, kart.y);
            const expected = surfaceHeightAt(surface, n);
            expect(
              Math.abs(kart.y - expected),
              `sample ${i} lateral ${lateral}`,
            ).toBeLessThanOrEqual(0.05);
          }
        }
      });

      it('places item boxes on the road surface', () => {
        const items = new ItemSystem(def.itemBoxRows, spline, new Rng(1));
        for (const box of items.renderState.boxes) {
          const n = spline.nearest(box.x, box.z);
          expect(
            Math.abs(n.lateral),
            `box at (${box.x.toFixed(1)}, ${box.z.toFixed(1)})`,
          ).toBeLessThanOrEqual(n.width / 2 + 0.1);
          expect(Math.abs(box.y - n.pos.y)).toBeLessThanOrEqual(0.05);
        }
      });

      it('lines the boundary with barriers within 0.5 u (and never in the gaps or on branch roads)', () => {
        // M14: the barrier chain must clear every branch roadway, exactly
        // like the wall ribbon it decorates - before the fix, rocks stood
        // on the Dune Canyon branch roads at each fork mouth.
        const branches = (def.altRoutes ?? []).map(
          (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
        );
        const forkSlack = CONFIG.track.wallMargin * 0.5;
        const onBranchRoad = (x: number, z: number): boolean =>
          branches.some((other) => {
            const n = other.nearest(x, z);
            return Math.abs(n.lateral) < n.width / 2 + forkSlack;
          });
        const barriers = planBarriers(def, spline, branches);
        const kind = barrierKindFor(def.scenery ?? 'forest');
        if (kind === 'none') {
          expect(barriers).toEqual([]);
          return;
        }
        expect(barriers.length).toBeGreaterThan(0);
        const surface = def.offroadSurface ?? DECK_SURFACE;
        for (const b of barriers) {
          expect(
            onBranchRoad(b.x, b.z),
            `barrier on a branch roadway at (${b.x.toFixed(1)}, ${b.z.toFixed(1)})`,
          ).toBe(false);
          const p = spline.getPointAt(b.t);
          const lateral = b.side * boundaryOf(p.width);
          const wallX = p.pos.x + p.normal.x * lateral;
          const wallZ = p.pos.z + p.normal.z * lateral;
          expect(
            Math.hypot(b.x - wallX, b.z - wallZ),
            `barrier at t=${b.t.toFixed(3)}`,
          ).toBeLessThanOrEqual(0.5);
          expect(
            Math.abs(
              b.y - surfaceHeightAt(surface, { pos: p.pos, width: p.width, lateral, bank: p.bank }),
            ),
            `barrier base height at t=${b.t.toFixed(3)}`,
          ).toBeLessThanOrEqual(0.05);
          for (const gap of def.noWallRanges) {
            expect(tInRange(b.t, gap), `barrier inside no-wall gap at t=${b.t.toFixed(3)}`).toBe(
              false,
            );
          }
        }
        // Coverage: every walled sample has a barrier nearby on each
        // side, except within the edge band of a legitimate chain gap:
        // a no-wall range, a branch roadway crossing the wall line
        // (fork and rejoin mouths, M14), or the route's own lower
        // roadway's kart corridor (M14 self cut). Inside those the
        // chain's guarantee is spacing + grid, not maxGap - the
        // placement lattice can leave the last tyre up to a full
        // spacing before a gap's leading edge (M14 play-test audit).
        const maxGap = CONFIG.barriers.spacingU * 0.75 + 0.5;
        const selfCuts = makeSelfCuts(spline);
        const barrierH =
          kind === 'tyres'
            ? CONFIG.barriers.tyreStacks * 0.3 + 0.3
            : 1.2 * CONFIG.barriers.rockMaxScale;
        const skipBand = CONFIG.barriers.spacingU + 0.55;
        const gapPts: { x: number; z: number }[][] = [[], []];
        const steps = Math.max(64, Math.ceil(spline.totalLength / 0.5));
        for (let g = 0; g < steps; g++) {
          const t = g / steps;
          const p = spline.getPointAt(t);
          const noWall = def.noWallRanges.some((r) => tInRange(t, r));
          for (const side of [-1, 1] as const) {
            const lateral = side * boundaryOf(p.width);
            const x = p.pos.x + p.normal.x * lateral;
            const z = p.pos.z + p.normal.z * lateral;
            if (noWall || onBranchRoad(x, z)) {
              gapPts[side === -1 ? 0 : 1]!.push({ x, z });
              continue;
            }
            const baseY = surfaceHeightAt(surface, {
              pos: p.pos,
              width: p.width,
              lateral,
              bank: p.bank,
            });
            if (
              selfCuts(
                x,
                z,
                baseY,
                baseY + barrierH,
                p.pos.y + side * (p.width / 2) * Math.tan(p.bank),
              )
            )
              gapPts[side === -1 ? 0 : 1]!.push({ x, z });
          }
        }
        for (let i = 0; i < spline.samples.length; i++) {
          const s = spline.samples[i]!;
          if (def.noWallRanges.some((g) => tInRange(s.t, g))) continue;
          for (const side of [-1, 1] as const) {
            const lateral = side * boundaryOf(s.width);
            const wallX = s.pos.x + s.normal.x * lateral;
            const wallZ = s.pos.z + s.normal.z * lateral;
            const band = gapPts[side === -1 ? 0 : 1]!;
            if (band.some((p) => Math.hypot(p.x - wallX, p.z - wallZ) <= skipBand)) continue;
            const nearest = Math.min(
              ...barriers
                .filter((b) => b.side === side)
                .map((b) => Math.hypot(b.x - wallX, b.z - wallZ)),
            );
            expect(nearest, `sample ${i} side ${side}`).toBeLessThanOrEqual(maxGap);
          }
        }
      });

      it(
        'runs a full AI race with zero containment violations',
        { timeout: simTimeout(120_000) },
        () => {
          const names = ['Sim', ...CONFIG.ai.roster.map((r) => r.name)];
          const karts = names.map((name, id) => new Kart({ id, name }));
          for (let slot = 0; slot < karts.length; slot++) {
            const grid = spline.gridPosition(slot, karts.length);
            karts[slot]!.resetTo(
              grid.x,
              grid.y,
              grid.z,
              grid.heading,
              spline.nearest(grid.x, grid.z).index,
            );
          }
          const sim = new RaceSim(def, karts, { itemSeed: 77 });
          const race = sim.race;
          const rng = new Rng(0x5eed + def.id.length);
          const controllers = karts.map(
            (kart) =>
              new AIController({
                kart,
                track: sim.track,
                rng,
                difficulty: 'hard',
                playerProgress: () => race.stateOf(karts[0]!).tracker.progress,
                ownProgress: () => race.stateOf(kart).tracker.progress,
              }),
          );
          // §4.4 lap times rise with difficulty (~50/60/70 s); budget
          // per-lap time plus countdown and traffic slack.
          const maxTicks = (def.laps * 95 + 60) * CONFIG.tickRateHz;
          let ticks = 0;
          while (race.phase !== 'finished' && ticks < maxTicks) {
            const inputs = controllers.map((c) => c.update(DT));
            sim.step(DT, karts, inputs);
            ticks++;
          }
          expect(race.phase, 'AI race did not finish').toBe('finished');
          expect(race.containmentEscapes, 'wall escapes during AI race').toBe(0);
          expect(race.containmentSurfaceErrors, 'wheels off the surface during AI race').toBe(0);
        },
      );
    });
  }

  // --- Injected fork-surface bug (M17 done-when gate) -----------------------

  /**
   * Deliberately broken query for the M17 done-when gate: its height-aware
   * association - the path Race's containment check queries with - reports
   * the MAIN road's patch for any kart standing on an alt-route branch,
   * the "wrong road at a fork overlap" bug class the pre-M17 widened check
   * used to mask (REVIEW.md I-3). The grounded 2D path (Kart's own
   * association and ground clamp) stays truthful, so the kart really is on
   * the branch while the check believes it is on the main road. The
   * tightened, route-aware oracle must flag that as a surface error.
   */
  class ForkConfusedQuery extends SplineTrackQuery {
    /** The same def with the alt routes stripped: a main-only view. */
    readonly mainView: SplineTrackQuery;

    constructor(def: TrackDef, spline: Spline, branches: readonly Spline[]) {
      super(def, spline, branches);
      const { altRoutes: _altRoutes, ...mainDef } = def;
      this.mainView = new SplineTrackQuery(mainDef, spline);
    }

    nearest(x: number, z: number, hint?: number, y?: number): RoutedNearest {
      const n = super.nearest(x, z, hint, y);
      if (y !== undefined && n.route > 0) {
        return this.mainView.nearest(x, z, undefined, y);
      }
      return n;
    }
  }

  describe('injected fork-surface bug (M17 gate)', () => {
    it(
      'flags a kart standing on the wrong road at a fork overlap',
      { timeout: simTimeout(60_000) },
      () => {
        const def = duneCanyon;
        const layout = buildTrackLayout(def);
        const honest = new SplineTrackQuery(def, layout.spline, layout.branches);
        const confused = new ForkConfusedQuery(def, layout.spline, layout.branches);
        const surface = honest.offroadSurface;

        // Vantage: the branch sample whose main-road patch height differs
        // the most from the branch surface - the clearest wrong-road spot.
        let vantage: {
          x: number;
          z: number;
          y: number;
          heading: number;
          index: number;
          gap: number;
        } | null = null;
        layout.branches.forEach((branch, b) => {
          for (const s of branch.samples) {
            const n = honest.nearest(s.pos.x, s.pos.z, undefined, s.pos.y);
            if (n.route !== b + 1) continue; // must own-associate
            const y = surfaceHeightAt(surface, n);
            const mainY = surfaceHeightAt(
              surface,
              confused.mainView.nearest(s.pos.x, s.pos.z, undefined, y),
            );
            const gap = Math.abs(y - mainY);
            if (!vantage || gap > vantage.gap) {
              vantage = {
                x: s.pos.x,
                z: s.pos.z,
                y,
                heading: Math.atan2(s.tangent.x, s.tangent.z),
                index: n.index,
                gap,
              };
            }
          }
        });
        // The vantage must genuinely separate the two roads, or the gate
        // would silently stop testing anything (track edits move it).
        expect(vantage, 'no fork vantage found').not.toBeNull();
        expect(vantage!.gap, 'fork vantage height separation').toBeGreaterThan(
          CONFIG.track.surfaceGapToleranceU * 2,
        );

        const drive = (track: SplineTrackQuery): number => {
          const kart = new Kart({ id: 0, name: 'probe' });
          kart.resetTo(vantage!.x, vantage!.y, vantage!.z, vantage!.heading, vantage!.index);
          const sim = new RaceSim(def, [kart], { layout, track, items: false });
          // Seed the check's association hint to the branch, exactly where
          // the kart stands: both runs start from the same (correct)
          // association, so the only difference is the injected bug.
          sim.race.stateOf(kart).nearestHint = vantage!.index;
          sim.race.phase = 'racing';
          for (let i = 0; i < 30; i++) sim.step(DT, [kart], [COAST]);
          return sim.race.containmentSurfaceErrors;
        };

        // Control: the honest query keeps the kart on its branch - clean.
        expect(drive(honest)).toBe(0);
        // Injected bug: same drive, confused association - the tightened
        // check must catch the kart "standing on the wrong road".
        expect(drive(confused)).toBeGreaterThan(0);
      },
    );
  });

  // --- Nearest-point association -------------------------------------------

  describe('nearest-point queries', () => {
    it('keep the hinted section where two sections run within 20 u', () => {
      let totalPairs = 0;
      for (const def of TRACKS) {
        const spline = new Spline(def.points);
        const n = spline.samples.length;
        // Non-adjacent sample pairs closer than 20 u in 3D (the M6 sanity
        // test keeps them > 10 u apart, so this is the ambiguous set).
        const step = Math.max(2, Math.ceil(25 / (spline.totalLength / n)));
        for (let i = 0; i < n; i++) {
          for (let j = i + step; j < n; j++) {
            if (n - (j - i) < step) continue;
            const a = spline.samples[i]!.pos;
            const b = spline.samples[j]!.pos;
            const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
            if (dist >= 20) continue;
            totalPairs++;
            const s = spline.samples[i]!;
            // Kart in the runoff of section i, hint correctly on i.
            const lateral = boundaryOf(s.width) - 0.6;
            const qx = s.pos.x + s.normal.x * lateral;
            const qz = s.pos.z + s.normal.z * lateral;
            const got = spline.nearest(qx, qz, i, s.pos.y);
            const arcJump = Math.abs(circDelta(s.t, got.t)) * spline.totalLength;
            expect(
              arcJump,
              `${def.id}: query near sample ${i} (foreign ${j} at ${dist.toFixed(1)}u) jumped ${arcJump.toFixed(1)}u`,
            ).toBeLessThan(25);
            // A garbage (antipodal) hint must recover to the global nearest.
            const wrong = spline.nearest(qx, qz, (i + Math.floor(n / 2)) % n, s.pos.y);
            const global = spline.nearest(qx, qz, undefined, s.pos.y);
            expect(wrong.index, `${def.id}: garbage hint at sample ${i} did not recover`).toBe(
              global.index,
            );
          }
        }
      }
      // Across the roster the compact tracks (Neon's hairpin especially)
      // must actually exercise the ambiguity; wide-open Meadow need not.
      expect(totalPairs, 'no close section pairs found on any track').toBeGreaterThan(0);
    });

    it('recovers a fully stale hint to the global nearest (no wall-clamp teleport)', () => {
      for (const def of TRACKS) {
        const spline = new Spline(def.points);
        const track = new SplineTrackQuery(def, spline);
        for (let i = 0; i < spline.samples.length; i++) {
          const s = spline.samples[i]!;
          const lateral = boundaryOf(s.width) - 0.6;
          const kart = new Kart({ id: 0, name: 'probe' });
          kart.resetTo(
            s.pos.x + s.normal.x * lateral,
            s.pos.y,
            s.pos.z + s.normal.z * lateral,
            Math.atan2(s.tangent.x, s.tangent.z),
          );
          kart.speed = 15;
          const x0 = kart.x;
          const z0 = kart.z;
          // Hint 0 is wrong wherever the kart is: one tick must not teleport.
          kart.update(DT, THROTTLE, track);
          expect(
            Math.hypot(kart.x - x0, kart.z - z0),
            `${def.id} sample ${i}: stale hint teleported the kart`,
          ).toBeLessThanOrEqual(2);
        }
      }
    });
  });

  // --- Falling off and respawning (wall-less sections) ----------------------

  const neon = TRACKS.find((d) => d.id === 'neon-skyway')!;
  const noWall = neon.noWallRanges[0]!;

  describe('falling off and respawning (Neon Skyway open edge)', () => {
    it('falls, respawns on the centre line within 2 s, and keeps all race state', () => {
      const startT = mod1((noWall.from + noWall.to) / 2 - 0.05);
      const r = driveUntilRespawned(neon, startT, -1);
      expect(r.fallTick, 'kart never fell off the open edge').toBeGreaterThanOrEqual(0);
      expect(r.respawnTick, 'kart never respawned').toBeGreaterThanOrEqual(0);

      // Total penalty: fall to driving again within 2 s (spec: ~1.5 s).
      const elapsed = (r.respawnTick - r.fallTick) * DT;
      expect(elapsed).toBeLessThanOrEqual(2);

      // Respawn point: on the centre line, facing along the track.
      const n = r.track.nearest(r.kart.x, r.kart.z, undefined, r.kart.y);
      expect(Math.abs(n.lateral), 'respawn not on the centre line').toBeLessThanOrEqual(0.5);
      const tangentHeading = Math.atan2(n.tangent.x, n.tangent.z);
      const headingErr = Math.abs(
        Math.atan2(
          Math.sin(r.kart.heading - tangentHeading),
          Math.cos(r.kart.heading - tangentHeading),
        ),
      );
      expect(headingErr, 'respawn not facing along the track').toBeLessThanOrEqual(0.1);

      // At least ~10 u behind the fall point (the respawn pullback).
      const behind = circDelta(n.t, r.kart.fallT) * r.track.lengthU;
      expect(behind, 'respawn not behind the fall point').toBeGreaterThanOrEqual(
        CONFIG.fall.respawnPullbackU - 1.5,
      );

      // Race state kept: lap, checkpoints, progress never advanced by the
      // fall (progress may only have moved backwards, to the respawn point).
      const state = r.race.stateOf(r.kart);
      expect(state.tracker.currentLap).toBe(r.lapAtFall);
      expect(state.tracker.nextCheckpoint).toBe(r.checkpointAtFall);
      expect(state.tracker.progress).toBeLessThanOrEqual(r.progressAtFall + 1e-9);

      // Penalty: standstill + blink invulnerability.
      expect(r.kart.speed).toBe(CONFIG.fall.speedAfter);
      expect(r.kart.invulnerable).toBe(true);

      // The held item survives the fall.
      expect(r.kart.item).toBe('nitro');

      // No interpolation streak across the respawn teleport.
      const rs = r.kart.renderState(0.5);
      expect(Math.hypot(rs.x - r.kart.x, rs.y - r.kart.y, rs.z - r.kart.z)).toBeLessThanOrEqual(
        1e-9,
      );

      // Invulnerability expires after the configured window.
      for (let tick = 0; tick < Math.ceil(CONFIG.fall.invulnSec * CONFIG.tickRateHz) + 2; tick++) {
        r.race.update(DT, [r.kart], [COAST], r.track);
      }
      expect(r.kart.invulnerable).toBe(false);
    });

    it('never advances checkpoint or lap progress when falling, at 20 points along the open section', () => {
      const points = 20;
      for (let k = 0; k < points; k++) {
        // Strictly inside the gap: starting before it leaves the kart on a
        // walled section, where the wall correctly stops it.
        const startT = noWall.from + 0.02 + ((noWall.to - noWall.from - 0.04) * k) / (points - 1);
        const r = driveUntilRespawned(neon, startT, k % 2 === 0 ? -1 : 1);
        expect(r.fallTick, `point ${k}: kart never fell`).toBeGreaterThanOrEqual(0);
        expect(r.respawnTick, `point ${k}: kart never respawned`).toBeGreaterThanOrEqual(0);
        const state = r.race.stateOf(r.kart);
        expect(state.tracker.currentLap, `point ${k}: lap advanced`).toBe(r.lapAtFall);
        expect(state.tracker.nextCheckpoint, `point ${k}: checkpoint advanced`).toBe(
          r.checkpointAtFall,
        );
        expect(state.tracker.progress, `point ${k}: progress advanced`).toBeLessThanOrEqual(
          r.progressAtFall + 1e-9,
        );
      }
    });

    it('never respawns inside another kart', () => {
      // First run: where does the kart respawn with the road clear?
      const startT = mod1((noWall.from + noWall.to) / 2 - 0.05);
      const dry = driveUntilRespawned(neon, startT, -1);
      expect(dry.respawnTick).toBeGreaterThanOrEqual(0);
      const target = dry.kart;

      // Second run: park a kart exactly on that respawn point.
      const blocker = new Kart({ id: 1, name: 'blocker' });
      blocker.resetTo(target.x, target.y, target.z, target.heading);
      const r = driveUntilRespawned(neon, startT, -1, [blocker]);
      expect(r.respawnTick, 'kart never respawned past the blocker').toBeGreaterThanOrEqual(0);

      const clear = CONFIG.fall.respawnClearRadiusU;
      const dist = Math.hypot(r.kart.x - blocker.x, r.kart.z - blocker.z);
      expect(dist, 'respawned inside the blocking kart').toBeGreaterThanOrEqual(clear - 0.1);
      // And still on the road, facing along it.
      const n = r.track.nearest(r.kart.x, r.kart.z, undefined, r.kart.y);
      expect(Math.abs(n.lateral)).toBeLessThanOrEqual(n.width / 2);
    });
  });

  // --- Barrier planner on a fixture -----------------------------------------

  describe('planBarriers (fixture)', () => {
    it('skips no-wall gaps and follows the ground surface', () => {
      const def: TrackDef = {
        ...testOval,
        id: 'barrier-fixture',
        noWallRanges: [{ from: 0.25, to: 0.35 }],
        offroadSurface: { kind: 'ground', y: -2 },
        scenery: 'forest',
      };
      const spline = new Spline(def.points);
      const barriers = planBarriers(def, spline);
      expect(barriers.length).toBeGreaterThan(0);
      for (const b of barriers) {
        expect(tInRange(b.t, { from: 0.25, to: 0.35 })).toBe(false);
        // Ground surface: the base sits on the blended embankment.
        const p = spline.getPointAt(b.t);
        const lateral = b.side * boundaryOf(p.width);
        const expected = surfaceHeightAt(
          { kind: 'ground', y: -2 },
          { pos: p.pos, width: p.width, lateral, bank: p.bank },
        );
        expect(Math.abs(b.y - expected)).toBeLessThanOrEqual(0.05);
      }
      // Fewer barriers than a fully walled oval.
      const full = planBarriers({ ...testOval, scenery: 'forest' }, spline);
      expect(barriers.length).toBeLessThan(full.length);
    });

    it('plans no barriers for neon scenery', () => {
      const spline = new Spline(testOval.points);
      expect(planBarriers({ ...testOval, scenery: 'neon' }, spline)).toEqual([]);
      expect(barrierKindFor('desert')).toBe('rocks');
      expect(barrierKindFor('forest')).toBe('tyres');
      expect(barrierKindFor('neon')).toBe('none');
    });
  });
});
