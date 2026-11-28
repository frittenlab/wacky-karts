import type { Spline } from './spline';

/**
 * Track geometry metrics (M11 §4.4 tests), pure logic: sampled minimum
 * corner radius (drivability limit) and a normalized turning signature
 * (layout-difference check). Both derive from the same spline samples the
 * game drives on, so what they measure is what the karts experience.
 */

/** Sampled corner-radius statistics of a track. */
export interface CornerStats {
  /** Smallest sampled corner radius (u); Infinity on a perfect straight. */
  minRadiusU: number;
  /** Arc position t of the tightest sample. */
  minRadiusT: number;
}

/**
 * Minimum corner radius over consecutive spline samples: radius =
 * sample-spacing / heading change. Straight-ish samples (heading change
 * below 1e-4 rad) are skipped so motorway straights do not dilute the
 * minimum with float noise.
 */
export function cornerRadiusStats(spline: Spline): CornerStats {
  const samples = spline.samples;
  const n = samples.length;
  let minRadiusU = Infinity;
  let minRadiusT = 0;
  for (let i = 0; i < n; i++) {
    const a = samples[i]!;
    const b = samples[(i + 1) % n]!;
    const ds = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
    if (ds <= 0) continue;
    let dTheta = Math.atan2(b.tangent.x, b.tangent.z) - Math.atan2(a.tangent.x, a.tangent.z);
    while (dTheta > Math.PI) dTheta -= Math.PI * 2;
    while (dTheta < -Math.PI) dTheta += Math.PI * 2;
    const abs = Math.abs(dTheta);
    if (abs < 1e-4) continue;
    const radius = ds / abs;
    if (radius < minRadiusU) {
      minRadiusU = radius;
      minRadiusT = a.t;
    }
  }
  return { minRadiusU, minRadiusT };
}

/**
 * Normalized turning signature (M11 layout-difference test): total absolute
 * heading change per bucket of arc position, normalized to sum 1. Two
 * layouts with the same shape produce the same signature regardless of
 * overall length or rotation; different layouts (figure-8 vs winding
 * canyon vs spiral) land far apart in L2.
 */
export function shapeSignature(spline: Spline, buckets = 64): number[] {
  const samples = spline.samples;
  const n = samples.length;
  const sig = new Array<number>(buckets).fill(0);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = samples[i]!;
    const b = samples[(i + 1) % n]!;
    let dTheta = Math.atan2(b.tangent.x, b.tangent.z) - Math.atan2(a.tangent.x, a.tangent.z);
    while (dTheta > Math.PI) dTheta -= Math.PI * 2;
    while (dTheta < -Math.PI) dTheta += Math.PI * 2;
    const abs = Math.abs(dTheta);
    total += abs;
    const bucket = Math.min(buckets - 1, Math.floor(a.t * buckets));
    sig[bucket]! += abs;
  }
  if (total > 0) {
    for (let i = 0; i < buckets; i++) sig[i] = sig[i]! / total;
  }
  return sig;
}

/** L2 distance between two equal-length signatures. */
export function signatureDistance(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error('signatureDistance: length mismatch');
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - b[i]!;
    sum += d * d;
  }
  return Math.sqrt(sum);
}
