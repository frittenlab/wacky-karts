import { CONFIG } from '../config';
import type { Spline, SplineSample } from './spline';

/**
 * Over/under crossing cuts (M13 play-test fix): where one route's road
 * runs over another - the Meadow figure-8 bridges, a branch passing
 * below a deck - the upper route's runoff skirt drapes from deck level
 * down to the terrain and slices straight through the lower road's
 * corridor: the road below looks missing and the karts drive through a
 * wall of embankment. The fix is visual only (M9 truth is untouched):
 * quads of the skirt, wall and girder ribbons that pass through a lower
 * roadway's kart corridor are dropped, opening the bridge over the
 * crossing exactly where physics already lets karts through (the solids
 * planners skip pillars on roadways below, M11).
 *
 * A roadway only blocks a structure when its drivable surface is
 * clearly below the structure's own road (`CROSSING_MIN_DY_U`): both
 * levels are the banked road plane clamped to the tarmac (M11), so a
 * banked bridge's raised edge structures are measured at edge height.
 * Near-level overlaps - alt-route fork seams, side-by-side switchbacks
 * - keep their existing look (walls there are cut by the older,
 * height-blind fork check in TrackBuilder, M11). Pure logic, no
 * three.js, so the cuts are unit-testable headlessly.
 */

/** A lower roadway must be this far below the road above (u). */
export const CROSSING_MIN_DY_U = 1.5;

/** Kart-corridor bottom below a roadway's surface (u). */
export const KART_CORRIDOR_BOTTOM_U = 0.2;

/** Kart + camera corridor top above a roadway's surface (u). */
export const KART_CORRIDOR_TOP_U = 2.5;

/** Grid cell of the roadway-sample hash (u); 3x3 cells are queried. */
const CELL_U = 16;

/**
 * True when a structure spanning [yLo, yHi] at (x, z), built for a road
 * whose banked surface at the structure's lateral offset is `roadY`,
 * passes through a clearly lower roadway's kart corridor - i.e. the quad
 * should be cut.
 */
export type CrossingCutFn = (
  x: number,
  z: number,
  yLo: number,
  yHi: number,
  roadY: number,
) => boolean;

/**
 * Build the cut predicate for a track's routes (main loop + branches;
 * the routes a TrackBuilder call renders). Every route's samples are
 * hashed into an XZ grid; queries scan the 3x3 surrounding cells. A
 * sample of the querying route's own road never blocks: its banked
 * surface at the structure's lateral offset is the `roadY` the caller
 * passes, so the min-dy guard fails by construction and self-crossing
 * figures work without arc bookkeeping.
 */
export function makeCrossingCuts(routes: readonly Spline[]): CrossingCutFn {
  const grid = new Map<string, SplineSample[]>();
  const key = (cx: number, cz: number): string => `${cx},${cz}`;
  for (const route of routes) {
    for (const s of route.samples) {
      const k = key(Math.floor(s.pos.x / CELL_U), Math.floor(s.pos.z / CELL_U));
      const cell = grid.get(k);
      if (cell) cell.push(s);
      else grid.set(k, [s]);
    }
  }

  return (x, z, yLo, yHi, roadY) => {
    const cx = Math.floor(x / CELL_U);
    const cz = Math.floor(z / CELL_U);
    // Same slack as the M11 fork check: the corridor opens a little
    // beyond the lower road's edge, not just on the tarmac.
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        const cell = grid.get(key(i, j));
        if (!cell) continue;
        for (const b of cell) {
          const dx = x - b.pos.x;
          const dz = z - b.pos.z;
          // The lower road's drivable surface at the query's lateral
          // position: the banked plane clamped to the tarmac (the
          // on-road half of surfaceHeightAt, M11). A banked curl's
          // raised edge is measured at its true height, so a branch
          // running under the edge of a banked bridge counts as
          // clearly below it even when the centre lines are level.
          const half = b.width / 2;
          const lateral = Math.max(-half, Math.min(half, dx * b.normal.x + dz * b.normal.z));
          const surf = b.pos.y + lateral * Math.tan(b.bank);
          if (surf > roadY - CROSSING_MIN_DY_U) continue;
          const reach = half + CONFIG.track.wallMargin * 0.5;
          if (dx * dx + dz * dz > reach * reach) continue;
          if (yHi < surf - KART_CORRIDOR_BOTTOM_U) continue;
          if (yLo > surf + KART_CORRIDOR_TOP_U) continue;
          return true;
        }
      }
    }
    return false;
  };
}
