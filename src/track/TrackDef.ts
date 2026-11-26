import type { Vec3 } from './spline';

/** Difficulty badge shown in menus (M6); also scales AI (M4). */
export type Difficulty = 'easy' | 'medium' | 'hard';

/** Visual theme of a track; all colors are hex numbers. */
export interface TrackTheme {
  skyColor: number;
  fogNear: number;
  fogFar: number;
  groundColor: number;
  roadColor: number;
  curbColorA: number;
  curbColorB: number;
  wallColor: number;
}

/**
 * Declarative track definition (PLAN.md §4.4). Everything the game needs is
 * derived from this: spline, meshes, checkpoints, minimap.
 */
export interface TrackDef {
  id: string;
  name: string;
  difficulty: Difficulty;
  /** Closed Catmull-Rom control points with per-point road width. */
  points: readonly (Vec3 & { width: number })[];
  laps: number;
  /** Top-speed multiplier on off-road surface (0.5 grass, 0.4 sand, ...). */
  offroadSpeedFactor: number;
  /** Item box rows (§4.3): arc position t and boxes spread across the road. */
  itemBoxRows: readonly { t: number; count: number }[];
  theme: TrackTheme;
}
