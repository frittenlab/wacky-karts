import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Spline, SplineSample } from '../track/spline';
import type { TrackDef } from '../track/TrackDef';
import { tInRange, trackZones } from '../track/TrackQuery';
import { SCENERY_GROUND_Y, buildSceneryForTrack } from './scenery';

/**
 * Builds all track meshes from a TrackDef + Spline (PLAN.md §4.4): road
 * ribbon, curbs, walls, ground, the start line, boost pads, jump ramps and
 * edge lights for no-wall sections. Everything is low-poly geometry
 * generated in code - no external assets.
 */

type OffsetFn = (s: SplineSample) => number;

/** Extrude a horizontal ribbon between two lateral offsets along the spline. */
function buildRibbon(
  spline: Spline,
  innerOffset: OffsetFn,
  outerOffset: OffsetFn,
  yOffset: number,
  material: THREE.Material,
  colorFn?: (s: SplineSample) => number,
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
    positions.set([ix, s.pos.y + yOffset, iz, ox, s.pos.y + yOffset, oz], i * 6);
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

/** Vertical wall ribbon standing on a lateral offset line. */
function buildWall(
  spline: Spline,
  offset: OffsetFn,
  material: THREE.Material,
  /** Skip wall quads inside these arc ranges (no-wall gaps, §4.4). */
  gaps: readonly { from: number; to: number }[],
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
      positions.push(x, sample.pos.y, z, x, sample.pos.y + h, z);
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

export function buildTrack(def: TrackDef, spline: Spline): THREE.Group {
  const group = new THREE.Group();
  const theme = def.theme;
  const half = (s: SplineSample): number => s.width / 2;
  const zones = trackZones(def, spline.totalLength);

  // Ground.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(CONFIG.track.groundSize, CONFIG.track.groundSize),
    new THREE.MeshStandardMaterial({ color: theme.groundColor, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = SCENERY_GROUND_Y;
  ground.receiveShadow = true;
  group.add(ground);

  // Road.
  const roadMat = new THREE.MeshStandardMaterial({
    color: theme.roadColor,
    roughness: 0.95,
    side: THREE.DoubleSide,
  });
  group.add(buildRibbon(spline, (s) => -half(s), half, 0.01, roadMat));

  // Curbs (alternating vertex colors).
  const curbMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  const curbColor = (s: SplineSample): number =>
    Math.floor(s.arc / 2.5) % 2 === 0 ? theme.curbColorA : theme.curbColorB;
  const cw = CONFIG.track.curbWidth;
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
  // no-wall sections (§4.4).
  const wallMat = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  const wallOff = (s: SplineSample): number => half(s) + CONFIG.track.wallMargin;
  group.add(buildWall(spline, wallOff, wallMat, zones.noWall));
  group.add(buildWall(spline, (s) => -wallOff(s), wallMat, zones.noWall));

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

  // Start line: a light strip across the road at t=0.
  const start = spline.getPointAt(0);
  const startHeading = Math.atan2(start.tangent.x, start.tangent.z);
  const startLine = new THREE.Mesh(
    new THREE.PlaneGeometry(start.width, 2.2),
    new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.9 }),
  );
  startLine.position.set(start.pos.x, start.pos.y + 0.02, start.pos.z);
  // Tip the plane flat (X), then yaw it to align with the track (Y).
  startLine.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, startHeading, 0, 'YXZ'));
  group.add(startLine);

  // Roadside scenery (M8): planned off-road, instanced per prop kind.
  group.add(buildSceneryForTrack(def, spline));

  return group;
}
