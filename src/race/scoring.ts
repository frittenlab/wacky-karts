import { CONFIG } from '../config/sim';

/**
 * Grand Prix scoring (PLAN.md §4.7): points per race and the standings
 * tie-break. Pure logic, unit-tested in tests/scoring.test.ts.
 */

/**
 * GP points for a race finishing position (1-based). Positions beyond the
 * roster size score nothing.
 */
export function gpPoints(position: number): number {
  if (position < 1) return 0;
  const table = CONFIG.gp.pointsTable;
  return position <= table.length ? table[position - 1]! : 0;
}

/**
 * Standings sort key for one kart across a Grand Prix.
 * `finishes` holds the kart's finishing position per race, in race order
 * (index 0 = race 1).
 */
export interface GpStandingKey {
  kartId: number;
  points: number;
  finishes: readonly number[];
}

/**
 * Tie-break (PLAN.md §4.7): "ties in the standings are broken by best
 * finish in the last race". Implemented as: most points first; on a tie,
 * the better (smaller) best finish in the most recent race wins, walking
 * back through earlier races if still tied; the final fallback is roster
 * order (stable).
 */
export function compareGpStandings(a: GpStandingKey, b: GpStandingKey): number {
  if (a.points !== b.points) return b.points - a.points;
  const races = Math.max(a.finishes.length, b.finishes.length);
  for (let race = races - 1; race >= 0; race--) {
    const fa = a.finishes[race] ?? Infinity;
    const fb = b.finishes[race] ?? Infinity;
    if (fa !== fb) return fa - fb;
  }
  return a.kartId - b.kartId;
}
