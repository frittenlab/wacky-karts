import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { AIController } from '../src/kart/AIController';
import { Kart } from '../src/kart/Kart';
import { CHARACTERS, KART_BODIES, characterStats, type ResolvedStats } from '../src/kart/roster';
import { RaceSim } from '../src/race/RaceSim';
import { buildTrackLayout } from '../src/track/layout';
import type { TrackDef } from '../src/track/TrackDef';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M14 balance test (PLAN.md M14): in a simulated time trial on each
 * track, the lap-time spread between the best and worst character+kart
 * combination stays within the ~5% limit. Every combination is driven
 * by the same clean-line autopilot (fixed reference speed scale) from
 * the same seed, so only the stats differ. Two passes (M17 M-15):
 * without drift (pure top speed / acceleration / handling) and with
 * drift (mini-turbo charge and drift-stat differences exercised).
 */

const DT = 1 / CONFIG.tickRateHz;
/** Same seed for every combination: identical racing line and launch. */
const SEED = 1414;
/** Lap-time spread bound (fraction of the fastest combination). */
const MAX_SPREAD = 0.05;

/**
 * One headless lap: kart on grid slot 0, autopilot, no items, through
 * the shared RaceSim (M17 I-2) - the same tick the shipped game runs.
 */
function timeTrial(def: TrackDef, stats: ResolvedStats, drift: boolean): number {
  const layout = buildTrackLayout(def);
  const kart = new Kart({ id: 0, name: 'trial', stats });
  const grid = layout.spline.gridPosition(0, 1);
  kart.resetTo(grid.x, grid.y, grid.z, grid.heading, layout.spline.nearest(grid.x, grid.z).index);
  // One standing-start lap, exactly like the pre-M17 trial: laps defaults
  // to the track's own 3, which would measure flying laps instead.
  const sim = new RaceSim(def, [kart], { items: false, layout, laps: 1 });
  sim.race.phase = 'racing'; // skip the countdown: pure lap time
  const rng = new Rng(SEED);
  const progress = (): number => sim.race.stateOf(kart).tracker.progress;
  const ai = new AIController({
    kart,
    track: sim.track,
    rng,
    difficulty: 'normal',
    playerProgress: progress,
    ownProgress: progress,
    hazards: () => sim.hazards.avoidanceInfo(),
    sandZones: () => sim.hazards.sandAvoidance(),
    rivals: () => [],
    ramClaims: new Map(),
    autopilot: { drift, items: false },
  });

  // Worst-case budget: a lap at 12 u/s plus 30 s of margin.
  const maxTicks = (layout.spline.totalLength / 12 + 30) * CONFIG.tickRateHz;
  let ticks = 0;
  while (sim.race.stateOf(kart).finishTime === null && ticks < maxTicks) {
    sim.step(DT, [kart], [ai.update(DT)]);
    ticks++;
  }
  const state = sim.race.stateOf(kart);
  const lap = state.bestLap ?? state.finishTime;
  if (lap === null) throw new Error(`time trial did not finish on ${def.id} (ticks: ${ticks})`);
  return lap;
}

describe('M14 balance: lap-time spread across all 32 combinations', () => {
  for (const def of TRACKS) {
    // 64 headless time trials per track (two passes): ~50 s worst case.
    it(
      `keeps the spread within ${MAX_SPREAD * 100}% on ${def.id} (clean and drift passes)`,
      { timeout: simTimeout(240_000) },
      () => {
        for (const drift of [false, true]) {
          const laps: { combo: string; lap: number }[] = [];
          for (const character of CHARACTERS) {
            for (const body of KART_BODIES) {
              laps.push({
                combo: `${character.name}+${body.name}`,
                lap: timeTrial(def, characterStats(character, body.id), drift),
              });
            }
          }
          laps.sort((a, b) => a.lap - b.lap);
          const best = laps[0]!;
          const worst = laps[laps.length - 1]!;
          const spread = (worst.lap - best.lap) / best.lap;
          // Diagnostics (visible with --silent=false): the full ranking.
          console.info(
            `[m14-balance] ${def.id}${drift ? '/drift' : '/clean'}: ` +
              `best ${best.combo} ${best.lap.toFixed(2)}s, ` +
              `worst ${worst.combo} ${worst.lap.toFixed(2)}s, spread ${(spread * 100).toFixed(2)}%`,
          );
          console.info(
            `[m14-balance] ${def.id}${drift ? '/drift' : '/clean'} ranking: ` +
              laps.map((l) => `${l.combo} ${l.lap.toFixed(2)}`).join(' | '),
          );
          expect(spread, `${def.id} drift=${drift}`).toBeLessThanOrEqual(MAX_SPREAD);
        }
      },
    );
  }
});
