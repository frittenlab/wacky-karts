import { describe, expect, it } from 'vitest';
import { Spline, type SplineControlPoint } from '../src/track/spline';

/** Small oval: 8 points on an ellipse (rx=40, rz=25), width 12, flat. */
function makeOval(): Spline {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    points.push({ x: Math.cos(a) * 40, y: 0, z: Math.sin(a) * 25, width: 12 });
  }
  return new Spline(points, 16);
}

describe('Spline', () => {
  it('is a closed loop: t=0 and t~1 meet at the same point', () => {
    const spline = makeOval();
    const a = spline.getPointAt(0);
    const b = spline.getPointAt(0.999999);
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)).toBeLessThan(0.5);
  });

  it('has strictly monotonic cumulative arc lengths', () => {
    const spline = makeOval();
    for (let i = 1; i < spline.samples.length; i++) {
      expect(spline.samples[i]!.arc).toBeGreaterThan(spline.samples[i - 1]!.arc);
    }
  });

  it('has a plausible total length for the ellipse', () => {
    const spline = makeOval();
    // Rough perimeter bounds for rx=40, rz=25.
    expect(spline.totalLength).toBeGreaterThan(180);
    expect(spline.totalLength).toBeLessThan(240);
  });

  it('passes through (near) its control points', () => {
    const spline = makeOval();
    const p = spline.samples[0]!;
    // The first sample of segment 0 sits exactly on control point 0.
    expect(p.pos.x).toBeCloseTo(40, 3);
    // Any control point: nearest query should land within a sample spacing.
    const cp = { x: 0, z: 25 };
    const n = spline.nearest(cp.x, cp.z);
    expect(Math.sqrt(n.distSq)).toBeLessThan(2);
  });

  it('getPointAt round-trips arc length', () => {
    const spline = makeOval();
    const t = 0.37;
    const p = spline.getPointAt(t);
    expect(p.t).toBeCloseTo(t, 5);
    const q = spline.nearest(p.pos.x, p.pos.z);
    expect(q.t).toBeCloseTo(t, 2);
  });

  it('reports signed lateral offset from the centerline', () => {
    const spline = makeOval();
    const p = spline.getPointAt(0.25);
    // Step 3 units to the left of travel.
    const qx = p.pos.x + p.normal.x * 3;
    const qz = p.pos.z + p.normal.z * 3;
    const n = spline.nearest(qx, qz);
    expect(n.lateral).toBeGreaterThan(2);
    expect(n.lateral).toBeLessThan(4);
    // And to the right:
    const rx = p.pos.x - p.normal.x * 3;
    const rz = p.pos.z - p.normal.z * 3;
    expect(spline.nearest(rx, rz).lateral).toBeLessThan(-2);
  });

  it('nearest with a stale hint matches a full scan', () => {
    const spline = makeOval();
    const target = spline.getPointAt(0.75);
    // Hint points at the opposite side of the track -> window edge -> rescan.
    const hinted = spline.nearest(target.pos.x, target.pos.z, 0);
    const full = spline.nearest(target.pos.x, target.pos.z);
    expect(hinted.index).toBe(full.index);
    expect(hinted.t).toBeCloseTo(full.t, 8);
  });

  it('nearest with a fresh hint matches a full scan', () => {
    const spline = makeOval();
    const target = spline.getPointAt(0.5);
    const near = spline.nearest(target.pos.x, target.pos.z);
    const hinted = spline.nearest(target.pos.x, target.pos.z, near.index);
    expect(hinted.index).toBe(near.index);
  });

  it('tangents of adjacent samples point the same way', () => {
    const spline = makeOval();
    for (let i = 1; i < spline.samples.length; i++) {
      const a = spline.samples[i - 1]!.tangent;
      const b = spline.samples[i]!.tangent;
      expect(a.x * b.x + a.z * b.z).toBeGreaterThan(0.95);
    }
  });

  it('grid slots sit behind the start line, staggered', () => {
    const spline = makeOval();
    const slot0 = spline.gridPosition(0, 8);
    const slot1 = spline.gridPosition(1, 8);
    const slot7 = spline.gridPosition(7, 8);
    // All just below t=1 (behind the line), further back for higher slots.
    expect(slot0.t).toBeGreaterThan(0.9);
    expect(slot7.t).toBeLessThan(slot0.t);
    expect(slot7.t).toBeGreaterThan(0.8);
    // Headings follow the track direction.
    const p0 = spline.getPointAt(slot0.t);
    expect(Math.abs(slot0.heading - Math.atan2(p0.tangent.x, p0.tangent.z))).toBeLessThan(0.2);
    // Staggered left/right.
    const p1 = spline.getPointAt(slot1.t);
    const lat1 = (slot1.x - p1.pos.x) * p1.normal.x + (slot1.z - p1.pos.z) * p1.normal.z;
    expect(lat1).toBeLessThan(0);
  });

  it('rejects fewer than 3 control points', () => {
    expect(() => new Spline([{ x: 0, y: 0, z: 0, width: 10 }], 4)).toThrow();
  });
});
