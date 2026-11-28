import { describe, expect, it } from 'vitest';
import { Kart } from '../src/kart/Kart';
import { AIController } from '../src/kart/AIController';
import { LapTracker } from '../src/race/lapTracker';
import { Spline } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { TRACKS } from '../src/track/tracks/index';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';

/**
 * Sanity of the three M6 tracks (PLAN.md §4.4): the spline must be well
 * formed, every feature must sit on the road, and - the strongest check -
 * an AI kart must be able to drive complete laps without getting stuck.
 */

describe('M6 tracks (PLAN.md §4.4)', () => {
  it('have unique ids and valid metadata', () => {
    const ids = TRACKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const track of TRACKS) {
      expect(track.name.length).toBeGreaterThan(0);
      expect(track.laps).toBeGreaterThan(0);
      expect(track.offroadSpeedFactor).toBeGreaterThan(0);
      expect(track.offroadSpeedFactor).toBeLessThan(1);
    }
  });

  for (const def of TRACKS) {
    describe(def.name, () => {
      const spline = new Spline(def.points, 16);
      const query = new SplineTrackQuery(def, spline);

      it('builds a spline of sane size with positive widths', () => {
        expect(spline.totalLength).toBeGreaterThan(200);
        // M11 rebuild: the three circuits run 1.5k-2.3k per lap (§4.4).
        expect(spline.totalLength).toBeLessThan(2600);
        for (const s of spline.samples) {
          expect(Number.isFinite(s.pos.x)).toBe(true);
          expect(Number.isFinite(s.pos.y)).toBe(true);
          expect(Number.isFinite(s.pos.z)).toBe(true);
          expect(s.width).toBeGreaterThanOrEqual(8);
        }
        // The road never folds back onto itself: samples at least 25 u
        // apart in ARC distance stay clear of each other by more than
        // half the combined road width plus a 2 u margin - the M11
        // self-clearance rule - unless the track legitimately bridges
        // over itself (banked spirals and skyway crossings clear each
        // other vertically). Arc distance must be measured directly:
        // samples are uniform in segment parameter, not arc length, so
        // index gaps mean different things on 8 u hairpin segments and
        // 55 u straights (M11 lesson).
        for (let i = 0; i < spline.samples.length; i++) {
          for (let j = i + 1; j < spline.samples.length; j++) {
            const a = spline.samples[i]!;
            const b = spline.samples[j]!;
            const dt = Math.abs(a.t - b.t);
            if (Math.min(dt, 1 - dt) * spline.totalLength < 25) continue;
            if (Math.abs(a.pos.y - b.pos.y) >= CONFIG.bridge.minClearanceU) continue;
            const minClear = (a.width + b.width) / 4 + 2;
            expect(
              Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z),
              `samples ${i}/${j}`,
            ).toBeGreaterThan(minClear);
          }
        }
      });

      it('places item rows, pads and ramps on the road', () => {
        const all = [
          ...def.itemBoxRows.map((r) => r.t),
          ...def.boostPads.map((p) => p.t),
          ...def.jumpRamps.map((r) => r.t),
        ];
        for (const t of all) {
          expect(t).toBeGreaterThanOrEqual(0);
          expect(t).toBeLessThan(1);
          const p = spline.getPointAt(t);
          expect(Number.isFinite(p.pos.y)).toBe(true);
        }
        for (const row of def.itemBoxRows) {
          expect(row.count).toBeGreaterThan(0);
          expect(row.count).toBeLessThanOrEqual(8);
        }
      });

      it('keeps no-wall ranges valid and free of pads/ramps', () => {
        for (const range of def.noWallRanges) {
          expect(range.from).toBeGreaterThanOrEqual(0);
          expect(range.from).toBeLessThan(1);
          expect(range.to).toBeGreaterThan(0);
          // A wrapping range must actually wrap a meaningful chunk.
          const span = range.to > range.from ? range.to - range.from : range.to + 1 - range.from;
          expect(span).toBeGreaterThan(0.02);
          expect(span).toBeLessThan(0.9);
        }
        // Pads and ramps are useless where karts fall off.
        for (const p of def.boostPads) {
          expect(query.wallAt(p.t)).toBe(true);
        }
        for (const r of def.jumpRamps) {
          expect(query.wallAt(r.t)).toBe(true);
        }
      });

      it('an AI kart completes laps without getting stuck', () => {
        const kart = new Kart({ id: 0, name: 'ai-test' });
        const start = spline.gridPosition(0, 8);
        kart.resetTo(start.x, start.y, start.z, start.heading);

        const tracker = new LapTracker(99, CONFIG.race.checkpointCount, start.t);
        const ai = new AIController({
          kart,
          track: query,
          rng: new Rng(1234),
          difficulty: 'normal',
          playerProgress: () => tracker.progress,
          ownProgress: () => tracker.progress,
        });

        const dt = 1 / CONFIG.tickRateHz;
        let ticks = 0;
        // Two laps at a worst-case 20 u/s plus recovery margin; lap
        // lengths span 1.5k-2.3k after the M11 rebuild (§4.4).
        const budgetSec = Math.ceil((2 * spline.totalLength) / 20) + 30;
        while (tracker.progress < 2 && ticks < budgetSec * CONFIG.tickRateHz) {
          kart.update(dt, ai.update(dt), query);
          tracker.update(query.nearest(kart.x, kart.z).t);
          ticks++;
        }

        expect(tracker.progress).toBeGreaterThanOrEqual(2);
      });
    });
  }
});
