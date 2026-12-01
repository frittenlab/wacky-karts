import * as THREE from 'three';
import { CONFIG, trackLookFor, type TrackSurfaceLook } from '../config';
import { Spline, type SplineSample } from '../track/spline';
import type { TrackDef, TrackTheme } from '../track/TrackDef';
import { tInRange, trackZones, type TrackZones } from '../track/TrackQuery';
import { DECK_SURFACE, surfaceHeightAt, type OffroadSurface } from '../track/surface';
import { barrierKindFor, planBarriers } from '../track/barriers';
import { makeCrossingCuts, makeSelfCuts, type CrossingCutFn } from '../track/crossings';
import { planGantry, type GantryPlan } from '../track/gantry';
import { propGroundY } from '../track/scenery';
import { planPillars } from '../track/solids';
import { buildBanners } from './banners';
import { makeCanvasTexture } from './canvasTexture';
import { buildLandmarks } from './landmarks';
import { makeLogoTexture } from './logo';
import { createTrackSurfaces, type TrackSurfaces } from './materials';
import { buildFloraForTrack, buildSceneryForTrack } from './scenery';
import { chunkInstances } from './instancing';
import { buildTerrain } from './terrain';
import { makeTerrainField } from '../track/terrain';
import type { AssetLibrary } from './assets';
import type { GraphicsPreset } from './graphicsSettings';

/**
 * What buildTrack needs from the live game to build the M15 textured
 * look: the committed asset bundle (null stays procedural) and the
 * active graphics preset.
 */
export interface TrackRenderContext {
  assets: AssetLibrary | null;
  preset: GraphicsPreset;
}

/**
 * Builds all track meshes from a TrackDef + Spline (PLAN.md §4.4): road
 * ribbon, curbs, runoff skirt, walls, ground, markings, the start line,
 * boost pads, jump ramps, edge lights, barriers - and, since M11, the
 * start/finish gantry, bridge under-structure, tunnel arches and the
 * alternative-route branch roadways. Everything is low-poly geometry
 * generated in code - no external assets.
 *
 * M9: the runoff skirt and wall bases are built from the same
 * `surfaceHeightAt` function kart physics stands on, so wheels can never
 * float above or sink into the visible ground. M11 extends that rule to
 * the road and curb ribbons themselves: they follow the banked plane
 * `pos.y + lateral * tan(bank)`, exactly the surface physics drives on.
 * M13 play-test fix: where a route runs over another (figure-8 bridges,
 * branches below decks), the upper route's skirt, wall and girder quads
 * are cut open over the lower road's corridor (track/crossings.ts) -
 * visual only, like the M11 fork cuts.
 */

type OffsetFn = (s: SplineSample) => number;

/** Per-sample ribbon edge data, reused by the crossing cut (M13 fix). */
interface RibbonEdge {
  iOff: number;
  oOff: number;
  iy: number;
  oy: number;
}

/**
 * The owning road's banked surface level at a lateral offset, clamped
 * to the tarmac (the on-road half of surfaceHeightAt, M11). The crossing
 * cuts measure "clearly below" against this, not the centre-line y: on
 * a banked bridge the edge structures (skirt, girder, wall) sit up to
 * half-width x tan(bank) above the centre line, and a branch running
 * under that edge is below the structure even when the centre lines
 * are level (M13 fix, Meadow curl).
 */
function roadLevelY(s: SplineSample, offset: number): number {
  const half = s.width / 2;
  const lateral = Math.max(-half, Math.min(half, offset));
  return s.pos.y + lateral * Math.tan(s.bank);
}

/**
 * Crossing cut for one ribbon quad (M13 fix): the runoff skirt is a
 * single wide strip per arc step, so a quad can slice a lower road's
 * corridor even when both of its edge vertices sit outside it. Each
 * quad is therefore tested at three lateral positions (inner, middle,
 * outer) on both arc ends, against the quad's full y range.
 */
function ribbonQuadBlocked(
  spline: Spline,
  i: number,
  edges: readonly RibbonEdge[],
  blocked: CrossingCutFn,
): boolean {
  const n = spline.samples.length;
  const j = (i + 1) % n;
  const e0 = edges[i]!;
  const e1 = edges[j]!;
  const yLo = Math.min(e0.iy, e0.oy, e1.iy, e1.oy);
  const yHi = Math.max(e0.iy, e0.oy, e1.iy, e1.oy);
  // The owning road's level at the structure's lateral position
  // (banked surface, clamped to the tarmac) - not the centre-line y -
  // but never below the ribbon's own top: the M14 elevated-deck rule
  // extends the banked plane past the tarmac, so a banked section's
  // skirt lip sits ABOVE its road edge. "Clearly below" must be
  // measured from where the structure actually is - at the Meadow
  // fork mouths the branch dives 1.5 u under the lifted lip while
  // sitting within 1.5 u of the edge level, and the edge-based
  // measure let the lip slice the branch's kart corridor (M14
  // play-test audit, caught by the M13 corridor test).
  const roadY = Math.max(
    roadLevelY(spline.samples[i]!, e0.iOff),
    roadLevelY(spline.samples[j]!, e1.iOff),
    yHi,
  );
  for (const [s, e] of [
    [spline.samples[i]!, e0],
    [spline.samples[j]!, e1],
  ] as const) {
    for (const off of [e.iOff, (e.iOff + e.oOff) / 2, e.oOff]) {
      const x = s.pos.x + s.normal.x * off;
      const z = s.pos.z + s.normal.z * off;
      if (blocked(x, z, yLo, yHi, roadY)) return true;
    }
  }
  return false;
}

/**
 * Extrude a horizontal ribbon between two lateral offsets along the spline.
 * `yAt` overrides the default flat height (`sample.y + yOffset`) per vertex;
 * the road, curbs and skirt all pass the banked `surfaceHeightAt` here so
 * the visible surface is exactly the drivable one (M9/M11). `blocked` skips
 * quads that pass through a lower roadway's kart corridor (M13 fix).
 */
function buildRibbon(
  spline: Spline,
  innerOffset: OffsetFn,
  outerOffset: OffsetFn,
  yOffset: number,
  material: THREE.Material,
  colorFn?: (s: SplineSample) => number,
  yAt?: (s: SplineSample, offset: number) => number,
  blocked?: CrossingCutFn,
): THREE.Mesh {
  const n = spline.samples.length;
  const positions = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);
  const colors = colorFn ? new Float32Array(n * 2 * 3) : undefined;
  const tmp = new THREE.Color();
  const edges: RibbonEdge[] = [];

  for (let i = 0; i < n; i++) {
    const s = spline.samples[i]!;
    const iOff = innerOffset(s);
    const oOff = outerOffset(s);
    const ix = s.pos.x + s.normal.x * iOff;
    const iz = s.pos.z + s.normal.z * iOff;
    const ox = s.pos.x + s.normal.x * oOff;
    const oz = s.pos.z + s.normal.z * oOff;
    const iy = yAt ? yAt(s, iOff) : s.pos.y + yOffset;
    const oy = yAt ? yAt(s, oOff) : s.pos.y + yOffset;
    positions.set([ix, iy, iz, ox, oy, oz], i * 6);
    uvs.set([s.arc / 4, 0, s.arc / 4, 1], i * 4);
    if (colors && colorFn) {
      tmp.set(colorFn(s));
      colors.set([tmp.r, tmp.g, tmp.b, tmp.r, tmp.g, tmp.b], i * 6);
    }
    edges.push({ iOff, oOff, iy, oy });
  }

  const indices: number[] = [];
  // Open splines (alt-route branches, M11) do not wrap last -> first.
  const segs = spline.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    if (blocked && ribbonQuadBlocked(spline, i, edges, blocked)) continue;
    const a = i * 2;
    const b = i * 2 + 1;
    const c = ((i + 1) % n) * 2;
    const d = ((i + 1) % n) * 2 + 1;
    indices.push(a, b, c, b, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Vertical wall ribbon standing on a lateral offset line. `baseY` (default:
 * road height) lets ground tracks drop the wall base onto the terrain at
 * the boundary. `blocked` skips quads whose wall line crosses another
 * route's roadway - the height-blind fork openings (M11) and, with the
 * track-wide crossing cuts, quads slicing a lower road's corridor at an
 * over/under (M13 fix) - physics keeps karts on their own route's walls,
 * so the cuts are purely visual.
 *
 * M16 surface look: `topStrip` adds a thin horizontal emissive ribbon
 * capping the wall, built from the SAME surviving quads (so no-wall gaps
 * and crossing cuts apply identically). Returns a group holding the face
 * mesh and, when requested, the strip mesh (named 'wall-edge').
 */
function buildWall(
  spline: Spline,
  offset: OffsetFn,
  material: THREE.Material,
  /** Skip wall quads inside these arc ranges (no-wall gaps, §4.4). */
  gaps: readonly { from: number; to: number }[],
  baseY: (s: SplineSample) => number = (s) => s.pos.y,
  blocked?: CrossingCutFn,
  topStrip?: { material: THREE.Material; widthU: number },
): THREE.Group {
  const n = spline.samples.length;
  const h = CONFIG.track.wallHeight;
  const positions: number[] = [];
  const stripPositions: number[] = [];

  const segs = spline.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const s = spline.samples[i]!;
    const s2 = spline.samples[(i + 1) % n]!;
    // A quad is built only when both of its samples are walled, so gaps in
    // the wall line never show slivers.
    if (gaps.some((g) => tInRange(s.t, g)) || gaps.some((g) => tInRange(s2.t, g))) continue;
    const x1 = s.pos.x + s.normal.x * offset(s);
    const z1 = s.pos.z + s.normal.z * offset(s);
    const x2 = s2.pos.x + s2.normal.x * offset(s2);
    const z2 = s2.pos.z + s2.normal.z * offset(s2);
    if (blocked) {
      const y1 = baseY(s);
      const y2 = baseY(s2);
      // Owning road level at the wall's lateral position (banked
      // surface, clamped to the tarmac), not the centre-line y.
      const roadY = Math.max(roadLevelY(s, offset(s)), roadLevelY(s2, offset(s2)));
      if (blocked(x1, z1, y1, y1 + h, roadY) || blocked(x2, z2, y2, y2 + h, roadY)) continue;
    }
    for (const [sample, x, z] of [
      [s, x1, z1],
      [s2, x2, z2],
    ] as const) {
      const y = baseY(sample);
      positions.push(x, y, z, x, y + h, z);
    }
    if (topStrip) {
      const hw = topStrip.widthU / 2;
      // One strip quad per wall quad, spanning the wall line laterally
      // at the wall top (the sample normal is the lateral direction).
      for (const [sample, x, z] of [
        [s, x1, z1],
        [s2, x2, z2],
      ] as const) {
        const y = baseY(sample) + h;
        stripPositions.push(
          x + sample.normal.x * hw,
          y,
          z + sample.normal.z * hw,
          x - sample.normal.x * hw,
          y,
          z - sample.normal.z * hw,
        );
      }
    }
  }

  const indices: number[] = [];
  // Each quad pushed 4 vertices (12 floats); the loop bound was / 6
  // from M6 - half the index buffer referenced nonexistent vertices
  // and WebGL rejected the whole draw. Found by the M14 play-test
  // audit's mesh traversal (headless NaN points silently no-op in the
  // sample grid, so every earlier geometry test missed it).
  for (let q = 0; q < positions.length / 12; q++) {
    const a = q * 4;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }

  const group = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const face = new THREE.Mesh(geo, material);
  face.name = 'wall';
  group.add(face);

  if (topStrip && stripPositions.length > 0) {
    const stripIndices: number[] = [];
    for (let q = 0; q < stripPositions.length / 12; q++) {
      const a = q * 4;
      stripIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const stripGeo = new THREE.BufferGeometry();
    stripGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(stripPositions), 3),
    );
    stripGeo.setIndex(stripIndices);
    stripGeo.computeVertexNormals();
    const strip = new THREE.Mesh(stripGeo, topStrip.material);
    strip.name = 'wall-edge';
    group.add(strip);
  }
  return group;
}

/**
 * A small horizontal ribbon across part of the road between two arc
 * positions, with a per-sample height offset (boost pads, ramp wedges).
 * M11: vertices follow the banked road plane, like the road itself.
 */
function buildZonePatch(
  spline: Spline,
  fromT: number,
  toT: number,
  widthFrac: number,
  heightAt: (f: number) => number,
  material: THREE.Material,
  steps = 8,
): THREE.Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const span = toT - fromT;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const p = spline.getPointAt(fromT + span * f);
    const half = (p.width / 2) * widthFrac;
    const bankY = Math.tan(p.bank) * half;
    const lift = heightAt(f);
    positions.push(
      p.pos.x + p.normal.x * half,
      p.pos.y + bankY + lift,
      p.pos.z + p.normal.z * half,
      p.pos.x - p.normal.x * half,
      p.pos.y - bankY + lift,
      p.pos.z - p.normal.z * half,
    );
  }
  for (let i = 0; i < steps; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Dashed centre-line markings (M9 readability): one mesh of small quads
 * along the spline, dash/gap from CONFIG.markings. M11: the dash vertices
 * ride the banked plane so markings stay glued to the road in corners.
 */
function buildDashes(spline: Spline, material: THREE.Material, yEpsilon = 0): THREE.Mesh {
  const m = CONFIG.markings;
  const period = m.dashLenU + m.dashGapU;
  const count = Math.floor(spline.totalLength / period);
  const hw = m.dashHalfWidthU;
  const positions: number[] = [];
  const indices: number[] = [];
  const steps = 3;

  for (let k = 0; k < count; k++) {
    const t0 = (k * period) / spline.totalLength;
    const t1 = t0 + m.dashLenU / spline.totalLength;
    for (let i = 0; i < steps; i++) {
      const p0 = spline.getPointAt(t0 + (t1 - t0) * (i / steps));
      const p1 = spline.getPointAt(t0 + (t1 - t0) * ((i + 1) / steps));
      const base = positions.length / 3;
      for (const p of [p0, p1]) {
        const bankY = Math.tan(p.bank) * hw;
        const y = p.pos.y + m.yOffset + yEpsilon;
        positions.push(
          p.pos.x + p.normal.x * hw,
          y + bankY,
          p.pos.z + p.normal.z * hw,
          p.pos.x - p.normal.x * hw,
          y - bankY,
          p.pos.z - p.normal.z * hw,
        );
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * Checkered start line (M9): a black/white cell grid across the road at
 * t=0, built in the tangent/normal frame there. One mesh, vertex colors.
 * M11: cell corners ride the banked plane.
 */
function buildStartLine(spline: Spline, material: THREE.Material): THREE.Mesh {
  const m = CONFIG.markings;
  const p = spline.getPointAt(0);
  const cell = m.startCellU;
  const cols = Math.max(2, Math.round(p.width / cell));
  const rows = m.startRows;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tmp = new THREE.Color();
  const bankTan = Math.tan(p.bank);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Cell centre: lateral across the road, longitudinal along travel.
      const lat = (c - (cols - 1) / 2) * cell;
      const lon = (r - (rows - 1) / 2) * cell;
      const cx = p.pos.x + p.normal.x * lat + p.tangent.x * lon;
      const cz = p.pos.z + p.normal.z * lat + p.tangent.z * lon;
      const cy = p.pos.y + m.yOffset + 0.01;
      const base = positions.length / 3;
      // Four corners: +/- half a cell along normal and tangent.
      for (const [dn, dt] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ] as const) {
        const cornerLat = lat + dn * (cell / 2);
        positions.push(
          cx + (p.normal.x * dn + p.tangent.x * dt) * (cell / 2),
          cy + cornerLat * bankTan,
          cz + (p.normal.z * dn + p.tangent.z * dt) * (cell / 2),
        );
        tmp.set((r + c) % 2 === 0 ? 0x181a1f : 0xe8e8e8);
        colors.push(tmp.r, tmp.g, tmp.b);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

/**
 * One route's drivable surface (M11): road, runoff skirt, curbs, walls,
 * centre dashes, boost pads, jump ramps and no-wall edge lights. Used for
 * the main loop and, with `yEpsilon`, for alt-route branches: branches sit
 * a hair above the main road at the fork/rejoin seams so the overlap never
 * z-fights. `others` lists the routes whose roadways cut openings into
 * this route's walls (fork entrances) and block edge-light posts. `cuts`
 * is the track-wide over/under crossing cut (M13 fix), shared by every
 * route so bridged embankments open over the roads below them.
 */
function buildRoadway(
  spline: Spline,
  zones: TrackZones,
  surface: OffroadSurface,
  theme: TrackTheme,
  cuts: CrossingCutFn,
  others: readonly Spline[] = [],
  yEpsilon = 0,
  surfaces?: TrackSurfaces,
  /** M16 surface look (per-track road/wall overrides); absent = theme. */
  look?: TrackSurfaceLook,
): THREE.Group {
  const group = new THREE.Group();
  const half = (s: SplineSample): number => s.width / 2;
  /** Banked drivable height (the physics truth, M11). */
  const surfY = (s: SplineSample, lateral: number): number =>
    surfaceHeightAt(surface, { pos: s.pos, width: s.width, lateral, bank: s.bank });
  /** True when (x, z) sits on another route's road (fork crossing, M11). */
  const onOtherRoad =
    others.length === 0
      ? undefined
      : (x: number, z: number): boolean => {
          const slack = CONFIG.track.wallMargin * 0.5;
          for (const other of others) {
            const n = other.nearest(x, z);
            if (Math.abs(n.lateral) < n.width / 2 + slack) return true;
          }
          return false;
        };
  // M14 play-test fix: the crossing cut for this route's own arcs - a
  // self-crossing (figure-8, hairpin pinch) has no fork seam to protect,
  // so its threshold is lower than CROSSING_MIN_DY_U. Applied wherever
  // the M13 crossing cut applies, so nothing of this road slices its own
  // lower roadway's kart corridor.
  const selfCuts = makeSelfCuts(spline);

  // Road (banked: exactly the plane kart physics drives on).
  // M15: a textured PBR material when the asset bundle is present,
  // otherwise the flat theme colour (identical to M14). M20: the
  // fallback honours the surface look's metalness/normalScale so the
  // no-asset path matches createTrackSurfaces' road material.
  const roadMat =
    surfaces?.road ??
    new THREE.MeshStandardMaterial({
      color: look?.roadAlbedo ?? theme.roadColor,
      roughness: look?.roadRoughness ?? 0.95,
      metalness: look?.roadMetalness ?? 0,
      normalScale: new THREE.Vector2(look?.roadNormalScale ?? 1, look?.roadNormalScale ?? 1),
      side: THREE.DoubleSide,
    });
  const road = buildRibbon(
    spline,
    (s) => -half(s),
    half,
    0,
    roadMat,
    undefined,
    (s, off) => surfY(s, off) + 0.01 + yEpsilon,
  );
  road.name = 'road';
  group.add(road);

  // Runoff skirt (M9): from the curb to the wall line, at exactly the
  // height kart physics drives on (surfaceHeightAt). Ground tracks get a
  // terrain-coloured embankment; deck tracks a road-coloured shoulder that
  // finally gives the edge-light posts something to stand on. M15: the
  // skirt follows the surface textures when available.
  const skirtMat =
    surfaces?.skirt ??
    new THREE.MeshStandardMaterial({
      // Deck shoulders follow the road look (M16): dark asphalt on
      // Neon, the theme road colour elsewhere. Ground tracks use the
      // (possibly look-overridden, M16 Dune glare fix) ground albedo.
      color:
        surface.kind === 'ground'
          ? (look?.groundAlbedo ?? theme.groundColor)
          : (look?.roadAlbedo ?? theme.roadColor),
      roughness: look?.groundRoughness ?? 1,
      side: THREE.DoubleSide,
    });
  const cw = CONFIG.track.curbWidth;
  const wallOff = (s: SplineSample): number => half(s) + CONFIG.track.wallMargin;
  // M14 play-test fix: in no-wall ranges the visible ground ends at the
  // physics fall lip (road edge + fall.edgeMargin) - karts fall exactly
  // there, so no off-road strip may render beyond it. On elevated
  // sections the surviving strip holds deck level (surfaceHeightAt), so
  // the road reads as a bridge deck with a clean lip, not an embankment.
  // Walled sections keep the full runoff out to the wall line.
  const skirtOut = (s: SplineSample): number =>
    zones.noWall.some((g) => tInRange(s.t, g)) ? half(s) + CONFIG.fall.edgeMargin : wallOff(s);
  // M13 fix: skirt quads that would drape through a lower roadway's
  // kart corridor are dropped, so the road under a bridge stays visible
  // and nothing green slices through it. The M14 self cut extends this
  // to the route's own lower arcs (near-level figure-8 crossings).
  const skirtBlocked: CrossingCutFn = (x, z, yLo, yHi, roadY) =>
    cuts(x, z, yLo, yHi, roadY) || selfCuts(x, z, yLo, yHi, roadY);
  const skirtR = buildRibbon(
    spline,
    (s) => half(s) + cw,
    skirtOut,
    0,
    skirtMat,
    undefined,
    (s, off) => surfY(s, off) + 0.015 + yEpsilon,
    skirtBlocked,
  );
  skirtR.name = 'skirt';
  group.add(skirtR);
  const skirtL = buildRibbon(
    spline,
    (s) => -skirtOut(s),
    (s) => -half(s) - cw,
    0,
    skirtMat,
    undefined,
    (s, off) => surfY(s, off) + 0.015 + yEpsilon,
    skirtBlocked,
  );
  skirtL.name = 'skirt';
  group.add(skirtL);

  // Curbs (alternating vertex colors; emissive glow on night tracks, M9).
  // M15: asphalt/concrete grain under the painted stripes when the asset
  // bundle is present; the flat material is the M14 look.
  const curbMat =
    surfaces?.curb ??
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      side: THREE.DoubleSide,
      emissive: theme.night ? theme.curbColorA : 0x000000,
      emissiveIntensity: theme.night ? CONFIG.markings.nightCurbGlow : 0,
    });
  const curbColor = (s: SplineSample): number =>
    Math.floor(s.arc / 2.5) % 2 === 0 ? theme.curbColorA : theme.curbColorB;
  group.add(
    buildRibbon(
      spline,
      half,
      (s) => half(s) + cw,
      0,
      curbMat,
      curbColor,
      (s, off) => surfY(s, off) + 0.03 + yEpsilon,
    ),
  );
  group.add(
    buildRibbon(
      spline,
      (s) => -half(s) - cw,
      (s) => -half(s),
      0,
      curbMat,
      curbColor,
      (s, off) => surfY(s, off) + 0.03 + yEpsilon,
    ),
  );

  // Walls on both sides, at road edge + runoff margin - with gaps in the
  // no-wall sections (§4.4). Ground tracks drop the wall base onto the
  // terrain at the boundary (M9); night tracks get a faint glow. Where
  // another route's road crosses the wall line (fork entrances), the quad
  // is cut so the branch stays drivable-looking (M11); the M13 crossing
  // cut additionally drops quads that slice a lower road's corridor, and
  // the M14 self cut does the same over the route's own lower arcs.
  // M16 surface look: the wall face goes dark and non-emissive, lit only
  // by a thin emissive strip capping it (the whole-face night glow read
  // as large bright cyan sheets on Neon Skyway).
  const wallMat = new THREE.MeshStandardMaterial({
    color: look?.wallAlbedo ?? theme.wallColor,
    roughness: 0.9,
    side: THREE.DoubleSide,
    // The theme glow only applies when the look does not pin the wall
    // albedo (a look that does - Neon - wants dark non-emissive faces;
    // a partial look - Dune's ground-only one - keeps the theme walls).
    emissive: look?.wallAlbedo === undefined && theme.night ? theme.accentColor : 0x000000,
    emissiveIntensity:
      look?.wallAlbedo === undefined && theme.night ? CONFIG.markings.nightWallGlow : 0,
  });
  const wallEdge =
    look?.wallEdgeEmissive !== undefined
      ? {
          material: new THREE.MeshStandardMaterial({
            color: look.wallEdgeEmissive,
            emissive: look.wallEdgeEmissive,
            emissiveIntensity: look.wallEdgeIntensity ?? 0,
            roughness: 0.4,
            side: THREE.DoubleSide,
          }),
          widthU: CONFIG.markings.wallEdgeStripWidthU,
        }
      : undefined;
  const wallBlocked: CrossingCutFn = (x, z, yLo, yHi, roadY) =>
    (onOtherRoad?.(x, z) ?? false) ||
    cuts(x, z, yLo, yHi, roadY) ||
    selfCuts(x, z, yLo, yHi, roadY);
  const wallR = buildWall(
    spline,
    wallOff,
    wallMat,
    zones.noWall,
    (s) => surfY(s, wallOff(s)),
    wallBlocked,
    wallEdge,
  );
  group.add(wallR);
  const wallL = buildWall(
    spline,
    (s) => -wallOff(s),
    wallMat,
    zones.noWall,
    (s) => surfY(s, -wallOff(s)),
    wallBlocked,
    wallEdge,
  );
  group.add(wallL);

  // Dashed centre line (M9 readability; glowing on night tracks). M16:
  // intensity kept below the bloom threshold so the line reads as lit
  // paint, not a blooming surface (Neon Skyway glare fix).
  const dashMat = new THREE.MeshStandardMaterial({
    color: theme.night ? theme.accentColor : 0xb8bcc6,
    emissive: theme.night ? theme.accentColor : 0x000000,
    emissiveIntensity: theme.night ? 0.8 : 0,
    roughness: 0.8,
    side: THREE.DoubleSide,
  });
  group.add(buildDashes(spline, dashMat, yEpsilon));

  // Boost pads (§4.4): glowing chevron strips on the road.
  if (zones.pads.length > 0) {
    const padMat = new THREE.MeshStandardMaterial({
      color: theme.accentColor,
      emissive: theme.accentColor,
      emissiveIntensity: theme.night ? 0.9 : 0.55,
      roughness: 0.6,
      side: THREE.DoubleSide,
    });
    for (const zone of zones.pads) {
      // Three short stripes with gaps between them read as chevrons at speed.
      for (let stripe = 0; stripe < 3; stripe++) {
        const f0 = stripe / 3 + 0.04;
        const f1 = (stripe + 0.72) / 3;
        group.add(
          buildZonePatch(
            spline,
            zone.from + (zone.to - zone.from) * f0,
            zone.from + (zone.to - zone.from) * f1,
            CONFIG.pads.widthFrac,
            () => 0.04 + yEpsilon,
            padMat,
            2,
          ),
        );
      }
    }
  }

  // Jump ramps (§4.4): a wedge sloping down from the launch lip.
  if (zones.ramps.length > 0) {
    const rampMat = new THREE.MeshStandardMaterial({
      color: theme.accentColor,
      roughness: 0.7,
      side: THREE.DoubleSide,
    });
    for (const zone of zones.ramps) {
      group.add(
        buildZonePatch(
          spline,
          zone.from,
          zone.to,
          CONFIG.ramps.widthFrac,
          // Lip height at the zone entry, sloping to road level at the exit.
          (f) => 0.05 + CONFIG.ramps.lipHeight * (1 - f) + yEpsilon,
          rampMat,
          6,
        ),
      );
    }
  }

  // Edge lights along no-wall sections (§4.4): small emissive posts warn of
  // the drop before the wall line would have been. One InstancedMesh for
  // every post (M8): a single draw call instead of one per post.
  if (zones.noWall.length > 0) {
    const lightMat = new THREE.MeshStandardMaterial({
      color: theme.accentColor,
      emissive: theme.accentColor,
      emissiveIntensity: theme.night ? 1.6 : 0.7,
    });
    const lightGeo = new THREE.BoxGeometry(0.3, 0.7, 0.3);
    const spacing = 8 / spline.totalLength;
    const posts: { x: number; y: number; z: number }[] = [];
    for (const zone of zones.noWall) {
      for (let t = zone.from; t < zone.to; t += spacing) {
        for (const side of [-1, 1]) {
          const p = spline.getPointAt(t);
          // M14: posts stand just inside the fall lip on the narrowed
          // skirt (the skirt now ends at the lip in no-wall ranges), so
          // they always have ground under them and mark the exact edge
          // karts fall from.
          const off = side * (p.width / 2 + CONFIG.fall.edgeMargin - 0.3);
          const x = p.pos.x + p.normal.x * off;
          const z = p.pos.z + p.normal.z * off;
          // Posts never stand on another route's road (fork overlaps,
          // M11) nor inside a lower road's corridor under a bridge (M13)
          // or over this route's own lower arcs (M14 self cut).
          if (onOtherRoad?.(x, z)) continue;
          const base = surfY(p, off);
          const postRoadY = roadLevelY(p, off);
          if (
            cuts(x, z, base, base + 0.7, postRoadY) ||
            selfCuts(x, z, base, base + 0.7, postRoadY)
          )
            continue;
          posts.push({ x, y: base + 0.35, z });
        }
      }
    }
    if (posts.length === 0) {
      lightGeo.dispose();
      lightMat.dispose();
    } else {
      const lights = new THREE.InstancedMesh(lightGeo, lightMat, posts.length);
      const dummy = new THREE.Object3D();
      posts.forEach((post, i) => {
        dummy.position.set(post.x, post.y, post.z);
        dummy.updateMatrix();
        lights.setMatrixAt(i, dummy.matrix);
      });
      lights.instanceMatrix.needsUpdate = true;
      group.add(...chunkInstances(lights));
    }
  }

  return group;
}

/**
 * Checkered-flag canvas texture for the gantry crossbar faces (M15
 * Phase D): one 2x2-cell tile, repeated along the bar so the cells stay
 * square. `dark` is the second cell colour (theme accent at night).
 */
function makeCheckerTexture(dark: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#f4f2ee';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = `#${dark.toString(16).padStart(6, '0')}`;
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillRect(32, 32, 32, 32);
  }
  const tex = makeCanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Start/finish gantry (M11 §4.4): themed arch over the start line. Pure
 * placement comes from track/gantry.ts (posts are collision obstacles via
 * the hazard system); this assembles the meshes - two posts, a crossbar
 * along the road normal and a banner hanging from it. M15 Phase D: the
 * travel-facing crossbar sides carry a checkered flag.
 */
function buildGantry(plan: GantryPlan, theme: TrackTheme): THREE.Group {
  const group = new THREE.Group();
  const g = CONFIG.gantry;

  const postMat = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 0.85,
  });
  const barMat = new THREE.MeshStandardMaterial({
    color: theme.accentColor,
    roughness: 0.6,
    emissive: theme.night ? theme.accentColor : 0x000000,
    emissiveIntensity: theme.night ? 0.9 : 0,
  });

  const topY = plan.y + plan.crossbarHeight;
  for (const post of plan.posts) {
    const h = Math.max(topY - post.y + 0.4, 1);
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(post.radius, post.radius * 1.3, h, 10),
      postMat,
    );
    mesh.position.set(post.x, post.y + h / 2, post.z);
    mesh.castShadow = true;
    group.add(mesh);
  }

  const t = g.crossbarThicknessU;
  // Checkered crossbar faces (M15 Phase D): the two travel-facing sides
  // carry a canvas checkered flag (cells kept square by the repeat
  // count: one tile spans two cells across the thickness); the other
  // four sides stay plain accent. At night the flag glows softly.
  const checker = makeCheckerTexture(theme.night ? theme.accentColor : 0x18181c);
  checker.repeat.set(Math.max(1, Math.round(plan.span / t)), 1);
  const checkerMat = new THREE.MeshStandardMaterial({
    map: checker,
    roughness: 0.55,
    emissive: theme.night ? 0xffffff : 0x000000,
    emissiveMap: theme.night ? checker : null,
    emissiveIntensity: theme.night ? 0.35 : 0,
  });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(plan.span, t, t), [
    barMat,
    barMat,
    barMat,
    barMat,
    checkerMat,
    checkerMat,
  ]);
  bar.position.set(plan.x, topY, plan.z);
  // Local +z faces along travel, so the box's length axis (x) spans the road.
  bar.rotation.y = plan.heading;
  bar.castShadow = true;
  group.add(bar);

  // Logo board hanging from the crossbar centre (M13): the WACKY KARTS
  // wordmark as a canvas texture, on both z faces so it reads correctly
  // from either side. Sized to keep its bottom above the 2.5 u reach
  // ceiling the hazard/graze probes use, like the old cloth.
  const boardH = Math.min(1.7, g.bannerSizeU * 0.8);
  const boardW = Math.min(plan.span * 0.55, boardH * 3.2);
  const logoTexture = makeLogoTexture();
  const boardMat = new THREE.MeshBasicMaterial({ map: logoTexture });
  const boardBody = new THREE.MeshStandardMaterial({ color: theme.wallColor, roughness: 0.8 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(boardW, boardH, 0.12), [
    boardBody,
    boardBody,
    boardBody,
    boardBody,
    boardMat,
    boardMat,
  ]);
  board.position.set(plan.x, topY - t / 2 - boardH / 2, plan.z);
  board.rotation.y = plan.heading;
  group.add(board);

  return group;
}

/**
 * Bridge under-structure (M11 §4.4): where the road runs
 * `bridge.minClearanceU` or more above the ground plane, pillars rise to
 * the road underside and girder strips run under both road edges. Pillar
 * spots come from the physics-owned planner (track/solids.ts), so what
 * you see is exactly what collides.
 */
function buildBridges(
  spline: Spline,
  surface: OffroadSurface,
  theme: TrackTheme,
  groundY: number,
  others: readonly Spline[] = [],
  cuts: CrossingCutFn,
): THREE.Group | null {
  const minClear = CONFIG.bridge.minClearanceU;
  const bridged = (s: SplineSample): boolean => s.pos.y - groundY >= minClear;
  const group = new THREE.Group();

  // Pillars: one instanced mesh, bases on the ground plane.
  const pillarGeo = new THREE.CylinderGeometry(
    CONFIG.bridge.pillarRadiusU,
    CONFIG.bridge.pillarRadiusU * 1.25,
    1,
    8,
  );
  pillarGeo.translate(0, 0.5, 0); // base at the origin; scale y = height
  const pillarMat = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 0.95,
  });

  // Pillar spots come from the shared planner (track/solids.ts): pillars
  // never stand on any route's roadway below - including this spline's
  // own, on self-crossing figures - so they are solid in physics without
  // ever blocking (or visually spearing) a road.
  const spots: { x: number; z: number; topY: number }[] = planPillars(spline, groundY, others).map(
    (spot) => ({ x: spot.x, z: spot.z, topY: spot.topY }),
  );

  if (spots.length > 0) {
    const pillars = new THREE.InstancedMesh(pillarGeo, pillarMat, spots.length);
    pillars.castShadow = true;
    const dummy = new THREE.Object3D();
    spots.forEach((spot, i) => {
      dummy.position.set(spot.x, groundY, spot.z);
      dummy.scale.set(1, Math.max(spot.topY - groundY, 0.1), 1);
      dummy.updateMatrix();
      pillars.setMatrixAt(i, dummy.matrix);
    });
    pillars.instanceMatrix.needsUpdate = true;
    group.add(...chunkInstances(pillars));
  } else {
    pillarGeo.dispose();
    pillarMat.dispose();
  }

  // Girder strips under both road edges through bridged sections.
  const gh = CONFIG.bridge.girderHeightU;
  const positions: number[] = [];
  const girderIndices: number[] = [];
  const n = spline.samples.length;
  const segs = spline.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const s = spline.samples[i]!;
    const s2 = spline.samples[(i + 1) % n]!;
    if (!bridged(s) || !bridged(s2)) continue;
    for (const side of [-1, 1] as const) {
      const base = positions.length / 3;
      const pts: { x: number; z: number; yTop: number; roadY: number }[] = [];
      for (const sample of [s, s2]) {
        const off = side * (sample.width / 2 + 0.3);
        const x = sample.pos.x + sample.normal.x * off;
        const z = sample.pos.z + sample.normal.z * off;
        const yTop = surfaceHeightAt(surface, {
          pos: sample.pos,
          width: sample.width,
          lateral: off,
          bank: sample.bank,
        });
        // Owning road level at the girder's lateral position (banked
        // surface, clamped to the tarmac), but never below the girder's
        // own top: the M14 elevated-deck rule extends the banked plane
        // past the tarmac, so on a banked bridge the girder top sits
        // above the edge level and "clearly below" must be measured
        // from the structure itself (M14 play-test audit).
        pts.push({ x, z, yTop, roadY: Math.max(roadLevelY(sample, off), yTop) });
      }
      // M13 fix: drop the girder strip where it would slice a lower
      // road's corridor at a crossing (keeps the arch look elsewhere).
      if (pts.some((p) => cuts(p.x, p.z, p.yTop - gh, p.yTop, p.roadY))) continue;
      for (const p of pts) {
        positions.push(p.x, p.yTop - gh, p.z, p.x, p.yTop, p.z);
      }
      girderIndices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }
  if (positions.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setIndex(girderIndices);
    geo.computeVertexNormals();
    const girderMat = new THREE.MeshStandardMaterial({
      color: theme.wallColor,
      roughness: 0.95,
      side: THREE.DoubleSide,
    });
    const girder = new THREE.Mesh(geo, girderMat);
    girder.name = 'girder';
    group.add(girder);
  }

  return group.children.length > 0 ? group : null;
}

/**
 * Tunnel arches (M11 §4.4): a rock arch - side walls and a flat roof -
 * extruded along the road through each tunnel range. The walls collide:
 * track/solids.ts plans matching boxes from the same ranges, spanning
 * [road level, road level + heightU] - so the rendered roof tops out at
 * the same height (M13 fix: it used to rise from the embankment-rooted
 * wall base, putting the Dune traverse tunnel's roof a camera-height
 * above the road).
 */
function buildTunnels(
  def: Pick<TrackDef, 'tunnels'>,
  spline: Spline,
  surface: OffroadSurface,
  theme: TrackTheme,
): THREE.Group | null {
  const ranges = def.tunnels ?? [];
  if (ranges.length === 0) return null;

  const wallOff = CONFIG.tunnel.wallOffsetU;
  const h = CONFIG.tunnel.heightU;
  const positions: number[] = [];
  const indices: number[] = [];
  const n = spline.samples.length;
  const segs = spline.closed ? n : n - 1;

  for (const range of ranges) {
    for (let i = 0; i < segs; i++) {
      const s = spline.samples[i]!;
      const s2 = spline.samples[(i + 1) % n]!;
      if (!tInRange(s.t, range) || !tInRange(s2.t, range)) continue;
      const base = positions.length / 3;
      // Arch profile per sample, pushed as two vertical pairs: left pair
      // (base, top) then right pair (base, top) - vertices 0..3. The
      // base roots on the embankment at the wall offset; the top is
      // road level + heightU (the physics wall-box span, M13 fix).
      for (const sample of [s, s2]) {
        const half = sample.width / 2 + wallOff;
        for (const side of [-1, 1] as const) {
          const off = side * half;
          const x = sample.pos.x + sample.normal.x * off;
          const z = sample.pos.z + sample.normal.z * off;
          const y = surfaceHeightAt(surface, {
            pos: sample.pos,
            width: sample.width,
            lateral: off,
            bank: sample.bank,
          });
          const top = sample.pos.y + h;
          positions.push(x, y, z, x, top, z);
        }
      }
      // Strips between the two profiles: left wall (0-1), roof (1-3),
      // right wall (2-3); the second sample's verts sit at +4.
      for (const [e0, e1] of [
        [0, 1],
        [1, 3],
        [2, 3],
      ] as const) {
        const a = base + e0;
        const b = base + e1;
        const c = base + 4 + e0;
        const d = base + 4 + e1;
        indices.push(a, b, c, b, d, c);
      }
    }
  }
  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 1,
    flatShading: true,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'tunnel';
  mesh.castShadow = true;
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

export function buildTrack(
  def: TrackDef,
  spline: Spline,
  ctx?: TrackRenderContext,
  /**
   * Prebuilt branch splines and gantry plan from the shared TrackLayout
   * (M19): pass the same objects physics and the hazard planner use, so
   * sim and render can never drift apart. Both default to deriving from
   * the def.
   */
  prebuiltBranches?: readonly Spline[],
  gantryPlan?: GantryPlan,
): THREE.Group {
  const group = new THREE.Group();
  const theme = def.theme;
  const surface: OffroadSurface = def.offroadSurface ?? DECK_SURFACE;
  // M15 PBR surfaces from the committed texture sets; undefined keeps
  // every material exactly as M14 built it (procedural fallback).
  const surfaces: TrackSurfaces | undefined = ctx
    ? createTrackSurfaces(def, ctx.assets, ctx.preset)
    : undefined;
  // M16 surface look (per-track road/wall/off-road overrides) for every
  // route; hoisted so the flat ground-plane fallback below honours it.
  const surfaceLook = trackLookFor(def.id).surface;

  // Ground. Ground tracks sit their terrain plane at the off-road surface
  // height (M9); deck tracks keep the plane far below the skyway. Shared
  // with the solids planner so pillar/prop bases match (M11 fix).
  // M15: with the asset bundle present, ground tracks get a displaced
  // heightmap terrain instead of the plane (added after `routes` below,
  // since the field needs every route's centre line); the flat plane
  // remains for deck tracks and the procedural fallback.
  const groundY = propGroundY(surface);

  // Alternative routes (M11 §4.4): open branch splines, built with the
  // same roadway builder. Each route's walls are cut where another route's
  // road crosses them, so fork entrances stay visually open; branches sit
  // a hair above the main road at the seams so the overlap never z-fights.
  const branchDefs = def.altRoutes ?? [];
  if (prebuiltBranches && prebuiltBranches.length !== branchDefs.length) {
    throw new Error(
      `buildTrack: ${prebuiltBranches.length} prebuilt branches for ` +
        `${branchDefs.length} alt routes`,
    );
  }
  const routes: Spline[] = [spline];
  routes.push(
    ...(prebuiltBranches ??
      branchDefs.map((alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false))),
  );

  // M15 terrain: flat within every route's prop band, hills beyond. When
  // it builds, it replaces the flat ground plane entirely.
  const sceneryStyle = def.scenery ?? 'forest';
  const terrainField = ctx ? makeTerrainField(def.id, sceneryStyle, surface.kind, routes) : null;
  const terrain = terrainField
    ? buildTerrain(
        terrainField,
        sceneryStyle === 'desert' ? 'desert' : 'forest',
        ctx!.assets,
        ctx!.preset,
        groundY,
      )
    : null;
  if (terrain) {
    group.add(terrain);
  } else {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(CONFIG.track.groundSize, CONFIG.track.groundSize),
      surfaces?.ground ??
        new THREE.MeshStandardMaterial({
          color: surfaceLook?.groundAlbedo ?? theme.groundColor,
          roughness: surfaceLook?.groundRoughness ?? 1,
        }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = groundY;
    ground.receiveShadow = true;
    group.add(ground);
  }

  // Over/under crossing cuts (M13 fix), shared by every route: skirt,
  // wall and girder quads open over a lower roadway's kart corridor.
  const cuts = makeCrossingCuts(routes);

  // Main roadway (banked since M11). The M16 surface look (per-track
  // road/wall/off-road overrides) rides along for every route.
  group.add(
    buildRoadway(
      spline,
      trackZones(def, spline.totalLength),
      surface,
      theme,
      cuts,
      routes.slice(1),
      0,
      surfaces,
      surfaceLook,
    ),
  );
  routes.slice(1).forEach((branch, i) => {
    group.add(
      buildRoadway(
        branch,
        trackZones(branchDefs[i]!, branch.totalLength),
        surface,
        theme,
        cuts,
        routes.filter((r) => r !== branch),
        0.015,
        surfaces,
        surfaceLook,
      ),
    );
  });

  // Bridge under-structure for every route (M11). Each route's pillars
  // avoid all the other routes' roadways below; the girder cut also
  // opens over the route's own lower arcs (M14 self cut), so a banked
  // figure-8 leg never overhangs its own road below.
  for (const route of routes) {
    const routeSelfCuts = makeSelfCuts(route);
    const routeBlocked: CrossingCutFn = (x, z, yLo, yHi, roadY) =>
      cuts(x, z, yLo, yHi, roadY) || routeSelfCuts(x, z, yLo, yHi, roadY);
    const bridges = buildBridges(route, surface, theme, groundY, routes, routeBlocked);
    if (bridges) group.add(bridges);
  }

  // Tunnel arches over the main loop (M11).
  const tunnels = buildTunnels(def, spline, surface, theme);
  if (tunnels) group.add(tunnels);

  // Barriers at the containment boundary (M9): tyre walls / rock slabs,
  // instanced. Planned by the pure, unit-tested track/barriers.ts; the
  // branch splines are passed so the chain gaps at fork mouths exactly
  // where the wall ribbon does (M14 play-test fix).
  const barriers = planBarriers(def, spline, routes.slice(1));
  if (barriers.length > 0) {
    const kind = barrierKindFor(def.scenery);
    const dummy = new THREE.Object3D();
    if (kind === 'tyres') {
      const tyreGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.3, 8);
      const tyreMat = new THREE.MeshStandardMaterial({
        color: CONFIG.barriers.tyreColor,
        roughness: 0.95,
      });
      const stacks = CONFIG.barriers.tyreStacks;
      const tyres = new THREE.InstancedMesh(tyreGeo, tyreMat, barriers.length * stacks);
      tyres.castShadow = true;
      let i = 0;
      for (const b of barriers) {
        for (let s = 0; s < stacks; s++) {
          dummy.position.set(b.x, b.y + 0.15 + s * 0.3, b.z);
          dummy.rotation.set(0, b.heading, 0);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          tyres.setMatrixAt(i++, dummy.matrix);
        }
      }
      tyres.instanceMatrix.needsUpdate = true;
      group.add(...chunkInstances(tyres));
    } else {
      const rockGeo = new THREE.DodecahedronGeometry(0.7);
      const rockMat = new THREE.MeshStandardMaterial({
        color: theme.wallColor,
        flatShading: true,
        roughness: 1,
      });
      const rocks = new THREE.InstancedMesh(rockGeo, rockMat, barriers.length);
      rocks.castShadow = true;
      barriers.forEach((b, i) => {
        dummy.position.set(b.x, b.y + 0.35 * b.scale, b.z);
        dummy.rotation.set(0, b.heading + i * 0.7, 0);
        dummy.scale.set(b.scale, b.scale * 0.8, b.scale);
        dummy.updateMatrix();
        rocks.setMatrixAt(i, dummy.matrix);
      });
      rocks.instanceMatrix.needsUpdate = true;
      group.add(...chunkInstances(rocks));
    }
  }

  // Start/finish gantry over the start line (M11 §4.4). The plan comes
  // from the shared TrackLayout when given (M19) - the same object whose
  // posts collide via the hazard system.
  group.add(buildGantry(gantryPlan ?? planGantry(def, spline), theme));

  // Start line: a checkered grid across the road at t=0 (M9).
  group.add(
    buildStartLine(spline, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })),
  );

  // Roadside scenery (M8): planned off-road, instanced per prop kind. Props
  // stand on the terrain plane (ground tracks) or the world floor.
  group.add(buildSceneryForTrack(def, spline, groundY, routes.slice(1), ctx?.assets));

  // M13 flora: tree variety, bushes, flowers and grass beyond kart reach
  // (separate seeded stream; no collision, no AI presence). Sways in the
  // wind via the per-frame animate hook below.
  const flora = buildFloraForTrack(def, spline, groundY, routes.slice(1));
  group.add(flora.group);

  // M13 landmarks: farm + grandstand + fences (meadow), water tower +
  // mine + arches (desert), floating platforms (neon). Collision circles
  // come from the same plan via track/solids.ts.
  const landmarks = buildLandmarks(def, spline, theme, routes.slice(1));
  group.add(landmarks.group);

  // M13 trackside banners: logo, slogans and fictional sponsors.
  const banners = buildBanners(def, spline, theme, routes.slice(1));
  group.add(banners.group);

  // Per-frame animation hook (M13): flora sway, landmark movers, neon
  // board scroll/blink. raceView calls this each rendered frame.
  group.userData.animate = (elapsed: number, dt: number): void => {
    flora.update(elapsed);
    landmarks.update(elapsed, dt);
    banners.update(elapsed, dt);
  };

  return group;
}
