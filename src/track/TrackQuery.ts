import type { TrackQuery } from '../kart/Kart';
import type { Spline, NearestPoint } from './spline';
import type { TrackDef } from './TrackDef';

/**
 * Track query implementation used by karts and race logic: wraps a Spline
 * plus the track's surface data. This is the seam that lets kart physics run
 * without any rendering code (PLAN.md §8).
 */
export class SplineTrackQuery implements TrackQuery {
  readonly offroadSpeedFactor: number;

  constructor(
    def: Pick<TrackDef, 'offroadSpeedFactor'>,
    private readonly spline: Spline,
  ) {
    this.offroadSpeedFactor = def.offroadSpeedFactor;
  }

  nearest(x: number, z: number, hint?: number): NearestPoint {
    return this.spline.nearest(x, z, hint);
  }
}
