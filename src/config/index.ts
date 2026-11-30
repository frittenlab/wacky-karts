/**
 * Composed configuration barrel (M20 split of the former src/config.ts).
 *
 * `./sim.ts` holds every section the physics/AI/race simulation and the
 * shared track planners read; `./render.ts` holds the look-only sections
 * (markings, camera, renderer, graphics, particles, lod, assets, debug)
 * plus the per-track colour-grading types. The composed `CONFIG` below
 * has exactly the shape the old monolith had, so render/, ui/ and the
 * bootstrap modules keep importing `<path>/config` unchanged.
 *
 * Sim modules (everything under src/ except render/, ui/, main.ts and
 * core/Game.ts) must import `config/sim` directly: an ESLint
 * `no-restricted-imports` rule (eslint.config.js, M20) rejects both
 * this barrel and `config/render` there, so look tuning cannot leak
 * into simulation code.
 */

import {
  type AiDifficultyPreset,
  type AiRosterEntry,
  CONFIG as SIM_CONFIG,
  GAME_TITLE,
  type KartBodyId,
  type WeightClass,
} from './sim';
import { RENDER_CONFIG, trackLookFor, type TrackLook, type TrackSurfaceLook } from './render';

/**
 * The game's full tuning table: simulation sections (./sim.ts) with the
 * rendering sections (./render.ts) spread on top. Section sets are
 * disjoint, so the merge is lossless; both halves are `as const`, and
 * spreading preserves their literal types.
 */
export const CONFIG = { ...SIM_CONFIG, ...RENDER_CONFIG };

export { GAME_TITLE, trackLookFor };
export type {
  AiDifficultyPreset,
  AiRosterEntry,
  KartBodyId,
  TrackLook,
  TrackSurfaceLook,
  WeightClass,
};
