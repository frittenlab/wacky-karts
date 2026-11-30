import * as THREE from 'three';
import { CONFIG } from '../../config';
import { clamp } from '../../core/math';
import { darkMat, liveryMaterial, skinMat, tintOf } from '../materials';
import type { AssetLibrary } from '../assets';

/**
 * The 8 character drivers (PLAN.md M14), each built from primitives with a
 * clearly different silhouette: recognisable from behind in the chase
 * camera, on the minimap colour and in the select-screen turntable.
 *
 * Every driver shares one animation rig (lean / look back / landing
 * bounce / flail / celebrate); character-specific flourishes (blinking
 * antennae, flapping scarves, chimney smoke...) hook in via `tick`.
 * All geometries and materials are module-level singletons (M8); livery
 * materials are cached per colour in render/materials.ts.
 */

/** What the driver is doing, fed by the race view each frame. */
export interface DriverAnimState {
  /** Steering lean [-1, 1]; drifting amplifies it. */
  lean: number;
  /** True while the player holds the look-back key. */
  lookBack: boolean;
  /** True while falling or spun out (arms flail). */
  flailing: boolean;
  /** Landing impulse this frame (1 = just touched down). */
  landing: number;
  /** null while racing; 1-8 once finished (cheer 1st-3rd, droop 4th+). */
  finishPlace: number | null;
}

export interface DriverModel {
  /** Mounted at the kart body's seat. */
  readonly group: THREE.Group;
  update(dt: number, s: DriverAnimState): void;
}

/** Shared geometries (see the header note). */
const GEO = {
  torso: new THREE.BoxGeometry(0.56, 0.5, 0.4),
  torsoWide: new THREE.BoxGeometry(0.78, 0.52, 0.5),
  torsoRound: new THREE.SphereGeometry(0.34, 12, 10),
  arm: new THREE.BoxGeometry(0.13, 0.4, 0.13),
  head: new THREE.SphereGeometry(0.24, 12, 10),
  headBox: new THREE.BoxGeometry(0.34, 0.3, 0.32),
  helmet: new THREE.SphereGeometry(0.28, 12, 10),
  visor: new THREE.BoxGeometry(0.3, 0.09, 0.06),
  ear: new THREE.ConeGeometry(0.09, 0.22, 6),
  earFlap: new THREE.BoxGeometry(0.09, 0.3, 0.05),
  snout: new THREE.ConeGeometry(0.1, 0.22, 8),
  beak: new THREE.ConeGeometry(0.07, 0.18, 8),
  eye: new THREE.SphereGeometry(0.05, 8, 6),
  antenna: new THREE.CylinderGeometry(0.015, 0.015, 0.3, 6),
  tip: new THREE.SphereGeometry(0.05, 8, 6),
  bandana: new THREE.BoxGeometry(0.36, 0.12, 0.36),
  scarfTail: new THREE.BoxGeometry(0.12, 0.3, 0.04),
  wrenchHandle: new THREE.CylinderGeometry(0.03, 0.03, 0.5, 6),
  wrenchHead: new THREE.BoxGeometry(0.16, 0.1, 0.06),
  pole: new THREE.CylinderGeometry(0.02, 0.02, 0.8, 6),
  flag: new THREE.BoxGeometry(0.02, 0.22, 0.3),
  chimney: new THREE.CylinderGeometry(0.08, 0.1, 0.4, 8),
  puff: new THREE.SphereGeometry(0.09, 8, 6),
  tailBushy: new THREE.ConeGeometry(0.14, 0.5, 8),
  belt: new THREE.BoxGeometry(0.6, 0.09, 0.44),
  goggles: new THREE.BoxGeometry(0.42, 0.1, 0.12),
  lens: new THREE.CylinderGeometry(0.06, 0.06, 0.04, 8),
} as const;

/** Shared non-livery materials. */
const M = {
  orange: flat(0xd97a2b),
  white: flat(0xf2f4f8),
  black: flat(0x14161a),
  brown: flat(0x8a5a33),
  red: flat(0xd8402a),
  green: flat(0x7ec850),
  grey: flat(0x9aa4b2),
  steel: flat(0x6b7280),
  rust: flat(0x9c6b4a),
  amber: flat(0xffc24d),
  cyanGlow: new THREE.MeshStandardMaterial({
    color: 0x0a2233,
    emissive: 0x39d8ff,
    emissiveIntensity: 1.4,
    flatShading: true,
    roughness: 0.4,
  }),
  limeGlow: new THREE.MeshStandardMaterial({
    color: 0x1a2a10,
    emissive: 0xaaff44,
    emissiveIntensity: 1.2,
    flatShading: true,
    roughness: 0.4,
  }),
  puff: new THREE.MeshStandardMaterial({
    color: 0xd8dce4,
    transparent: true,
    opacity: 0.55,
    flatShading: true,
    roughness: 1,
  }),
} as const;

function flat(color: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.8 });
}

function mesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  parent: THREE.Object3D,
  x = 0,
  y = 0,
  z = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

/**
 * The shared rig: an outer group (mounted at the seat), a `body` group
 * that leans and bounces, a `head` group that looks back or droops, and
 * two arm groups used by lean/flail/celebrate.
 */
interface Rig {
  body: THREE.Group;
  head: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  /** Character flourish, called every update with the rig clock. */
  tick?: (t: number, s: DriverAnimState) => void;
}

function buildRig(
  group: THREE.Group,
  torsoGeo: THREE.BufferGeometry,
  torsoMat: THREE.Material,
): Rig {
  const body = new THREE.Group();
  group.add(body);
  mesh(torsoGeo, torsoMat, body, 0, 0.28, 0);
  const head = new THREE.Group();
  head.position.set(0, 0.6, 0);
  body.add(head);
  const arms: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 0.27, 0.42, 0.05);
    mesh(GEO.arm, torsoMat === skinMat ? darkMat : torsoMat, arm, 0, -0.16, 0);
    body.add(arm);
    arms.push(arm);
  }
  return { body, head, armL: arms[0]!, armR: arms[1]! };
}

/** Small helper: cone geometry points +y by default; face it forward (+z). */
function forward(m: THREE.Mesh): THREE.Mesh {
  m.rotation.x = Math.PI / 2;
  return m;
}

// --- Characters -------------------------------------------------------------

/** Volt: small robot, boxy head, antenna with a blinking light. */
function buildVolt(group: THREE.Group, livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torso, darkMat);
  mesh(GEO.headBox, M.grey, rig.head, 0, 0.14, 0);
  mesh(GEO.visor, M.cyanGlow, rig.head, 0, 0.16, 0.17);
  mesh(GEO.antenna, M.steel, rig.head, 0.08, 0.42, 0);
  const tip = mesh(GEO.tip, M.limeGlow, rig.head, 0.08, 0.58, 0);
  mesh(GEO.belt, livery, rig.body, 0, 0.12, 0);
  rig.tick = (t) => {
    // Blink the antenna light (scale pulse; materials are shared).
    const blink = (t * 2.2) % 1 < 0.15 ? 0.35 : 1;
    tip.scale.setScalar(blink);
  };
  return rig;
}

/** Pepper: fox in racing goggles, pointed ears and a bushy tail. */
function buildPepper(group: THREE.Group, _livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torso, M.orange);
  mesh(GEO.head, M.orange, rig.head, 0, 0.12, 0);
  forward(mesh(GEO.snout, M.orange, rig.head, 0, 0.08, 0.26));
  mesh(GEO.eye, M.black, rig.head, -0.1, 0.18, 0.18);
  mesh(GEO.eye, M.black, rig.head, 0.1, 0.18, 0.18);
  mesh(GEO.ear, M.orange, rig.head, -0.12, 0.36, 0);
  mesh(GEO.ear, M.orange, rig.head, 0.12, 0.36, 0);
  mesh(GEO.goggles, darkMat, rig.head, 0, 0.22, 0.14);
  const tail = mesh(GEO.tailBushy, M.orange, rig.body, 0, 0.25, -0.42);
  tail.rotation.x = -Math.PI / 2 + 0.5;
  rig.tick = (t) => {
    tail.rotation.y = Math.sin(t * 8) * 0.3;
  };
  return rig;
}

/** Mika: penguin with a striped scarf that flaps in the wind. */
function buildMika(group: THREE.Group, _livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torsoRound, M.black);
  mesh(GEO.head, M.black, rig.head, 0, 0.1, 0);
  forward(mesh(GEO.beak, M.amber, rig.head, 0, 0.08, 0.24));
  mesh(GEO.eye, M.white, rig.head, -0.09, 0.16, 0.16);
  mesh(GEO.eye, M.white, rig.head, 0.09, 0.16, 0.16);
  // Scarf: a neck band plus two flapping tails.
  mesh(GEO.bandana, M.red, rig.body, 0, 0.5, 0);
  const tailL = mesh(GEO.scarfTail, M.red, rig.body, -0.07, 0.42, -0.24);
  const tailR = mesh(GEO.scarfTail, M.white, rig.body, 0.07, 0.42, -0.24);
  rig.tick = (t, s) => {
    const flap = Math.sin(t * (s.lean !== 0 ? 14 : 9)) * 0.4 - 0.25;
    tailL.rotation.x = flap;
    tailR.rotation.x = flap * 0.8;
  };
  return rig;
}

/** Juniper: mechanic with a bandana and a big wrench on the back. */
function buildJuniper(group: THREE.Group, livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torso, darkMat);
  mesh(GEO.head, skinMat, rig.head, 0, 0.1, 0);
  mesh(GEO.bandana, livery, rig.head, 0, 0.24, 0);
  const tailL = mesh(GEO.scarfTail, livery, rig.head, -0.08, 0.12, -0.22);
  const tailR = mesh(GEO.scarfTail, livery, rig.head, 0.08, 0.12, -0.22);
  mesh(GEO.belt, M.brown, rig.body, 0, 0.1, 0);
  // Wrench slung across the back.
  const wrench = new THREE.Group();
  wrench.position.set(0, 0.3, -0.28);
  wrench.rotation.z = 0.6;
  wrench.rotation.x = 0.2;
  mesh(GEO.wrenchHandle, M.steel, wrench, 0, 0, 0);
  mesh(GEO.wrenchHead, M.steel, wrench, 0, 0.26, 0);
  rig.body.add(wrench);
  rig.tick = (t) => {
    const flap = Math.sin(t * 10) * 0.35 - 0.2;
    tailL.rotation.x = flap;
    tailR.rotation.x = flap * 0.8;
  };
  return rig;
}

/** Zed: alien with a tall oval head and three blinking eyes. */
function buildZed(group: THREE.Group, _livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torso, M.green);
  const headMesh = mesh(GEO.head, M.green, rig.head, 0, 0.16, 0);
  headMesh.scale.set(0.85, 1.4, 0.9);
  const eyes = [
    mesh(GEO.eye, M.black, rig.head, -0.11, 0.22, 0.17),
    mesh(GEO.eye, M.black, rig.head, 0, 0.3, 0.19),
    mesh(GEO.eye, M.black, rig.head, 0.11, 0.22, 0.17),
  ];
  rig.tick = (t) => {
    // All three eyes blink together every ~3.7 s.
    const blink = t % 3.7 < 0.14 ? 0.12 : 1;
    for (const eye of eyes) eye.scale.y = blink;
  };
  return rig;
}

/** Bolt: racing dog with a helmet, floppy ears and a flag. */
function buildBolt(group: THREE.Group, livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torso, M.brown);
  mesh(GEO.head, M.brown, rig.head, 0, 0.1, 0);
  forward(mesh(GEO.snout, M.brown, rig.head, 0, 0.04, 0.26));
  mesh(GEO.eye, M.black, rig.head, -0.1, 0.18, 0.17);
  mesh(GEO.eye, M.black, rig.head, 0.1, 0.18, 0.17);
  const helmet = mesh(GEO.helmet, livery, rig.head, 0, 0.2, 0);
  helmet.scale.set(1, 0.75, 1);
  const earL = mesh(GEO.earFlap, M.brown, rig.head, -0.26, 0.1, 0);
  const earR = mesh(GEO.earFlap, M.brown, rig.head, 0.26, 0.1, 0);
  // Flag pole on the back.
  mesh(GEO.pole, M.steel, rig.body, 0.24, 0.65, -0.2);
  mesh(GEO.flag, livery, rig.body, 0.25, 0.88, -0.05);
  rig.tick = (t) => {
    earL.rotation.z = 0.25 + Math.sin(t * 9) * 0.3;
    earR.rotation.z = -0.25 - Math.sin(t * 9 + 1) * 0.3;
  };
  return rig;
}

/** Rusty: old steam robot, wide body, chimney that puffs smoke. */
function buildRusty(group: THREE.Group, _livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torsoWide, M.rust);
  mesh(GEO.headBox, M.rust, rig.head, 0, 0.12, 0);
  mesh(GEO.eye, M.amber, rig.head, -0.09, 0.16, 0.17);
  mesh(GEO.eye, M.amber, rig.head, 0.09, 0.16, 0.17);
  mesh(GEO.belt, M.steel, rig.body, 0, 0.08, 0);
  mesh(GEO.chimney, M.steel, rig.body, 0, 0.5, -0.3);
  const puffs = [0, 1, 2].map((i) => mesh(GEO.puff, M.puff, rig.body, 0, 0.75, -0.3 + i * 0.02));
  puffs.forEach((p, i) => (p.userData.phase = i / 3));
  rig.tick = (t) => {
    // Three smoke puffs loop upward, growing and fading via scale.
    for (const puff of puffs) {
      const phase = (t * 0.45 + (puff.userData.phase as number)) % 1;
      puff.position.y = 0.72 + phase * 1.1;
      puff.scale.setScalar(0.4 + phase * 1.2);
    }
  };
  return rig;
}

/** Rookie: the customisable racer - plain suit, helmet in the livery. */
function buildRookie(group: THREE.Group, livery: THREE.Material): Rig {
  const rig = buildRig(group, GEO.torso, skinMat);
  mesh(GEO.head, skinMat, rig.head, 0, 0.08, 0);
  const helmet = mesh(GEO.helmet, livery, rig.head, 0, 0.16, 0);
  helmet.scale.set(1, 0.9, 1);
  mesh(GEO.visor, darkMat, rig.head, 0, 0.16, 0.22);
  return rig;
}

// --- M15 glTF drivers (Kenney Mini Characters) ------------------------------
//
// With the asset bundle present the eight drivers come from the committed
// rigged GLBs (ASSETS.md): a SkeletonUtils clone (clips rebind to it by
// node name), an AnimationMixer playing the baked clips - `drive` while
// racing, `fall` while flailing, `emote-yes`/`emote-no` for the finish,
// `jump` as a landing one-shot - and lean / look-back applied on a
// wrapper group so it never fights the clip-animated bones. The body
// mesh's material gets a livery-tinted copy, cached per character +
// colour; geometries and the other materials stay shared with the
// library template (M8 discipline).

/** Livery-tinted copies of each character template's body-mesh material. */
const characterLiveries = new Map<string, Map<THREE.Material, THREE.MeshStandardMaterial>>();

/** Which baked clip loops for the given state (see update). */
function baseClipFor(s: DriverAnimState): string {
  if (s.finishPlace !== null) return s.finishPlace <= 3 ? 'emote-yes' : 'emote-no';
  if (s.flailing) return 'fall';
  return 'drive';
}

function createGltfDriver(
  characterId: string,
  color: number,
  assets: AssetLibrary,
  scale: number,
): DriverModel | null {
  // Roster ids are capitalised names for the AI ('Volt'), lowercase for
  // the player ('rookie'); the asset keys are lowercase (primitive path
  // lowercases too).
  const key = characterId.toLowerCase();
  const model = assets.cloneCharacter(key);
  if (!model) return null;

  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const scene = model.scene;
  // The models' origin is at the feet; mounting at the kart's baked
  // `character` node with the kart's scale is the Kenney-designed fit.
  scene.scale.setScalar(scale);
  tilt.add(scene);

  const mixer = new THREE.AnimationMixer(scene);
  const actions = new Map<string, THREE.AnimationAction>();
  for (const clip of model.animations) {
    const action = mixer.clipAction(clip);
    if (clip.name === 'jump') {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    actions.set(clip.name, action);
  }
  let current: THREE.AnimationAction | null = null;
  let currentName: string | null = null;
  let idleWeight = 0;
  const idleAction = actions.get('idle');
  const fadeTo = (name: string): void => {
    const next = actions.get(name);
    if (!next || currentName === name) return;
    next.reset().play();
    if (current) next.crossFadeFrom(current, 0.15, false);
    current = next;
    currentName = name;
  };

  // Livery tint on the body mesh only; the head keeps its own colours.
  const cacheKey = `${key}:${color}`;
  let liveries = characterLiveries.get(cacheKey);
  if (!liveries) {
    liveries = new Map();
    characterLiveries.set(cacheKey, liveries);
  }
  const tint = tintOf(color);
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    if (obj.name !== 'body-mesh' || Array.isArray(obj.material)) return;
    const source = obj.material as THREE.MeshStandardMaterial;
    let tinted = liveries.get(source);
    if (!tinted) {
      tinted = source.clone();
      tinted.color.copy(tint);
      liveries.set(source, tinted);
    }
    obj.material = tinted;
  });

  let lean = 0;
  let lookYaw = 0;
  let jumpFor = 0;
  const jumpClip = model.animations.find((clip) => clip.name === 'jump');

  return {
    group,
    update(dt: number, s: DriverAnimState): void {
      mixer.update(dt);
      const smooth = 1 - Math.exp(-12 * dt);

      // Lean into the turn / look back over the shoulder, on the wrapper
      // (the clips own the bones).
      lean += (clamp(s.lean, -1, 1) * 0.3 - lean) * smooth;
      tilt.rotation.z = -lean;
      lookYaw += ((s.lookBack ? 1.05 : 0) - lookYaw) * smooth;
      tilt.rotation.y = lookYaw;

      if (jumpFor > 0) {
        jumpFor -= dt;
        return; // landing one-shot holds the stage
      }
      if (s.landing > 0 && jumpClip) {
        fadeTo('jump');
        jumpFor = jumpClip.duration;
        return;
      }
      fadeTo(baseClipFor(s));
      // The baked `drive` clip is a static hold pose; blend a little
      // `idle` on top so the driver breathes while racing. The mixer
      // normalises weights across the active actions, so this layers
      // instead of replacing.
      if (idleAction) {
        const want = currentName === 'drive' ? CONFIG.assets.driverIdleBlend : 0;
        idleWeight += (want - idleWeight) * smooth;
        idleAction.setEffectiveWeight(idleWeight);
        if (!idleAction.isRunning()) idleAction.play();
      }
    },
  };
}

// --- Factory + shared animation ----------------------------------------------

/**
 * Build one driver. `color` is the kart/character livery colour; with
 * `assets` (M15) the committed glTF model is used, mounted at `scale`
 * (the glTF kart path's driver scale).
 */
export function createDriverModel(
  characterId: string,
  color: number,
  assets?: AssetLibrary,
  scale = 1,
): DriverModel {
  // M15: committed glTF models when the bundle is present; the primitive
  // rig below stays as the procedural fallback (M15 gate).
  const gltf = assets ? createGltfDriver(characterId, color, assets, scale) : null;
  if (gltf) return gltf;
  const group = new THREE.Group();
  const livery = liveryMaterial(color);
  const key = characterId.toLowerCase();
  let rig: Rig;
  switch (key) {
    case 'volt':
      rig = buildVolt(group, livery);
      break;
    case 'pepper':
      rig = buildPepper(group, livery);
      break;
    case 'mika':
      rig = buildMika(group, livery);
      break;
    case 'juniper':
      rig = buildJuniper(group, livery);
      break;
    case 'zed':
      rig = buildZed(group, livery);
      break;
    case 'bolt':
      rig = buildBolt(group, livery);
      break;
    case 'rusty':
      rig = buildRusty(group, livery);
      break;
    default:
      rig = buildRookie(group, livery);
      break;
  }
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.castShadow = true;
  });

  // Animation state (smoothed in update so 60 fps rendering stays fluid).
  let clock = 0;
  let lean = 0;
  let headYaw = 0;
  let headPitch = 0;
  let bounceY = 0;
  let bounceVel = 0;

  return {
    group,
    update(dt: number, s: DriverAnimState): void {
      clock += dt;
      const smooth = 1 - Math.exp(-12 * dt);
      const snappy = 1 - Math.exp(-20 * dt);

      // Lean into the turn.
      lean += (clamp(s.lean, -1, 1) * 0.32 - lean) * smooth;
      rig.body.rotation.z = -lean;
      rig.body.rotation.x = Math.abs(lean) * 0.1;

      // Look back over the shoulder.
      headYaw += ((s.lookBack ? 2.55 : 0) - headYaw) * smooth;

      // Landing bounce: an impulse into a damped spring.
      if (s.landing > 0) bounceVel += 4.5;
      bounceVel += (-70 * bounceY - 11 * bounceVel) * dt;
      bounceY += bounceVel * dt;

      // Arms: slight outward rest, wild flail, or celebrate / droop.
      let armBase = 0.22;
      let pitchTarget = 0;
      let hop = 0;
      let shake = 0;
      if (s.flailing) {
        armBase = 2.1 + Math.sin(clock * 24) * 0.7;
        shake = Math.sin(clock * 22) * 0.12;
      } else if (s.finishPlace !== null) {
        if (s.finishPlace <= 3) {
          armBase = 2.6 + Math.sin(clock * 10) * 0.15;
          hop = Math.abs(Math.sin(clock * 7)) * 0.16;
        } else {
          armBase = 0.06;
          pitchTarget = 0.45;
        }
      }
      rig.armL.rotation.z += (-armBase - rig.armL.rotation.z) * snappy;
      rig.armR.rotation.z += (armBase - rig.armR.rotation.z) * snappy;
      headPitch += (pitchTarget - headPitch) * smooth;

      rig.head.rotation.set(headPitch, headYaw + shake, 0);
      rig.body.position.y = bounceY + hop;
      rig.tick?.(clock, s);
    },
  };
}
