import * as THREE from 'three';
import { CONFIG } from '../config';
import { Rng } from '../core/rng';
import {
  SCENERY_GROUND_Y,
  type SceneryKind,
  type SceneryPlacement,
  planScenery,
  seedFromId,
} from '../track/scenery';
import type { SceneryStyle, TrackTheme } from '../track/TrackDef';
import type { Spline } from '../track/spline';

/**
 * Instanced roadside scenery (PLAN.md §7 M8). The pure placement planning
 * lives in track/scenery.ts (physics-owned since the M11 play-test fixes,
 * §4.9); this module turns placements into one THREE.InstancedMesh per
 * prop kind, so ~150 props cost ~2 draw calls instead of 150.
 */

interface PropSpec {
  geometry: THREE.BufferGeometry;
  /** Height of the prop's centre above its base (u, at scale 1). */
  baseOffset: number;
  /** Y-scale squash applied after the uniform scale (rocks look flatter). */
  squashY: number;
}

/**
 * One geometry per kind, shared by every instance and every track load.
 * Sizes mirror PROP_FOOTPRINT in track/scenery.ts (the collision sizes);
 * keep them in sync.
 */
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
  /** Alternative-route splines the placement band must also clear. */
  extraRoutes: readonly Spline[] = [],
): THREE.Group {
  const style = def.scenery ?? 'forest';
  const placements = planScenery(spline, style, new Rng(seedFromId(def.id)), extraRoutes);
  return buildScenery(def.theme, placements, groundY);
}
