import type { TrackQuery } from '../kart/Kart';
import { CONFIG } from '../config';
import { Spline } from './spline';
import type { NearestPoint, TrackPoint } from './spline';
import type { TrackDef } from './TrackDef';
import { DECK_SURFACE, surfaceHeightAt } from './surface';
import type { OffroadSurface } from './TrackDef';

/**
 * Track query implementation used by karts and race logic: wraps a Spline
 * plus the track's surface data. This is the seam that lets kart physics run
 * without any rendering code (PLAN.md §8).
 *
 * M11 alternative routes: the main loop is route 0 and every branch is an
 * open spline with a [joinFrom, joinTo] window on the main loop. Karts on a
 * branch keep lap progress in main-route terms - the branch's local t maps
 * linearly onto the join window - so checkpoints, standings and lap
 * counting (§4.5) work unchanged whichever route is driven.
 */

/** An inclusive arc-position range in [0,1); `to` may wrap past 1. */
export interface TRange {
  from: number;
  to: number;
}

/** True when t lies inside the (possibly wrapping) range. */
export function tInRange(t: number, range: TRange): boolean {
  const wrapped = ((t % 1) + 1) % 1;
  if (range.from <= range.to) return wrapped >= range.from && wrapped < range.to;
  return wrapped >= range.from || wrapped < range.to;
}

/** Convert a center t plus a length in world units to a t range. */
function zoneRange(t: number, lengthU: number, totalLength: number): TRange {
  const half = lengthU / 2 / totalLength;
  return { from: t - half, to: t + half };
}

/** Feature zones derived from a TrackDef (shared by physics and render). */
export interface TrackZones {
  readonly pads: readonly TRange[];
  readonly ramps: readonly TRange[];
  readonly noWall: readonly TRange[];
}

/** Track-def slice the zone math needs; all fields optional for fixtures. */
export type ZoneDef = Partial<Pick<TrackDef, 'boostPads' | 'jumpRamps' | 'noWallRanges'>>;

/** Compute the pad / ramp / no-wall t ranges for a track (§4.4). */
export function trackZones(def: ZoneDef, totalLength: number): TrackZones {
  return {
    pads: (def.boostPads ?? []).map((p) => zoneRange(p.t, CONFIG.pads.zoneLength, totalLength)),
    ramps: (def.jumpRamps ?? []).map((r) => zoneRange(r.t, CONFIG.ramps.zoneLength, totalLength)),
    noWall: (def.noWallRanges ?? []).map((r) => ({ ...r })),
  };
}

/** A nearest-point result tagged with the route it belongs to (M11). */
export type RoutedNearest = NearestPoint & { route: number };

/** The next fork ahead of a main-route t (M11 route choice, §4.6). */
export interface ForkInfo {
  /** Route index of the branch (altRoutes[i] -> route i + 1). */
  route: number;
  /** Main-route t where the branch splits off. */
  joinFrom: number;
  /** Main-route t where the branch rejoins. */
  joinTo: number;
}

/** Public geometry of one route (render + minimap read these, M11). */
export interface RouteInfo {
  readonly spline: Spline;
  /** Main-route join window; [0, 1] for the main loop itself. */
  readonly joinFrom: number;
  readonly joinTo: number;
}

/** One routable spline: geometry plus the zone data physics needs. */
interface Route extends RouteInfo {
  readonly zones: TrackZones;
  readonly speedFactor: number;
  /** Sample-index offset used to encode route + local index in one hint. */
  sampleOffset: number;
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

export class SplineTrackQuery implements TrackQuery {
  readonly offroadSpeedFactor: number;
  readonly offroadSurface: OffroadSurface;
  readonly lengthU: number;
  readonly routeCount: number;

  private readonly routes: readonly Route[];

  constructor(
    def: Pick<TrackDef, 'offroadSpeedFactor'> &
      ZoneDef &
      Partial<Pick<TrackDef, 'offroadSurface' | 'altRoutes'>>,
    private readonly spline: Spline,
  ) {
    this.offroadSpeedFactor = def.offroadSpeedFactor;
    this.offroadSurface = def.offroadSurface ?? DECK_SURFACE;
    this.lengthU = spline.totalLength;

    const routes: Route[] = [
      {
        spline,
        joinFrom: 0,
        joinTo: 1,
        zones: trackZones(def, spline.totalLength),
        speedFactor: 1,
        sampleOffset: 0,
      },
    ];
    for (const alt of def.altRoutes ?? []) {
      const branch = new Spline(alt.points, CONFIG.track.samplesPerSegment, false);
      if (!(alt.joinFrom > 0 && alt.joinTo < 1 && alt.joinFrom < alt.joinTo)) {
        throw new Error(
          `altRoute: join window must satisfy 0 < joinFrom < joinTo < 1 ` +
            `(got ${alt.joinFrom}..${alt.joinTo})`,
        );
      }
      // The branch must actually meet the main road at both ends, or karts
      // would drive a visible gap at the fork/rejoin seams (M11).
      for (const [joinT, end] of [
        [alt.joinFrom, 0],
        [alt.joinTo, 1],
      ] as const) {
        const mainP = spline.getPointAt(joinT).pos;
        const branchP = branch.getPointAt(end).pos;
        const gap = Math.hypot(mainP.x - branchP.x, mainP.y - branchP.y, mainP.z - branchP.z);
        if (gap > CONFIG.track.routeSwitchMarginU) {
          throw new Error(
            `altRoute: branch end ${end} is ${gap.toFixed(2)}u from the main road at ` +
              `t=${joinT} (max ${CONFIG.track.routeSwitchMarginU}u)`,
          );
        }
      }
      routes.push({
        spline: branch,
        joinFrom: alt.joinFrom,
        joinTo: alt.joinTo,
        zones: trackZones(alt, branch.totalLength),
        speedFactor: alt.speedFactor ?? 1,
        sampleOffset: 0, // filled below
      });
    }
    // Global hint encoding: route r's local indices sit behind the sample
    // counts of all previous routes.
    let offset = spline.samples.length;
    for (const route of routes.slice(1)) {
      route.sampleOffset = offset;
      offset += route.spline.samples.length;
    }
    this.routes = routes;
    this.routeCount = routes.length;
  }

  /** Public route geometry for rendering and the minimap (M11). */
  get routeInfos(): readonly RouteInfo[] {
    return this.routes;
  }

  /**
   * Route-aware nearest point (M11). With a hint, the kart stays associated
   * with its current route unless an overlapping alternative is clearly the
   * better on-road match (hysteresis, see CONFIG.track.routeSwitchHysteresis)
   * - which is how a kart that steers onto a branch switches to it, and how
   * it switches back to the main loop at the rejoin. Without a hint (spawn,
   * respawn, projectiles) every route is scanned and the 3D-nearest wins.
   */
  nearest(x: number, z: number, hint?: number, y?: number): RoutedNearest {
    let routeIdx = 0;
    let localHint: number | undefined;
    if (hint !== undefined && hint >= 0) {
      for (let r = this.routes.length - 1; r >= 0; r--) {
        const route = this.routes[r]!;
        if (hint >= route.sampleOffset) {
          routeIdx = r;
          localHint = hint - route.sampleOffset;
          break;
        }
      }
    }

    if (localHint === undefined) {
      // Global search across all routes: 3D-nearest wins (bridges and
      // stacked levels resolve by height).
      let best: RoutedNearest | null = null;
      for (let r = 0; r < this.routes.length; r++) {
        const route = this.routes[r]!;
        const n = route.spline.nearest(x, z, undefined, y);
        const tagged = this.tag(n, r, route);
        if (!best || tagged.distSq < best.distSq) best = tagged;
      }
      return best!;
    }

    const route = this.routes[routeIdx]!;
    const current = this.tag(route.spline.nearest(x, z, localHint, y), routeIdx, route);

    // Route re-association: compare against overlapping alternatives only.
    const slack = CONFIG.track.routeSwitchMarginU / this.lengthU;
    // A branch association is stale once the kart is beyond the branch's
    // along-track span: an open spline's nearest clamps to its end sample,
    // so a kart past the rejoin still reports a modest lateral against the
    // branch and would otherwise pin to it (M11).
    const stale = routeIdx > 0 && this.offBranchSpan(x, y, z, route);
    let bestRatio = stale ? Infinity : this.onRoadRatio(current);
    let best = current;
    for (let r = 0; r < this.routes.length; r++) {
      if (r === routeIdx) continue;
      const alt = this.routes[r]!;
      if (!this.windowsOverlap(current.t, slack, alt)) continue;
      if (r > 0 && this.offBranchSpan(x, y, z, alt)) continue;
      const n = alt.spline.nearest(x, z, undefined, y);
      const tagged = this.tag(n, r, alt);
      const ratio = this.onRoadRatio(tagged);
      if (ratio + CONFIG.track.routeSwitchHysteresis < bestRatio) {
        bestRatio = ratio;
        best = tagged;
      }
    }
    return best;
  }

  /** |lateral| / half-width: 0 on the centre line, 1 at the road edge. */
  private onRoadRatio(n: RoutedNearest): number {
    const half = n.width / 2;
    return half > 0 ? Math.abs(n.lateral) / half : Infinity;
  }

  /**
   * Drivable-patch height of the sample `offset` steps along the route
   * from a query's sample, at (x, z) (M11). Reads the flanking sample's
   * own geometry directly instead of re-associating: the surface is
   * piecewise per sample, and a kart on a patch boundary legitimately
   * matches either side, so containment checks must be able to see both.
   * Null when the offset runs off an open branch's end.
   */
  patchSurfaceAt(n: RoutedNearest, x: number, z: number, offset: number): number | null {
    for (let r = this.routes.length - 1; r >= 0; r--) {
      const route = this.routes[r]!;
      if (n.index < route.sampleOffset) continue;
      const samples = route.spline.samples;
      const count = samples.length;
      const local = n.index - route.sampleOffset;
      if (local < 0 || local >= count) return null;
      const next = route.spline.closed
        ? (((local + offset) % count) + count) % count
        : local + offset;
      if (next < 0 || next >= count) return null;
      const s = samples[next]!;
      const lateral = (x - s.pos.x) * s.normal.x + (z - s.pos.z) * s.normal.z;
      return surfaceHeightAt(this.offroadSurface, {
        pos: s.pos,
        width: s.width,
        lateral,
        bank: s.bank,
      });
    }
    return null;
  }

  /**
   * Smallest |y - surface| over every route's nearest sample at (x, z)
   * (M12 containment): at a fork overlap a kart can stand on the other
   * route's road - branches sit a hair above the main road at the seam -
   * while its association still reads the main loop, so the containment
   * check must be able to see the road the kart is actually on. Only
   * called on the rare gap path of the dev/test containment check, so a
   * linear scan per route is fine.
   */
  nearestRoutePatchGapU(x: number, z: number, y: number): number {
    let best = Infinity;
    for (const route of this.routes) {
      const samples = route.spline.samples;
      let bi = 0;
      let bd = Infinity;
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]!;
        const d = (x - s.pos.x) ** 2 + (z - s.pos.z) ** 2;
        if (d < bd) {
          bd = d;
          bi = i;
        }
      }
      const s = samples[bi]!;
      const lateral = (x - s.pos.x) * s.normal.x + (z - s.pos.z) * s.normal.z;
      const h = surfaceHeightAt(this.offroadSurface, {
        pos: s.pos,
        width: s.width,
        lateral,
        bank: s.bank,
      });
      best = Math.min(best, Math.abs(y - h));
    }
    return best;
  }

  /**
   * True when the query point lies beyond a branch's along-track span -
   * behind the fork or past the rejoin by more than the seam margin. Such a
   * kart cannot physically be on the branch, so its association must not
   * count (and must not be switched to): the open spline's nearest clamps
   * to the end sample and under-reports the lateral there (M11).
   */
  private offBranchSpan(x: number, y: number | undefined, z: number, route: Route): boolean {
    const samples = route.spline.samples;
    const first = samples[0]!;
    const last = samples[samples.length - 1]!;
    const margin = CONFIG.track.routeSwitchMarginU;
    // Without a query height, assume the endpoint's own height (the term
    // then vanishes, which is the neutral assumption).
    const before =
      (x - first.pos.x) * first.tangent.x +
        ((y ?? first.pos.y) - first.pos.y) * first.tangent.y +
        (z - first.pos.z) * first.tangent.z <
      -margin;
    const past =
      (x - last.pos.x) * last.tangent.x +
        ((y ?? last.pos.y) - last.pos.y) * last.tangent.y +
        (z - last.pos.z) * last.tangent.z >
      margin;
    return before || past;
  }

  /**
   * True when the main-t join window of `alt` covers t (plus slack).
   * Forward distance from the window start, wrap-safe for windows up to
   * the full loop (the main route itself) - `circularDelta` would wrap
   * negative past half a lap and wrongly reject the far half (M11).
   */
  private windowsOverlap(t: number, slack: number, alt: Route): boolean {
    const len = alt.joinTo - alt.joinFrom;
    const rel = mod1(t - (alt.joinFrom - slack));
    return rel <= len + 2 * slack;
  }

  /** Retag a spline-local result with route and main-frame t (M11). */
  private tag(n: NearestPoint, routeIdx: number, route: Route): RoutedNearest {
    const t = routeIdx === 0 ? n.t : mod1(route.joinFrom + n.t * (route.joinTo - route.joinFrom));
    return { ...n, t, route: routeIdx, index: n.index + route.sampleOffset };
  }

  /** Branch-local t for a main-frame t on a route (M11). */
  private localT(t: number, route: Route): number {
    if (route.joinTo - route.joinFrom >= 1) return mod1(t);
    return (mod1(t) - route.joinFrom) / (route.joinTo - route.joinFrom);
  }

  pointAt(t: number, routeIdx = 0): TrackPoint {
    const route = this.routes[routeIdx]!;
    if (routeIdx === 0) {
      const p = this.spline.getPointAt(t);
      return {
        t: p.t,
        pos: p.pos,
        tangent: p.tangent,
        normal: p.normal,
        width: p.width,
        bank: p.bank,
      };
    }
    const lt = Math.max(0, Math.min(1, this.localT(t, route)));
    const p = route.spline.getPointAt(lt);
    return {
      t: mod1(t),
      pos: p.pos,
      tangent: p.tangent,
      normal: p.normal,
      width: p.width,
      bank: p.bank,
    };
  }

  /**
   * Point `distU` ahead of t along a route (M11 AI route choice): travel on
   * the chosen branch where the join window covers t, on the main loop
   * before the fork and after the rejoin.
   */
  pointAhead(t: number, distU: number, routeIdx = 0): TrackPoint {
    if (routeIdx === 0 || distU < 0) {
      return this.pointAt(mod1(t + distU / this.lengthU));
    }
    const route = this.routes[routeIdx]!;
    const lt = this.localT(t, route);
    if (lt >= 1) {
      // Already past the rejoin: plain main-loop travel.
      return this.pointAt(mod1(t + distU / this.lengthU));
    }
    if (lt < 0) {
      // Before the fork: run along the main loop to the split first.
      const dFork = circularDelta(mod1(t), route.joinFrom) * this.lengthU;
      if (distU <= dFork) return this.pointAt(mod1(t + distU / this.lengthU));
      return this.pointOnBranch(routeIdx, 0, distU - dFork);
    }
    return this.pointOnBranch(routeIdx, lt, distU);
  }

  private pointOnBranch(routeIdx: number, lt: number, distU: number): TrackPoint {
    const route = this.routes[routeIdx]!;
    const branchLen = route.spline.totalLength;
    const remaining = (1 - lt) * branchLen;
    if (distU <= remaining) {
      const lt2 = lt + distU / branchLen;
      const p = route.spline.getPointAt(lt2);
      return {
        t: mod1(route.joinFrom + lt2 * (route.joinTo - route.joinFrom)),
        pos: p.pos,
        tangent: p.tangent,
        normal: p.normal,
        width: p.width,
        bank: p.bank,
      };
    }
    return this.pointAt(mod1(route.joinTo + (distU - remaining) / this.lengthU));
  }

  /** True when a boost pad (§4.4) covers arc position t on the route. */
  boostPadAt(t: number, routeIdx = 0): boolean {
    const route = this.routes[routeIdx]!;
    return route.zones.pads.some((z) => tInRange(this.localT(t, route), z));
  }

  /** True when a jump-ramp launch lip (§4.4) covers arc position t. */
  jumpRampAt(t: number, routeIdx = 0): boolean {
    const route = this.routes[routeIdx]!;
    return route.zones.ramps.some((z) => tInRange(this.localT(t, route), z));
  }

  /** True when walls line the track at t; false in no-wall gaps (§4.4). */
  wallAt(t: number, routeIdx = 0): boolean {
    const route = this.routes[routeIdx]!;
    return !route.zones.noWall.some((z) => tInRange(this.localT(t, route), z));
  }

  /** Speed factor for driving on a route's road (grass/sand shortcuts, M11). */
  routeSpeedFactor(routeIdx: number): number {
    return this.routes[routeIdx]?.speedFactor ?? 1;
  }

  /** The next fork ahead of main-route t, or null on fork-free tracks (M11). */
  nextFork(t: number): ForkInfo | null {
    let best: ForkInfo | null = null;
    let bestDelta = Infinity;
    for (let r = 1; r < this.routes.length; r++) {
      const route = this.routes[r]!;
      const delta = circularDelta(mod1(t), route.joinFrom);
      if (delta >= 0 && delta < bestDelta) {
        bestDelta = delta;
        best = { route: r, joinFrom: route.joinFrom, joinTo: route.joinTo };
      }
    }
    return best;
  }

  /** Move back distU along a route from t (M11 respawn planning). */
  pullBack(t: number, routeIdx: number, distU: number): { t: number; route: number } {
    if (routeIdx <= 0) return { t: mod1(t - distU / this.lengthU), route: 0 };
    const route = this.routes[routeIdx]!;
    const lt = this.localT(t, route);
    const branchLen = route.spline.totalLength;
    if (lt >= 0 && lt * branchLen >= distU) {
      const lt2 = lt - distU / branchLen;
      return { t: mod1(route.joinFrom + lt2 * (route.joinTo - route.joinFrom)), route: routeIdx };
    }
    // Ran off the branch start (or t was already before the fork): keep
    // going back along the main loop before the split. lt is negative when
    // t sits before the fork, which naturally lengthens the pull-back.
    const behind = distU - lt * branchLen;
    return { t: mod1(route.joinFrom - behind / this.lengthU), route: 0 };
  }
}
