import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { angleDelta, clamp } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { AIController, type AiDifficulty } from '../src/kart/AIController';
import { Kart, type TrackQuery } from '../src/kart/Kart';
import { ItemSystem } from '../src/items/ItemSystem';
import { Race } from '../src/race/Race';
import { gantryObstacles, planGantry } from '../src/track/gantry';
import { HazardSystem } from '../src/track/hazards';
import { planSolids } from '../src/track/solids';
import type { TrackDef } from '../src/track/TrackDef';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M12 test suite (PLAN.md §7, M12): the game runs ~10% faster with clearly
 * separated difficulties and aggressive AI opponents. Runs seeded
 * mixed-field races - the reference kart (fixed 1.0 speed, clean line) in
 * the player's grid slot against 7 difficulty-scaled AI - on every track
 * and difficulty, plus a scripted overtake for the blocking check. All
 * races are headless and deterministic (same wiring as Game.raceTick:
 * controllers -> race -> items -> hazards).
 */

const DT = 1 / CONFIG.tickRateHz;

/** Races per track for the Hard 0-of-10 / 1-of-10 win checks (M12). */
const HARD_SEEDS = 10;
/** Races per track behind the median Easy/Normal position checks (M12). */
const POSITION_SEEDS = 5;

interface RaceResult {
  /** The reference kart's finishing position (1-based), null = DNF. */
  position: number | null;
  /** Best lap per AI opponent (s), null = no lap completed. */
  aiBestLaps: (number | null)[];
  /** The reference kart's best lap (s), null = no lap completed. */
  refBestLap: number | null;
  /** Ram connections by the AI opponents (all pairs summed). */
  rams: number;
  /** Blocking engagements by the AI opponents (all summed). */
  blocks: number;
  /** Race time of the first ram (s since race start, incl. countdown). */
  firstRamAt: number | null;
  /** Times the reference kart fell over an edge (respawned). */
  refFalls: number;
  /** Times the reference kart was spun out (oil/ram). */
  refSpins: number;
  /** Spins attributed to oil slicks (diagnostics). */
  refOilSpins: number;
  /** Spins attributed to projectiles (diagnostics). */
  refProjSpins: number;
  /** Spins attributed to closed-gate hits (diagnostics). */
  refGateSpins: number;
  /** Every kart crossed the line. */
  allFinished: boolean;
}

/**
 * Deterministic mixed-field race: kart 0 is a reference autopilot (M12
 * difficulty check) in the player's grid slot, karts 1-7 are AI at the
 * given difficulty. The AI see the whole field (they fight each other too)
 * and share one ram-claim registry.
 */
function simulateRace(
  def: TrackDef,
  difficulty: AiDifficulty,
  seed: number,
  reference: { drift: boolean; items: boolean },
): RaceResult {
  const spline = new Spline(def.points);
  const track = new SplineTrackQuery(def, spline);
  const hazards = new HazardSystem(
    def,
    spline,
    gantryObstacles(planGantry(def, spline)),
    planSolids(def, spline),
  );

  const names = ['Player', ...CONFIG.ai.roster.map((r) => r.name)];
  const karts = names.map((name, id) => new Kart({ id, name }));
  const total = karts.length;
  const playerSlot = Math.min(CONFIG.ai.playerGridSlot, total - 1);
  let nextAi = 1;
  for (let slot = 0; slot < total; slot++) {
    const kart = slot === playerSlot ? karts[0]! : karts[nextAi++]!;
    const grid = spline.gridPosition(slot, total);
    kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
  }

  const race = new Race(
    karts,
    def.laps,
    karts.map((k) => spline.nearest(k.x, k.z).t),
  );
  const rng = new Rng(seed);
  const ramClaims = new Map<number, { by: number; at: number }>();
  const rivals = (): readonly Kart[] => karts;
  const items = new ItemSystem(def.itemBoxRows, spline, new Rng(seed + 1));
  const refProgress = (): number => race.stateOf(karts[0]!).tracker.progress;
  const make = (kart: Kart, isReference: boolean): AIController =>
    new AIController({
      kart,
      track,
      rng,
      difficulty,
      playerProgress: refProgress,
      ownProgress: isReference ? refProgress : () => race.stateOf(kart).tracker.progress,
      // Oil slicks dropped mid-race are hazards too (M12): merge them into
      // the static avoidance snapshot, exactly like Game.ts does.
      hazards: () => [...hazards.avoidanceInfo(), ...items.slickAvoidance()],
      sandZones: () => hazards.sandAvoidance(),
      rivals,
      ramClaims,
      ...(isReference ? { autopilot: reference } : {}),
    });
  const controllers = [make(karts[0]!, true), ...karts.slice(1).map((k) => make(k, false))];

  // Same worst-case budget as the M8 all-AI sims: laps at 20 u/s + margin.
  const maxTicks = (def.laps * (spline.totalLength / 20) + 60) * CONFIG.tickRateHz;
  let ticks = 0;
  let refFalls = 0;
  let refSpins = 0;
  let refOilSpins = 0;
  let refProjSpins = 0;
  let refGateSpins = 0;
  let wasFalling = false;
  let wasSpinning = false;
  let prevSlicks: { x: number; z: number }[] = [];
  let prevProjs: { x: number; z: number }[] = [];
  let prevGates: { x: number; z: number; active: boolean }[] = [];
  while (race.phase !== 'finished' && ticks < maxTicks) {
    const inputs = controllers.map((c) => c.update(DT));
    race.update(DT, karts, inputs, track);
    const positions = new Map(race.standings(karts).map((row) => [row.kart.id, row.position]));
    items.update(DT, karts, inputs, track, positions);
    hazards.update(DT, karts, track);
    const ref = karts[0]!;
    if (ref.spinning && !wasSpinning) {
      refSpins++;
      // The hit happens inside items.update this tick and consumes the
      // slick / projectile, so attribute against last tick's snapshot.
      const slickNear = prevSlicks.some(
        (s) => (s.x - ref.x) ** 2 + (s.z - ref.z) ** 2 <= CONFIG.items.oilRadius ** 2,
      );
      const projNear = prevProjs.some(
        (p) => (p.x - ref.x) ** 2 + (p.z - ref.z) ** 2 <= CONFIG.items.projectileHitRadius ** 2,
      );
      if (slickNear) refOilSpins++;
      else if (projNear) refProjSpins++;
      else if (prevGates.some((g) => g.active && (g.x - ref.x) ** 2 + (g.z - ref.z) ** 2 <= 16))
        refGateSpins++;
    }
    refFalls += ref.falling && !wasFalling ? 1 : 0;
    wasFalling = ref.falling;
    wasSpinning = ref.spinning;
    prevSlicks = items.slickAvoidance();
    prevProjs = items.renderState.projectiles.map((p) => ({ x: p.x, z: p.z }));
    prevGates = hazards
      .renderState()
      .filter((h) => h.kind === 'gate')
      .map((h) => ({ x: h.x, z: h.z, active: h.active }));
    ticks++;
  }

  const refState = race.stateOf(karts[0]!);
  const ramLog = controllers.slice(1).flatMap((c) => c.ramLog);
  return {
    position:
      refState.finishTime !== null
        ? race.standings(karts).find((r) => r.kart.id === 0)!.position
        : null,
    aiBestLaps: karts.slice(1).map((k) => race.stateOf(k).bestLap),
    refBestLap: refState.bestLap,
    rams: ramLog.length,
    blocks: controllers.slice(1).reduce((sum, c) => sum + c.blocks, 0),
    firstRamAt: ramLog.length ? Math.min(...ramLog) : null,
    refFalls,
    refSpins,
    refOilSpins,
    refProjSpins,
    refGateSpins,
    allFinished: karts.every((k) => race.stateOf(k).finishTime !== null),
  };
}

/** Mean of the AI opponents' best laps (nulls dropped), or null. */
function meanAiLap(result: RaceResult): number | null {
  const laps = result.aiBestLaps.filter((l): l is number => l !== null);
  return laps.length ? laps.reduce((a, b) => a + b, 0) / laps.length : null;
}

/** Mean of nullable numbers, ignoring nulls (null when none recorded). */
function meanOf(values: (number | null)[]): number | null {
  const nums = values.filter((v): v is number => v !== null);
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

describe('M12: difficulty spread and reference autopilot', () => {
  const CLEAN = { drift: false, items: false };
  const DRIFT = { drift: true, items: true };

  for (const [trackIdx, def] of TRACKS.entries()) {
    it(
      `${def.name}: clean autopilot lands on target, drift autopilot can win, field separates`,
      { timeout: simTimeout(600_000) },
      () => {
        const base = 0x12ec0 + trackIdx * 0x100;
        // Easy/Normal positions are checked over several seeds (median):
        // single-seed standings hinge on a couple of seconds of traffic
        // luck and flip on any tuning change.
        const easyRaces = Array.from({ length: POSITION_SEEDS }, (_, i) =>
          simulateRace(def, 'easy', base + i, CLEAN),
        );
        const normalRaces = Array.from({ length: POSITION_SEEDS }, (_, i) =>
          simulateRace(def, 'normal', base + 0x10 + i, CLEAN),
        );
        const hardClean = Array.from({ length: HARD_SEEDS }, (_, i) =>
          simulateRace(def, 'hard', base + 0x20 + i, CLEAN),
        );
        const hardDrift = Array.from({ length: HARD_SEEDS }, (_, i) =>
          simulateRace(def, 'hard', base + 0x20 + i, DRIFT),
        );

        const median = (values: number[]): number =>
          [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
        const positions = {
          easy: median(easyRaces.map((r) => r.position ?? 99)),
          easyAll: easyRaces.map((r) => r.position ?? 'DNF').join(','),
          normal: median(normalRaces.map((r) => r.position ?? 99)),
          normalAll: normalRaces.map((r) => r.position ?? 'DNF').join(','),
          hardCleanWins: hardClean.filter((r) => r.position === 1).length,
          hardDriftWins: hardDrift.filter((r) => r.position === 1).length,
        };
        const hardLapMeans = hardClean.map(meanAiLap).filter((l): l is number => l !== null);
        const meanLaps = {
          easy: meanOf(easyRaces.map(meanAiLap)),
          normal: meanOf(normalRaces.map(meanAiLap)),
          hard: hardLapMeans.length
            ? hardLapMeans.reduce((a, b) => a + b, 0) / hardLapMeans.length
            : null,
        };
        console.info(
          `[m12] ${def.id}: positions easy=${positions.easy}(${positions.easyAll}) ` +
            `normal=${positions.normal}(${positions.normalAll}) ` +
            `hardCleanWins=${positions.hardCleanWins}/${HARD_SEEDS} ` +
            `hardDriftWins=${positions.hardDriftWins}/${HARD_SEEDS} ` +
            `hardDriftPos=${hardDrift.map((r) => r.position ?? 'DNF').join(',')} ` +
            `hardDriftFalls=${hardDrift.reduce((s, r) => s + r.refFalls, 0)} ` +
            `hardDriftSpins=${hardDrift.reduce((s, r) => s + r.refSpins, 0)} ` +
            `(oil ${hardDrift.reduce((s, r) => s + r.refOilSpins, 0)}, ` +
            `proj ${hardDrift.reduce((s, r) => s + r.refProjSpins, 0)}, ` +
            `gate ${hardDrift.reduce((s, r) => s + r.refGateSpins, 0)}) ` +
            `refLap easy=${meanOf(easyRaces.map((r) => r.refBestLap))?.toFixed(1) ?? '-'} ` +
            `normal=${meanOf(normalRaces.map((r) => r.refBestLap))?.toFixed(1) ?? '-'} ` +
            `hardDrift=${meanOf(hardDrift.map((r) => r.refBestLap))?.toFixed(1) ?? '-'} ` +
            `meanAiLap ${(['easy', 'normal', 'hard'] as const)
              .map((d) => `${d}=${meanLaps[d]?.toFixed(1) ?? 'DNF'}`)
              .join(' ')} ` +
            `rams easy=${easyRaces.map((r) => r.rams).join(',')} ` +
            `normal=${normalRaces.map((r) => r.rams).join(',')} ` +
            `hard=${hardClean.map((r) => r.rams).join(',')} ` +
            `blocks easy=${easyRaces.map((r) => r.blocks).join(',')} ` +
            `normal=${normalRaces.map((r) => r.blocks).join(',')} ` +
            `hard=${hardClean.map((r) => r.blocks).join(',')}`,
        );

        // Nobody gets stuck or wrecked by the aggression on any difficulty.
        for (const r of [...easyRaces, ...normalRaces, ...hardClean, ...hardDrift]) {
          expect(r.allFinished, `${def.id} every kart finishes`).toBe(true);
          expect(r.position, `${def.id} reference kart finished`).not.toBeNull();
        }

        // Reference autopilot targets (M12): 1st-2nd on Easy, 3rd-5th on
        // Normal (median of seeds), never a win on Hard.
        expect(positions.easy).toBeGreaterThanOrEqual(1);
        expect(positions.easy).toBeLessThanOrEqual(2);
        expect(positions.normal).toBeGreaterThanOrEqual(3);
        expect(positions.normal).toBeLessThanOrEqual(5);
        expect(positions.hardCleanWins).toBe(0);
        // A drifting + Nitro autopilot can win on Hard (>= 1 of 10).
        expect(positions.hardDriftWins).toBeGreaterThanOrEqual(1);

        // Difficulty spread (M12): mean AI lap times differ by >= 6%
        // between Easy and Normal, and between Normal and Hard.
        const easyLap = meanLaps.easy;
        const normalLap = meanLaps.normal;
        const hardLapMean = meanLaps.hard;
        expect(easyLap, `${def.id} easy AI laps recorded`).not.toBeNull();
        expect(normalLap, `${def.id} normal AI laps recorded`).not.toBeNull();
        expect(hardLapMean, `${def.id} hard AI laps recorded`).not.toBeNull();
        expect(easyLap!, `${def.id} easy vs normal lap spread (>= 6%)`).toBeGreaterThanOrEqual(
          normalLap! * 1.06,
        );
        expect(normalLap!, `${def.id} normal vs hard lap spread (>= 6%)`).toBeGreaterThanOrEqual(
          hardLapMean! * 1.06,
        );

        // Ram accounting (M12): per-race totals inside the configured
        // band for each difficulty, and every ram happened after the
        // fairness gate (countdown + fairnessStartSec).
        const gate = CONFIG.race.countdownSec + CONFIG.ai.aggression.fairnessStartSec;
        const checkRams = (r: RaceResult, d: AiDifficulty): void => {
          const [lo, hi] = CONFIG.ai.difficulties[d].ramPerRaceRange;
          expect(r.rams, `${def.id}/${d} rams in [${lo}, ${hi}]`).toBeGreaterThanOrEqual(lo);
          expect(r.rams, `${def.id}/${d} rams in [${lo}, ${hi}]`).toBeLessThanOrEqual(hi);
          expect(
            r.firstRamAt ?? gate,
            `${def.id}/${d} no ram before the fairness gate`,
          ).toBeGreaterThanOrEqual(gate);
        };
        easyRaces.forEach((r) => checkRams(r, 'easy'));
        normalRaces.forEach((r) => checkRams(r, 'normal'));
        hardClean.forEach((r) => checkRams(r, 'hard'));
      },
    );
  }
});

// --- Scripted blocking check (M12) -------------------------------------------

/**
 * Round test oval (r=320, width 16, 12 evenly spaced points): curvature is
 * far below every drift threshold, so the trial isolates blocking from
 * drifting, and even spacing keeps the Catmull-Rom free of the wiggles an
 * uneven ellipse produces.
 */
function makeOval(): TrackQuery & { spline: Spline } {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    points.push({ x: Math.cos(a) * 320, y: 0, z: Math.sin(a) * 320, width: 16 });
  }
  const spline = new Spline(points, 16);
  return Object.assign(new SplineTrackQuery({ offroadSpeedFactor: 0.5 }, spline), { spline });
}

interface BlockTrial {
  covered: boolean;
  /** Seconds from zone entry to the cover (Infinity = never covered). */
  coveredAtSec: number;
  /** The blocker stayed on the road throughout. */
  stayedOnRoad: boolean;
}

/**
 * Scripted overtake on a steady curve (M12): an AI runs alone until long
 * past the fairness gate, then a scripted chaser appears 8 u behind, moved
 * out to one side, and holds that gap - close enough for the block zone
 * (12 u) but outside ram range (7 u), so the trial measures blocking only.
 * The trial passes when the AI covers the overtaking side (>= 1 u of
 * lateral shift towards the chaser) within 1 s of the chaser entering the
 * block zone.
 */
function runBlockTrial(difficulty: AiDifficulty, seed: number): BlockTrial {
  const track = makeOval();
  const blocker = new Kart({ id: 0, name: 'Volt' }); // persona 1.0: difficulty is the only variable
  const chaser = new Kart({ id: 1, name: 'Chaser' });
  const grid = track.spline.gridPosition(0, 2);
  blocker.resetTo(grid.x, grid.y, grid.z, grid.heading);

  const ai = new AIController({
    kart: blocker,
    track,
    rng: new Rng(seed),
    difficulty,
    playerProgress: () => 0,
    ownProgress: () => 0,
    rivals: () => [blocker, chaser],
  });

  // Settle: run alone past the fairness gate (countdown + 3 s) at racing
  // speed, so the blocker is settled on its line when the chaser appears.
  const settleSec = CONFIG.race.countdownSec + CONFIG.ai.aggression.fairnessStartSec + 1;
  for (let t = 0; t < settleSec; t += DT) {
    blocker.update(DT, ai.update(DT), track);
  }

  // Place the chaser 8 u behind, 3.5 u out from the blocker's current
  // lateral position (clamped inside the road), matching its speed.
  const place = track.nearest(blocker.x, blocker.z, undefined, blocker.y);
  const blockerLat =
    (blocker.x - place.pos.x) * place.normal.x + (blocker.z - place.pos.z) * place.normal.z;
  const halfWidth = place.width / 2;
  const chaserLat = Math.max(-(halfWidth - 1), Math.min(halfWidth - 1, blockerLat + 3.5));
  chaser.resetTo(
    place.pos.x + place.normal.x * chaserLat - place.tangent.x * 8,
    place.pos.y,
    place.pos.z + place.normal.z * chaserLat - place.tangent.z * 8,
    Math.atan2(place.tangent.x, place.tangent.z),
  );
  chaser.speed = blocker.speed;

  let zoneAt: number | null = null;
  let coveredAt: number | null = null;
  let stayedOnRoad = true;
  let chaserHint = 0;
  let measureHint = 0;
  for (let t = 0; t < 8; t += DT) {
    blocker.update(DT, ai.update(DT), track);

    // Chaser: pursue a point on its own line 7 u ahead (stays on the road
    // through the curve), and hold ~8 u behind the blocker whatever the
    // blocker's difficulty-scaled speed is.
    const cn = track.nearest(chaser.x, chaser.z, chaserHint, chaser.y);
    chaserHint = cn.index;
    const ahead = track.pointAhead(cn.t, 7, 0);
    const targetX = ahead.pos.x + ahead.normal.x * chaserLat;
    const targetZ = ahead.pos.z + ahead.normal.z * chaserLat;
    const desiredHeading = Math.atan2(targetX - chaser.x, targetZ - chaser.z);
    const steer = clamp(-angleDelta(chaser.heading, desiredHeading) * 2.5, -1, 1);
    const gapAhead = (blocker.x - chaser.x) * cn.tangent.x + (blocker.z - chaser.z) * cn.tangent.z;
    const targetSpeed = blocker.speed + clamp((gapAhead - 8) * 0.5, -3, 3);
    chaser.update(
      DT,
      {
        throttle: 1,
        steer,
        drift: false,
        useItem: false,
        speedScale: clamp(targetSpeed / CONFIG.kart.maxSpeed, 0.4, 1.15),
      },
      track,
    );

    // Measure in the blocker's track frame, with a hint (a global nearest
    // search can jump segments and swing the readings). Along/lateral
    // offsets are taken relative to the blocker itself - the same
    // convention scanRivals uses - because nearest-sample positions are
    // arc-quantized (~10 u spacing) and would sawtooth the readings.
    const nn = track.nearest(blocker.x, blocker.z, measureHint, blocker.y);
    measureHint = nn.index;
    const bLat = (blocker.x - nn.pos.x) * nn.normal.x + (blocker.z - nn.pos.z) * nn.normal.z;
    const hw = nn.width / 2;
    stayedOnRoad &&= Math.abs(bLat) <= hw + CONFIG.collision.radius;

    const dx = chaser.x - blocker.x;
    const dz = chaser.z - blocker.z;
    const forward = dx * nn.tangent.x + dz * nn.tangent.z;
    const cLat = bLat + dx * nn.normal.x + dz * nn.normal.z;
    const qualifies =
      forward < -0.5 &&
      forward > -CONFIG.ai.aggression.blockRangeU &&
      Math.abs(cLat - bLat) > CONFIG.ai.aggression.blockOvertakeLateralU;
    if (zoneAt === null && qualifies) zoneAt = t;
    if (
      zoneAt !== null &&
      coveredAt === null &&
      Math.abs(ai.lateralShift) >= 1.0 &&
      Math.sign(ai.lateralShift) === Math.sign(cLat - bLat)
    ) {
      coveredAt = t - zoneAt;
    }
  }

  return {
    covered: coveredAt !== null && coveredAt <= 1.0,
    coveredAtSec: coveredAt ?? Infinity,
    stayedOnRoad,
  };
}

describe('M12: blocking a scripted overtake', () => {
  const TRIALS = 10;
  for (const difficulty of ['easy', 'normal', 'hard'] as const) {
    it(`${difficulty}: covers an overtaking chaser on a steady curve`, () => {
      const trials = Array.from({ length: TRIALS }, (_, i) => runBlockTrial(difficulty, i + 1));
      const covered = trials.filter((t) => t.covered);
      console.info(
        `[m12/block] ${difficulty}: covered ${covered.length}/${TRIALS} within 1s ` +
          `(times ${trials.map((t) => (t.covered ? t.coveredAtSec.toFixed(2) : '-')).join(',')})`,
      );
      // The blocker never leaves the road to attack (M12 fairness).
      for (const t of trials) expect(t.stayedOnRoad).toBe(true);
      if (difficulty === 'easy') {
        // Easy mostly does not cover (engagement chance is 0.15/encounter).
        expect(covered.length).toBeLessThanOrEqual(4);
      } else {
        // Normal/Hard cover the overtaking side within 1 s (M12).
        expect(covered.length).toBeGreaterThanOrEqual(TRIALS - 1);
      }
    });
  }
});
