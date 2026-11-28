import type { TrackQuery } from '../kart/Kart';
import { CONFIG } from '../config';
import type { Spline, NearestPoint, TrackPoint } from './spline';
import type { TrackDef } from './TrackDef';
import { DECK_SURFACE } from './surface';
import type { OffroadSurface } from './TrackDef';

/**
 * Track query implementation used by karts and race logic: wraps a Spline
 * plus the track's surface data. This is the seam that lets kart physics run
 * without any rendering code (PLAN.md §8).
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

export class SplineTrackQuery implements TrackQuery {
  readonly offroadSpeedFactor: number;
  readonly offroadSurface: OffroadSurface;
  readonly lengthU: number;
  private readonly zones: TrackZones;

  constructor(
    def: Pick<TrackDef, 'offroadSpeedFactor'> & ZoneDef & Partial<Pick<TrackDef, 'offroadSurface'>>,
    private readonly spline: Spline,
  ) {
    this.offroadSpeedFactor = def.offroadSpeedFactor;
    this.offroadSurface = def.offroadSurface ?? DECK_SURFACE;
    this.lengthU = spline.totalLength;
    this.zones = trackZones(def, spline.totalLength);
  }

  nearest(x: number, z: number, hint?: number, y?: number): NearestPoint {
    return this.spline.nearest(x, z, hint, y);
  }

  pointAt(t: number): TrackPoint {
    const p = this.spline.getPointAt(t);
    return { t: p.t, pos: p.pos, tangent: p.tangent, width: p.width };
  }

  /** True when a boost pad (§4.4) covers arc position t. */
  boostPadAt(t: number): boolean {
    return this.zones.pads.some((z) => tInRange(t, z));
  }

  /** True when a jump-ramp launch lip (§4.4) covers arc position t. */
  jumpRampAt(t: number): boolean {
    return this.zones.ramps.some((z) => tInRange(t, z));
  }

  /** True when walls line the track at t; false in no-wall gaps (§4.4). */
  wallAt(t: number): boolean {
    return !this.zones.noWall.some((z) => tInRange(t, z));
  }
}
