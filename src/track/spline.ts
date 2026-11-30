import { CONFIG } from '../config/sim';

/** Minimal 3D vector type for logic that must not depend on three.js. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * A control point of the track spline, with road width at that point.
 * `bank` (M11 §4.4) tilts the road around the tangent: positive raises the
 * left edge (banking for a right-hand turn), in radians.
 */
export interface SplineControlPoint extends Vec3 {
  /** Full road width at this point (u). */
  width: number;
  /** Road banking at this point (rad); optional, 0 when omitted (M11). */
  bank?: number;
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
  /** Road banking at this sample (rad); positive raises the left edge (M11). */
  bank: number;
}

export interface NearestPoint {
  index: number;
  t: number;
  pos: Vec3;
  tangent: Vec3;
  normal: Vec3;
  width: number;
  /** Road banking at the nearest sample (rad, M11). */
  bank: number;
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
  /** Unit horizontal normal, pointing left of the direction of travel (M11). */
  normal: Vec3;
  width: number;
  /** Road banking (rad, M11). */
  bank: number;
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
 * Closed (or open, M11) Catmull-Rom spline with arc-length
 * parameterization and XZ nearest-point queries. Pure logic: no three.js,
 * no WebGL (PLAN.md §8).
 *
 * Open splines are the alternative-route branches of M11 §4.4: they start
 * at a fork on the main loop and end at the rejoin, so their samples do not
 * wrap and grid slots make no sense there.
 */
export class Spline {
  readonly samples: readonly SplineSample[];
  readonly totalLength: number;
  readonly controlPointCount: number;
  /** True for the main loop; false for open alternative-route branches (M11). */
  readonly closed: boolean;

  constructor(
    points: readonly SplineControlPoint[],
    samplesPerSegment: number = CONFIG.track.samplesPerSegment,
    closed: boolean = true,
  ) {
    const n = points.length;
    if (n < 3) throw new Error('Spline needs at least 3 control points');
    this.controlPointCount = n;
    this.closed = closed;

    // Closed loops wrap control-point indices; open branches clamp them
    // (M11). The first/last control points of an open branch are exact
    // endpoints, so the branch meets the main road at the fork and rejoin.
    const cp = (i: number): SplineControlPoint => {
      const j = closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
      const p = points[j];
      if (!p) throw new Error('Spline: control point lookup failed');
      return p;
    };
    const bankOf = (p: SplineControlPoint): number =>
      Math.max(-CONFIG.track.maxBankRad, Math.min(CONFIG.track.maxBankRad, p.bank ?? 0));

    const samples: SplineSample[] = [];
    let arc = 0;
    let prev: Vec3 | undefined;

    const pushSample = (i: number, s: number): void => {
      const p0 = cp(i - 1);
      const p1 = cp(i);
      const p2 = cp(i + 1);
      const p3 = cp(i + 2);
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
        bank: catmullRom(bankOf(p0), bankOf(p1), bankOf(p2), bankOf(p3), s),
      });
    };

    // A closed loop has n segments (the last wraps back to the first); an
    // open branch has n-1, plus one extra sample at the exact endpoint so
    // the final control point is included (M11).
    const segments = closed ? n : n - 1;
    for (let i = 0; i < segments; i++) {
      for (let j = 0; j < samplesPerSegment; j++) {
        pushSample(i, j / samplesPerSegment);
      }
    }
    if (!closed) pushSample(segments - 1, 1);

    // Close the loop.
    const first = samples[0]!;
    if (closed && prev) {
      arc += Math.hypot(first.pos.x - prev.x, first.pos.y - prev.y, first.pos.z - prev.z);
    }
    this.totalLength = arc;
    for (const s of samples) s.t = s.arc / arc;
    this.samples = samples;
  }

  /** Interpolated point at normalized arc position t in [0,1). */
  getPointAt(t: number): SplineSample {
    const wrapped = (this.closed ? mod1(t) : Math.max(0, Math.min(1 - 1e-9, t))) * this.totalLength;
    // Binary search for the first sample with arc > target.
    let lo = 0;
    let hi = this.samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid]!.arc <= wrapped) lo = mid + 1;
      else hi = mid;
    }
    const i1 = lo;
    const n = this.samples.length;
    // Closed loops wrap the previous sample around the end; open branches
    // clamp (M11). lo is always >= 1 here because sample 0 has arc 0.
    const i0 = this.closed ? (i1 - 1 + n) % n : Math.max(0, i1 - 1);
    const s0 = this.samples[i0]!;
    const s1 = this.samples[i1]!;
    const span =
      i1 > i0 || !this.closed ? s1.arc - s0.arc : this.totalLength - s0.arc + this.samples[0]!.arc;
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
      bank: s0.bank + (s1.bank - s0.bank) * f,
    };
  }

  /**
   * Nearest sample to an XZ query point (plus an optional query height,
   * making the search 3D - M9). With a hint, the search is
   * _continuity-weighted_: a candidate's cost is its 3D distance plus
   * `nearestContinuityWeight` per arc-unit back to the hint, so a kart
   * running in the runoff of a hairpin can never be re-associated with the
   * opposite leg of the same hairpin - not even when that leg is nearer
   * (M9 root cause #1; it is also what makes self-crossing bridges
   * associate by height, M11). A hint whose window contains nothing within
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
      // Scans k in [from, to]; if wrap, indices are taken modulo n (closed
      // loops only - open branches clamp instead, M11).
      for (let k = from; k <= to; k++) {
        const s = this.samples[wrap ? ((k % n) + n) % n : k]!;
        const d = distSqTo(s);
        if (d < bestDistSq) {
          bestDistSq = d;
          bestIndex = wrap ? ((k % n) + n) % n : k;
        }
      }
    };

    if (hint !== undefined && hint >= 0 && hint < n && (this.closed ? 2 * window + 1 < n : true)) {
      // The hint is plausible only when the query is within the stale
      // radius of the hinted sample itself. The windowed best is always
      // at least as close as the hint sample, so this is strictly more
      // conservative: a garbage hint whose window happens to cover a
      // nearby foreign section (stacked decks, M11) is still detected
      // and recovers via the pure global scan below.
      const hs = this.samples[hint]!;
      const hdx = x - hs.pos.x;
      const hdy = (y ?? hs.pos.y) - hs.pos.y;
      const hdz = z - hs.pos.z;
      const plausible =
        hdx * hdx + hdy * hdy + hdz * hdz <=
        CONFIG.track.nearestStaleRadiusU * CONFIG.track.nearestStaleRadiusU;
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
      bank: s.bank,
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
      // Closed loops measure the arc gap circularly; open branches
      // linearly (M11).
      const arcDelta =
        (this.closed ? Math.abs(circularDelta(hintT, s.t)) : Math.abs(s.t - hintT)) *
        this.totalLength;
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
   * placed behind the start line (t=0). Main loop only - branches have no
   * grid (M11).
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
    if (!this.closed) {
      throw new Error('gridPosition: open branch splines have no start grid (M11)');
    }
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
