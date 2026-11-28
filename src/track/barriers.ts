import { CONFIG } from '../config';
import type { Spline } from './spline';
import type { OffroadSurface, TrackDef } from './TrackDef';
import { tInRange, trackZones } from './TrackQuery';
import { surfaceHeightAt } from './surface';

/**
 * Barrier planning (PLAN.md §7 M9), pure logic like planScenery (M8):
 * chunky visible barriers (tyre walls / rock slabs) at the exact containment
 * boundary, so the invisible physics wall reads as a solid object. Unit
 * tested headlessly; rendered as instanced meshes by TrackBuilder.
 */

/** A barrier segment placement at the wall line. */
export interface BarrierPlacement {
  x: number;
  /** Surface height at the barrier's lateral offset (its base). */
  y: number;
  z: number;
  /** Track heading at the barrier (rad); the mesh faces along the track. */
  heading: number;
  side: -1 | 1;
  /** Uniform scale multiplier (tyres: 1; rocks vary for a natural look). */
  scale: number;
  /** Arc position the barrier was planned at (test/debug readout). */
  t: number;
}

/** Barrier look per track, derived from the scenery style. */
export type BarrierKind = 'tyres' | 'rocks' | 'none';

/** Which barrier kind a track's scenery style calls for. */
export function barrierKindFor(scenery: TrackDef['scenery']): BarrierKind {
  if (scenery === 'desert') return 'rocks';
  if (scenery === 'forest') return 'tyres';
  // Neon: the emissive wall ribbon plus edge lights already read clearly.
  return 'none';
}

/**
 * Plan barriers along both wall lines (skipping no-wall ranges) at
 * CONFIG.barriers.spacingU intervals, standing on the blended off-road
 * surface exactly where the physics wall clamps.
 */
export function planBarriers(
  def: Pick<TrackDef, 'noWallRanges' | 'offroadSurface' | 'scenery'>,
  spline: Spline,
): BarrierPlacement[] {
  const kind = barrierKindFor(def.scenery);
  if (kind === 'none') return [];

  const surface: OffroadSurface = def.offroadSurface ?? { kind: 'deck' };
  const zones = trackZones(def, spline.totalLength);
  const spacing = CONFIG.barriers.spacingU / spline.totalLength;
  const out: BarrierPlacement[] = [];

  let i = 0;
  for (let t = 0; t < 1; t += spacing) {
    // Skip positions inside (or on the border of) a no-wall range: there is
    // no wall - and no barrier - in the gaps.
    if (zones.noWall.some((g) => tInRange(t, g))) continue;
    const p = spline.getPointAt(t);
    for (const side of [-1, 1] as const) {
      const lateral = side * (p.width / 2 + CONFIG.track.wallMargin);
      // Deterministic per-index scale in the configured rock range; tyres
      // stay uniform (scale 1).
      const scale =
        kind === 'rocks'
          ? CONFIG.barriers.rockMinScale +
            ((CONFIG.barriers.rockMaxScale - CONFIG.barriers.rockMinScale) *
              (((Math.sin(++i * 12.9898) * 43758.5453) % 1) + 1)) /
              2
          : 1;
      out.push({
        x: p.pos.x + p.normal.x * lateral,
        y: surfaceHeightAt(surface, { pos: p.pos, width: p.width, lateral, bank: p.bank }),
        z: p.pos.z + p.normal.z * lateral,
        heading: Math.atan2(p.tangent.x, p.tangent.z),
        side,
        scale,
        t,
      });
    }
  }
  return out;
}
