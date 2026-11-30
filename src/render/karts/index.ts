import * as THREE from 'three';
import { CONFIG, type KartBodyId } from '../../config';
import { darkMat, liveryMaterial, tailMat, tintOf } from '../materials';
import type { AssetLibrary } from '../assets';

/**
 * The four kart bodies (PLAN.md M14), all built from primitives with the
 * M8 singleton-geometry discipline: geometries are shared module-level
 * constants and livery materials are cached per colour, so a full roster
 * reuses ~30 geometries and a handful of materials per race.
 *
 * Every body faces +z (nose along +z), like the pre-M14 model, and keeps
 * the same wheel conventions: front wheels yaw with steering, all wheels
 * roll about their axle. Bodies are visually distinct from behind
 * (PLAN.md M14): wing size and height, width, tyre size and exhausts.
 */

export interface KartBodyModel {
  readonly group: THREE.Group;
  /** Where the driver sits, in body-local space. */
  readonly seat: THREE.Vector3;
  /** Scale the driver model must mount at (1 for primitives; the glTF
   * bodies scale the whole kart, and the Kenney characters are sized for
   * their karts natively). */
  readonly driverScale: number;
  /** Yaw the front wheels; angle is the steer input [-1, 1]. */
  setSteer(angle: number): void;
  /** Roll the wheels by the distance travelled (u). */
  spinWheels(distance: number): void;
}

/** Shared geometries (one set per body shape; see the header note). */
const GEO = {
  classicChassis: new THREE.BoxGeometry(1.5, 0.45, 2.6),
  classicNose: new THREE.BoxGeometry(1.0, 0.3, 0.9),
  seat: new THREE.BoxGeometry(0.9, 0.5, 0.6),
  strut: new THREE.BoxGeometry(0.1, 0.4, 0.1),
  wing: new THREE.BoxGeometry(1.6, 0.08, 0.5),
  tail: new THREE.BoxGeometry(0.26, 0.12, 0.06),
  dartChassis: new THREE.BoxGeometry(1.2, 0.36, 2.2),
  dartNose: new THREE.BoxGeometry(0.8, 0.24, 0.8),
  dartFin: new THREE.BoxGeometry(0.06, 0.34, 0.5),
  bruiserChassis: new THREE.BoxGeometry(1.9, 0.6, 2.8),
  bruiserNose: new THREE.BoxGeometry(1.6, 0.5, 0.6),
  barV: new THREE.BoxGeometry(0.1, 0.7, 0.1),
  barTop: new THREE.BoxGeometry(1.1, 0.1, 0.1),
  stack: new THREE.CylinderGeometry(0.08, 0.1, 0.55, 8),
  drifterChassis: new THREE.BoxGeometry(1.4, 0.4, 3.1),
  drifterNose: new THREE.BoxGeometry(0.9, 0.26, 1.2),
  drifterWing: new THREE.BoxGeometry(1.8, 0.07, 0.55),
  wheel: new THREE.CylinderGeometry(1, 1, 1, 10),
} as const;

/** Standard kart wheel: cylinder axis y, rolled about x inside a spin group. */
function makeWheel(radius: number, width: number): THREE.Group {
  const spin = new THREE.Group();
  const wheel = new THREE.Mesh(GEO.wheel, darkMat);
  wheel.scale.set(radius, width, radius);
  wheel.rotation.z = Math.PI / 2;
  spin.add(wheel);
  return spin;
}

/** Common tail-light pair (M9 emissive accents). */
function addTailLights(group: THREE.Group, y: number, z: number, x: number): void {
  const left = new THREE.Mesh(GEO.tail, tailMat);
  left.position.set(-x, y, z);
  group.add(left);
  const right = left.clone();
  right.position.x = x;
  group.add(right);
}

/** Build one kart body. `spec` describes the shape; shared specs below. */
function build(
  color: number,
  spec: {
    seat: [number, number, number];
    wheelRadius: number;
    wheelWidth: number;
    /** [x, z, steerable] per wheel. */
    wheels: readonly [number, number, boolean][];
    addShapes: (group: THREE.Group, livery: THREE.MeshStandardMaterial) => void;
  },
): KartBodyModel {
  const group = new THREE.Group();
  // Yaw first, then pitch/roll: rotation.set(pitch, heading, roll) on the
  // model composes as a vehicle transform (M9 ground pitch / tumble).
  group.rotation.order = 'YXZ';
  const livery = liveryMaterial(color);
  spec.addShapes(group, livery);

  const frontSteerGroups: THREE.Group[] = [];
  const spinGroups: THREE.Group[] = [];
  for (const [x, z, steerable] of spec.wheels) {
    const spin = makeWheel(spec.wheelRadius, spec.wheelWidth);
    spinGroups.push(spin);
    if (steerable) {
      const steer = new THREE.Group();
      steer.add(spin);
      steer.position.set(x, spec.wheelRadius, z);
      group.add(steer);
      frontSteerGroups.push(steer);
    } else {
      spin.position.set(x, spec.wheelRadius, z);
      group.add(spin);
    }
  }

  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.castShadow = true;
  });

  return {
    group,
    seat: new THREE.Vector3(...spec.seat),
    driverScale: 1,
    setSteer(angle: number): void {
      // Positive yaw turns left in this frame; steer +1 = right.
      for (const steer of frontSteerGroups) steer.rotation.y = -angle * 0.45;
    },
    spinWheels(distance: number): void {
      const delta = distance / spec.wheelRadius;
      for (const spin of spinGroups) spin.rotation.x += delta;
    },
  };
}

/** The pre-M14 baseline shape: a standard open kart. */
function buildClassic(color: number): KartBodyModel {
  return build(color, {
    seat: [0, 0.78, -0.35],
    wheelRadius: 0.36,
    wheelWidth: 0.32,
    wheels: [
      [-0.85, 0.95, true],
      [0.85, 0.95, true],
      [-0.85, -0.95, false],
      [0.85, -0.95, false],
    ],
    addShapes: (group, livery) => {
      const chassis = new THREE.Mesh(GEO.classicChassis, livery);
      chassis.position.y = 0.5;
      group.add(chassis);
      const nose = new THREE.Mesh(GEO.classicNose, livery);
      nose.position.set(0, 0.62, 1.35);
      group.add(nose);
      const seat = new THREE.Mesh(GEO.seat, darkMat);
      seat.position.set(0, 0.85, -0.35);
      group.add(seat);
      for (const x of [-0.55, 0.55]) {
        const strut = new THREE.Mesh(GEO.strut, darkMat);
        strut.position.set(x, 0.95, -1.1);
        group.add(strut);
      }
      const wing = new THREE.Mesh(GEO.wing, livery);
      wing.position.set(0, 1.18, -1.1);
      group.add(wing);
      addTailLights(group, 0.66, -1.34, 0.5);
    },
  });
}

/** Small, light, low: narrow stubby chassis, tiny tyres, a tail fin. */
function buildDart(color: number): KartBodyModel {
  return build(color, {
    seat: [0, 0.62, -0.3],
    wheelRadius: 0.3,
    wheelWidth: 0.26,
    wheels: [
      [-0.72, 0.78, true],
      [0.72, 0.78, true],
      [-0.72, -0.8, false],
      [0.72, -0.8, false],
    ],
    addShapes: (group, livery) => {
      const chassis = new THREE.Mesh(GEO.dartChassis, livery);
      chassis.position.y = 0.4;
      group.add(chassis);
      const nose = new THREE.Mesh(GEO.dartNose, livery);
      nose.position.set(0, 0.5, 1.1);
      group.add(nose);
      const seat = new THREE.Mesh(GEO.seat, darkMat);
      seat.scale.set(0.8, 0.8, 0.8);
      seat.position.set(0, 0.66, -0.3);
      group.add(seat);
      const fin = new THREE.Mesh(GEO.dartFin, livery);
      fin.position.set(0, 0.78, -0.95);
      group.add(fin);
      addTailLights(group, 0.52, -1.16, 0.42);
    },
  });
}

/** Wide and heavy with big tyres, a roll bar and exhaust stacks. */
function buildBruiser(color: number): KartBodyModel {
  return build(color, {
    seat: [0, 0.95, -0.3],
    wheelRadius: 0.46,
    wheelWidth: 0.44,
    wheels: [
      [-1.0, 1.0, true],
      [1.0, 1.0, true],
      [-1.0, -1.0, false],
      [1.0, -1.0, false],
    ],
    addShapes: (group, livery) => {
      const chassis = new THREE.Mesh(GEO.bruiserChassis, livery);
      chassis.position.y = 0.62;
      group.add(chassis);
      const nose = new THREE.Mesh(GEO.bruiserNose, livery);
      nose.position.set(0, 0.72, 1.5);
      group.add(nose);
      const seat = new THREE.Mesh(GEO.seat, darkMat);
      seat.scale.set(1.1, 1.1, 1.1);
      seat.position.set(0, 1.0, -0.3);
      group.add(seat);
      // Roll bar over the driver.
      for (const x of [-0.55, 0.55]) {
        const bar = new THREE.Mesh(GEO.barV, darkMat);
        bar.position.set(x, 1.35, -0.55);
        group.add(bar);
      }
      const top = new THREE.Mesh(GEO.barTop, darkMat);
      top.position.set(0, 1.7, -0.55);
      group.add(top);
      // Exhaust stacks behind the seat.
      for (const x of [-0.42, 0.42]) {
        const stack = new THREE.Mesh(GEO.stack, darkMat);
        stack.position.set(x, 1.15, -0.75);
        group.add(stack);
      }
      addTailLights(group, 0.8, -1.44, 0.62);
    },
  });
}

/** Long and low with a tall rear wing. */
function buildDrifter(color: number): KartBodyModel {
  return build(color, {
    seat: [0, 0.72, -0.35],
    wheelRadius: 0.34,
    wheelWidth: 0.34,
    wheels: [
      [-0.8, 1.15, true],
      [0.8, 1.15, true],
      [-0.8, -1.15, false],
      [0.8, -1.15, false],
    ],
    addShapes: (group, livery) => {
      const chassis = new THREE.Mesh(GEO.drifterChassis, livery);
      chassis.position.y = 0.48;
      group.add(chassis);
      const nose = new THREE.Mesh(GEO.drifterNose, livery);
      nose.position.set(0, 0.58, 1.6);
      group.add(nose);
      const seat = new THREE.Mesh(GEO.seat, darkMat);
      seat.position.set(0, 0.78, -0.35);
      group.add(seat);
      // Tall rear wing on struts - the signature from behind.
      for (const x of [-0.55, 0.55]) {
        const strut = new THREE.Mesh(GEO.strut, darkMat);
        strut.scale.y = 1.5;
        strut.position.set(x, 1.05, -1.3);
        group.add(strut);
      }
      const wing = new THREE.Mesh(GEO.drifterWing, livery);
      wing.position.set(0, 1.42, -1.3);
      group.add(wing);
      addTailLights(group, 0.62, -1.6, 0.48);
    },
  });
}

/** Build the visual for one kart body in a livery colour. */
// --- M15 glTF bodies (Kenney car-kit) -----------------------------
//
// With the asset bundle present the four bodies come from the committed
// GLBs (ASSETS.md): a SkeletonUtils clone scaled so the wheels touch the
// ground at the radius each primitive spec tuned (ride height and
// relative bulk stay as M14), the driver mounted at Kenney's baked
// `character` node. Wheel nodes steer and spin in place (Euler order
// YXZ = yaw first, then roll about the yawed axle). Clones share the
// library template's geometries; only livery-tinted material copies are
// created, cached per body + colour like liveryMaterial (M8 discipline:
// rosters stay cheap to build and nothing per-kart needs freeing).

/** Wheel radius of the committed karts, after pipeline processing. */
const GLTF_WHEEL_RADIUS = CONFIG.assets.kartWheelRadius;

/** Per-body scale: primitive spec wheel radius / native wheel radius. */
const GLTF_BODY_SCALE: Record<KartBodyId, number> = {
  classic: 0.36 / GLTF_WHEEL_RADIUS,
  dart: 0.3 / GLTF_WHEEL_RADIUS,
  bruiser: 0.46 / GLTF_WHEEL_RADIUS,
  drifter: 0.34 / GLTF_WHEEL_RADIUS,
};

/** Livery-tinted copies of each kart template's materials. */
const kartLiveries = new Map<string, Map<THREE.Material, THREE.MeshStandardMaterial>>();

function createGltfBody(
  bodyId: KartBodyId,
  color: number,
  assets: AssetLibrary,
): KartBodyModel | null {
  const kart = assets.cloneKart(bodyId);
  if (!kart) return null;

  const group = new THREE.Group();
  // Yaw first, then pitch/roll: matches the primitive bodies (M9).
  group.rotation.order = 'YXZ';
  const scale = GLTF_BODY_SCALE[bodyId];
  const rig = new THREE.Group();
  rig.scale.setScalar(scale);
  rig.add(kart.scene);
  group.add(rig);
  // Detached updateMatrixWorld still resolves world positions through
  // the rig's scale, so the seat lands in body-local space.
  rig.updateMatrixWorld(true);

  // Wheels by node name (wheel-front-left, ...); everything else is the
  // chassis and gets the livery tint. All meshes cast shadows.
  const wheels: THREE.Object3D[] = [];
  const fronts: THREE.Object3D[] = [];
  const cacheKey = `${bodyId}:${color}`;
  let liveries = kartLiveries.get(cacheKey);
  if (!liveries) {
    liveries = new Map();
    kartLiveries.set(cacheKey, liveries);
  }
  const tint = tintOf(color);
  kart.scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.castShadow = true;
    if (!obj.name.startsWith('wheel-')) {
      if (obj instanceof THREE.Mesh && !Array.isArray(obj.material)) {
        const source = obj.material as THREE.MeshStandardMaterial;
        let tinted = liveries.get(source);
        if (!tinted) {
          tinted = source.clone();
          tinted.color.copy(tint);
          liveries.set(source, tinted);
        }
        obj.material = tinted;
      }
      return;
    }
    obj.rotation.order = 'YXZ';
    wheels.push(obj);
    if (obj.name.startsWith('wheel-front')) fronts.push(obj);
  });

  // Driver seat: Kenney bakes the mount point for their mini characters
  // (which is exactly what our drivers are), so it is always a fit.
  const mount = kart.scene.getObjectByName('character');
  const seat = mount
    ? mount.getWorldPosition(new THREE.Vector3())
    : new THREE.Vector3(0, 0.4 * scale, -0.1 * scale);

  return {
    group,
    seat,
    driverScale: scale,
    setSteer(angle: number): void {
      for (const wheel of fronts) wheel.rotation.y = -angle * 0.45;
    },
    spinWheels(distance: number): void {
      // Wheel radius in body-local space (the rig scales it down again).
      const delta = distance / (GLTF_WHEEL_RADIUS * scale);
      for (const wheel of wheels) wheel.rotation.x += delta;
    },
  };
}

export function createKartBody(
  bodyId: KartBodyId,
  color: number,
  assets?: AssetLibrary,
): KartBodyModel {
  // M15: committed glTF models when the bundle is present; the primitive
  // bodies below stay as the procedural fallback (M15 gate).
  const gltf = assets ? createGltfBody(bodyId, color, assets) : null;
  if (gltf) return gltf;
  switch (bodyId) {
    case 'dart':
      return buildDart(color);
    case 'bruiser':
      return buildBruiser(color);
    case 'drifter':
      return buildDrifter(color);
    case 'classic':
      return buildClassic(color);
  }
}
