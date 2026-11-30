import { CONFIG } from '../config/sim';
import type { SceneryStyle } from './TrackDef';
import type { Spline } from './spline';

/**
 * M16 drive-through fix: the sky's world-anchored far shapes - the neon
 * skyline towers, the desert mesas, the forest hills - used to be placed
 * by a bare angle+radius hash in render/sky.ts with no knowledge of the
 * track. On tracks whose road extends past the ring (Neon Skyway's outer
 * legs reach 300 u against a 250-310 u skyline) the shapes stood in the
 * drivable corridor with no collision: buildings you drive through.
 *
 * Placement is therefore planned here, in the track layer: same
 * hash-driven candidates as the M13 sky, but each shape's REAL bounding
 * box (the GLB-era footprint question does not arise - these are
 * procedural boxes/cylinders/cones whose extents are known exactly) is
 * pushed radially outward until it clears every route's corridor and
 * boundary. Pure and deterministic, so the renderer (render/sky.ts) and
 * the solids planner (track/solids.ts) consume one shared plan.
 */

/**
 * Deterministic pseudo-random in [0,1) from an integer. Moved here from
 * render/sky.ts so the planner and the renderer share one stream.
 */
export function hash01(i: number): number {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** One far shape's placement: a yaw-rotated box in world space. */
export interface FarShape {
  x: number;
  z: number;
  /** Centre Y of the box (the renderers' instanced meshes are centred). */
  y: number;
  /** Real bounding-box extents (u). */
  width: number;
  depth: number;
  height: number;
  yaw: number;
}

/**
 * Conservative XZ reach of a shape: half the diagonal of its footprint,
 * valid for any yaw. Used for both corridor clearance and the
 * reachability probe, so a rotated box can never poke closer than this.
 */
export function farShapeReach(shape: FarShape): number {
  return Math.hypot(shape.width, shape.depth) / 2;
}

/** True when the shape's real footprint clears every route's corridor. */
function clearsCorridor(shape: FarShape, routes: readonly Spline[]): boolean {
  const reach = farShapeReach(shape);
  for (const route of routes) {
    const n = route.nearest(shape.x, shape.z);
    // Corridor + boundary + kart body: beyond what a grinding kart can
    // touch. Measured on |lateral| - the same projection reachableFromRoad
    // (track/solids.ts) uses to define reach - because |lateral| can be
    // far smaller than the radial distance on curving roads; clearing
    // radially alone left shapes the physics still considers reachable.
    const need = n.width / 2 + CONFIG.track.wallMargin + CONFIG.collision.radius + reach;
    if (Math.abs(n.lateral) < need) return false;
  }
  return true;
}

/**
 * Plan the far shapes for a track style. Candidates are hash-driven like
 * the M13 sky; any candidate whose real bounding box would intersect a
 * route's corridor is pushed outward in farPushStepU increments until it
 * clears (or is dropped after farPushMaxU - roads are bounded, so in
 * practice a few steps always suffice).
 */
export function planFarScenery(style: SceneryStyle, routes: readonly Spline[]): FarShape[] {
  const sky = CONFIG.sky;
  const out: FarShape[] = [];

  /** Per-style candidate table (mirrors the M13 render loops exactly). */
  const table =
    style === 'forest'
      ? {
          count: sky.hillCount,
          rMin: sky.hillRadiusMinU,
          rMax: sky.hillRadiusMaxU,
          wMin: sky.hillWidthMinU,
          wMax: sky.hillWidthMaxU,
          hMin: sky.hillHeightMinU,
          hMax: sky.hillHeightMaxU,
          /** Hills are cones: round footprint, base sunk 4 u. */
          depthOf: (w: number) => w,
          baseDrop: 4,
          angleJitter: 0.35,
        }
      : style === 'desert'
        ? {
            count: sky.mesaCount,
            rMin: sky.mesaRadiusMinU,
            rMax: sky.mesaRadiusMaxU,
            wMin: sky.mesaWidthMinU,
            wMax: sky.mesaWidthMaxU,
            hMin: sky.mesaHeightMinU,
            hMax: sky.mesaHeightMaxU,
            /** Mesas are cylinders: round footprint, base sunk 2 u. */
            depthOf: (w: number) => w,
            baseDrop: 2,
            angleJitter: 0.4,
          }
        : {
            count: sky.skylineCount,
            rMin: sky.skylineRadiusMinU,
            rMax: sky.skylineRadiusMaxU,
            wMin: sky.skylineWidthMinU,
            wMax: sky.skylineWidthMaxU,
            hMin: sky.skylineHeightMinU,
            hMax: sky.skylineHeightMaxU,
            /** Towers are boxes: depth varies with the width (0.7-1.3x). */
            depthOf: (w: number, i: number) => w * (0.7 + hash01(i + 6) * 0.6),
            baseDrop: 6,
            angleJitter: 0.3,
          };

  const maxSteps = Math.ceil(sky.farPushMaxU / sky.farPushStepU);
  for (let i = 0; i < table.count; i++) {
    const a = (i / table.count) * Math.PI * 2 + hash01(i) * table.angleJitter;
    const w = table.wMin + hash01(i + 2) * (table.wMax - table.wMin);
    const h = table.hMin + hash01(i + 3) * (table.hMax - table.hMin);
    const depth = table.depthOf(w, i);
    const yaw = hash01(i + 4) * Math.PI;
    const y = h / 2 - table.baseDrop;

    let r = table.rMin + hash01(i + 1) * (table.rMax - table.rMin);
    for (let step = 0; step <= maxSteps; step++) {
      const shape: FarShape = {
        x: Math.sin(a) * r,
        z: Math.cos(a) * r,
        y,
        width: w,
        depth,
        height: h,
        yaw,
      };
      if (clearsCorridor(shape, routes)) {
        out.push(shape);
        break;
      }
      r += sky.farPushStepU;
    }
  }
  return out;
}
