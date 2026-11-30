import { CONFIG } from '../config/sim';
import { Rng } from '../core/rng';
import { seedFromId } from './scenery';
import type { Spline } from './spline';
import type { SceneryStyle, TrackDef } from './TrackDef';

/**
 * M13 landmark planning (PLAN.md §7 M13): per-track set pieces - the
 * meadow farm (barn, windmill, pond) and start-line grandstand, the
 * desert water tower, mine entrance and rock arches, and the neon
 * floating platforms. Pure and deterministic like planScenery: the
 * render meshes in render/landmarks.ts derive from this plan, and the
 * large pieces register solid circles via track/solids.ts
 * (landmarkSolids). Everything stands far beyond the wall line, so no
 * landmark is reachable from the road and the AI's world (and the
 * test-pinned M12 outcomes) are untouched.
 */

/** Meadow fence post (and rail segment start), instanced by the render layer. */
export interface FencePost {
  x: number;
  z: number;
  /** Which side of the road (-1 right, 1 left); rails join same-side neighbours. */
  side: -1 | 1;
  /** Travel heading at the post (rad); rails run post to post. */
  heading: number;
  /** Ground height under the post (the terrain plane, u). */
  y: number;
}

/** One floating platform below the neon skyway. */
export interface NeonPlatform {
  x: number;
  z: number;
  /** Hover height (world y, u): below the deck, above the void floor. */
  y: number;
  /** Uniform size scale (u). */
  size: number;
  /** Deterministic bob phase (rad). */
  phase: number;
}

/** A landmark's collision circle; consumed by track/solids.ts and the render layer alike. */
export interface LandmarkSolid {
  x: number;
  z: number;
  y: number;
  height: number;
  radius: number;
}

/** The farm's parts in world space; render meshes and solids derive from this. */
export function farmParts(farm: NonNullable<LandmarkPlan['farm']>): {
  barn: LandmarkSolid & { yaw: number };
  windmill: LandmarkSolid;
  pond: { x: number; z: number; radius: number };
} {
  const g = CONFIG.landmarks.farm;
  // yaw is the direction the farm faces (towards the road).
  const fx = Math.sin(farm.yaw);
  const fz = Math.cos(farm.yaw);
  const rx = Math.cos(farm.yaw);
  const rz = -Math.sin(farm.yaw);
  return {
    barn: {
      x: farm.x - fx * 2,
      z: farm.z - fz * 2,
      y: farm.y,
      height: g.barnHeight,
      radius: g.barnRadius,
      yaw: farm.yaw,
    },
    windmill: {
      x: farm.x + rx * 8,
      z: farm.z + rz * 8,
      y: farm.y,
      height: g.windmillHeight,
      radius: g.windmillRadius,
    },
    pond: {
      x: farm.x - rx * 7 + fx * 3,
      z: farm.z - rz * 7 + fz * 3,
      radius: g.pondRadius,
    },
  };
}

/** The two feet of a rock arch (its collision circles). */
export function archFeet(arch: { x: number; z: number; y: number; yaw: number }): LandmarkSolid[] {
  const g = CONFIG.landmarks.arch;
  const rx = Math.cos(arch.yaw);
  const rz = -Math.sin(arch.yaw);
  return [-1, 1].map((side) => ({
    x: arch.x + rx * side * (g.span / 2),
    z: arch.z + rz * side * (g.span / 2),
    y: arch.y,
    height: g.span / 2 + 1,
    radius: g.thickness / 2 + 0.4,
  }));
}

/**
 * Every collision circle a plan implies (pure). All of them stand far
 * beyond kart reach - the planner's findSite guarantees the surface
 * gap - so they join the solid world with avoid: false and never
 * disturb the AI or the test-pinned M12 outcomes.
 */
export function landmarkSolids(plan: LandmarkPlan): LandmarkSolid[] {
  const out: LandmarkSolid[] = [];
  const g = CONFIG.landmarks;
  if (plan.grandstand) {
    const rows = g.grandstand.tiers * g.grandstand.rowsPerTier;
    out.push({
      x: plan.grandstand.x,
      z: plan.grandstand.z,
      y: plan.grandstand.y,
      height: rows * g.grandstand.rowRise + 2,
      radius: g.grandstand.radius,
    });
  }
  if (plan.farm) {
    const parts = farmParts(plan.farm);
    out.push({
      x: parts.barn.x,
      z: parts.barn.z,
      y: parts.barn.y,
      height: parts.barn.height,
      radius: parts.barn.radius,
    });
    out.push({
      x: parts.windmill.x,
      z: parts.windmill.z,
      y: parts.windmill.y,
      height: parts.windmill.height,
      radius: parts.windmill.radius,
    });
  }
  if (plan.waterTower) {
    out.push({
      x: plan.waterTower.x,
      z: plan.waterTower.z,
      y: plan.waterTower.y,
      height: g.waterTower.legHeight + g.waterTower.tankHeight,
      radius: g.waterTower.radius,
    });
  }
  if (plan.mine) {
    out.push({
      x: plan.mine.x,
      z: plan.mine.z,
      y: plan.mine.y,
      height: g.mine.height,
      radius: g.mine.radius,
    });
  }
  for (const arch of plan.arches) out.push(...archFeet(arch));
  return out;
}

/** Everything the render layer and tests need (M13). */
export interface LandmarkPlan {
  /** Farm cluster centre (forest only): barn + windmill + pond. */
  farm: { x: number; z: number; y: number; yaw: number } | null;
  /** Grandstand with crowd (forest only), near the start straight. */
  grandstand: { x: number; z: number; y: number; yaw: number } | null;
  /** Water tower (desert only). */
  waterTower: { x: number; z: number; y: number } | null;
  /** Mine entrance with rails (desert only). */
  mine: { x: number; z: number; y: number; yaw: number } | null;
  /** Freestanding rock arches (desert only). */
  arches: { x: number; z: number; y: number; yaw: number }[];
  /** Floating platforms (neon only). */
  platforms: NeonPlatform[];
  /** Fence posts along the straights (forest only). */
  fences: FencePost[];
}

/** A candidate's circle footprint must clear every route's roadway. */
function clearsRoutes(
  routes: readonly Spline[],
  x: number,
  z: number,
  radius: number,
  surfaceGap: number,
): boolean {
  for (const route of routes) {
    const n = route.nearest(x, z);
    const need = n.width / 2 + CONFIG.track.wallMargin + surfaceGap + radius;
    if (Math.hypot(x - n.pos.x, z - n.pos.z) < need) return false;
  }
  return true;
}

/**
 * Scan deterministic arc candidates for a cluster site: straight-ish
 * sections (a farm reads best beside a straight), at least `lateral`
 * from the centre-line, clearing every route by radius + surfaceGap.
 * `avoidNear` skips candidates within 30 u (arc) of it.
 */
function findSite(
  spline: Spline,
  routes: readonly Spline[],
  rng: Rng,
  opts: {
    lateral: number;
    radius: number;
    surfaceGap: number;
    avoidNear?: number;
    tMin?: number;
    tMax?: number;
    straight?: boolean;
  },
): { x: number; z: number; y: number; heading: number; side: -1 | 1 } | null {
  const tMin = opts.tMin ?? 0;
  const tMax = opts.tMax ?? 1;
  for (let attempt = 0; attempt < 60; attempt++) {
    const t = rng.range(tMin, tMax);
    if (opts.avoidNear !== undefined && Math.abs(t - opts.avoidNear) < 0.06) continue;
    const p = spline.getPointAt(t);
    if (opts.straight) {
      const ahead = spline.getPointAt((t + 6 / spline.totalLength) % 1);
      const behind = spline.getPointAt((t - 6 / spline.totalLength + 1) % 1);
      const h1 = Math.atan2(p.tangent.x, p.tangent.z);
      const h2 = Math.atan2(behind.tangent.x, behind.tangent.z);
      const h3 = Math.atan2(ahead.tangent.x, ahead.tangent.z);
      const turn = Math.abs(wrapAngle(h3 - h2));
      if (turn > 0.12 || Math.abs(wrapAngle(h1 - h2)) > 0.06) continue;
    }
    const side = rng.chance(0.5) ? -1 : 1;
    const lateral = side * (p.width / 2 + CONFIG.track.wallMargin + opts.lateral);
    const x = p.pos.x + p.normal.x * lateral;
    const z = p.pos.z + p.normal.z * lateral;
    if (!clearsRoutes(routes, x, z, opts.radius, opts.surfaceGap)) continue;
    return {
      x,
      z,
      y: p.pos.y,
      heading: Math.atan2(p.tangent.x, p.tangent.z),
      side,
    };
  }
  return null;
}

/** Wrap an angle to (-pi, pi]. */
function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * Plan the straights' fence posts (forest only, M13): one post every
 * CONFIG.banners.fencePostSpacingU along low-curvature sections, on
 * both sides at fenceStandoffU beyond the wall line - past a grinding
 * kart's reach, so the fence carries no collision. Posts that would
 * land on another route's roadway (fork crossings) are skipped.
 */
function planFences(
  spline: Spline,
  routes: readonly Spline[],
  groundY: number,
  surface: { kind: 'ground'; y: number } | { kind: 'deck' },
): FencePost[] {
  const spacing = CONFIG.banners.fencePostSpacingU;
  const standoff = CONFIG.banners.fenceStandoffU;
  const posts: FencePost[] = [];
  const length = spline.totalLength;
  for (let i = 0; i * spacing < length && posts.length < CONFIG.banners.fenceMaxPosts; i++) {
    const t = (i * spacing) / length;
    const p = spline.getPointAt(t);
    // Straight enough for a fence run? (Curvy fences would clip bends.)
    const ahead = spline.getPointAt((t + 4 / length) % 1);
    const behind = spline.getPointAt((t - 4 / length + 1) % 1);
    const turn = Math.abs(
      wrapAngle(
        Math.atan2(ahead.tangent.x, ahead.tangent.z) -
          Math.atan2(behind.tangent.x, behind.tangent.z),
      ),
    );
    if (turn > 0.1) continue;
    const heading = Math.atan2(p.tangent.x, p.tangent.z);
    const baseY = surface.kind === 'ground' ? surface.y : groundY;
    for (const side of [-1, 1] as const) {
      const lateral = side * (p.width / 2 + CONFIG.track.wallMargin + standoff);
      const x = p.pos.x + p.normal.x * lateral;
      const z = p.pos.z + p.normal.z * lateral;
      // Never within a grinding kart's reach on another route (fork /
      // crossing): kart body radius plus the post's half diagonal.
      let blocked = false;
      for (const route of routes) {
        const n = route.nearest(x, z);
        if (
          Math.hypot(x - n.pos.x, z - n.pos.z) <
          n.width / 2 + CONFIG.track.wallMargin + CONFIG.collision.radius + 0.15
        ) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      posts.push({ x, z, side, heading, y: baseY });
    }
  }
  return posts;
}

/**
 * Plan every landmark for a track (pure, deterministic per seed). The
 * scenery style picks the set: forest gets the farm, grandstand and
 * fences; desert the water tower, mine and arches; neon the floating
 * platforms.
 */
export function planLandmarks(
  def: Pick<TrackDef, 'offroadSurface' | 'scenery'>,
  spline: Spline,
  rng: Rng,
  extraRoutes: readonly Spline[] = [],
): LandmarkPlan {
  const style: SceneryStyle = def.scenery ?? 'forest';
  const surface = def.offroadSurface ?? { kind: 'deck' as const };
  const groundY = surface.kind === 'ground' ? surface.y : -0.05;
  const routes = [spline, ...extraRoutes];
  const lateral = CONFIG.landmarks.lateral;
  const gap = CONFIG.flora.surfaceGap;

  const plan: LandmarkPlan = {
    farm: null,
    grandstand: null,
    waterTower: null,
    mine: null,
    arches: [],
    platforms: [],
    fences: [],
  };

  if (style === 'forest') {
    // Grandstand first (claims the start straight), farm away from it.
    const stand = findSite(spline, routes, rng, {
      lateral: CONFIG.landmarks.grandstand.radius + 2,
      radius: CONFIG.landmarks.grandstand.radius,
      surfaceGap: gap,
      tMin: 0.01,
      tMax: 0.06,
      straight: true,
    });
    if (stand) {
      // Face the road: yaw turns the stand's local +Z towards it.
      plan.grandstand = {
        x: stand.x,
        z: stand.z,
        y: groundY,
        yaw: stand.heading - (stand.side * Math.PI) / 2,
      };
    }
    const farm = findSite(spline, routes, rng, {
      lateral,
      radius: CONFIG.landmarks.farm.barnRadius + 2,
      surfaceGap: gap,
      avoidNear: 0.035,
      tMin: 0.25,
      tMax: 0.75,
      straight: true,
    });
    if (farm) {
      plan.farm = {
        x: farm.x,
        z: farm.z,
        y: groundY,
        yaw: farm.heading - (farm.side * Math.PI) / 2,
      };
    }
    plan.fences = planFences(spline, routes, groundY, surface);
  } else if (style === 'desert') {
    const tower = findSite(spline, routes, rng, {
      lateral,
      radius: CONFIG.landmarks.waterTower.radius,
      surfaceGap: gap,
      tMin: 0.1,
      tMax: 0.9,
      straight: true,
    });
    if (tower) plan.waterTower = { x: tower.x, z: tower.z, y: groundY };
    const mine = findSite(spline, routes, rng, {
      lateral,
      radius: CONFIG.landmarks.mine.radius,
      surfaceGap: gap,
      tMin: 0.1,
      tMax: 0.9,
      straight: true,
    });
    if (mine)
      plan.mine = {
        x: mine.x,
        z: mine.z,
        y: groundY,
        yaw: mine.heading - (mine.side * Math.PI) / 2,
      };
    for (let i = 0; i < CONFIG.landmarks.arch.count; i++) {
      // The site circle must include the feet (span/2 out, each with
      // thickness/2 + 0.4 radius): they are collision solids, so the
      // whole foot circle - not just the arch centre - has to clear
      // kart reach.
      const arch = findSite(spline, routes, rng, {
        lateral: CONFIG.landmarks.lateral + 6,
        radius: CONFIG.landmarks.arch.span / 2 + CONFIG.landmarks.arch.thickness / 2 + 0.4,
        surfaceGap: gap,
        tMin: 0.05,
        tMax: 0.95,
      });
      if (arch) {
        plan.arches.push({
          x: arch.x,
          z: arch.z,
          y: groundY,
          yaw: rng.range(0, Math.PI * 2),
        });
      }
    }
  } else {
    // Neon: floating platforms below and beside the deck. Unreachable by
    // construction (far below the road, beyond the wall line), so they
    // carry no collision and never enter the AI's world.
    for (let i = 0; i < CONFIG.landmarks.platform.count; i++) {
      const t = rng.range(0, 1);
      const p = spline.getPointAt(t);
      const side = rng.chance(0.5) ? -1 : 1;
      const lateral = side * rng.range(14, 34);
      plan.platforms.push({
        x: p.pos.x + p.normal.x * lateral,
        z: p.pos.z + p.normal.z * lateral,
        // Between the void floor and at least 4 u under the deck: never
        // level with a road surface a kart drives on.
        y: Math.max(Math.min(p.pos.y - rng.range(12, 34), p.pos.y - 4), groundY + 2),
        size: CONFIG.landmarks.platform.size * rng.range(0.7, 1.3),
        phase: rng.range(0, Math.PI * 2),
      });
    }
  }

  return plan;
}

/** Deterministic landmark seed for a track id (shared by physics + render). */
export function landmarksSeedFor(id: string): number {
  return seedFromId(`${id}:landmarks`);
}

/** Plan + seed in one step, so physics and render share one plan. */
export function planLandmarksForTrack(
  def: Pick<TrackDef, 'id' | 'offroadSurface' | 'scenery'>,
  spline: Spline,
  extraRoutes: readonly Spline[] = [],
): LandmarkPlan {
  return planLandmarks(def, spline, new Rng(landmarksSeedFor(def.id)), extraRoutes);
}
