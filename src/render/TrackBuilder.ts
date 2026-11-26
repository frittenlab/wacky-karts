import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Spline, SplineSample } from '../track/spline';
import type { TrackDef } from '../track/TrackDef';

/**
 * Builds all track meshes from a TrackDef + Spline (PLAN.md §4.4): road
 * ribbon, curbs, walls, ground and the start line. Everything is low-poly
 * geometry generated in code - no external assets.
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
function buildWall(spline: Spline, offset: OffsetFn, material: THREE.Material): THREE.Mesh {
  const n = spline.samples.length;
  const h = CONFIG.track.wallHeight;
  const positions = new Float32Array(n * 2 * 3);

  for (let i = 0; i < n; i++) {
    const s = spline.samples[i]!;
    const off = offset(s);
    const x = s.pos.x + s.normal.x * off;
    const z = s.pos.z + s.normal.z * off;
    positions.set([x, s.pos.y, z, x, s.pos.y + h, z], i * 6);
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
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

export function buildTrack(def: TrackDef, spline: Spline): THREE.Group {
  const group = new THREE.Group();
  const theme = def.theme;
  const half = (s: SplineSample): number => s.width / 2;

  // Ground.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(CONFIG.track.groundSize, CONFIG.track.groundSize),
    new THREE.MeshStandardMaterial({ color: theme.groundColor, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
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

  // Walls on both sides, at road edge + runoff margin.
  const wallMat = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  const wallOff = (s: SplineSample): number => half(s) + CONFIG.track.wallMargin;
  group.add(buildWall(spline, wallOff, wallMat));
  group.add(buildWall(spline, (s) => -wallOff(s), wallMat));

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

  return group;
}
