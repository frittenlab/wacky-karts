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
 *
 * The stride runs along the wall line, not the centre line: on the outside
 * of a corner the wall sweeps (R + L) / R farther per centreline unit, so
 * a uniform-t stride stretches the chain over tight corners and leaves
 * wall uncovered (M11 corner retune). Each side walks a fine arc-position
 * grid and places a barrier wherever its wall line has advanced
 * `spacingU` since the last placement, so coverage is uniform in
 * wall-arc terms on straights and corners alike.
 */
export function planBarriers(
  def: Pick<TrackDef, 'noWallRanges' | 'offroadSurface' | 'scenery'>,
  spline: Spline,
): BarrierPlacement[] {
  const kind = barrierKindFor(def.scenery);
  if (kind === 'none') return [];

  const surface: OffroadSurface = def.offroadSurface ?? { kind: 'deck' };
  const zones = trackZones(def, spline.totalLength);
  const spacingU = CONFIG.barriers.spacingU;
  const out: BarrierPlacement[] = [];

  // Half-unit arc grid: fine enough that a placement never overshoots the
  // spacing by more than the grid step (coverage stays well inside the
  // containment test's tolerance).
  const steps = Math.max(64, Math.ceil(spline.totalLength / 0.5));
  let i = 0;
  for (const side of [-1, 1] as const) {
    let lastX = 0;
    let lastZ = 0;
    let placed = false;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      // Skip positions inside (or on the border of) a no-wall range: there
      // is no wall - and no barrier - in the gaps. The chain restarts on
      // the far side of the gap.
      if (zones.noWall.some((g) => tInRange(t, g))) {
        placed = false;
        continue;
      }
      const p = spline.getPointAt(t);
      const lateral = side * (p.width / 2 + CONFIG.track.wallMargin);
      const x = p.pos.x + p.normal.x * lateral;
      const z = p.pos.z + p.normal.z * lateral;
      if (placed && Math.hypot(x - lastX, z - lastZ) < spacingU) continue;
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
        x,
        y: surfaceHeightAt(surface, { pos: p.pos, width: p.width, lateral, bank: p.bank }),
        z,
        heading: Math.atan2(p.tangent.x, p.tangent.z),
        side,
        scale,
        t,
      });
      lastX = x;
      lastZ = z;
      placed = true;
    }
  }
  return out;
}
