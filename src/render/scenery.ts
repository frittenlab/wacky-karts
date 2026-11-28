import * as THREE from 'three';
import { CONFIG } from '../config';
import { Rng } from '../core/rng';
import type { SceneryStyle, TrackTheme } from '../track/TrackDef';
import type { Spline } from '../track/spline';

/**
 * Instanced roadside scenery (PLAN.md §7 M8). Split in two halves:
 *
 * - planScenery() is pure logic (spline + seeded RNG -> placements) and is
 *   unit-tested headlessly, per the §4.9 layering rule.
 * - buildScenery() turns placements into one THREE.InstancedMesh per prop
 *   kind, so ~150 props cost ~2 draw calls instead of 150.
 */

export type SceneryKind = 'tree' | 'rock' | 'cactus' | 'pylon' | 'antenna';

export interface SceneryPlacement {
  x: number;
  z: number;
  kind: SceneryKind;
  /** Uniform scale multiplier. */
  scale: number;
  /** Rotation about y (rad). */
  yaw: number;
}

/** Y of the ground plane the props stand on (matches TrackBuilder). */
export const SCENERY_GROUND_Y = -0.05;

/** FNV-1a hash of a track id, for deterministic scenery seeds. */
export function seedFromId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

const STYLE_MIXES: Record<SceneryStyle, readonly { kind: SceneryKind; weight: number }[]> = {
  forest: [
    { kind: 'tree', weight: 0.65 },
    { kind: 'rock', weight: 0.35 },
  ],
  desert: [
    { kind: 'cactus', weight: 0.55 },
    { kind: 'rock', weight: 0.45 },
  ],
  neon: [
    { kind: 'pylon', weight: 0.6 },
    { kind: 'antenna', weight: 0.4 },
  ],
};

/**
 * Rejection-sample CONFIG.scenery.count props around the track: each
 * candidate sits at a random arc position and a random lateral offset in
 * the band [road edge + clearance, maxLateral], and is rejected if it is
 * closer than that to the road *anywhere* (tracks fold back near
 * themselves). Deterministic for a given seed.
 */
export function planScenery(spline: Spline, style: SceneryStyle, rng: Rng): SceneryPlacement[] {
  const mix = STYLE_MIXES[style];
  const out: SceneryPlacement[] = [];
  let attempts = 0;
  const maxAttempts = CONFIG.scenery.count * 10;

  while (out.length < CONFIG.scenery.count && attempts < maxAttempts) {
    attempts++;
    const t = rng.range(0, 1);
    const p = spline.getPointAt(t);
    const side = rng.chance(0.5) ? -1 : 1;
    const innerEdge = p.width / 2 + CONFIG.track.wallMargin + CONFIG.scenery.minClearance;
    const lateral = side * rng.range(innerEdge, CONFIG.scenery.maxLateral);
    const x = p.pos.x + p.normal.x * lateral;
    const z = p.pos.z + p.normal.z * lateral;

    // The band is clear at `t`, but the track may pass nearby elsewhere.
    const n = spline.nearest(x, z);
    const clearOfRoad = Math.hypot(x - n.pos.x, z - n.pos.z);
    if (clearOfRoad < n.width / 2 + CONFIG.track.wallMargin + CONFIG.scenery.minClearance) {
      continue;
    }

    let pick = rng.range(0, 1);
    let kind: SceneryKind = mix[mix.length - 1]!.kind;
    for (const entry of mix) {
      if (pick < entry.weight) {
        kind = entry.kind;
        break;
      }
      pick -= entry.weight;
    }

    out.push({
      x,
      z,
      kind,
      scale: rng.range(CONFIG.scenery.minScale, CONFIG.scenery.maxScale),
      yaw: rng.range(0, Math.PI * 2),
    });
  }
  return out;
}

interface PropSpec {
  geometry: THREE.BufferGeometry;
  /** Height of the prop's centre above its base (u, at scale 1). */
  baseOffset: number;
  /** Y-scale squash applied after the uniform scale (rocks look flatter). */
  squashY: number;
}

/** One geometry per kind, shared by every instance and every track load. */
const SPECS: Record<SceneryKind, PropSpec> = {
  tree: {
    geometry: new THREE.ConeGeometry(1.1, 3.2, 6),
    baseOffset: 1.6,
    squashY: 1,
  },
  rock: {
    geometry: new THREE.DodecahedronGeometry(0.9),
    // Partially buried: the centre sits below the full radius.
    baseOffset: 0.5,
    squashY: 0.75,
  },
  cactus: {
    geometry: new THREE.CylinderGeometry(0.32, 0.32, 2.4, 6),
    baseOffset: 1.2,
    squashY: 1,
  },
  pylon: {
    geometry: new THREE.BoxGeometry(0.5, 3.2, 0.5),
    baseOffset: 1.6,
    squashY: 1,
  },
  antenna: {
    geometry: new THREE.CylinderGeometry(0.07, 0.07, 6, 5),
    baseOffset: 3,
    squashY: 1,
  },
};

/** Build the instanced meshes for planned placements. Rendering only. */
export function buildScenery(
  theme: TrackTheme,
  placements: readonly SceneryPlacement[],
  /** Y of the plane the props stand on (M9: the track's terrain height). */
  groundY: number = SCENERY_GROUND_Y,
): THREE.Group {
  const group = new THREE.Group();
  const byKind = new Map<SceneryKind, SceneryPlacement[]>();
  for (const p of placements) {
    const list = byKind.get(p.kind) ?? [];
    list.push(p);
    byKind.set(p.kind, list);
  }

  const dummy = new THREE.Object3D();
  for (const [kind, list] of byKind) {
    const spec = SPECS[kind];
    const emissive = kind === 'pylon' || kind === 'antenna';
    const color =
      kind === 'tree' || kind === 'cactus'
        ? CONFIG.scenery.colors[kind]
        : CONFIG.scenery.colors.rock;
    const material = new THREE.MeshStandardMaterial({
      color,
      flatShading: true,
      roughness: 0.9,
      emissive: emissive ? theme.accentColor : 0x000000,
      emissiveIntensity: emissive ? (theme.night ? 1.4 : 0.6) : 0,
    });
    const mesh = new THREE.InstancedMesh(spec.geometry, material, list.length);
    mesh.castShadow = true;
    // The geometry is shared across track loads (module-level); the raceView
    // disposal pass must not free it.
    mesh.userData.sharedGeometry = true;
    list.forEach((p, i) => {
      dummy.position.set(p.x, groundY + spec.baseOffset * p.scale, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.scale, p.scale * spec.squashY, p.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }
  return group;
}

/** Plan + build in one step, seeded from the track id (deterministic). */
export function buildSceneryForTrack(
  def: { id: string; scenery?: SceneryStyle; theme: TrackTheme },
  spline: Spline,
  /** Y of the plane the props stand on (M9: the track's terrain height). */
  groundY: number = SCENERY_GROUND_Y,
): THREE.Group {
  const style = def.scenery ?? 'forest';
  const placements = planScenery(spline, style, new Rng(seedFromId(def.id)));
  return buildScenery(def.theme, placements, groundY);
}
