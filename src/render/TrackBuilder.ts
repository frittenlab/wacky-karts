import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Spline, SplineSample } from '../track/spline';
import type { TrackDef } from '../track/TrackDef';
import { tInRange, trackZones } from '../track/TrackQuery';
import { DECK_SURFACE, surfaceHeightAt, type OffroadSurface } from '../track/surface';
import { barrierKindFor, planBarriers } from '../track/barriers';
import { SCENERY_GROUND_Y, buildSceneryForTrack } from './scenery';

/**
 * Builds all track meshes from a TrackDef + Spline (PLAN.md §4.4): road
 * ribbon, curbs, runoff skirt, walls, ground, markings, the start line,
 * boost pads, jump ramps, edge lights and barriers. Everything is low-poly
 * geometry generated in code - no external assets.
 *
 * M9: the runoff skirt and wall bases are built from the same
 * `surfaceHeightAt` function kart physics stands on, so wheels can never
 * float above or sink into the visible ground.
 */

type OffsetFn = (s: SplineSample) => number;

/**
 * Extrude a horizontal ribbon between two lateral offsets along the spline.
 * `yAt` overrides the default flat height (`sample.y + yOffset`) per vertex -
 * used for the runoff skirt, which follows the blended off-road surface.
 */
function buildRibbon(
  spline: Spline,
  innerOffset: OffsetFn,
  outerOffset: OffsetFn,
  yOffset: number,
  material: THREE.Material,
  colorFn?: (s: SplineSample) => number,
  yAt?: (s: SplineSample, offset: number) => number,
): THREE.Mesh {
  const n = spline.samples.length;
  const positions = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);
  const colors = colorFn ? new Float32Array(n * 2 * 3) : undefined;
  const tmp = new THREE.Color();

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
  }

  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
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
 * the boundary.
 */
function buildWall(
  spline: Spline,
  offset: OffsetFn,
  material: THREE.Material,
  /** Skip wall quads inside these arc ranges (no-wall gaps, §4.4). */
  gaps: readonly { from: number; to: number }[],
  baseY: (s: SplineSample) => number = (s) => s.pos.y,
): THREE.Mesh {
  const n = spline.samples.length;
  const h = CONFIG.track.wallHeight;
  const positions: number[] = [];

  for (let i = 0; i < n; i++) {
    const s = spline.samples[i]!;
    const s2 = spline.samples[(i + 1) % n]!;
    // A quad is built only when both of its samples are walled, so gaps in
    // the wall line never show slivers.
    if (gaps.some((g) => tInRange(s.t, g)) || gaps.some((g) => tInRange(s2.t, g))) continue;
    for (const sample of [s, s2]) {
      const off = offset(sample);
      const x = sample.pos.x + sample.normal.x * off;
      const z = sample.pos.z + sample.normal.z * off;
      const y = baseY(sample);
      positions.push(x, y, z, x, y + h, z);
    }
  }

  const indices: number[] = [];
  for (let q = 0; q < positions.length / 6; q++) {
    const a = q * 4;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

/**
 * A small horizontal ribbon across part of the road between two arc
 * positions, with a per-sample height offset (boost pads, ramp wedges).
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
    positions.push(
      p.pos.x + p.normal.x * half,
      p.pos.y + heightAt(f),
      p.pos.z + p.normal.z * half,
      p.pos.x - p.normal.x * half,
      p.pos.y + heightAt(f),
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
 * along the spline, dash/gap from CONFIG.markings.
 */
function buildDashes(spline: Spline, material: THREE.Material): THREE.Mesh {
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
        const y = p.pos.y + m.yOffset;
        positions.push(
          p.pos.x + p.normal.x * hw,
          y,
          p.pos.z + p.normal.z * hw,
          p.pos.x - p.normal.x * hw,
          y,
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
        positions.push(
          cx + (p.normal.x * dn + p.tangent.x * dt) * (cell / 2),
          cy,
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

export function buildTrack(def: TrackDef, spline: Spline): THREE.Group {
  const group = new THREE.Group();
  const theme = def.theme;
  const half = (s: SplineSample): number => s.width / 2;
  const zones = trackZones(def, spline.totalLength);
  const surface: OffroadSurface = def.offroadSurface ?? DECK_SURFACE;

  // Ground. Ground tracks sit their terrain plane at the off-road surface
  // height (M9); deck tracks keep the plane far below the skyway.
  const groundY = surface.kind === 'ground' ? surface.y + SCENERY_GROUND_Y : SCENERY_GROUND_Y;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(CONFIG.track.groundSize, CONFIG.track.groundSize),
    new THREE.MeshStandardMaterial({ color: theme.groundColor, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = groundY;
  ground.receiveShadow = true;
  group.add(ground);

  // Road.
  const roadMat = new THREE.MeshStandardMaterial({
    color: theme.roadColor,
    roughness: 0.95,
    side: THREE.DoubleSide,
  });
  group.add(buildRibbon(spline, (s) => -half(s), half, 0.01, roadMat));

  // Runoff skirt (M9): from the curb to the wall line, at exactly the
  // height kart physics drives on (surfaceHeightAt). Ground tracks get a
  // terrain-coloured embankment; deck tracks a road-coloured shoulder that
  // finally gives the edge-light posts something to stand on.
  const skirtMat = new THREE.MeshStandardMaterial({
    color: surface.kind === 'ground' ? theme.groundColor : theme.roadColor,
    roughness: 1,
    side: THREE.DoubleSide,
  });
  const skirtY = (s: SplineSample, offset: number): number =>
    surfaceHeightAt(surface, { pos: s.pos, width: s.width, lateral: offset });
  const cw = CONFIG.track.curbWidth;
  const wallOff = (s: SplineSample): number => half(s) + CONFIG.track.wallMargin;
  group.add(buildRibbon(spline, (s) => half(s) + cw, wallOff, 0.015, skirtMat, undefined, skirtY));
  group.add(
    buildRibbon(
      spline,
      (s) => -wallOff(s),
      (s) => -half(s) - cw,
      0.015,
      skirtMat,
      undefined,
      skirtY,
    ),
  );

  // Curbs (alternating vertex colors; emissive glow on night tracks, M9).
  const curbMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    side: THREE.DoubleSide,
    emissive: theme.night ? theme.curbColorA : 0x000000,
    emissiveIntensity: theme.night ? CONFIG.markings.nightCurbGlow : 0,
  });
  const curbColor = (s: SplineSample): number =>
    Math.floor(s.arc / 2.5) % 2 === 0 ? theme.curbColorA : theme.curbColorB;
  group.add(buildRibbon(spline, half, (s) => half(s) + cw, 0.03, curbMat, curbColor));
  group.add(
    buildRibbon(
      spline,
      (s) => -half(s) - cw,
      (s) => -half(s),
      0.03,
      curbMat,
      curbColor,
    ),
  );

  // Walls on both sides, at road edge + runoff margin - with gaps in the
  // no-wall sections (§4.4). Ground tracks drop the wall base onto the
  // terrain at the boundary (M9); night tracks get a faint glow.
  const wallMat = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 0.9,
    side: THREE.DoubleSide,
    emissive: theme.night ? theme.accentColor : 0x000000,
    emissiveIntensity: theme.night ? CONFIG.markings.nightWallGlow : 0,
  });
  const wallBaseY = (s: SplineSample): number =>
    surfaceHeightAt(surface, { pos: s.pos, width: s.width, lateral: wallOff(s) });
  group.add(buildWall(spline, wallOff, wallMat, zones.noWall, wallBaseY));
  group.add(
    buildWall(
      spline,
      (s) => -wallOff(s),
      wallMat,
      zones.noWall,
      (s) => surfaceHeightAt(surface, { pos: s.pos, width: s.width, lateral: -wallOff(s) }),
    ),
  );

  // Dashed centre line (M9 readability; glowing on night tracks).
  const dashMat = new THREE.MeshStandardMaterial({
    color: theme.night ? theme.accentColor : 0xb8bcc6,
    emissive: theme.night ? theme.accentColor : 0x000000,
    emissiveIntensity: theme.night ? 1.1 : 0,
    roughness: 0.8,
    side: THREE.DoubleSide,
  });
  group.add(buildDashes(spline, dashMat));

  // Barriers at the containment boundary (M9): tyre walls / rock slabs,
  // instanced. Planned by the pure, unit-tested track/barriers.ts.
  const barriers = planBarriers(def, spline);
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
      group.add(tyres);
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
      group.add(rocks);
    }
  }

  // Boost pads (§4.4): glowing chevron strips on the road.
  if (zones.pads.length > 0) {
    const padMat = new THREE.MeshStandardMaterial({
      color: theme.accentColor,
      emissive: theme.accentColor,
      emissiveIntensity: theme.night ? 1.2 : 0.55,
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
            () => 0.04,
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
          (f) => 0.05 + CONFIG.ramps.lipHeight * (1 - f),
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
          const off = side * (p.width / 2 + CONFIG.track.wallMargin * 0.5);
          posts.push({
            x: p.pos.x + p.normal.x * off,
            y: p.pos.y + 0.35,
            z: p.pos.z + p.normal.z * off,
          });
        }
      }
    }
    const lights = new THREE.InstancedMesh(lightGeo, lightMat, posts.length);
    const dummy = new THREE.Object3D();
    posts.forEach((post, i) => {
      dummy.position.set(post.x, post.y, post.z);
      dummy.updateMatrix();
      lights.setMatrixAt(i, dummy.matrix);
    });
    lights.instanceMatrix.needsUpdate = true;
    group.add(lights);
  }

  // Start line: a checkered grid across the road at t=0 (M9).
  group.add(
    buildStartLine(spline, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })),
  );

  // Roadside scenery (M8): planned off-road, instanced per prop kind. Props
  // stand on the terrain plane (ground tracks) or the world floor.
  group.add(buildSceneryForTrack(def, spline, groundY));

  return group;
}
