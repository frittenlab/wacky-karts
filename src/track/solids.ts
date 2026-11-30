import { CONFIG } from '../config/sim';
import { Rng } from '../core/rng';
import { Spline, type SplineSample } from './spline';
import { farShapeReach, planFarScenery, type FarShape } from './farScenery';
import { landmarkSolids, planLandmarksForTrack } from './landmarks';
import { PROP_FOOTPRINT, planScenery, propGroundY, seedFromId } from './scenery';
import type { TrackDef } from './TrackDef';
import { trackZones, type TrackZones } from './TrackQuery';

/**
 * Solid-structure collision (M11 §4.9, play-test fix): bridge pillars,
 * tunnel walls, jump-ramp flanks and roadside scenery are planned here as
 * simple shapes (circles or boxes), purely from track data like
 * planGantry/planHazards. Physics owns them - the render meshes in
 * TrackBuilder.ts are look-only and derive from the same definitions -
 * and HazardSystem applies the pushes. Everything is deterministic and
 * unit-testable headlessly.
 */

/** Fields every solid shape shares. */
interface SolidBase {
  x: number;
  z: number;
  /**
   * Vertical span [y, y + height]: a kart above or below the span skips
   * the shape (a kart on a skyway must not collide with the ground-plane
   * scenery far below, an airborne kart flies over a low flank).
   */
  y: number;
  height: number;
  /**
   * True when the AI should steer around this solid. Discrete obstacles
   * (pillars, scenery) only: wall ribbons run along the road, and their
   * circle approximations would blanket the racing line.
   */
  avoid: boolean;
}

/** A physics-owned solid shape (§4.9). */
export type SolidShape =
  | (SolidBase & { kind: 'circle'; radius: number })
  | (SolidBase & {
      kind: 'box';
      /** Direction of the halfU axis (rad, atan2(x, z) convention). */
      heading: number;
      /** Half extent along the heading axis (u). */
      halfU: number;
      /** Half extent across the heading axis (u). */
      halfV: number;
    });

/** One bridge pillar placement; shared with the render layer (M11). */
export interface PillarSpot {
  x: number;
  z: number;
  /** Base of the pillar (the ground plane the structure stands on). */
  baseY: number;
  /** Underside of the road it supports (the render meshes reach this). */
  topY: number;
  /**
   * Top of the collision shape (u): below the lowest surface the
   * supported road can present - the banked plane extends to the wall on
   * deck tracks, so a wall-pinned kart on a banked bridge sits
   * `(width/2 + wallMargin) * tan(bank)` below the centre line. Karts on
   * the bridge above must skip the pillar; karts on a road passing
   * underneath still hit it.
   */
  collideTopY: number;
}

/**
 * Plan bridge pillars along one route (pure): one candidate every
 * CONFIG.bridge.pillarSpacingU where the road runs
 * CONFIG.bridge.minClearanceU or more above the ground plane. Pillars
 * that would stand on ANY route's roadway below - including the same
 * spline's, on self-crossing figures like the Meadow figure-8 - are
 * skipped, so pillars never block (or visually spear) the drivable
 * surface. The y-guard keeps a pillar's own road from blocking itself.
 */
export function planPillars(
  spline: Spline,
  groundY: number,
  routes: readonly Spline[],
): PillarSpot[] {
  const minClear = CONFIG.bridge.minClearanceU;
  const spacing = CONFIG.bridge.pillarSpacingU;
  const radius = CONFIG.bridge.pillarRadiusU;
  const spots: PillarSpot[] = [];
  for (let d = spacing / 2; d < spline.totalLength; d += spacing) {
    const s = spline.getPointAt(d / spline.totalLength);
    if (s.pos.y - groundY < minClear) continue;
    let blocked = false;
    for (const route of routes) {
      // The y-guard has two meanings. For this spline's own samples it
      // is the self-exclusion that lets a pillar hold up its own deck
      // (and still blocks lower self-crossing arcs, figure-8). For
      // OTHER routes there is no self to exclude, so the guard is
      // dropped entirely: a branch roadway blocks a pillar at any
      // height - most importantly the near-level fork seam, where the
      // branch joins at deck height and the y-guard's 1 u window used
      // to let pillars stand flush through the branch tarmac (M14
      // play-test audit).
      const own = route === spline;
      for (const smp of route.samples) {
        if (own && smp.pos.y >= s.pos.y - 1) continue;
        const dx = s.pos.x - smp.pos.x;
        const dz = s.pos.z - smp.pos.z;
        const clear = smp.width / 2 + radius + 0.5;
        if (dx * dx + dz * dz < clear * clear) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;
    }
    if (blocked) continue;
    const bankDrop = (s.width / 2 + CONFIG.track.wallMargin) * Math.abs(Math.tan(s.bank));
    spots.push({
      x: s.pos.x,
      z: s.pos.z,
      baseY: groundY,
      topY: s.pos.y - 0.05,
      collideTopY: Math.max(
        groundY + 0.5,
        s.pos.y - 0.05 - bankDrop - CONFIG.solids.verticalToleranceU - 0.25,
      ),
    });
  }
  return spots;
}

/**
 * Thin wall boxes along both sides of a t range: one box every stepU of
 * arc, following the road curve, so collision meets the rendered wall
 * face everywhere. Arc-stepped (not sample-stepped) because ramp zones
 * are only a few u long - far shorter than the sample spacing. Shared by
 * tunnel walls and ramp flanks.
 */
function wallBoxes(
  spline: Spline,
  from: number,
  to: number,
  /** Lateral centre offset of one wall at a sample (always positive). */
  lateral: (sample: SplineSample) => number,
  /** Wall height at a sample (u); frac runs 0 (range start) to 1 (end). */
  heightAt: (sample: SplineSample, frac: number) => number,
): SolidShape[] {
  const out: SolidShape[] = [];
  const thickness = CONFIG.solids.wallThicknessU;
  const length = spline.totalLength;
  const span = mod1(to - from) || 1;
  const spanU = span * length;
  const stepU = 2;
  const startU = from * length;
  for (let d = 0; d < spanU; d += stepU) {
    const segU = Math.min(stepU, spanU - d);
    const s = spline.getPointAt(mod1((startU + d) / length));
    const s2 = spline.getPointAt(mod1((startU + d + segU) / length));
    const frac = d / spanU;
    const half = lateral(s);
    const nx = (s.normal.x + s2.normal.x) / 2;
    const nz = (s.normal.z + s2.normal.z) / 2;
    const mx = (s.pos.x + s2.pos.x) / 2;
    const mz = (s.pos.z + s2.pos.z) / 2;
    const halfU = segU / 2 + 0.05;
    const heading = Math.atan2(s.tangent.x + s2.tangent.x, s.tangent.z + s2.tangent.z);
    const y = (s.pos.y + s2.pos.y) / 2;
    const height = heightAt(s, frac);
    for (const side of [-1, 1] as const) {
      out.push({
        kind: 'box',
        x: mx + nx * side * half,
        z: mz + nz * side * half,
        y,
        height,
        heading,
        halfU,
        halfV: thickness / 2,
        avoid: false,
      });
    }
  }
  return out;
}

/** x mod 1, always in [0,1). */
function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}

/**
 * True when a kart on some route's road surface can reach the shape:
 * the route must pass close enough laterally (karts live within the wall
 * line) AND the road surface height must fall inside the shape's span.
 * Only reachable solids take part in AI avoidance - a pylon on the
 * ground far below a skyway must not scare the AI, and a pillar's own
 * bridge deck above it is not "reachable" from below.
 */
function reachableFromRoad(
  routes: readonly Spline[],
  s: { x: number; z: number; y: number; height: number; radius: number },
): boolean {
  const tol = CONFIG.solids.verticalToleranceU;
  for (const route of routes) {
    const n = route.nearest(s.x, s.z);
    const lateralReach = n.width / 2 + CONFIG.track.wallMargin + s.radius + CONFIG.collision.radius;
    if (Math.abs(n.lateral) > lateralReach) continue;
    if (s.y <= n.pos.y + 2.5 && s.y + s.height >= n.pos.y - tol) return true;
  }
  return false;
}

/**
 * Plan every solid structure on a track (pure, deterministic): bridge
 * pillars on all routes, tunnel arch walls and jump-ramp flanks along
 * their zone ranges, and roadside scenery props. Applied by
 * HazardSystem; rendered from the same definitions by TrackBuilder.
 */
export function planSolids(
  def: TrackDef,
  spline: Spline,
  /**
   * Prebuilt branch splines, parallel to `def.altRoutes` (M19
   * TrackLayout); built from the def when omitted.
   */
  prebuiltBranches?: readonly Spline[],
): SolidShape[] {
  const groundY = propGroundY(def.offroadSurface ?? { kind: 'deck' });
  const branches: readonly Spline[] =
    prebuiltBranches ??
    (def.altRoutes ?? []).map(
      (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
    );
  const routes: Spline[] = [spline, ...branches];
  const solids: SolidShape[] = [];

  // Bridge pillars (every route; skipped on any roadway below). The
  // collision span stops below the supported deck (see PillarSpot), so
  // only karts on a lower road - or on the ground under the bridge -
  // ever hit one.
  for (const route of routes) {
    for (const spot of planPillars(route, groundY, routes)) {
      const shape = {
        kind: 'circle' as const,
        x: spot.x,
        z: spot.z,
        y: spot.baseY,
        height: spot.collideTopY - spot.baseY,
        radius: CONFIG.bridge.pillarRadiusU,
      };
      solids.push({ ...shape, avoid: reachableFromRoad(routes, shape) });
    }
  }

  // Tunnel arch walls (main loop; the render extrudes the same ranges).
  const thickness = CONFIG.solids.wallThicknessU;
  for (const range of def.tunnels ?? []) {
    solids.push(
      ...wallBoxes(
        spline,
        range.from,
        range.to,
        (smp) => smp.width / 2 + CONFIG.tunnel.wallOffsetU + thickness / 2,
        () => CONFIG.tunnel.heightU,
      ),
    );
  }

  // Jump-ramp flanks (main loop + branches): thin walls along both sides
  // of the wedge, as tall as the wedge at that arc position, so a kart
  // cannot clip into the ramp from the side.
  const zoneSets: { spline: Spline; zones: TrackZones }[] = [
    { spline, zones: trackZones(def, spline.totalLength) },
    ...(def.altRoutes?.map((alt, i) => ({
      spline: branches[i]!,
      zones: trackZones(alt, branches[i]!.totalLength),
    })) ?? []),
  ];
  for (const { spline: route, zones } of zoneSets) {
    for (const zone of zones.ramps) {
      solids.push(
        ...wallBoxes(
          route,
          zone.from,
          zone.to,
          (smp) => (smp.width / 2) * CONFIG.ramps.widthFrac + thickness / 2,
          (_smp, frac) => 0.05 + CONFIG.ramps.lipHeight * (1 - frac),
        ),
      );
    }
  }

  // Roadside scenery (main loop; same seeded plan the renderer uses,
  // including the branch-roadway clearance so props never block a route).
  const style = def.scenery ?? 'forest';
  for (const p of planScenery(spline, style, new Rng(seedFromId(def.id)), branches)) {
    const foot = PROP_FOOTPRINT[p.kind];
    const shape = {
      kind: 'circle' as const,
      x: p.x,
      z: p.z,
      y: groundY,
      height: foot.height * p.scale,
      radius: foot.radius * p.scale,
    };
    solids.push({ ...shape, avoid: reachableFromRoad(routes, shape) });
  }

  // M13 landmarks (barn, windmill, grandstand, water tower, mine, arch
  // feet): the same seeded plan the renderer uses. They all stand far
  // beyond kart reach, so they join the solid world with avoid: false -
  // present for honesty (a falling kart can never pass through them),
  // invisible to the AI, and inert for the test-pinned M12 outcomes.
  for (const s of landmarkSolids(planLandmarksForTrack(def, spline, branches))) {
    solids.push({
      kind: 'circle',
      x: s.x,
      z: s.z,
      y: s.y,
      height: s.height,
      radius: s.radius,
      avoid: false,
    });
  }

  // M16 far scenery (skyline towers, mesas, hills): the shared
  // farScenery plan clears every route's corridor with the real
  // bounding-box footprint, so by construction nothing here is within
  // kart reach. Anything that still is (retuned radii, a new track
  // whose road reaches past the ring) joins the solid world as a box -
  // the drive-through-buildings fix's safety net.
  solids.push(...farScenerySolids(planFarScenery(style, routes), routes));

  return solids;
}

/**
 * Box solids for far shapes within kart reach (M16). A safety net, not
 * the primary mechanism: planFarScenery already pushes every shape out
 * of the corridor, so a healthy plan yields none. Heading follows the
 * box convention of wallBoxes (atan2(x, z) of the heading axis, which
 * for a yaw-rotated box is the local +z axis, i.e. the depth).
 */
export function farScenerySolids(
  shapes: readonly FarShape[],
  routes: readonly Spline[],
): SolidShape[] {
  const out: SolidShape[] = [];
  for (const shape of shapes) {
    const y = shape.y - shape.height / 2;
    // Reachability probe uses the same conservative reach circle as the
    // corridor clearance, so the two can never disagree.
    const probe = { x: shape.x, z: shape.z, y, height: shape.height, radius: farShapeReach(shape) };
    if (!reachableFromRoad(routes, probe)) continue;
    out.push({
      kind: 'box',
      x: shape.x,
      z: shape.z,
      y,
      height: shape.height,
      heading: shape.yaw,
      halfU: shape.depth / 2,
      halfV: shape.width / 2,
      avoid: true,
    });
  }
  return out;
}
