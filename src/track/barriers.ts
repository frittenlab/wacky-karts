import { CONFIG } from '../config/sim';
import type { Spline } from './spline';
import type { OffroadSurface, TrackDef } from './TrackDef';
import { tInRange, trackZones } from './TrackQuery';
import { surfaceHeightAt } from './surface';
import { makeSelfCuts } from './crossings';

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
 *
 * M14 play-test fix: candidates whose wall line crosses another route's
 * roadway (fork and rejoin mouths) are skipped, exactly like the wall
 * ribbon quads the chain decorates - `planBarriers` predated alt routes
 * (M9) and was the one placement system never given the routes list, so
 * its rocks stood on the Dune Canyon branch roads at every fork. The cut
 * is height-blind with the same slack the renderer's fork cut uses, so
 * wall ribbon and barrier chain always gap together. Candidates inside
 * the route's OWN lower roadway's kart corridor (the Meadow figure-8
 * near-level crossing) are skipped too, via the same self cut the
 * renderer applies to walls, skirts and girders - before the M14
 * elevated-deck rule re-based the chain onto deck shoulders, those
 * tyres stood on (or floated over) the lower leg's road.
 */
export function planBarriers(
  def: Pick<TrackDef, 'noWallRanges' | 'offroadSurface' | 'scenery'>,
  spline: Spline,
  /** Alternative-route splines whose roadways the chain must clear. */
  extraRoutes: readonly Spline[] = [],
): BarrierPlacement[] {
  const kind = barrierKindFor(def.scenery);
  if (kind === 'none') return [];

  const surface: OffroadSurface = def.offroadSurface ?? { kind: 'deck' };
  const zones = trackZones(def, spline.totalLength);
  const spacingU = CONFIG.barriers.spacingU;
  /** Same slack the wall ribbon's fork cut uses (TrackBuilder, M11). */
  const forkSlack = CONFIG.track.wallMargin * 0.5;
  const onOtherRoad = (x: number, z: number): boolean => {
    for (const other of extraRoutes) {
      const n = other.nearest(x, z);
      if (Math.abs(n.lateral) < n.width / 2 + forkSlack) return true;
    }
    return false;
  };
  // M14: the corridor cut over this route's own lower arcs (see
  // makeSelfCuts). The candidate's own arc never triggers: its surface
  // at the clamped lateral is the edge height the query passes as
  // roadY, well inside the min-dy guard.
  const selfCuts = makeSelfCuts(spline);
  // Rendered height of one barrier (tyre stack / rock crown, plus
  // headroom): enough for the corridor test, which only needs to know
  // whether the barrier reaches into the corridor at all.
  const barrierH =
    kind === 'tyres' ? CONFIG.barriers.tyreStacks * 0.3 + 0.3 : 1.2 * CONFIG.barriers.rockMaxScale;
  const out: BarrierPlacement[] = [];

  // Half-unit arc grid: fine enough that a placement never overshoots the
  // spacing by more than the grid step (coverage stays well inside the
  // containment test's tolerance).
  const steps = Math.max(64, Math.ceil(spline.totalLength / 0.5));
  let i = 0;
  for (const side of [-1, 1] as const) {
    // Stride distance measured ALONG THE WALL LINE (the XZ polyline the
    // candidates trace), accumulated between placements. Neither the
    // centreline arc nor a bare XZ chord works: on the outside of a tight
    // turn the wall runs up to ~2x the centreline arc (Dune hairpin,
    // M14 play-test audit: rocks 3 u apart in centreline arc were nearly
    // 7 u apart along the wall), while a one-shot chord starves on
    // gentle curves where the chord reads short of the true wall
    // distance. Accumulating the polyline length handles both, and
    // keeps accumulating across fork/self skips so the chain resumes
    // right at the gap's far edge instead of one spacing past it.
    let wallDist = 0;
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
        wallDist = 0;
        continue;
      }
      const p = spline.getPointAt(t);
      const lateral = side * (p.width / 2 + CONFIG.track.wallMargin);
      const x = p.pos.x + p.normal.x * lateral;
      const z = p.pos.z + p.normal.z * lateral;
      // Accumulate the wall-line distance since the last placement. On
      // a placed chain this paces the spacing; across a fork/self skip
      // it keeps growing, so the first candidate past the gap places
      // immediately (the chain resumes at the gap's far edge).
      if (placed) wallDist += Math.hypot(x - lastX, z - lastZ);
      lastX = x;
      lastZ = z;
      if (placed && wallDist < spacingU) continue;
      const baseY = surfaceHeightAt(surface, {
        pos: p.pos,
        width: p.width,
        lateral,
        bank: p.bank,
      });
      // Owning road level at the wall's lateral position (banked surface
      // clamped to the tarmac), matching what the wall ribbon passes.
      const roadY = p.pos.y + side * (p.width / 2) * Math.tan(p.bank);
      // M14: skip candidates standing on another route's roadway (fork
      // and rejoin mouths) or inside this route's own lower roadway's
      // kart corridor (self crossings).
      if (onOtherRoad(x, z) || selfCuts(x, z, baseY, baseY + barrierH, roadY)) {
        continue;
      }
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
        y: baseY,
        z,
        heading: Math.atan2(p.tangent.x, p.tangent.z),
        side,
        scale,
        t,
      });
      wallDist = 0;
      placed = true;
    }
  }
  return out;
}
