import { CONFIG } from '../config/sim';
import { Rng } from '../core/rng';
import type { Spline } from './spline';
import type { OffroadSurface, SceneryStyle, TrackDef } from './TrackDef';
import { propGroundY, seedFromId } from './scenery';

/**
 * M13 banner planning (PLAN.md §7 M13): the game logo, slogans and
 * fictional sponsors as trackside boards. Pure and deterministic like
 * planScenery; the canvas-textured meshes are built by render/banners.ts
 * from this plan. Boards are always either beyond a grinding kart's
 * reach (roadside stands) or above the 2.5 u reach ceiling the hazard
 * and graze probes use (bridge / wall / holo mounts, like the gantry
 * cloth), so no banner carries collision - and every placement is
 * validated against that exact criterion for every route before it is
 * emitted (bannerClearsRoutes).
 */

/** Where a board is mounted; drives the render style and height. */
export type BannerMount = 'roadside' | 'bridge' | 'wall' | 'skyline' | 'holo';

/** Board look per scenery style (PLAN.md M13 style table). */
export type BannerStyle = 'wood' | 'rock' | 'neon';

export interface BannerPlacement {
  x: number;
  /**
   * Board bottom, world y (u). The containment check treats [y, y+heightU]
   * as the board's vertical extent; render centres the mesh at
   * y + heightU/2.
   */
  y: number;
  z: number;
  /** Ground/road surface under the mount (u); legs and pylons stand on it. */
  baseY: number;
  /**
   * Yaw for rotation.y (rad, atan2(x, z) convention) so the board's
   * face aims at its audience (the road, or the world centre for
   * skyline billboards).
   */
  heading: number;
  widthU: number;
  heightU: number;
  /** Index into CONFIG.banners.texts. */
  textIndex: number;
  mount: BannerMount;
  /** True for animated neon boards (scroll / blink). */
  animated: boolean;
}

/** Board look for a scenery style. */
export function bannerStyleFor(style: SceneryStyle): BannerStyle {
  return style === 'forest' ? 'wood' : style === 'desert' ? 'rock' : 'neon';
}

/** Half depth of a banner board (u); the reach check treats it as the footprint. */
export const BANNER_HALF_DEPTH = 0.12;

/**
 * The M13 containment criterion for a decoration: a board is fine when
 * no route's karts can reach it - i.e. for every route, either its
 * surface stays outside kart body reach of the wall line, or the board
 * sits wholly above the 2.5 u reach ceiling the hazard and graze
 * probes use. Every emitted placement passes this for every route.
 * Exported so the M13 test pins placements against the exact same
 * criterion.
 */
export function bannerClearsRoutes(
  routes: readonly Spline[],
  b: { x: number; y: number; z: number; heightU: number },
): boolean {
  const reach = CONFIG.collision.radius + BANNER_HALF_DEPTH;
  const tol = CONFIG.solids.verticalToleranceU;
  for (const route of routes) {
    const n = route.nearest(b.x, b.z);
    const dist = Math.hypot(b.x - n.pos.x, b.z - n.pos.z);
    const boundary = n.width / 2 + CONFIG.track.wallMargin;
    if (dist - BANNER_HALF_DEPTH > boundary + reach) continue; // out of horizontal reach
    if (b.y > n.pos.y + 2.5 || b.y + b.heightU < n.pos.y - tol) continue; // out of vertical reach
    return false;
  }
  return true;
}

/** Wrap an angle to (-pi, pi]. */
function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** True when the track is locally straight at `t` (heading steady over ±6 u). */
function straightAt(spline: Spline, t: number): boolean {
  const length = spline.totalLength;
  const p = spline.getPointAt(t);
  const ahead = spline.getPointAt((t + 6 / length) % 1);
  const behind = spline.getPointAt((t - 6 / length + 1) % 1);
  const turn = Math.abs(
    wrapAngle(
      Math.atan2(ahead.tangent.x, ahead.tangent.z) - Math.atan2(behind.tangent.x, behind.tangent.z),
    ),
  );
  const mid = Math.abs(
    wrapAngle(
      Math.atan2(p.tangent.x, p.tangent.z) - Math.atan2(behind.tangent.x, behind.tangent.z),
    ),
  );
  return turn <= 0.12 && mid <= 0.06;
}

/**
 * Roadside stands on the main straights (M13): boards on posts at
 * standoffU beyond the wall line - past kart body reach - alternating
 * through the slogan and sponsor texts (the logo belongs to the gantry
 * and the skyline billboards).
 */
function planRoadside(spline: Spline, groundY: number, rng: Rng, out: BannerPlacement[]): void {
  const count = CONFIG.banners.roadsideCount;
  const texts = CONFIG.banners.texts
    .map((entry, i) => ({ entry, i }))
    .filter((e) => e.entry.kind !== 'logo');
  if (texts.length === 0) return;
  const spacing = spline.totalLength / (count + 1);
  let placed = 0;
  for (let i = 0; i < count * 8 && placed < count; i++) {
    const t =
      ((spacing * (placed + 1) + rng.range(-spacing * 0.3, spacing * 0.3)) / spline.totalLength +
        1) %
      1;
    if (!straightAt(spline, t)) continue;
    const p = spline.getPointAt(t);
    // Not on a bridge: the legs need ground to stand on, and bridge
    // sections get the elevated hoardings instead.
    if (p.pos.y - groundY >= CONFIG.bridge.minClearanceU) continue;
    const side = rng.chance(0.5) ? -1 : 1;
    const lateral = side * (p.width / 2 + CONFIG.track.wallMargin + CONFIG.banners.standoffU);
    out.push({
      x: p.pos.x + p.normal.x * lateral,
      // Board bottom; the centre lands at boardCenterHeightU above the road.
      y: p.pos.y + CONFIG.banners.boardCenterHeightU - CONFIG.banners.boardHeightU / 2,
      z: p.pos.z + p.normal.z * lateral,
      baseY: p.pos.y,
      // Face the road: board normal = -side * road normal.
      heading: Math.atan2(-side * p.normal.x, -side * p.normal.z),
      widthU: CONFIG.banners.boardWidthU,
      heightU: CONFIG.banners.boardHeightU,
      textIndex: texts[placed % texts.length]!.i,
      mount: 'roadside',
      animated: false,
    });
    placed++;
  }
}

/**
 * Bridge-side and wall-mounted boards (M13): meadow bridges carry
 * hoardings above the guardrail; desert walls carry faded painted
 * signs. Both sit at elevatedHeightU above the road - above the probes'
 * 2.5 u reach ceiling - just outside the wall line.
 */
function planElevated(
  spline: Spline,
  groundY: number,
  rng: Rng,
  mount: 'bridge' | 'wall',
  out: BannerPlacement[],
): void {
  const texts = CONFIG.banners.texts
    .map((entry, i) => ({ entry, i }))
    .filter((e) => e.entry.kind !== 'logo');
  if (texts.length === 0) return;
  const length = spline.totalLength;
  const step = 34 / length; // one board every ~34 u of bridge/wall
  let placed = 0;
  for (let t = step; t < 1 && placed < 8; t += step) {
    const p = spline.getPointAt(t);
    const isBridge = p.pos.y - groundY >= CONFIG.bridge.minClearanceU;
    if (mount === 'bridge' ? !isBridge : isBridge) continue;
    if (!straightAt(spline, t)) continue;
    for (const side of [-1, 1] as const) {
      if (!rng.chance(0.75)) continue;
      const lateral = side * (p.width / 2 + CONFIG.track.wallMargin + 0.35);
      out.push({
        x: p.pos.x + p.normal.x * lateral,
        y: p.pos.y + CONFIG.banners.elevatedHeightU,
        z: p.pos.z + p.normal.z * lateral,
        baseY: p.pos.y,
        heading: Math.atan2(-side * p.normal.x, -side * p.normal.z),
        widthU: CONFIG.banners.boardWidthU,
        heightU: CONFIG.banners.boardHeightU,
        textIndex: texts[placed % texts.length]!.i,
        mount,
        animated: false,
      });
      placed++;
    }
  }
}

/**
 * Neon skyline billboards (M13): giant panels on the distant city ring,
 * facing the world centre. The logo text is included here (plus the
 * gantry) per the plan's "giant billboards on Neon Skyway's
 * skyscrapers". Animated: scrolling text and blinking borders.
 */
function planSkyline(rng: Rng, out: BannerPlacement[]): void {
  const count = CONFIG.banners.skylineBillboardCount;
  const sky = CONFIG.sky;
  for (let i = 0; i < count; i++) {
    const angle = rng.range(0, Math.PI * 2);
    const radius = rng.range(sky.skylineRadiusMinU, sky.skylineRadiusMaxU);
    const height = rng.range(45, 115);
    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;
    out.push({
      x,
      y: height,
      z,
      baseY: height,
      // Face the world centre (where the track is).
      heading: Math.atan2(-x, -z),
      widthU: CONFIG.banners.skylineBillboardWidthU,
      heightU: CONFIG.banners.skylineBillboardHeightU,
      textIndex: i % CONFIG.banners.texts.length,
      mount: 'skyline',
      animated: true,
    });
  }
}

/**
 * Neon holographic signs (M13): translucent glowing planes on pylons
 * beside the road, high enough (elevatedHeightU) to be out of reach.
 */
function planHolo(spline: Spline, rng: Rng, out: BannerPlacement[]): void {
  const texts = CONFIG.banners.texts
    .map((entry, i) => ({ entry, i }))
    .filter((e) => e.entry.kind === 'sponsor');
  if (texts.length === 0) return;
  const count = 4;
  for (let i = 0; i < count; i++) {
    const t = rng.range(0, 1);
    const p = spline.getPointAt(t);
    const side = rng.chance(0.5) ? -1 : 1;
    const lateral = side * (p.width / 2 + CONFIG.track.wallMargin + CONFIG.banners.standoffU);
    out.push({
      x: p.pos.x + p.normal.x * lateral,
      y: p.pos.y + CONFIG.banners.elevatedHeightU + 1.6,
      z: p.pos.z + p.normal.z * lateral,
      baseY: p.pos.y,
      heading: Math.atan2(-side * p.normal.x, -side * p.normal.z),
      widthU: CONFIG.banners.boardWidthU * 0.9,
      heightU: CONFIG.banners.boardHeightU * 0.9,
      textIndex: texts[i % texts.length]!.i,
      mount: 'holo',
      animated: true,
    });
  }
}

/**
 * Plan every banner on a track (pure, deterministic per seed). The
 * scenery style picks the mounts: forest gets roadside stands and
 * bridge hoardings, desert roadside stands and wall signs, neon holo
 * signs and skyline billboards. Every placement is finally validated
 * against the containment criterion for every route (including the
 * branches), so no board can ever sit inside a kart's reach.
 */
export function planBanners(
  def: Pick<TrackDef, 'offroadSurface' | 'scenery'>,
  spline: Spline,
  rng: Rng,
  extraRoutes: readonly Spline[] = [],
): BannerPlacement[] {
  const style: SceneryStyle = def.scenery ?? 'forest';
  const surface: OffroadSurface = def.offroadSurface ?? { kind: 'deck' };
  const groundY = propGroundY(surface);
  const routes = [spline, ...extraRoutes];
  const raw: BannerPlacement[] = [];

  if (style === 'forest') {
    planRoadside(spline, groundY, rng, raw);
    planElevated(spline, groundY, rng, 'bridge', raw);
  } else if (style === 'desert') {
    planRoadside(spline, groundY, rng, raw);
    planElevated(spline, groundY, rng, 'wall', raw);
  } else {
    planHolo(spline, rng, raw);
    planSkyline(rng, raw);
  }

  return raw.filter((b) => bannerClearsRoutes(routes, b));
}

/** Deterministic banner seed for a track id (shared by render + tests). */
export function bannersSeedFor(id: string): number {
  return seedFromId(`${id}:banners`);
}

/** Plan + seed in one step, so the renderer and tests share one plan. */
export function planBannersForTrack(
  def: Pick<TrackDef, 'id' | 'offroadSurface' | 'scenery'>,
  spline: Spline,
  extraRoutes: readonly Spline[] = [],
): BannerPlacement[] {
  return planBanners(def, spline, new Rng(bannersSeedFor(def.id)), extraRoutes);
}
