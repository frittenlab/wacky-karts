import { describe, expect, it } from 'vitest';
import { Kart, type TrackQuery } from '../src/kart/Kart';
import { AIController, rubberBandScale } from '../src/kart/AIController';
import { Race } from '../src/race/Race';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { Rng } from '../src/core/rng';
import { CONFIG } from '../src/config';

/** Small oval track (rx=40, rz=25, width 12, flat). */
function makeTrack(): TrackQuery & { spline: Spline } {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    points.push({ x: Math.cos(a) * 40, y: 0, z: Math.sin(a) * 25, width: 12 });
  }
  const spline = new Spline(points, 16);
  const query = new SplineTrackQuery({ offroadSpeedFactor: 0.5 }, spline);
  return Object.assign(query, { spline });
}

const DT = 1 / CONFIG.tickRateHz;

describe('rubber-band scale (PLAN.md §4.6, M12 per difficulty)', () => {
  const easy = CONFIG.ai.difficulties.easy;
  const normal = CONFIG.ai.difficulties.normal;
  const hard = CONFIG.ai.difficulties.hard;

  it('is neutral when the race is level', () => {
    expect(rubberBandScale(0, normal)).toBeCloseTo(1, 10);
  });

  it('normal is symmetric: boosts chasers and slows leaders alike', () => {
    expect(rubberBandScale(CONFIG.ai.rubberBandRange, normal)).toBeCloseTo(
      1 + normal.rubberBandBehind,
      10,
    );
    expect(rubberBandScale(-CONFIG.ai.rubberBandRange, normal)).toBeCloseTo(
      1 - normal.rubberBandAhead,
      10,
    );
  });

  it('easy only slows leading AI and never boosts the chasers', () => {
    expect(easy.rubberBandBehind).toBe(0);
    expect(rubberBandScale(10, easy)).toBeCloseTo(1, 10);
    expect(rubberBandScale(-10, easy)).toBeCloseTo(1 - easy.rubberBandAhead, 10);
  });

  it('hard boosts chasers by up to +12% and never slows the leader', () => {
    expect(hard.rubberBandAhead).toBe(0);
    expect(rubberBandScale(10, hard)).toBeCloseTo(1 + hard.rubberBandBehind, 10);
    expect(hard.rubberBandBehind).toBeLessThanOrEqual(0.12);
    expect(rubberBandScale(-10, hard)).toBeCloseTo(1, 10);
  });

  it('saturates at the configured band', () => {
    expect(rubberBandScale(10, normal)).toBeCloseTo(1 + normal.rubberBandBehind, 10);
    expect(rubberBandScale(-10, normal)).toBeCloseTo(1 - normal.rubberBandAhead, 10);
  });
});

describe('AIController', () => {
  it('waits out its start delay before applying throttle', () => {
    const track = makeTrack();
    const grid = track.spline.gridPosition(0, 1);
    const kart = new Kart({ id: 1, name: 'AI' });
    kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
    const ai = new AIController({
      kart,
      track,
      rng: new Rng(1),
      playerProgress: () => 0,
      ownProgress: () => 0,
    });

    let waited = 0;
    let throttleSeen = 0;
    while (waited < 4) {
      const input = ai.update(DT);
      if (input.throttle > 0) {
        throttleSeen = waited;
        break;
      }
      waited += DT;
    }
    const delaySec = CONFIG.ai.difficulties[CONFIG.ai.defaultDifficulty].startDelaySec;
    expect(throttleSeen).toBeGreaterThanOrEqual(delaySec[0] - DT);
    expect(throttleSeen).toBeLessThan(delaySec[1] + DT);
  });

  it('an 8-kart race with 7 AI finishes with everyone completing the laps', () => {
    const track = makeTrack();
    const totalSlots = 1 + CONFIG.ai.count;
    const karts: Kart[] = [new Kart({ id: 0, name: 'P0' })];
    for (let i = 0; i < CONFIG.ai.count; i++) {
      karts.push(new Kart({ id: i + 1, name: `AI${i}` }));
    }
    const gridT: number[] = [];
    for (let slot = 0; slot < totalSlots; slot++) {
      const kart = karts[slot]!;
      const grid = track.spline.gridPosition(slot, totalSlots);
      kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
      gridT.push(track.spline.nearest(kart.x, kart.z).t);
    }

    const race = new Race(karts, 1, gridT);
    const rng = new Rng(42);
    const progressOf = (kart: Kart): number => race.stateOf(kart).tracker.progress;
    const controllers = karts.map(
      (kart) =>
        new AIController({
          kart,
          track,
          rng,
          playerProgress: () => progressOf(karts[0]!),
          ownProgress: () => progressOf(kart),
        }),
    );

    // Generous budget: countdown 3 s + start delays + 1 lap each.
    const maxTicks = Math.ceil(90 / DT);
    let ticks = 0;
    while (race.phase !== 'finished' && ticks < maxTicks) {
      const inputs = controllers.map((c) => c.update(DT));
      race.update(DT, karts, inputs, track);
      ticks++;
    }

    expect(race.phase).toBe('finished');
    for (const kart of karts) {
      const state = race.stateOf(kart);
      expect(state.tracker.finished).toBe(true);
      expect(state.finishTime).not.toBeNull();
      expect(state.finishTime!).toBeLessThan(90);
    }
    // Everyone made real progress: the field is spread, not clumped.
    const standings = race.standings(karts);
    expect(standings).toHaveLength(totalSlots);
    expect(new Set(standings.map((s) => s.position)).size).toBe(totalSlots);
  });
});
