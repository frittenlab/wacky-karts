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

describe('rubber-band scale (PLAN.md §4.6)', () => {
  it('is neutral when the race is level', () => {
    expect(rubberBandScale(0)).toBeCloseTo(1, 10);
  });

  it('speeds the AI up when the player is ahead, and vice versa', () => {
    const band = CONFIG.ai.rubberBand;
    expect(rubberBandScale(CONFIG.ai.rubberBandRange)).toBeCloseTo(1 + band, 10);
    expect(rubberBandScale(-CONFIG.ai.rubberBandRange)).toBeCloseTo(1 - band, 10);
    expect(rubberBandScale(CONFIG.ai.rubberBandRange / 2)).toBeCloseTo(1 + band / 2, 10);
  });

  it('saturates at the configured band', () => {
    const band = CONFIG.ai.rubberBand;
    expect(rubberBandScale(10)).toBeCloseTo(1 + band, 10);
    expect(rubberBandScale(-10)).toBeCloseTo(1 - band, 10);
  });
});

describe('AIController', () => {
  it('waits out its start delay before applying throttle', () => {
    const track = makeTrack();
    const grid = track.spline.gridPosition(0, 1);
    const kart = new Kart({ id: 1, name: 'AI', color: 0x123456 });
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
    expect(throttleSeen).toBeGreaterThanOrEqual(CONFIG.ai.startDelaySec[0] - DT);
    expect(throttleSeen).toBeLessThan(CONFIG.ai.startDelaySec[1] + DT);
  });

  it('an 8-kart race with 7 AI finishes with everyone completing the laps', () => {
    const track = makeTrack();
    const totalSlots = 1 + CONFIG.ai.count;
    const karts: Kart[] = [new Kart({ id: 0, name: 'P0', color: 0xffffff })];
    for (let i = 0; i < CONFIG.ai.count; i++) {
      karts.push(new Kart({ id: i + 1, name: `AI${i}`, color: 0x111111 * (i + 1) }));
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
