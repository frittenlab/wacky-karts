import { CONFIG } from '../config/sim';
import type { Vec3 } from './spline';
import type { OffroadSurface } from './TrackDef';

/**
 * Drivable-surface height beyond the road edge (PLAN.md §7 M9, M11 banking).
 *
 * One source of truth shared by kart physics (`Kart` y), the road-mesh
 * builder (skirt / shoulder ribbons) and the debug overlay: the road mesh is
 * built from exactly the same height function the simulation stands on, so
 * the kart can never float above or sink into the visible ground (M9 cause
 * #6). Pure logic - no three.js.
 *
 * On the road the surface is the banked plane through the sample (M11):
 * height = centre y + lateral * tan(bank), with positive bank raising the
 * left edge. Lateral offsets stay horizontal, exactly how the nearest-point
 * query reports them, so physics and rendering agree by construction.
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
  /** Road banking at the query point (rad); positive raises the left edge. */
  bank: number;
}

function smoothstep(f: number): number {
  return f * f * (3 - 2 * f);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Height of the drivable surface at a query point described by its nearest
 * spline sample. On the road: the banked plane through the sample (M11).
 * Beyond the edge:
 * - `ground` tracks blend down to the terrain plane over the whole runoff
 *   strip (curb to wall), starting from the banked road-edge height, so the
 *   embankment the renderer draws is exactly what the kart drives on;
 * - `deck` tracks extend the banked road plane all the way to the wall.
 *
 * M14 play-test fix: a `ground` track whose road edge sits
 * `CONFIG.track.elevatedDeckU` or more above the terrain is a deck in
 * mid-air, not a hillside - there is no off-road strip beside it. The
 * runoff then extends the banked road plane (deck behaviour) instead of
 * blending down, so a kart beside an elevated section is either on the
 * shoulder held by the wall or falling past the lip on a no-wall range -
 * it can never drive down the embankment to the floor and back onto the
 * road. The threshold matches bridge.minClearanceU, so deck shoulders and
 * bridge under-structure appear on exactly the same arcs. Because this
 * function is the one source of truth, the skirt mesh, wall ribbon,
 * barrier bases and debug overlay all re-base onto the shoulder with the
 * physics - no render-side changes needed.
 */
export function surfaceHeightAt(surface: OffroadSurface, q: SurfaceQuery): number {
  const roadHalf = q.width / 2;
  const lateralAbs = Math.abs(q.lateral);
  // Banked plane through the sample (deck tracks and the tarmac itself).
  const planeY = q.pos.y + q.lateral * Math.tan(q.bank);
  if (surface.kind === 'deck' || lateralAbs <= roadHalf) {
    return planeY;
  }
  // Blend from the banked height at the road edge down to the terrain plane.
  const edgeY = q.pos.y + Math.sign(q.lateral) * roadHalf * Math.tan(q.bank);
  if (edgeY - surface.y >= CONFIG.track.elevatedDeckU) {
    // Elevated deck (M14): the road is clearly above the terrain, so the
    // runoff holds deck level out to the wall - no drivable descent.
    return planeY;
  }
  const blend = CONFIG.track.wallMargin;
  const f = smoothstep(clamp01((lateralAbs - roadHalf) / blend));
  return edgeY + (surface.y - edgeY) * f;
}
