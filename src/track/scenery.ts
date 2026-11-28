import { CONFIG } from '../config';
import type { Rng } from '../core/rng';
import type { OffroadSurface, SceneryStyle } from './TrackDef';
import type { Spline } from './spline';

/**
 * Roadside scenery placement (PLAN.md §7 M8). The planning half of
 * render/scenery.ts, living in the track layer since the M11 play-test
 * fixes: props are solid now (collision circles via track/solids.ts), so
 * their placement must be physics-owned per the §4.9 layering rule.
 * render/scenery.ts keeps only the mesh building.
 */

export type SceneryKind = 'tree' | 'rock' | 'cactus' | 'pylon' | 'antenna';

export interface SceneryPlacement {
  x: number;
  z: number;
  kind: SceneryKind;
  /** Uniform scale multiplier. */
  scale: number;
  /** Rotation about y (rad). */
  yaw: number;
}

/** Y of the ground plane the props stand on (matches TrackBuilder). */
export const SCENERY_GROUND_Y = -0.05;

/**
 * Collision + visual footprint of one prop at scale 1 (u). The physics
 * circles in track/solids.ts and the render geometries in
 * render/scenery.ts both derive from these sizes.
 */
export interface PropFootprint {
  /** Collision radius (u). */
  radius: number;
  /** Height (u); the vertical span solids use is [base, base + height]. */
  height: number;
}

export const PROP_FOOTPRINT: Record<SceneryKind, PropFootprint> = {
  tree: { radius: 1.1, height: 3.2 },
  rock: { radius: 0.9, height: 0.8 },
  cactus: { radius: 0.35, height: 2.4 },
  pylon: { radius: 0.4, height: 3.2 },
  antenna: { radius: 0.25, height: 6 },
};

/**
 * Y of the plane the props (and bridge pillars) stand on: ground tracks
 * sit their terrain at the off-road surface height, deck tracks keep the
 * plane far below the skyway (M9).
 */
export function propGroundY(surface: OffroadSurface): number {
  return surface.kind === 'ground' ? surface.y + SCENERY_GROUND_Y : SCENERY_GROUND_Y;
}

/** FNV-1a hash of a track id, for deterministic scenery seeds. */
export function seedFromId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

const STYLE_MIXES: Record<SceneryStyle, readonly { kind: SceneryKind; weight: number }[]> = {
  forest: [
    { kind: 'tree', weight: 0.65 },
    { kind: 'rock', weight: 0.35 },
  ],
  desert: [
    { kind: 'cactus', weight: 0.55 },
    { kind: 'rock', weight: 0.45 },
  ],
  neon: [
    { kind: 'pylon', weight: 0.6 },
    { kind: 'antenna', weight: 0.4 },
  ],
};

/**
 * Rejection-sample CONFIG.scenery.count props around the track: each
 * candidate sits at a random arc position and a random lateral offset in
 * the band [road edge + clearance, maxLateral], and is rejected if it is
 * closer than that to the road *anywhere* - the main loop or any
 * alternative route (props must never stand on a roadway, M11 fix:
 * they are solid now). Deterministic for a given seed.
 */
export function planScenery(
  spline: Spline,
  style: SceneryStyle,
  rng: Rng,
  /** Alternative-route splines the placement band must also clear. */
  extraRoutes: readonly Spline[] = [],
): SceneryPlacement[] {
  const mix = STYLE_MIXES[style];
  const routes = [spline, ...extraRoutes];
  const out: SceneryPlacement[] = [];
  let attempts = 0;
  const maxAttempts = CONFIG.scenery.count * 10;

  while (out.length < CONFIG.scenery.count && attempts < maxAttempts) {
    attempts++;
    const t = rng.range(0, 1);
    const p = spline.getPointAt(t);
    const side = rng.chance(0.5) ? -1 : 1;
    const innerEdge = p.width / 2 + CONFIG.track.wallMargin + CONFIG.scenery.minClearance;
    const lateral = side * rng.range(innerEdge, CONFIG.scenery.maxLateral);
    const x = p.pos.x + p.normal.x * lateral;
    const z = p.pos.z + p.normal.z * lateral;

    // The band is clear at `t`, but a road may pass nearby elsewhere.
    let onRoad = false;
    for (const route of routes) {
      const n = route.nearest(x, z);
      const clearOfRoad = Math.hypot(x - n.pos.x, z - n.pos.z);
      if (clearOfRoad < n.width / 2 + CONFIG.track.wallMargin + CONFIG.scenery.minClearance) {
        onRoad = true;
        break;
      }
    }
    if (onRoad) continue;

    let pick = rng.range(0, 1);
    let kind: SceneryKind = mix[mix.length - 1]!.kind;
    for (const entry of mix) {
      if (pick < entry.weight) {
        kind = entry.kind;
        break;
      }
      pick -= entry.weight;
    }

    out.push({
      x,
      z,
      kind,
      scale: rng.range(CONFIG.scenery.minScale, CONFIG.scenery.maxScale),
      yaw: rng.range(0, Math.PI * 2),
    });
  }
  return out;
}
