import { CONFIG } from '../config/sim';
import { planGantry, type GantryPlan } from './gantry';
import { Spline } from './spline';
import { planSolids, type SolidShape } from './solids';
import type { TrackDef } from './TrackDef';

/**
 * Everything derived from a TrackDef that more than one system needs (M19):
 * the main spline, the alt-route branch splines, the start-gantry plan and
 * the solid-structure plan. Built once per track load and shared by
 * physics (SplineTrackQuery, HazardSystem), the renderer (TrackBuilder,
 * sky) and RaceSim, so simulation and visuals can never drift apart.
 */
export interface TrackLayout {
  /** The track definition this layout was built from. */
  readonly def: TrackDef;
  /** Main loop spline (closed). */
  readonly spline: Spline;
  /** Alt-route branch splines (open), parallel to `def.altRoutes`. */
  readonly branches: readonly Spline[];
  /** Start/finish gantry plan; its posts are collision obstacles (M11). */
  readonly gantry: GantryPlan;
  /** Solid structures (pillars, tunnel walls, ramp flanks, props). */
  readonly solids: readonly SolidShape[];
}

/**
 * Compute a track's full layout (pure, deterministic). Every caller that
 * needs main spline, branches, gantry or solids should receive this
 * object instead of re-deriving the pieces from the def.
 */
export function buildTrackLayout(def: TrackDef): TrackLayout {
  const spline = new Spline(def.points);
  const branches = (def.altRoutes ?? []).map(
    (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
  );
  return {
    def,
    spline,
    branches,
    gantry: planGantry(def, spline),
    solids: planSolids(def, spline, branches),
  };
}
