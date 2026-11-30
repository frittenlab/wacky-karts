import type { SplineControlPoint, Vec3 } from './spline';

/** Difficulty badge shown in menus (M6); also scales AI (M4). */
export type Difficulty = 'easy' | 'medium' | 'hard';

/**
 * What the kart drives on beyond the road edge (M9). `ground` tracks blend
 * the surface height from the road down to a terrain plane over the runoff
 * strip; `deck` tracks keep road level all the way to the wall (elevated
 * skyways). This is the single source of truth for physics (kart y) and
 * rendering (road skirt / shoulder meshes) alike.
 */
export type OffroadSurface =
  | { kind: 'ground'; /** Height of the terrain plane under the runoff (u). */ y: number }
  | { kind: 'deck' };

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
  /**
   * Hot tracks (Dune Canyon) get the M15 heat-haze distortion pass in
   * the post-processing pipeline. Optional so existing themes are valid
   * without it.
   */
  heatHaze?: boolean;
}

/**
 * Static and moving track hazards (M11 §4.4). All timing is deterministic:
 * tumbleweed sweeps and gate cycles derive from race time plus a per-hazard
 * phase, never from runtime randomness.
 */
export type HazardDef =
  /** Hay bale: static circle on (or beside) the road; contact slows. */
  | { kind: 'bale'; t: number; lateral: number }
  /** Sand pit: slow patch across the road (speed x sandSpeedFactor). */
  | { kind: 'sand'; t: number; widthFrac: number }
  /** Tumbleweed: rolls across the road; contact spins the kart out. */
  | { kind: 'tumbleweed'; t: number; phase: number }
  /** Moving barrier / laser gate: timed open-close; closed contact spins. */
  | { kind: 'gate'; t: number; phase: number };

/**
 * An alternative route (M11 §4.4): an open spline that splits off the main
 * loop at `joinFrom` and rejoins at `joinTo`. Karts on a branch keep their
 * lap progress in main-route terms: the branch's local t maps linearly
 * onto [joinFrom, joinTo], so checkpoints, standings and lap counting all
 * work unchanged (§4.5).
 */
export interface AltRouteDef {
  /** Open Catmull-Rom control points from the fork to the rejoin. */
  points: readonly SplineControlPoint[];
  /** Main-route t where the branch splits off (0 < joinFrom < joinTo < 1). */
  joinFrom: number;
  /** Main-route t where the branch rejoins. */
  joinTo: number;
  /** Branch-local no-wall ranges [from, to) (fall = respawn, §4.4). */
  noWallRanges?: readonly { from: number; to: number }[];
  /** Branch-local boost pads, by branch-local t (§4.4). */
  boostPads?: readonly { t: number }[];
  /** Branch-local jump ramps, by branch-local t (§4.4). */
  jumpRamps?: readonly { t: number }[];
  /**
   * Speed factor while driving on the branch road (M11 §4.4 grass/sand
   * shortcuts); 1 for normal tarmac branches.
   */
  speedFactor?: number;
}

/**
 * Declarative track definition (PLAN.md §4.4). Everything the game needs is
 * derived from this: spline, meshes, checkpoints, minimap.
 */
export interface TrackDef {
  id: string;
  name: string;
  difficulty: Difficulty;
  /** Closed Catmull-Rom control points with per-point road width and bank. */
  points: readonly (Vec3 & { width: number; bank?: number })[];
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
   * Static and moving hazards (M11 §4.4). Optional so minimal test tracks
   * stay terse.
   */
  hazards?: readonly HazardDef[];
  /**
   * Alternative routes (M11 §4.4): split + rejoin branches. Optional;
   * omitted by test tracks.
   */
  altRoutes?: readonly AltRouteDef[];
  /**
   * Tunnel ranges [from, to) (M11 §4.4): a rock arch covers the road.
   * The arch walls are solid (boxes planned by track/solids.ts).
   * Optional.
   */
  tunnels?: readonly { from: number; to: number }[];
  /**
   * Surface beyond the road edge (M9). Optional so minimal test tracks stay
   * terse; defaults to a deck at road level (the pre-M9 behaviour).
   */
  offroadSurface?: OffroadSurface;
  /**
   * Roadside scenery set (M8, track/scenery.ts): drives which instanced
   * props are placed around the track. Optional so minimal test tracks
   * stay terse; defaults to 'forest'.
   */
  scenery?: SceneryStyle;
  theme: TrackTheme;
}

/** Prop families for planScenery/buildScenery (track + render layers, §4.9). */
export type SceneryStyle = 'forest' | 'desert' | 'neon';
