import * as THREE from 'three';
import { CONFIG } from '../config';
import { farmParts, planLandmarksForTrack, type LandmarkPlan } from '../track/landmarks';
import { chunkInstances } from './instancing';
import type { Spline } from '../track/spline';
import type { TrackDef, TrackTheme } from '../track/TrackDef';

/**
 * M13 landmark meshes (PLAN.md §7 M13): the meadow farm (barn,
 * windmill, pond), start-line grandstand with an instanced waving
 * crowd and the meadow fences; the desert water tower, mine entrance
 * and rock arches; the neon floating platforms. Everything derives
 * from the pure plan in track/landmarks.ts, so the render layer and
 * the (unreachable, avoid:false) collision circles can never drift
 * apart. One instanced mesh per repeated element keeps the whole set
 * under ~20 draw calls.
 */

/** Deterministic pseudo-random in [0,1) from an integer (crowd jitter etc.). */
function hash01(i: number): number {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export interface LandmarkHandles {
  group: THREE.Group;
  /** Per-frame: windmill spin, crowd wave, platform bob. */
  update: (elapsed: number, dt: number) => void;
}

/**
 * Collects one root Object3D per landmark so buildLandmarks can wrap
 * each in a THREE.LOD (M15 Phase D). Anything a builder does not push
 * here (e.g. track-wide instanced fences) bypasses LOD.
 */
interface LandmarkSink {
  add(object: THREE.Object3D): void;
}

/** Build every landmark mesh for a track (deterministic, from the plan). */
export function buildLandmarks(
  def: TrackDef,
  spline: Spline,
  theme: TrackTheme,
  extraRoutes: readonly Spline[] = [],
): LandmarkHandles {
  const plan = planLandmarksForTrack(def, spline, extraRoutes);
  const group = new THREE.Group();
  const animators: ((elapsed: number, dt: number) => void)[] = [];
  const roots: THREE.Object3D[] = [];
  const sink: LandmarkSink = { add: (root) => roots.push(root) };

  if (plan.farm) buildFarm(plan, sink, animators);
  if (plan.grandstand) buildGrandstand(plan, sink, animators);
  if (plan.waterTower) buildWaterTower(plan, sink);
  if (plan.mine) buildMine(plan, sink);
  if (plan.arches.length > 0) buildArches(plan, sink);
  if (plan.platforms.length > 0) buildPlatforms(plan, theme, sink, animators);
  if (plan.fences.length > 0) buildFences(plan, group);

  // M15 Phase D LOD: beyond CONFIG.lod.landmarkNear each landmark swaps
  // to a flat impostor box sized to its bounds. The renderer updates
  // THREE.LOD automatically each frame (level choice is visibility
  // toggling, so shadow maps follow the active level too). Flat or tiny
  // landmarks (the pond disc) skip the wrapper.
  for (const root of roots) {
    const lod = wrapInLod(root);
    group.add(lod ?? root);
  }

  const update = (elapsed: number, dt: number): void => {
    for (const animate of animators) animate(elapsed, dt);
  };
  return { group, update };
}

/**
 * Wrap a landmark root in a LOD with a themed impostor box, or return
 * null when the landmark is too flat/small to benefit. The impostor is
 * tinted with the root's first mesh material colour so it still reads
 * as the landmark (barn red, steel tower, rock arch) at distance.
 */
function wrapInLod(root: THREE.Object3D): THREE.LOD | null {
  root.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  if (size.y < 1 || size.x < 2 || size.z < 2) return null;

  const centre = box.getCenter(new THREE.Vector3());
  let tint: number | null = null;
  root.traverse((obj) => {
    if (tint !== null) return;
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const first = Array.isArray(mat) ? mat[0] : mat;
    const color = (first as THREE.MeshStandardMaterial | undefined)?.color;
    if (color) tint = color.getHex();
  });
  const impostor = new THREE.Mesh(
    new THREE.BoxGeometry(size.x, size.y, size.z),
    new THREE.MeshStandardMaterial({ color: tint ?? 0x8a8578, roughness: 0.9 }),
  );
  impostor.position.copy(centre);
  impostor.castShadow = true;

  const lod = new THREE.LOD();
  lod.addLevel(root, 0);
  // Hysteresis avoids flicker at the swap distance.
  lod.addLevel(impostor, CONFIG.lod.landmarkNear, 0.1);
  return lod;
}

// ---- Meadow: farm ---------------------------------------------------------

function buildFarm(
  plan: LandmarkPlan,
  sink: LandmarkSink,
  animators: ((elapsed: number, dt: number) => void)[],
): void {
  const farm = plan.farm!;
  const g = CONFIG.landmarks.farm;
  const parts = farmParts(farm);

  // Barn: red box, white trim, triangular-prism roof.
  const barnMat = new THREE.MeshStandardMaterial({ color: 0xa8352f, roughness: 0.85 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf0e8d8, roughness: 0.9 });
  const barn = new THREE.Group();
  barn.position.set(parts.barn.x, farm.y, parts.barn.z);
  barn.rotation.y = parts.barn.yaw;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(g.barnWidth, g.barnHeight, g.barnDepth),
    barnMat,
  );
  body.position.y = g.barnHeight / 2;
  body.castShadow = true;
  barn.add(body);
  // Triangular prism roof: a 3-sided cylinder lying along the depth.
  const roof = new THREE.Mesh(
    new THREE.CylinderGeometry(g.barnWidth * 0.62, g.barnWidth * 0.62, g.barnDepth * 1.04, 3, 1),
    trimMat,
  );
  roof.geometry.rotateX(Math.PI / 2);
  roof.geometry.rotateY(Math.PI / 2);
  roof.geometry.rotateZ(Math.PI / 2);
  roof.geometry.scale(1, (g.barnWidth * 0.42) / (g.barnWidth * 0.62 * 1.5), 1);
  roof.position.y = g.barnHeight;
  roof.castShadow = true;
  barn.add(roof);
  // White door on the road-facing side.
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(g.barnWidth * 0.34, g.barnHeight * 0.55, 0.12),
    trimMat,
  );
  door.position.set(0, g.barnHeight * 0.28, g.barnDepth / 2 + 0.05);
  barn.add(door);
  sink.add(barn);

  // Windmill: tapered tower + spinning four-blade rotor.
  const millMat = new THREE.MeshStandardMaterial({ color: 0xcfc4a8, roughness: 0.9 });
  const bladeMat = new THREE.MeshStandardMaterial({ color: 0xf4f0e4, roughness: 0.8 });
  const mill = new THREE.Group();
  mill.position.set(parts.windmill.x, farm.y, parts.windmill.z);
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.9, g.windmillHeight, 8), millMat);
  tower.position.y = g.windmillHeight / 2;
  tower.castShadow = true;
  mill.add(tower);
  const rotor = new THREE.Group();
  rotor.position.set(0, g.windmillHeight - 0.3, 0.75);
  const hub = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), millMat);
  rotor.add(hub);
  for (let i = 0; i < 4; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.5, g.windmillBladeLength, 0.08), bladeMat);
    blade.position.y = g.windmillBladeLength / 2 + 0.2;
    const arm = new THREE.Group();
    arm.add(blade);
    arm.rotation.z = (i * Math.PI) / 2;
    rotor.add(arm);
  }
  mill.add(rotor);
  sink.add(mill);
  animators.push((_elapsed, dt) => {
    rotor.rotation.z += dt * g.windmillSpinHz * Math.PI * 2;
  });

  // Pond: flat blue disc with a slight sheen.
  const pond = new THREE.Mesh(
    new THREE.CircleGeometry(parts.pond.radius, 20),
    new THREE.MeshStandardMaterial({
      color: 0x3f7fb8,
      roughness: 0.15,
      metalness: 0.1,
    }),
  );
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(parts.pond.x, farm.y + 0.04, parts.pond.z);
  sink.add(pond);
}

// ---- Meadow: grandstand + crowd -------------------------------------------

function buildGrandstand(
  plan: LandmarkPlan,
  sink: LandmarkSink,
  animators: ((elapsed: number, dt: number) => void)[],
): void {
  const stand = plan.grandstand!;
  const g = CONFIG.landmarks.grandstand;
  const standGroup = new THREE.Group();
  standGroup.position.set(stand.x, stand.y, stand.z);
  standGroup.rotation.y = stand.yaw; // local +Z faces the road.

  const structureMat = new THREE.MeshStandardMaterial({ color: 0x9aa2ac, roughness: 0.85 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x46506a, roughness: 0.9 });

  // Stepped tiers rising away from the road (local -Z).
  const rows = g.tiers * g.rowsPerTier;
  const width = g.seatsPerRow * 0.8;
  for (let r = 0; r < rows; r++) {
    const step = new THREE.Mesh(
      new THREE.BoxGeometry(width, g.rowRise, g.rowDepth),
      r % 2 === 0 ? structureMat : seatMat,
    );
    step.position.set(0, (r + 0.5) * g.rowRise, -(r + 0.5) * g.rowDepth);
    step.castShadow = true;
    standGroup.add(step);
  }
  // Back wall.
  const back = new THREE.Mesh(
    new THREE.BoxGeometry(width, rows * g.rowRise + 1, 0.4),
    structureMat,
  );
  back.position.set(0, (rows * g.rowRise + 1) / 2, -(rows * g.rowDepth + 0.2));
  standGroup.add(back);

  // Instanced crowd: one capsule per seat, deterministic jitter + phase.
  const crowdCount = rows * g.seatsPerRow;
  const crowdGeo = new THREE.CapsuleGeometry(0.16, g.crowdHeight * 0.55, 3, 8);
  const crowdMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, crowdCount);
  crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const seats: { x: number; y: number; z: number; phase: number }[] = [];
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let s = 0; s < g.seatsPerRow; s++) {
      const x = (s - (g.seatsPerRow - 1) / 2) * 0.8 + (hash01(i) - 0.5) * 0.25;
      const y = (r + 1) * g.rowRise + g.crowdHeight / 2;
      const z = -(r + 0.5) * g.rowDepth + (hash01(i + 50) - 0.5) * 0.2;
      seats.push({ x, y, z, phase: hash01(i + 100) * Math.PI * 2 });
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, (hash01(i + 150) - 0.5) * 0.6, 0);
      dummy.scale.setScalar(0.85 + hash01(i + 200) * 0.3);
      dummy.updateMatrix();
      crowd.setMatrixAt(i, dummy.matrix);
      tint.set(g.crowdColors[i % g.crowdColors.length]!);
      crowd.setColorAt(i, tint);
      i++;
    }
  }
  crowd.instanceMatrix.needsUpdate = true;
  if (crowd.instanceColor) crowd.instanceColor.needsUpdate = true;
  standGroup.add(crowd);

  animators.push((elapsed) => {
    // The wave: a rolling stand-up bounce travelling across the rows.
    seats.forEach((seat, idx) => {
      const wave = Math.sin(elapsed * 2.2 - seat.z * 0.8 + seat.phase * 0.15);
      dummy.position.set(seat.x, seat.y + Math.max(0, wave) * 0.22, seat.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(0.85 + hash01(idx + 200) * 0.3);
      dummy.updateMatrix();
      crowd.setMatrixAt(idx, dummy.matrix);
    });
    crowd.instanceMatrix.needsUpdate = true;
  });

  sink.add(standGroup);
}

// ---- Desert: water tower, mine, arches -------------------------------------

function buildWaterTower(plan: LandmarkPlan, sink: LandmarkSink): void {
  const tower = plan.waterTower!;
  const g = CONFIG.landmarks.waterTower;
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x6a6f78,
    roughness: 0.6,
    metalness: 0.4,
  });
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xb0683a, roughness: 0.75 });
  const t = new THREE.Group();
  t.position.set(tower.x, tower.y, tower.z);
  // Four splayed legs.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, g.legHeight, 6), steelMat);
    leg.position.set(
      Math.cos(a) * g.tankRadius * 0.55,
      g.legHeight / 2,
      Math.sin(a) * g.tankRadius * 0.55,
    );
    leg.rotation.set(Math.sin(a) * 0.12, 0, -Math.cos(a) * 0.12);
    leg.castShadow = true;
    t.add(leg);
  }
  const tank = new THREE.Mesh(
    new THREE.CylinderGeometry(g.tankRadius, g.tankRadius, g.tankHeight, 12),
    tankMat,
  );
  tank.position.y = g.legHeight + g.tankHeight / 2;
  tank.castShadow = true;
  t.add(tank);
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(g.tankRadius * 1.08, g.tankHeight * 0.5, 12),
    tankMat,
  );
  roof.position.y = g.legHeight + g.tankHeight + g.tankHeight * 0.25;
  t.add(roof);
  sink.add(t);
}

function buildMine(plan: LandmarkPlan, sink: LandmarkSink): void {
  const mine = plan.mine!;
  const g = CONFIG.landmarks.mine;
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2c, roughness: 0.9 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x14100c, roughness: 1 });
  const railMat = new THREE.MeshStandardMaterial({
    color: 0x555a60,
    roughness: 0.5,
    metalness: 0.5,
  });
  const m = new THREE.Group();
  m.position.set(mine.x, mine.y, mine.z);
  m.rotation.y = mine.yaw; // local +Z faces the road.

  // Timber frame around a dark opening; the tunnel box extends away.
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, g.height, 0.4), frameMat);
    post.position.set(side * (g.width / 2 - 0.2), g.height / 2, 0);
    post.castShadow = true;
    m.add(post);
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(g.width + 0.4, 0.4, 0.5), frameMat);
  lintel.position.set(0, g.height + 0.2, 0);
  m.add(lintel);
  const opening = new THREE.Mesh(
    new THREE.BoxGeometry(g.width - 0.5, g.height - 0.3, 0.3),
    darkMat,
  );
  opening.position.set(0, (g.height - 0.3) / 2, -0.15);
  m.add(opening);
  const tunnel = new THREE.Mesh(
    new THREE.BoxGeometry(g.width - 0.5, g.height - 0.3, g.depth),
    darkMat,
  );
  tunnel.position.set(0, (g.height - 0.3) / 2, -g.depth / 2);
  m.add(tunnel);

  // Rails run out of the entrance towards the road.
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, g.railLength), railMat);
    rail.position.set(side * g.width * 0.22, 0.08, g.railLength / 2 + 0.3);
    m.add(rail);
  }
  const sleepers = new THREE.InstancedMesh(
    new THREE.BoxGeometry(g.width * 0.55, 0.08, 0.35),
    frameMat,
    Math.floor(g.railLength / 1.4),
  );
  const dummy = new THREE.Object3D();
  for (let i = 0; i < sleepers.count; i++) {
    dummy.position.set(0, 0.05, 0.9 + i * 1.4);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    sleepers.setMatrixAt(i, dummy.matrix);
  }
  sleepers.instanceMatrix.needsUpdate = true;
  m.add(sleepers);
  sink.add(m);
}

function buildArches(plan: LandmarkPlan, sink: LandmarkSink): void {
  const g = CONFIG.landmarks.arch;
  const rockMat = new THREE.MeshStandardMaterial({
    color: CONFIG.scenery.colors.rock,
    flatShading: true,
    roughness: 1,
  });
  for (const arch of plan.arches) {
    // One group per arch (torus + feet) so the LOD wrapper can swap the
    // whole arch for an impostor box at distance.
    const archGroup = new THREE.Group();
    // Half torus standing on its feet: span across local X.
    const geo = new THREE.TorusGeometry(g.span / 2, g.thickness / 2, 7, 14, Math.PI);
    const mesh = new THREE.Mesh(geo, rockMat);
    mesh.position.set(arch.x, arch.y, arch.z);
    mesh.rotation.y = arch.yaw;
    mesh.castShadow = true;
    archGroup.add(mesh);
    // Buried foot blocks so the arch meets the ground solidly.
    for (const side of [-1, 1]) {
      const foot = new THREE.Mesh(
        new THREE.BoxGeometry(g.thickness + 0.6, 1.2, g.thickness + 0.6),
        rockMat,
      );
      foot.position.set(
        arch.x + Math.cos(arch.yaw) * side * (g.span / 2),
        arch.y + 0.4,
        arch.z - Math.sin(arch.yaw) * side * (g.span / 2),
      );
      archGroup.add(foot);
    }
    sink.add(archGroup);
  }
}

// ---- Neon: floating platforms ----------------------------------------------

function buildPlatforms(
  plan: LandmarkPlan,
  theme: TrackTheme,
  sink: LandmarkSink,
  animators: ((elapsed: number, dt: number) => void)[],
): void {
  const g = CONFIG.landmarks.platform;
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x1a2030, roughness: 0.7 });
  const edgeMat = new THREE.MeshStandardMaterial({
    color: theme.accentColor,
    emissive: theme.accentColor,
    // M16: still above the bloom threshold (neon edges should glow) but
    // gentler than the old 1.8, which read as glare on Neon Skyway.
    emissiveIntensity: 1.4,
    roughness: 0.5,
  });
  for (const p of plan.platforms) {
    const plat = new THREE.Group();
    plat.position.set(p.x, p.y, p.z);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(p.size, g.thickness, p.size), deckMat);
    plat.add(deck);
    // Glowing edge trim just above the deck surface.
    const trim = new THREE.Mesh(new THREE.BoxGeometry(p.size + 0.3, 0.12, p.size + 0.3), edgeMat);
    trim.position.y = g.thickness / 2 + 0.06;
    plat.add(trim);
    // A small pylon with a blinking beacon on top of some platforms.
    if (hash01(p.phase) < 0.5) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 2.2, 5), deckMat);
      mast.position.y = g.thickness / 2 + 1.1;
      plat.add(mast);
      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 8, 6),
        new THREE.MeshStandardMaterial({
          color: 0xff5040,
          emissive: 0xff5040,
          // M16: small blinking light - still blooms, less glare.
          emissiveIntensity: 1.6,
        }),
      );
      beacon.position.y = g.thickness / 2 + 2.3;
      plat.add(beacon);
    }
    sink.add(plat);
    const baseY = p.y;
    animators.push((elapsed) => {
      plat.position.y =
        baseY + Math.sin(elapsed * g.bobHz * Math.PI * 2 + p.phase) * g.bobAmplitude;
    });
  }
}

// ---- Meadow: fences ---------------------------------------------------------

function buildFences(plan: LandmarkPlan, group: THREE.Group): void {
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x8a6a42, roughness: 0.95 });
  const posts = plan.fences;
  const postGeo = new THREE.BoxGeometry(0.14, CONFIG.banners.fenceHeightU, 0.14);
  const postMesh = new THREE.InstancedMesh(postGeo, woodMat, posts.length);
  postMesh.castShadow = true;
  const dummy = new THREE.Object3D();
  posts.forEach((p, i) => {
    dummy.position.set(p.x, p.y + CONFIG.banners.fenceHeightU / 2, p.z);
    dummy.rotation.set(0, p.heading, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    postMesh.setMatrixAt(i, dummy.matrix);
  });
  postMesh.instanceMatrix.needsUpdate = true;
  group.add(...chunkInstances(postMesh));

  // Rails: unit boxes stretched between same-side neighbouring posts,
  // two heights per segment.
  const spacing = CONFIG.banners.fencePostSpacingU;
  const rails: { x: number; z: number; y: number; heading: number; length: number }[] = [];
  for (const side of [-1, 1] as const) {
    const line = posts.filter((p) => p.side === side);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length > spacing * 1.6) continue; // gap: no rail across it.
      rails.push({
        x: (a.x + b.x) / 2,
        z: (a.z + b.z) / 2,
        y: a.y,
        heading: Math.atan2(b.x - a.x, b.z - a.z),
        length,
      });
    }
  }
  // Rails: unit boxes stretched between same-side neighbouring posts,
  // two heights per segment.
  if (rails.length > 0) {
    const railGeo = new THREE.BoxGeometry(0.06, 0.06, 1);
    const railMesh = new THREE.InstancedMesh(railGeo, woodMat, rails.length * 2);
    rails.forEach((r, i) => {
      for (let row = 0; row < 2; row++) {
        const frac = row === 0 ? 0.42 : 0.8;
        dummy.position.set(r.x, r.y + CONFIG.banners.fenceHeightU * frac, r.z);
        dummy.rotation.set(0, r.heading, 0);
        dummy.scale.set(1, 1, r.length);
        dummy.updateMatrix();
        railMesh.setMatrixAt(i * 2 + row, dummy.matrix);
      }
    });
    railMesh.instanceMatrix.needsUpdate = true;
    group.add(...chunkInstances(railMesh));
  }
}
