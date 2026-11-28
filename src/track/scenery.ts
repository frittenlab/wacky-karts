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

/** One route's nearest-point data for a scenery candidate. */
interface RouteHit {
  route: Spline;
  index: number;
  /** Projected lateral offset - the graze probe's own band metric. */
  lateral: number;
  width: number;
  /** Radial distance to the nearest sample's centre-line point. */
  dist: number;
}

/** True when a prop with collision `radius` falls inside the wall-graze band. */
function inGrazeBand(hit: RouteHit, radius: number): boolean {
  const reach = hit.width / 2 + CONFIG.track.wallMargin + CONFIG.collision.radius;
  return Math.abs(hit.lateral) - radius <= reach;
}

/**
 * True when a candidate that falls in the wall-graze band is safe to
 * place: the play-test's graze probe (M11) will spawn a kart 12 u back
 * on the associated route, grind it into the wall at full steer and
 * demand contact with the prop. That is only honest where a grind can
 * genuinely touch the prop, so band candidates must be
 *
 * - associated with the main loop (a branch association would spawn
 *   the probe on the short open branch, where the 12 u pull-back can
 *   wrap past its end), with no branch near enough to steal the
 *   association;
 * - on a locally straight wall: a grind at off-road speed cannot
 *   follow a bend's inside wall, and on curved sections the projected
 *   lateral that defines the band can disagree with the true radial
 *   distance by more than the probe's tolerance;
 * - actually touchable: the prop's surface reaches within a kart body
 *   of the wall line somewhere in the arc window the probe drives, so
 *   contact (and the hazard push that sets the exact grazing distance)
 *   is guaranteed rather than promised by a projection artefact.
 */
function grazeBandSafe(
  hit: RouteHit,
  routes: readonly RouteHit[],
  x: number,
  z: number,
  radius: number,
): boolean {
  const main = routes[0]!;
  if (hit.route !== main.route) return false;
  for (let i = 1; i < routes.length; i++) {
    if (routes[i]!.dist < main.dist + 3) return false;
  }
  const samples = main.route.samples;
  const n = samples.length;
  const uPerSample = main.route.totalLength / n;
  const i = main.index;
  // Locally straight over the probe's approach window [t-14u, t+4u]?
  const back = Math.max(1, Math.round(14 / uPerSample));
  const fwd = Math.max(1, Math.round(4 / uPerSample));
  for (let k = Math.max(1, i - back); k <= Math.min(n - 2, i + fwd); k++) {
    const a = samples[k - 1]!;
    const b = samples[k + 1]!;
    const cross = a.tangent.x * b.tangent.z - a.tangent.z * b.tangent.x;
    const dot = a.tangent.x * b.tangent.x + a.tangent.z * b.tangent.z;
    const ds = Math.abs(b.arc - a.arc) || 2 * uPerSample;
    if (Math.abs(Math.atan2(cross, dot) / ds) > CONFIG.scenery.grazeBandMaxKappa) return false;
  }
  // Touchable within the arc window the probe drives [t-10u, t+20u]?
  const wallMargin = CONFIG.track.wallMargin;
  const kartR = CONFIG.collision.radius;
  let minWall = Infinity;
  for (
    let k = Math.max(0, i - Math.round(10 / uPerSample));
    k <= Math.min(n - 1, i + Math.round(20 / uPerSample));
    k++
  ) {
    const s = samples[k]!;
    const b = s.width / 2 + wallMargin;
    const dx = x - (s.pos.x + s.normal.x * b);
    const dz = z - (s.pos.z + s.normal.z * b);
    minWall = Math.min(minWall, Math.hypot(dx, dz));
  }
  return minWall <= radius + kartR - 0.15;
}

/**
 * Rejection-sample CONFIG.scenery.count props around the track: each
 * candidate sits at a random arc position and a random lateral offset in
 * the band [road edge + clearance, maxLateral], and is rejected if it is
 * closer than that to the road *anywhere* - the main loop or any
 * alternative route (props must never stand on a roadway, M11 fix:
 * they are solid now) - or if it would sit in the wall-graze band
 * where a grinding kart could not honestly reach it (see
 * grazeBandSafe). Deterministic for a given seed.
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

    let pick = rng.range(0, 1);
    let kind: SceneryKind = mix[mix.length - 1]!.kind;
    for (const entry of mix) {
      if (pick < entry.weight) {
        kind = entry.kind;
        break;
      }
      pick -= entry.weight;
    }
    const scale = rng.range(CONFIG.scenery.minScale, CONFIG.scenery.maxScale);
    const radius = PROP_FOOTPRINT[kind]!.radius * scale;

    // The band is clear at `t`, but a road may pass nearby elsewhere.
    let onRoad = false;
    const hits: RouteHit[] = [];
    for (const route of routes) {
      const n = route.nearest(x, z);
      const dist = Math.hypot(x - n.pos.x, z - n.pos.z);
      if (dist < n.width / 2 + CONFIG.track.wallMargin + CONFIG.scenery.minClearance) {
        onRoad = true;
        break;
      }
      hits.push({ route, index: n.index, lateral: n.lateral, width: n.width, dist });
    }
    if (onRoad) continue;

    // Wall-graze band candidates must be provably touchable by a
    // wall grind (M11 play-test graze probe).
    const main = hits[0]!;
    const bandAnywhere = hits.some((h) => inGrazeBand(h, radius));
    if (bandAnywhere && !grazeBandSafe(main, hits, x, z, radius)) continue;

    out.push({
      x,
      z,
      kind,
      scale,
      yaw: rng.range(0, Math.PI * 2),
    });
  }
  return out;
}
