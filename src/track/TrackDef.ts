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
  /** Accent color for boost pads, ramps and edge lights. */
  accentColor: number;
  /** Night tracks dim the sun and rely on emissive markings. */
  night: boolean;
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
  /** Boost pads (§4.4): arc position t, centered across the road. */
  boostPads: readonly { t: number }[];
  /** Jump ramps (§4.4): arc position t of the launch lip. */
  jumpRamps: readonly { t: number }[];
  /**
   * Arc ranges [from, to) without walls (§4.4): karts that leave the road
   * fall and respawn. Ranges may wrap past t=1.
   */
  noWallRanges: readonly { from: number; to: number }[];
  /**
   * Roadside scenery set (M8, render/scenery.ts): drives which instanced
   * props are placed around the track. Optional so minimal test tracks
   * stay terse; defaults to 'forest'.
   */
  scenery?: SceneryStyle;
  theme: TrackTheme;
}

/** Prop families for planScenery/buildScenery (render layer, §4.9). */
export type SceneryStyle = 'forest' | 'desert' | 'neon';
