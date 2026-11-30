import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { makeTerrainField } from '../src/track/terrain';
import { Spline } from '../src/track/spline';
import { testOval } from '../src/track/tracks/testOval';

/**
 * Heightmap terrain planner (PLAN.md §7 M15). The mesh half is rendering
 * and covered by the smoke tests; this covers the pure field: flat inside
 * the prop band (so no M8-M13 placement seam moves), hills beyond it,
 * the elevated-road cap, and determinism per track id.
 */

describe('makeTerrainField (M15)', () => {
  const spline = new Spline(testOval.points);

  it('returns null for deck tracks (no terrain to shape)', () => {
    expect(makeTerrainField('neon-skyway', 'neon', 'deck', [spline])).toBeNull();
  });

  it('is exactly flat within the flat radius of the centre line', () => {
    const field = makeTerrainField('meadow-loop', 'forest', 'ground', [spline])!;
    const t = CONFIG.terrain;
    // Sample around the oval at lateral offsets inside the flat band.
    for (const s of spline.samples) {
      for (const off of [-t.flatRadius, -10, 0, 10, t.flatRadius]) {
        const x = s.pos.x + s.normal.x * off;
        const z = s.pos.z + s.normal.z * off;
        expect(field.heightAt(x, z)).toBe(0);
      }
    }
  });

  it('rises into hills beyond the ramp and never exceeds the cap', () => {
    const field = makeTerrainField('meadow-loop', 'forest', 'ground', [spline])!;
    const t = CONFIG.terrain;
    const amplitude = t.amplitude.forest!;
    // Beyond the flat band + ramp the cap lifts to ~1.6x amplitude, so
    // some far sample must be a real hill but never above the cap.
    let sawHill = false;
    for (const s of spline.samples) {
      for (const off of [t.flatRadius + t.rampUnits + 80, t.flatRadius + t.rampUnits + 150]) {
        const x = s.pos.x + s.normal.x * off;
        const z = s.pos.z + s.normal.z * off;
        const h = field.heightAt(x, z);
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThanOrEqual(amplitude * 1.7 + 1);
        if (h > amplitude * 0.3) sawHill = true;
      }
    }
    expect(sawHill).toBe(true);
  });

  it('keeps terrain below a nearby elevated road', () => {
    // A raised oval: every sample 10 units up.
    const raised = new Spline(testOval.points.map((p) => ({ ...p, y: p.y + 10 })));
    const field = makeTerrainField('raised-test', 'forest', 'ground', [raised])!;
    const t = CONFIG.terrain;
    for (const s of raised.samples) {
      // Close in (far = 0): the cap is roadY - 3 + small change.
      const off = t.flatRadius + t.rampUnits * 0.5;
      const x = s.pos.x + s.normal.x * off;
      const z = s.pos.z + s.normal.z * off;
      expect(field.heightAt(x, z)).toBeLessThanOrEqual(10 - 3 + 1.5 + 1e-6);
    }
  });

  it('is deterministic per track id and differs between ids', () => {
    const a1 = makeTerrainField('meadow-loop', 'forest', 'ground', [spline])!;
    const a2 = makeTerrainField('meadow-loop', 'forest', 'ground', [spline])!;
    const b = makeTerrainField('dune-canyon', 'desert', 'ground', [spline])!;
    let same = 0;
    let diff = 0;
    for (let i = 0; i < 200; i++) {
      const x = (i / 200) * CONFIG.track.groundSize - CONFIG.track.groundSize / 2;
      const z = Math.sin(i) * 100;
      const h1 = a1.heightAt(x, z);
      if (h1 === a2.heightAt(x, z)) same++;
      if (Math.abs(h1 - b.heightAt(x, z)) > 1e-6) diff++;
    }
    expect(same).toBe(200);
    expect(diff).toBeGreaterThan(0);
  });

  it('distanceAt reports the nearest road edge, negative on the road', () => {
    const field = makeTerrainField('meadow-loop', 'forest', 'ground', [spline])!;
    const s = spline.samples[Math.floor(spline.samples.length / 2)]!;
    const onRoad = field.distanceAt(s.pos.x, s.pos.z);
    expect(onRoad.beyond).toBeLessThanOrEqual(0);
    const off = s.width / 2 + 5;
    const beside = field.distanceAt(s.pos.x + s.normal.x * off, s.pos.z + s.normal.z * off);
    expect(beside.beyond).toBeGreaterThan(0);
    expect(beside.beyond).toBeLessThanOrEqual(5 + 1e-6);
  });
});
