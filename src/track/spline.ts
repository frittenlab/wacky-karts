import { CONFIG } from '../config';

/** Minimal 3D vector type for logic that must not depend on three.js. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** A control point of the track spline, with road width at that point. */
export interface SplineControlPoint extends Vec3 {
  /** Full road width at this point (u). */
  width: number;
}

export interface SplineSample {
  /** Normalized arc position [0,1). */
  t: number;
  /** Cumulative arc length from the first sample (u). */
  arc: number;
  pos: Vec3;
  /** Unit tangent along the direction of travel. */
  tangent: Vec3;
  /** Unit horizontal normal, pointing left of the direction of travel. */
  normal: Vec3;
  /** Road width at this sample (u). */
  width: number;
}

export interface NearestPoint {
  index: number;
  t: number;
  pos: Vec3;
  tangent: Vec3;
  normal: Vec3;
  width: number;
  /** Signed lateral offset from the centerline; positive = left of travel. */
  lateral: number;
  /** Squared XZ distance from the query point to the sample. */
  distSq: number;
}

/** A point on the spline at an exact arc position (M9 respawn planning). */
export interface TrackPoint {
  t: number;
  pos: Vec3;
  tangent: Vec3;
  width: number;
}

/** Uniform Catmull-Rom scalar evaluation for s in [0,1]. */
function catmullRom(p0: number, p1: number, p2: number, p3: number, s: number): number {
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * s +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * s2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * s3)
  );
}

function catmullRomDeriv(p0: number, p1: number, p2: number, p3: number, s: number): number {
  const s2 = s * s;
  return (
    0.5 *
    (-p0 + p2 + 2 * (2 * p0 - 5 * p1 + 4 * p2 - p3) * s + 3 * (-p0 + 3 * p1 - 3 * p2 + p3) * s2)
  );
}

/** x mod 1, always in [0,1). */
function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}

/** Signed shortest circular distance from a to b, in (-0.5, 0.5]. */
function circularDelta(a: number, b: number): number {
  const d = mod1(b - a);
  return d > 0.5 ? d - 1 : d;
}

/**
 * Closed Catmull-Rom spline with arc-length parameterization and XZ
 * nearest-point queries. Pure logic: no three.js, no WebGL (PLAN.md §8).
 */
export class Spline {
  readonly samples: readonly SplineSample[];
  readonly totalLength: number;
  readonly controlPointCount: number;

  constructor(
    points: readonly SplineControlPoint[],
    samplesPerSegment: number = CONFIG.track.samplesPerSegment,
  ) {
    const n = points.length;
    if (n < 3) throw new Error('Spline needs at least 3 control points');
    this.controlPointCount = n;

    const cp = (i: number): SplineControlPoint => {
      const p = points[((i % n) + n) % n];
      if (!p) throw new Error('Spline: control point lookup failed');
      return p;
    };

    const samples: SplineSample[] = [];
    let arc = 0;
    let prev: Vec3 | undefined;

    for (let i = 0; i < n; i++) {
      const p0 = cp(i - 1);
      const p1 = cp(i);
      const p2 = cp(i + 1);
      const p3 = cp(i + 2);
      for (let j = 0; j < samplesPerSegment; j++) {
        const s = j / samplesPerSegment;
        const pos = {
          x: catmullRom(p0.x, p1.x, p2.x, p3.x, s),
          y: catmullRom(p0.y, p1.y, p2.y, p3.y, s),
          z: catmullRom(p0.z, p1.z, p2.z, p3.z, s),
        };
        let tx = catmullRomDeriv(p0.x, p1.x, p2.x, p3.x, s);
        let ty = catmullRomDeriv(p0.y, p1.y, p2.y, p3.y, s);
        let tz = catmullRomDeriv(p0.z, p1.z, p2.z, p3.z, s);
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl;
        ty /= tl;
        tz /= tl;
        // left = up x tangent
        const normal = { x: tz, y: 0, z: -tx };
        if (prev) arc += Math.hypot(pos.x - prev.x, pos.y - prev.y, pos.z - prev.z);
        prev = pos;
        samples.push({
          t: 0, // filled once the total length is known
          arc,
          pos,
          tangent: { x: tx, y: ty, z: tz },
          normal,
          width: catmullRom(p0.width, p1.width, p2.width, p3.width, s),
        });
      }
    }
    // Close the loop.
    const first = samples[0]!;
    if (prev) arc += Math.hypot(first.pos.x - prev.x, first.pos.y - prev.y, first.pos.z - prev.z);
    this.totalLength = arc;
    for (const s of samples) s.t = s.arc / arc;
    this.samples = samples;
  }

  /** Interpolated point at normalized arc position t in [0,1). */
  getPointAt(t: number): SplineSample {
    const wrapped = (((t % 1) + 1) % 1) * this.totalLength;
    // Binary search for the first sample with arc > target.
    let lo = 0;
    let hi = this.samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid]!.arc <= wrapped) lo = mid + 1;
      else hi = mid;
    }
    const i1 = lo;
    const i0 = (i1 - 1 + this.samples.length) % this.samples.length;
    const s0 = this.samples[i0]!;
    const s1 = this.samples[i1]!;
    const span = i1 > i0 ? s1.arc - s0.arc : this.totalLength - s0.arc;
    const f = span > 0 ? (wrapped - s0.arc) / span : 0;

    const tangent = {
      x: s0.tangent.x + (s1.tangent.x - s0.tangent.x) * f,
      y: s0.tangent.y + (s1.tangent.y - s0.tangent.y) * f,
      z: s0.tangent.z + (s1.tangent.z - s0.tangent.z) * f,
    };
    const tl = Math.hypot(tangent.x, tangent.y, tangent.z) || 1;

    return {
      t: wrapped / this.totalLength,
      arc: wrapped,
      pos: {
        x: s0.pos.x + (s1.pos.x - s0.pos.x) * f,
        y: s0.pos.y + (s1.pos.y - s0.pos.y) * f,
        z: s0.pos.z + (s1.pos.z - s0.pos.z) * f,
      },
      tangent: { x: tangent.x / tl, y: tangent.y / tl, z: tangent.z / tl },
      normal: {
        x: s0.normal.x + (s1.normal.x - s0.normal.x) * f,
        y: 0,
        z: s0.normal.z + (s1.normal.z - s0.normal.z) * f,
      },
      width: s0.width + (s1.width - s0.width) * f,
    };
  }

  /**
   * Nearest sample to an XZ query point (plus an optional query height,
   * making the search 3D - M9). With a hint, the search is
   * _continuity-weighted_: a candidate's cost is its 3D distance plus
   * `nearestContinuityWeight` per arc-unit back to the hint, so a kart
   * running in the runoff of a hairpin can never be re-associated with the
   * opposite leg of the same hairpin - not even when that leg is nearer
   * (M9 root cause #1). A hint whose window contains nothing within
   * `nearestStaleRadiusU` of the query is treated as garbage (the kart was
   * teleported) and a plain global scan runs instead.
   */
  nearest(x: number, z: number, hint?: number, y?: number): NearestPoint {
    const n = this.samples.length;
    const window = CONFIG.track.nearestWindow;
    let bestIndex = -1;
    let bestDistSq = Infinity;

    const distSqTo = (s: (typeof this.samples)[number]): number => {
      const dx = x - s.pos.x;
      const dy = (y ?? s.pos.y) - s.pos.y;
      const dz = z - s.pos.z;
      return dx * dx + dy * dy + dz * dz;
    };

    const scanRange = (from: number, to: number, wrap: boolean): void => {
      // Scans k in [from, to]; if wrap, indices are taken modulo n.
      for (let k = from; k <= to; k++) {
        const s = this.samples[wrap ? ((k % n) + n) % n : k]!;
        const d = distSqTo(s);
        if (d < bestDistSq) {
          bestDistSq = d;
          bestIndex = wrap ? ((k % n) + n) % n : k;
        }
      }
    };

    if (hint !== undefined && hint >= 0 && hint < n && 2 * window + 1 < n) {
      // Plausibility gate (M9): a kart is never farther than runoff width
      // plus fall depth from its nearest sample, so a best window hit beyond
      // that radius means the hint itself is garbage.
      scanRange(hint - window, hint + window, true);
      const plausible = Math.sqrt(bestDistSq) <= CONFIG.track.nearestStaleRadiusU;
      if (plausible) {
        // Continuity-weighted search anchored at the hint: cost is the 3D
        // distance plus `nearestContinuityWeight` per arc-unit back to the
        // hint's position on the loop. Jumping to a slightly closer section
        // half-way around the track is thereby impossible.
        const rescan = this.continuityRescan(x, z, y, hint);
        bestIndex = rescan.index;
        bestDistSq = rescan.distSq;
      } else {
        bestIndex = -1;
        bestDistSq = Infinity;
        scanRange(0, n - 1, false);
      }
    } else {
      scanRange(0, n - 1, false);
    }

    const s = this.samples[bestIndex]!;
    return {
      index: bestIndex,
      t: s.t,
      pos: s.pos,
      tangent: s.tangent,
      normal: s.normal,
      width: s.width,
      lateral: (x - s.pos.x) * s.normal.x + (z - s.pos.z) * s.normal.z,
      distSq: bestDistSq,
    };
  }

  /** Weighted global search used when the hint window is stale. */
  private continuityRescan(
    x: number,
    z: number,
    y: number | undefined,
    hint: number,
  ): { index: number; distSq: number } {
    const n = this.samples.length;
    const weight = CONFIG.track.nearestContinuityWeight;
    const hintT = this.samples[hint]!.t;
    let bestIndex = -1;
    let bestCost = Infinity;
    let bestDistSq = Infinity;
    for (let k = 0; k < n; k++) {
      const s = this.samples[k]!;
      const dx = x - s.pos.x;
      const dy = (y ?? s.pos.y) - s.pos.y;
      const dz = z - s.pos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      const arcDelta = Math.abs(circularDelta(hintT, s.t)) * this.totalLength;
      const cost = Math.sqrt(distSq) + weight * arcDelta;
      if (cost < bestCost) {
        bestCost = cost;
        bestIndex = k;
        bestDistSq = distSq;
      }
    }
    return { index: bestIndex, distSq: bestDistSq };
  }

  /**
   * Start-grid slot position: `slot` of `totalSlots`, staggered left/right,
   * placed behind the start line (t=0).
   */
  gridPosition(
    slot: number,
    _totalSlots: number,
  ): {
    x: number;
    y: number;
    z: number;
    heading: number;
    t: number;
  } {
    const back = CONFIG.track.gridStartBack + slot * CONFIG.track.gridSlotSpacing;
    const t = ((this.totalLength - back) / this.totalLength + 1) % 1;
    const p = this.getPointAt(t);
    const lateral = (slot % 2 === 0 ? 1 : -1) * CONFIG.track.gridLateralOffset;
    return {
      x: p.pos.x + p.normal.x * lateral,
      y: p.pos.y,
      z: p.pos.z + p.normal.z * lateral,
      heading: Math.atan2(p.tangent.x, p.tangent.z),
      t,
    };
  }
}
