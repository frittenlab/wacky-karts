import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { AIController } from '../src/kart/AIController';
import { Kart } from '../src/kart/Kart';
import { CHARACTERS, KART_BODIES, characterStats, type ResolvedStats } from '../src/kart/roster';
import { Race } from '../src/race/Race';
import { gantryObstacles, planGantry } from '../src/track/gantry';
import { HazardSystem } from '../src/track/hazards';
import { planSolids } from '../src/track/solids';
import type { TrackDef } from '../src/track/TrackDef';
import { Spline } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M14 balance test (PLAN.md M14): in a simulated time trial on each
 * track, the lap-time spread between the best and worst character+kart
 * combination stays within the ~5% limit. Every combination is driven
 * by the same clean-line autopilot (no drift, no items, fixed 1.0
 * speed scale) from the same seed, so only the stats differ.
 */

const DT = 1 / CONFIG.tickRateHz;
/** Same seed for every combination: identical racing line and launch. */
const SEED = 1414;
/** Lap-time spread bound (fraction of the fastest combination). */
const MAX_SPREAD = 0.05;

/**
 * One headless lap: kart on grid slot 0, autopilot, no items, hazards
 * active (same wiring as Game.raceTick minus rendering/audio).
 */
function timeTrial(def: TrackDef, stats: ResolvedStats): number {
  const spline = new Spline(def.points);
  const track = new SplineTrackQuery(def, spline);
  const hazards = new HazardSystem(
    def,
    spline,
    gantryObstacles(planGantry(def, spline)),
    planSolids(def, spline),
  );

  const kart = new Kart({ id: 0, name: 'trial', stats });
  const grid = spline.gridPosition(0, 1);
  kart.resetTo(grid.x, grid.y, grid.z, grid.heading, spline.nearest(grid.x, grid.z).index);

  const race = new Race([kart], 1, [spline.nearest(kart.x, kart.z).t]);
  race.phase = 'racing'; // skip the countdown: pure lap time
  const rng = new Rng(SEED);
  const progress = (): number => race.stateOf(kart).tracker.progress;
  const ai = new AIController({
    kart,
    track,
    rng,
    difficulty: 'normal',
    playerProgress: progress,
    ownProgress: progress,
    hazards: () => hazards.avoidanceInfo(),
    sandZones: () => hazards.sandAvoidance(),
    rivals: () => [],
    ramClaims: new Map(),
    autopilot: { drift: false, items: false },
  });

  // Worst-case budget: a lap at 12 u/s plus 30 s of margin.
  const maxTicks = (spline.totalLength / 12 + 30) * CONFIG.tickRateHz;
  let ticks = 0;
  while (race.stateOf(kart).finishTime === null && ticks < maxTicks) {
    const input = ai.update(DT);
    race.update(DT, [kart], [input], track);
    hazards.update(DT, [kart], track);
    ticks++;
  }
  const state = race.stateOf(kart);
  const lap = state.bestLap ?? state.finishTime;
  if (lap === null) throw new Error(`time trial did not finish on ${def.id} (ticks: ${ticks})`);
  return lap;
}

describe('M14 balance: lap-time spread across all 32 combinations', () => {
  for (const def of TRACKS) {
    // 32 headless time trials per track: ~25 s worst case.
    it(
      `keeps the spread within ${MAX_SPREAD * 100}% on ${def.id}`,
      { timeout: simTimeout(120_000) },
      () => {
        const laps: { combo: string; lap: number }[] = [];
        for (const character of CHARACTERS) {
          for (const body of KART_BODIES) {
            laps.push({
              combo: `${character.name}+${body.name}`,
              lap: timeTrial(def, characterStats(character, body.id)),
            });
          }
        }
        laps.sort((a, b) => a.lap - b.lap);
        const best = laps[0]!;
        const worst = laps[laps.length - 1]!;
        const spread = (worst.lap - best.lap) / best.lap;
        // Diagnostics (visible with --silent=false): the full ranking.
        console.info(
          `[m14-balance] ${def.id}: best ${best.combo} ${best.lap.toFixed(2)}s, ` +
            `worst ${worst.combo} ${worst.lap.toFixed(2)}s, spread ${(spread * 100).toFixed(2)}%`,
        );
        console.info(
          `[m14-balance] ${def.id} ranking: ` +
            laps.map((l) => `${l.combo} ${l.lap.toFixed(2)}`).join(' | '),
        );
        expect(spread).toBeLessThanOrEqual(MAX_SPREAD);
      },
    );
  }
});
