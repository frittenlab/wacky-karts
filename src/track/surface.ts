import { CONFIG } from '../config';
import type { Vec3 } from './spline';
import type { OffroadSurface } from './TrackDef';

/**
 * Drivable-surface height beyond the road edge (PLAN.md §7 M9).
 *
 * One source of truth shared by kart physics (`Kart` y), the road-mesh
 * builder (skirt / shoulder ribbons) and the debug overlay: the road mesh is
 * built from exactly the same height function the simulation stands on, so
 * the kart can never float above or sink into the visible ground (M9 cause
 * #6). Pure logic - no three.js.
 */

/** Default when a TrackDef omits `offroadSurface`: deck at road level. */
export const DECK_SURFACE: OffroadSurface = { kind: 'deck' };

export type { OffroadSurface };

/** The slice of a nearest-point query the height depends on. */
export interface SurfaceQuery {
  pos: Vec3;
  /** Road width at the query point (u). */
  width: number;
  /** Signed lateral offset from the centre line (u). */
  lateral: number;
}

function smoothstep(f: number): number {
  return f * f * (3 - 2 * f);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Height of the drivable surface at a query point described by its nearest
 * spline sample. On the road: the spline height. Beyond the edge:
 * - `ground` tracks blend down to the terrain plane over the whole runoff
 *   strip (curb to wall), so the embankment the renderer draws is exactly
 *   what the kart drives on;
 * - `deck` tracks stay at road level all the way to the wall.
 */
export function surfaceHeightAt(surface: OffroadSurface, q: SurfaceQuery): number {
  const roadHalf = q.width / 2;
  const lateralAbs = Math.abs(q.lateral);
  if (surface.kind === 'deck' || lateralAbs <= roadHalf) {
    return q.pos.y;
  }
  const blend = CONFIG.track.wallMargin;
  const f = smoothstep(clamp01((lateralAbs - roadHalf) / blend));
  return q.pos.y + (surface.y - q.pos.y) * f;
}
