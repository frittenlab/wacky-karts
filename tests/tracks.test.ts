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
        expect(spline.totalLength).toBeLessThan(1000);
        for (const s of spline.samples) {
          expect(Number.isFinite(s.pos.x)).toBe(true);
          expect(Number.isFinite(s.pos.y)).toBe(true);
          expect(Number.isFinite(s.pos.z)).toBe(true);
          expect(s.width).toBeGreaterThanOrEqual(8);
        }
        // The road never folds back onto itself: non-adjacent samples
        // (arc distance >= 25 u) stay clear of each other.
        const step = Math.max(2, Math.ceil(25 / (spline.totalLength / spline.samples.length)));
        for (let i = 0; i < spline.samples.length; i++) {
          for (let j = i + step; j < spline.samples.length; j++) {
            // Skip pairs adjacent through the loop seam as well.
            if (spline.samples.length - (j - i) < step) continue;
            const a = spline.samples[i]!.pos;
            const b = spline.samples[j]!.pos;
            expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(10);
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
        // 120 simulated seconds is ample for 2 laps on the longest track.
        while (tracker.progress < 2 && ticks < 120 * CONFIG.tickRateHz) {
          kart.update(dt, ai.update(dt), query);
          tracker.update(query.nearest(kart.x, kart.z).t);
          ticks++;
        }

        expect(tracker.progress).toBeGreaterThanOrEqual(2);
      });
    });
  }
});
