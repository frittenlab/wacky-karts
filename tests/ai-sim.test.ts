import { describe, expect, it } from 'vitest';
import { simTimeout } from './simTimeout';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { AIController, type AiDifficulty } from '../src/kart/AIController';
import { Kart } from '../src/kart/Kart';
import { ItemSystem } from '../src/items/ItemSystem';
import { Race } from '../src/race/Race';
import type { TrackDef } from '../src/track/TrackDef';
import { Spline } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { TRACKS } from '../src/track/tracks/index';

/**
 * AI field simulation (PLAN.md §7 M8 tuning). Runs full all-AI races
 * headlessly - same wiring as Game.raceTick (controllers -> race ->
 * items) - and checks that every track is completable on every
 * difficulty and that the difficulty presets actually separate the
 * field. Also prints the tuning table (lap times, finish spread, falls,
 * item hits) that informed the M8 config tuning.
 */

const DT = 1 / CONFIG.tickRateHz;

interface SimSummary {
  /** Finish time per kart id (s since GO), null = did not finish. */
  finishTimes: (number | null)[];
  /** Best lap per kart id (s), null = never completed a lap. */
  bestLaps: (number | null)[];
  /** Times each kart span out (item hits). */
  spinOuts: number[];
  /** Times each kart fell off and respawned. */
  falls: number[];
  /** Aggressive ram connections in the race, all AI summed (M12). */
  rams: number;
  /** Race time of the first ram (s since race start; M12 fairness). */
  firstRamAt: number | null;
}

function simulate(def: TrackDef, difficulty: AiDifficulty, seed: number): SimSummary {
  const spline = new Spline(def.points);
  const track = new SplineTrackQuery(def, spline);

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
  const ramClaims = new Map<number, { by: number; at: number }>();
  const rivals = (): readonly Kart[] => karts;
  const controllers = karts.map(
    (kart) =>
      new AIController({
        kart,
        track,
        rng,
        difficulty,
        // All-AI field: the rubber band references the pole sitter.
        playerProgress: () => race.stateOf(karts[0]!).tracker.progress,
        ownProgress: () => race.stateOf(kart).tracker.progress,
        rivals,
        ramClaims,
      }),
  );
  const items = new ItemSystem(def.itemBoxRows, spline, new Rng(seed + 1));

  const spinOuts = new Array(karts.length).fill(0);
  const falls = new Array(karts.length).fill(0);
  const wasSpinning = new Array(karts.length).fill(false);
  // Generous simulated time before the race is "stuck": laps at a
  // worst-case 20 u/s plus a minute of grid and recovery margin. Lap
  // length varies 1.5k-2.3k with the M11 rebuild, so a flat cap would
  // DNF the longer tracks on easy.
  const maxRaceSec = def.laps * (spline.totalLength / 20) + 60;
  let ticks = 0;
  while (race.phase !== 'finished' && ticks < maxRaceSec * CONFIG.tickRateHz) {
    const inputs = controllers.map((c) => c.update(DT));
    race.update(DT, karts, inputs, track);
    const positions = new Map(race.standings(karts).map((row) => [row.kart.id, row.position]));
    items.update(DT, karts, inputs, track, positions);
    karts.forEach((kart, i) => {
      if (kart.spinning && !wasSpinning[i]) spinOuts[i]++;
      wasSpinning[i] = kart.spinning;
      if (kart.justRespawned) falls[i]++;
    });
    ticks++;
  }

  return {
    finishTimes: karts.map((k) => race.stateOf(k).finishTime),
    bestLaps: karts.map((k) => race.stateOf(k).bestLap),
    spinOuts,
    falls,
    rams: controllers.reduce((sum, c) => sum + c.rams, 0),
    firstRamAt: controllers.flatMap((c) => c.ramLog).sort((a, b) => a - b)[0] ?? null,
  };
}

/** Leader finish time (s), or null if nobody finished. */
function leaderTime(s: SimSummary): number | null {
  const times = s.finishTimes.filter((t): t is number => t !== null);
  return times.length ? Math.min(...times) : null;
}

function formatSummary(s: SimSummary): string {
  const done = s.finishTimes.filter((t): t is number => t !== null);
  const last = done.length ? Math.max(...done) : NaN;
  const laps = s.bestLaps.filter((l): l is number => l !== null);
  const bestLap = laps.length ? Math.min(...laps) : NaN;
  return (
    `finish ${leaderTime(s)?.toFixed(1) ?? 'DNF'}..${last.toFixed(1)}s ` +
    `bestLap ${bestLap.toFixed(1)}s ` +
    `spins ${s.spinOuts.reduce((a, b) => a + b, 0)} ` +
    `falls ${s.falls.reduce((a, b) => a + b, 0)} ` +
    `rams ${s.rams}`
  );
}

describe('AI field simulation (M8 tuning)', () => {
  const DIFFICULTIES: AiDifficulty[] = ['easy', 'normal', 'hard'];

  for (const def of TRACKS) {
    it(
      `${def.name}: completes on every difficulty with a difficulty spread`,
      { timeout: simTimeout(240_000) },
      () => {
        const seed = 0x5eed + def.id.length;
        const summaries = DIFFICULTIES.map((d) => simulate(def, d, seed));
        summaries.forEach((s, i) => {
          console.info(`[ai-sim] ${def.id}/${DIFFICULTIES[i]}: ${formatSummary(s)}`);
        });

        // Every kart finishes on every difficulty: the AI never gets stuck,
        // falls are survivable, items do not soft-lock anyone.
        summaries.forEach((s, i) => {
          s.finishTimes.forEach((t, kart) => {
            expect(t, `${def.id}/${DIFFICULTIES[i]} kart ${kart} finished`).not.toBeNull();
          });
        });

        // Difficulty presets separate the field: hard leaders finish clearly
        // ahead of easy leaders (>= 2%), normal sits in between.
        const [easy, normal, hard] = summaries.map(leaderTime);
        expect(easy).not.toBeNull();
        expect(normal).not.toBeNull();
        expect(hard).not.toBeNull();
        expect(hard!).toBeLessThan(normal! * 0.995);
        expect(normal!).toBeLessThan(easy! * 0.995);
        expect(hard!).toBeLessThan(easy! * 0.98);
      },
    );
  }
});
