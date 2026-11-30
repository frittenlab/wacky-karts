import { CONFIG } from '../config/sim';
import type { Spline } from './spline';
import type { TrackDef } from './TrackDef';
import { surfaceHeightAt } from './surface';
import type { StaticObstacle } from './hazards';

/**
 * Start/finish gantry planning (M11 §4.4), pure logic like planBarriers:
 * a themed arch over the start line, placed and rotated purely from track
 * data. The crossbar runs along the road normal at t=0, so it is
 * perpendicular to the direction of travel by construction (tested to
 * within 2 degrees); posts stand outside the road width with collision,
 * where they can never block the racing surface. Unit-tested headlessly;
 * the themed meshes are assembled by render/TrackBuilder.ts.
 */

/** One gantry post: a collidable circle standing on the runoff surface. */
export interface GantryPost {
  x: number;
  y: number;
  z: number;
  /** Collision radius (u). */
  radius: number;
  /** -1 = right of travel, +1 = left. */
  side: -1 | 1;
}

/** Everything the renderer and tests need to build / verify a gantry (M11). */
export interface GantryPlan {
  /** Centre of the arch, on the start line at t=0. */
  x: number;
  y: number;
  z: number;
  /** Track heading at the start line (rad); the crossbar is perpendicular. */
  heading: number;
  /** Post-to-post span across the road (u). */
  span: number;
  /** Height of the crossbar centre above the road surface (u). */
  crossbarHeight: number;
  posts: readonly [GantryPost, GantryPost];
  /** Angle between the crossbar direction and the road normal (rad, >= 0). */
  perpendicularErrRad: number;
}

/**
 * Plan the start/finish gantry at checkpoint 0 (t=0) from track data alone
 * (M11 §4.4). The posts double as static obstacles: return them via
 * `gantryObstacles` for the HazardSystem collision pass.
 */
export function planGantry(def: Pick<TrackDef, 'offroadSurface'>, spline: Spline): GantryPlan {
  const p = spline.getPointAt(0);
  const surface = def.offroadSurface ?? { kind: 'deck' };
  const postLateral = p.width / 2 + CONFIG.gantry.postOffsetU;
  const posts = [-1, 1].map((side) => {
    const lateral = side * postLateral;
    return {
      x: p.pos.x + p.normal.x * lateral,
      y: surfaceHeightAt(surface, { pos: p.pos, width: p.width, lateral, bank: p.bank }),
      z: p.pos.z + p.normal.z * lateral,
      radius: CONFIG.hazards.postRadius,
      side: side as -1 | 1,
    };
  }) as [GantryPost, GantryPost];

  // Perpendicularity check (M11 test target: within 2 degrees). The
  // crossbar direction is the horizontal road normal; the travel direction
  // is the horizontal tangent.
  const tanH = Math.hypot(p.tangent.x, p.tangent.z) || 1;
  const cross = {
    x: p.normal.x,
    z: p.normal.z,
  };
  const dot = (cross.x * p.tangent.x + cross.z * p.tangent.z) / tanH;
  const perpendicularErrRad = Math.abs(Math.asin(Math.max(-1, Math.min(1, dot))));

  return {
    x: p.pos.x,
    y: p.pos.y,
    z: p.pos.z,
    heading: Math.atan2(p.tangent.x, p.tangent.z),
    span: postLateral * 2,
    crossbarHeight: CONFIG.gantry.crossbarHeightU,
    posts,
    perpendicularErrRad,
  };
}

/** Gantry posts as static obstacles for the hazard collision pass (M11). */
export function gantryObstacles(plan: GantryPlan): StaticObstacle[] {
  return plan.posts.map((post) => ({
    kind: 'post' as const,
    x: post.x,
    y: post.y,
    z: post.z,
    radius: post.radius,
  }));
}
